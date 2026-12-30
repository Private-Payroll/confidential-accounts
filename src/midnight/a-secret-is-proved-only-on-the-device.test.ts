/** A remote prover sees every witness of the call it proves, so a circuit whose witnesses carry a secret is never sent to one. */
import { mkdtempSync, readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { MaintenanceUpdate } from '@midnightntwrk/ledger-v9';
import { LedgerTransaction, type ProofProvider, type UnprovenTx } from '@midnightntwrk/midnight-js-types';
import { ACCOUNT_CIRCUIT_TABLE } from 'vaults-core/midnight/deferral.js';
import { contractProviders } from 'vaults-core/midnight/providers.js';
import {
  type EntryPointsAt,
  remoteProverOfNoSecret,
  remoteProverOfPayments,
  SecretProvedOnlyOnTheDevice
} from 'vaults-core/midnight/remote-prover.js';
import { VAULT_CIRCUIT_TABLE } from 'vaults-core/midnight/vault-contract.js';
import {
  aCoinMadeAndSpent,
  aCoinPaid,
  aCoinSpent,
  aCoinToAPerson,
  aPersonsCoinMadeAndSpent,
  aPersonsCoinSpent,
  aPublicCoinSpent,
  aPublicCoinToAPerson,
  type Beside,
  type Call,
  callsIn
} from 'vaults-core/testing/a-transaction-the-ledger-built.test-support.js';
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
const holding = (calls: readonly Call[], beside: Beside = {}): UnprovenTx =>
  LedgerTransaction.seal('v9', 'Unproven', callsIn(calls, beside));
const unproven = (calls: readonly Call[], second?: readonly Call[]): UnprovenTx =>
  holding(calls, second === undefined ? {} : { secondIntent: second });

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

/** A remote prover that counts what it is asked. */
const counting: ProofProvider = {
  supportedEras: ['v9'],
  proveTx: async () => {
    asked += 1;
    return Promise.reject(new Error('not proved in this test'));
  }
};

/** It behind the guard, the chain read through `deployed`. */
const guarded = (): ProofProvider => remoteProverOfNoSecret(counting, deployed);

/** The parts a refusal names, or what came back when it was not the refusal. */
const refusedFor = (answer: unknown): unknown =>
  answer instanceof SecretProvedOnlyOnTheDevice ? answer.parts : answer;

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

  it("refuses the network fee's own proof and a person's coin beside a call that carries no secret", async () => {
    const free: readonly Call[] = [[ACCOUNT, 'closeDeadProposal']];
    /* RED WHEN: a proof made with a person's fee key or coin key is asked of the prover the service was given. */
    expect(await sent(guarded(), holding(free, { dustRegistered: true }))).toMatchObject({
      asked: 0,
      answer: { parts: ["the network fee's own part"] }
    });
    for (const beside of [
      { guaranteedOffer: aPersonsCoinSpent(1n) },
      { fallibleOffer: aPersonsCoinSpent(1n, 1) },
      { guaranteedOffer: aPersonsCoinMadeAndSpent() }
    ])
      expect(await sent(guarded(), holding(free, beside))).toMatchObject({
        asked: 0,
        answer: { parts: ["a person's own coin"] }
      });
    /* RED WHEN: a contract's own coin, or an empty fee, is refused as though a person's key were in it. */
    expect(
      (await sent(guarded(), holding(free, { nothingMoved: true, guaranteedOffer: aCoinSpent(1n, VAULT) }))).asked
    ).toBe(1);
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

const PAYING: Readonly<Record<string, { readonly calls: readonly Call[]; readonly beside: Beside }>> = {
  payout: {
    calls: [
      [VAULT, 'payout'],
      [ACCOUNT, 'recordPaymentFromVault']
    ],
    beside: { guaranteedOffer: aCoinSpent(3n, VAULT).merge(aCoinPaid(1n)).merge(aCoinPaid(2n, VAULT)) }
  },
  payoutUnshielded: {
    calls: [
      [VAULT, 'payoutUnshielded'],
      [ACCOUNT, 'recordPaymentFromVault']
    ],
    beside: { fallibleUnshieldedOffer: aPublicCoinToAPerson() }
  },
  batchPayout: {
    calls: [
      [VAULT, 'batchPayout'],
      [ACCOUNT, 'recordBatchFromVault']
    ],
    beside: { guaranteedOffer: aCoinSpent(1n, VAULT), fallibleOffer: aCoinSpent(1n, VAULT, 1) }
  }
};
const EVERY_CIRCUIT = [...Object.keys(ACCOUNT_CIRCUIT_TABLE), ...Object.keys(VAULT_CIRCUIT_TABLE)];

const toTheCompanysProver = async (tx: UnprovenTx): Promise<{ asked: number; answer: unknown }> =>
  sent(remoteProverOfPayments(counting, { vault: VAULT, account: ACCOUNT }), tx);
const expectRefused = async (tx: UnprovenTx, parts: readonly string[]): Promise<void> => {
  const { asked: reached, answer } = await toTheCompanysProver(tx);
  expect(refusedFor(answer)).toEqual(parts);
  expect(reached).toBe(0);
};

describe("A PROVER THE COMPANY CHOSE IS HANDED ONE PAYMENT OUT OF THE COMPANY'S VAULT AND NOTHING ELSE", () => {
  it('names as payments the three circuits that pay people, and no other', () => {
    const pays = Object.entries(VAULT_CIRCUIT_TABLE).flatMap(([circuit, row]) => (row.pays ? [circuit] : []));
    /* RED WHEN: a circuit that merges, splits, sets a secret or governs is marked as one that pays, and may leave the device. */
    expect(pays).toEqual(['batchPayout', 'payout', 'payoutUnshielded']);
    expect(pays.sort()).toEqual(Object.keys(PAYING).sort());
  });

  it.each(Object.entries(PAYING))(
    'hands it a %s with the step of the account it calls, as built',
    async (_, paying) => {
      const seen: unknown[] = [];
      const remote: ProofProvider = {
        supportedEras: ['v9'],
        proveTx: async (...given) => {
          seen.push(...given);
          return Promise.reject(new Error('not proved in this test'));
        }
      };
      const tx = holding(paying.calls, paying.beside);
      const prover = remoteProverOfPayments(remote, { vault: VAULT, account: ACCOUNT });
      await prover.proveTx(tx, { timeout: 5 }).catch(() => undefined);
      /* RED WHEN: a company that chose a prover has its payments refused, or changed on the way there. */
      expect(seen).toEqual([tx, { timeout: 5 }]);
      expect(prover.supportedEras).toEqual(['v9']);
      /* RED WHEN: a payment is refused because the wallet wrote an address in capitals. */
      const inCapitals = remoteProverOfPayments(counting, {
        vault: VAULT.toUpperCase(),
        account: ACCOUNT.toUpperCase()
      });
      expect((await sent(inCapitals, tx)).asked).toBe(1);
      /* RED WHEN: a payment is refused because the account's step was written before the vault's. */
      expect((await toTheCompanysProver(holding([...paying.calls].reverse(), paying.beside))).asked).toBe(1);
    }
  );

  it('refuses every circuit of the account and the vault called alone, at either address', async () => {
    for (const circuit of EVERY_CIRCUIT)
      for (const address of [ACCOUNT, VAULT]) {
        /* RED WHEN: any circuit leaves the device outside a payment, one that pays without its step in the account included. */
        await expectRefused(holding([[address, circuit]]), [circuit]);
      }
  });

  it.each(Object.entries(PAYING))('refuses every circuit called beside a %s, at either address', async (_, paying) => {
    for (const circuit of EVERY_CIRCUIT)
      for (const address of [ACCOUNT, VAULT]) {
        const tx = holding([...paying.calls, [address, circuit]], paying.beside);
        const { asked: reached, answer } = await toTheCompanysProver(tx);
        /* RED WHEN: an approval, a run's charge, a merge or a second payment rides out beside a payment. */
        expect([circuit, address, reached, answer instanceof SecretProvedOnlyOnTheDevice]).toEqual([
          circuit,
          address,
          0,
          true
        ]);
      }
  });

  it("refuses a payment of another vault, into another account, or with another payment's step", async () => {
    const elsewhere = 'cd'.repeat(32);
    /* RED WHEN: a payment this action did not build, from a vault it does not name, is shown to the prover. */
    await expectRefused(
      holding([
        [elsewhere, 'payout'],
        [ACCOUNT, 'recordPaymentFromVault']
      ]),
      ['payout', 'recordPaymentFromVault']
    );
    await expectRefused(
      holding([
        [VAULT, 'payout'],
        [elsewhere, 'recordPaymentFromVault']
      ]),
      ['recordPaymentFromVault']
    );
    await expectRefused(
      holding([
        [VAULT, 'payout'],
        [ACCOUNT, 'recordBatchFromVault']
      ]),
      ['recordBatchFromVault']
    );
  });

  const anUpdate = new MaintenanceUpdate(VAULT, [], 0n);
  const payout: readonly Call[] = [
    [VAULT, 'payout'],
    [ACCOUNT, 'recordPaymentFromVault']
  ];
  it.each<[string, Beside, string]>([
    ["the network fee's part", { dustRegistered: true }, "the network fee's own part"],
    ["a person's private coin", { guaranteedOffer: aPersonsCoinSpent(1n) }, "a person's own coin"],
    ["a person's private coin in the second part", { fallibleOffer: aPersonsCoinSpent(1n, 1) }, "a person's own coin"],
    ["another vault's coin", { guaranteedOffer: aCoinSpent(1n, 'cd'.repeat(32)) }, "another contract's coin"],
    [
      'a coin the vault makes and spends',
      { guaranteedOffer: aCoinMadeAndSpent(VAULT) },
      'a coin made and spent at once'
    ],
    [
      'a coin a person makes and spends',
      { guaranteedOffer: aPersonsCoinMadeAndSpent() },
      'a coin made and spent at once'
    ],
    ['a public coin', { guaranteedUnshieldedOffer: aPublicCoinSpent() }, 'a public coin of a person'],
    ['a public coin in the second part', { fallibleUnshieldedOffer: aPublicCoinSpent() }, 'a public coin of a person'],
    ['an empty second set of calls', { secondIntent: [] }, 'more than one set of calls'],
    ['a deploy', { deploy: true }, 'a deploy or an update of a contract'],
    ['an update of a contract', { update: anUpdate }, 'a deploy or an update of a contract']
  ])('refuses a payment that also holds %s', async (_, beside, part) => {
    /* RED WHEN: a part made with a person's own key, or one that is no payment, reaches the prover beside a payment. */
    await expectRefused(holding(payout, beside), [part]);
  });

  it('refuses a transaction that calls nothing', async () => {
    /* RED WHEN: a plain transfer of a person's money is taken for a payment of the company's. */
    await expectRefused(holding([], { guaranteedOffer: aCoinToAPerson() }), ['a transaction that pays nobody']);
  });
});
