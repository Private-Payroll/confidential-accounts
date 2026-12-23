/** A remote prover sees every witness of the call it proves, so a circuit whose witnesses carry a secret is never sent to one. */
import { mkdtempSync, readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { LedgerTransaction, type ProofProvider, type UnprovenTx } from '@midnightntwrk/midnight-js-types';
import { ACCOUNT_CIRCUIT_TABLE } from 'vaults-core/midnight/deferral.js';
import { contractProviders } from 'vaults-core/midnight/providers.js';
import {
  type EntryPointsAt,
  remoteProverOfNoSecret,
  SecretProvedOnlyOnTheDevice
} from 'vaults-core/midnight/remote-prover.js';
import { VAULT_CIRCUIT_TABLE } from 'vaults-core/midnight/vault-contract.js';
import { type Call, callsIn } from 'vaults-core/testing/a-transaction-the-ledger-built.test-support.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';

const Zkir = z.object({
  inputs: z.array(z.object({ name: z.string() })),
  instructions: z.array(z.record(z.string(), z.unknown()).and(z.object({ op: z.string() })))
});
type Zkir = z.infer<typeof Zkir>;

const named = (instruction: Zkir['instructions'][number], key: string): string[] => {
  const value = instruction[key];
  return (Array.isArray(value) ? value : [value]).filter((v): v is string => typeof v === 'string');
};

/**
 * The values a compiled circuit takes, as arguments or from its witnesses, whose own value never reaches the chain: none
 * is copied or selected into the public transcript or the circuit's result, so only the proof holds it.
 */
const keptIn = (zkir: Zkir): string[] => {
  const shown = new Set(
    zkir.instructions.flatMap((i) =>
      i.op === 'impact' ? named(i, 'inputs') : i.op === 'output' ? named(i, 'vals') : []
    )
  );
  for (const i of [...zkir.instructions].reverse()) {
    const out = named(i, 'output')[0];
    if (out === undefined || !shown.has(out)) continue;
    if (i.op === 'copy') named(i, 'val').forEach((v) => shown.add(v));
    if (i.op === 'cond_select') [...named(i, 'a'), ...named(i, 'b')].forEach((v) => shown.add(v));
  }
  const taken = [
    ...zkir.inputs.map((input) => input.name),
    ...zkir.instructions.flatMap((i) => (i.op === 'private_input' ? named(i, 'output') : []))
  ];
  return taken.filter((value) => !shown.has(value));
};

/** Each circuit the compiled contract proves, from the compiler's own record, and whether it keeps a value it takes. */
const keepingIn = (contract: string): Map<string, boolean> => {
  const at = (file: string) => new URL(`../../contracts/${contract}/${file}`, import.meta.url);
  const info = z
    .object({ circuits: z.array(z.object({ name: z.string(), proof: z.boolean() })) })
    .parse(JSON.parse(readFileSync(at('compiler/contract-info.json'), 'utf8')));
  return new Map(
    info.circuits
      .filter((c) => c.proof)
      .map((c) => [c.name, keptIn(Zkir.parse(JSON.parse(readFileSync(at(`zkir/${c.name}.zkir`), 'utf8')))).length > 0])
  );
};

const marked = (table: Readonly<Record<string, { readonly carriesASecret: boolean }>>): Map<string, boolean> =>
  new Map(Object.entries(table).map(([circuit, row]) => [circuit, row.carriesASecret]));

describe('WHICH CIRCUITS CARRY A SECRET IS WHAT THE COMPILER RECORDS EACH ONE KEEPING', () => {
  it('reads a value as kept unless it, or a copy of it, is put on the chain or returned', () => {
    const witness = { op: 'private_input', output: '%s.0' };
    /* RED WHEN: a witness's value is read as public though nothing puts it on the chain. */
    expect(keptIn({ inputs: [], instructions: [witness] })).toEqual(['%s.0']);
    /* RED WHEN: an argument used only inside a hash is read as disclosed, so the secret it carries goes unmarked. */
    const hashed = [
      { op: 'persistent_hash', output: '%h.1', inputs: ['%a.0'] },
      { op: 'impact', inputs: ['%h.1'] }
    ];
    expect(keptIn({ inputs: [{ name: '%a.0' }], instructions: hashed })).toEqual(['%a.0']);
    /* RED WHEN: a value copied or selected onto the chain is still read as kept, and every circuit reads as secret. */
    const copied = [witness, { op: 'copy', output: '%c.1', val: '%s.0' }, { op: 'impact', inputs: ['%c.1'] }];
    expect(keptIn({ inputs: [], instructions: copied })).toEqual([]);
    const returned = [
      { op: 'cond_select', output: '%r.1', bit: '%b.2', a: '%a.0', b: '0x00' },
      { op: 'output', vals: ['%r.1'] }
    ];
    expect(keptIn({ inputs: [{ name: '%a.0' }], instructions: returned })).toEqual([]);
  });

  it('marks exactly the account circuits the compiler records keeping a value, the charge of a run among them', () => {
    const kept = keepingIn('managed');
    /* RED WHEN: the record is read as keeping nothing, and the comparison below proves nothing. */
    expect([kept.get('approve'), kept.get('clearRun'), kept.get('closeDeadProposal')]).toEqual([true, true, false]);
    /* RED WHEN: a new or changed account circuit, witness or argument keeps a value its row does not mark, or the other way round. */
    expect(marked(ACCOUNT_CIRCUIT_TABLE)).toEqual(kept);
  });

  it("marks exactly the vault circuits that keep one: the nonce secret, a payment's blinding, a governance salt", () => {
    const kept = keepingIn('managed-vault');
    expect([kept.get('payout'), kept.get('setNonceSecret'), kept.get('depositUnshielded')]).toEqual([
      true,
      true,
      false
    ]);
    /* RED WHEN: a new or changed vault circuit, witness or argument keeps a value its row does not mark, or the other way round. */
    expect(marked(VAULT_CIRCUIT_TABLE)).toEqual(kept);
  });
});

const ACCOUNT = 'c45b42a29a08ded3c9400cab83d9454b83e122a953848aad1f97a36cd135d996';
const unproven = (calls: readonly Call[], second?: readonly Call[]): UnprovenTx =>
  LedgerTransaction.seal('v9', 'Unproven', callsIn(calls, second === undefined ? {} : { secondIntent: second }));

let asked = 0;
let server: Server;
let proverUrl = '';
beforeAll(async () => {
  server = createServer((req, res) => {
    asked += 1;
    req.resume();
    res.statusCode = 400;
    res.end();
  });
  await new Promise<void>((listening) => server.listen(0, '127.0.0.1', listening));
  const at = server.address();
  if (at === null || typeof at === 'string') throw new Error('the stand-in prover is listening on no port');
  proverUrl = `http://127.0.0.1:${at.port}`;
});
afterAll(() => new Promise<void>((closed) => server.close(() => closed())));

/** The service's provider set, or a door's that declares its prover this machine's own, over the stand-in prover. */
const proverOf = async (proverIsThisMachine: boolean): Promise<ProofProvider> =>
  (
    await contractProviders({
      config: {
        networkId: 'undeployed',
        proverUrl,
        indexerUrl: 'http://indexer.invalid',
        indexerWsUrl: 'ws://indexer.invalid'
      },
      artifactsPath: mkdtempSync(join(tmpdir(), 'artefacts-')),
      privateStateId: 'ps',
      storagePassword: async () => 'not-a-secret: a test literal',
      ...(proverIsThisMachine ? { proverIsThisMachine: true as const } : {})
    })
  ).proofProvider;

const VAULT = 'fa'.repeat(32);
const PROBE = 'be'.repeat(32);
/* What the chain holds at each address: the account, a vault, and a contract of neither kind with a `deposit`. */
const deployed: EntryPointsAt = async (address) =>
  ({
    [ACCOUNT]: Object.keys(ACCOUNT_CIRCUIT_TABLE),
    [VAULT]: Object.keys(VAULT_CIRCUIT_TABLE),
    [PROBE]: ['issuePublic', 'wrap', 'deposit', 'pay']
  })[address] ?? null;

/** A remote prover that counts what it is asked, behind the guard, the chain read through `deployed`. */
const guarded = (): ProofProvider =>
  remoteProverOfNoSecret(
    {
      supportedEras: ['v9'],
      proveTx: async () => {
        asked += 1;
        return Promise.reject(new Error('not proved in this test'));
      }
    },
    deployed
  );

/** The circuits a refusal names, or what came back when it was not the refusal. */
const refusedFor = (answer: unknown): unknown =>
  answer instanceof SecretProvedOnlyOnTheDevice ? answer.circuits : answer;

const sent = async (prover: ProofProvider, tx: UnprovenTx): Promise<{ asked: number; answer: unknown }> => {
  asked = 0;
  const answer = await prover.proveTx(tx).catch((e: unknown) => e);
  return { asked, answer };
};

describe("THE SERVICE'S REMOTE PROVER IS NEVER HANDED A CALL IT CANNOT SHOW CARRIES NO SECRET", () => {
  it('refuses a call to approve before anything reaches the prover, naming the circuit', async () => {
    const { asked: reached, answer } = await sent(guarded(), unproven([[ACCOUNT, 'approve']]));
    /* RED WHEN: the service's proof provider sends a seat's signing secret and blinding to the prover it was given. */
    expect(reached).toBe(0);
    /* RED WHEN: the refusal is not one a caller can tell apart from the prover failing. */
    expect(answer).toBeInstanceOf(SecretProvedOnlyOnTheDevice);
    expect(refusedFor(answer)).toEqual(['approve']);
  });

  it('refuses a transaction whose second intent carries one, though its first does not', async () => {
    const tx = unproven([[ACCOUNT, 'closeDeadProposal']], [[ACCOUNT, 'rotateCompanyKeys']]);
    const { asked: reached, answer } = await sent(guarded(), tx);
    /* RED WHEN: only the first intent's calls are read, and a seat-keyed call rides behind a free one. */
    expect(reached).toBe(0);
    expect(refusedFor(answer)).toEqual(['rotateCompanyKeys']);
  });

  it("refuses a run's charge and a vault's payment, whose witnesses carry the pay key and the nonce secret", async () => {
    const { asked: reached, answer } = await sent(guarded(), unproven([[ACCOUNT, 'clearRun']], [[VAULT, 'payout']]));
    /* RED WHEN: a company's pay key, its blindings or a vault's nonce secret reach the prover it was given. */
    expect(reached).toBe(0);
    expect(refusedFor(answer)).toEqual(['clearRun', 'payout']);
  });

  it('judges each call by the contract at its address: a name the account keeps nothing under, called elsewhere, is refused', async () => {
    /* RED WHEN: a call is judged by its circuit's name alone, so another contract's circuit rides on the account's row. */
    expect(refusedFor((await sent(guarded(), unproven([[VAULT, 'removalCount']]))).answer)).toEqual(['removalCount']);
    expect(refusedFor((await sent(guarded(), unproven([[PROBE, 'deposit']]))).answer)).toEqual(['deposit']);
    /* RED WHEN: a contract the chain cannot be read for is proved remotely, as though it kept nothing. */
    expect(refusedFor((await sent(guarded(), unproven([['cd'.repeat(32), 'removalCount']]))).answer)).toEqual([
      'removalCount'
    ]);
  });

  it('still sends a call into the account that carries no secret to the remote prover', async () => {
    const { asked: reached, answer } = await sent(guarded(), unproven([[ACCOUNT, 'closeDeadProposal']]));
    /* RED WHEN: the refusal reaches circuits that carry no secret, and the service can prove nothing remotely. */
    expect(reached).toBeGreaterThan(0);
    expect(answer).not.toBeInstanceOf(SecretProvedOnlyOnTheDevice);
  });

  it("guards the service's provider set, and leaves alone a prover declared this machine's own", async () => {
    const service = await sent(await proverOf(false), unproven([[ACCOUNT, 'approve']]));
    /* RED WHEN: the service's set hands a remote prover a secret, here with the chain unreadable as well. */
    expect([service.asked, refusedFor(service.answer)]).toEqual([0, ['approve']]);
    const door = await sent(
      await proverOf(true),
      unproven([
        [ACCOUNT, 'approve'],
        [PROBE, 'deposit']
      ])
    );
    /* RED WHEN: a founder's own proof server is refused his own seat's calls or another contract's, and his doors stop. */
    expect(door.asked).toBeGreaterThan(0);
    expect(door.answer).not.toBeInstanceOf(SecretProvedOnlyOnTheDevice);
  });

  it('hands the remote prover the transaction and settings it was given, and keeps its eras', async () => {
    const seen: unknown[] = [];
    const remote: ProofProvider = {
      supportedEras: ['v9'],
      proveTx: async (tx, config) => {
        seen.push(tx, config);
        return Promise.reject(new Error('not proved in this test'));
      }
    };
    const tx = unproven([[ACCOUNT, 'removalCount']]);
    const prover = remoteProverOfNoSecret(remote, deployed);
    await prover.proveTx(tx, { timeout: 5 }).catch(() => undefined);
    /* RED WHEN: the guard changes what the remote prover is asked, or claims eras it does not serve. */
    expect(seen).toEqual([tx, { timeout: 5 }]);
    expect(prover.supportedEras).toEqual(['v9']);
  });
});
