/**
 * A vault's secret changed after a signer is removed, from a signer who stays: the rotation's own order run for real over a stand-in chain.
 * Each chain step is proved against the real contracts in `contracts/test/a-vaults-secret-is-replaced-by-a-signer-who-did-not-raise-it.test.ts`.
 */
import { fromHex, type Hex, toHex } from 'vaults-core/core/crypto.js';
import {
  newNonceSecret,
  openNonceSecrets,
  recordsKeypairFrom,
  startNonceSecret
} from 'vaults-core/midnight/company-nonce-secret.js';
import { sealSecretCopy, type SecretReader } from 'vaults-core/midnight/on-chain-seal.js';
import type { WireRecord } from 'vaults-core/midnight/sealed-record-wire.js';
import { MemorySealedPoolStore } from 'vaults-core/midnight/vault-pool.js';
import { type ASeat, aSeat, readerOf } from 'vaults-core/testing/a-seat-that-opens-its-own-copy.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { depositCoinOnThisDevice, VaultSecretBeingChanged } from './deposit-on-device.js';
import type * as SealingKeysHereModule from './sealing-keys-here.js';
import { secretsKeptInMemory } from './secrets-kept-in-memory.test-support.js';
import {
  builder as unansweredWorker,
  pacing,
  serviceFrom,
  startDoors,
  walletReadsTheVault
} from './vault-operation.test-support.js';
import type * as VaultSecretRunModule from './vault-secret-run.js';
import { anEmptyDirectory } from './vault-secret-run.test-support.js';
import type { VaultBuilderClient } from './vault-worker-client.js';

const chain = vi.hoisted(() => ({
  commitment: '',
  written: '',
  secret: '',
  copiesTo: [] as string[],
  removals: 0,
  stayers: [] as SecretReader[],
  approvals: 1,
  needed: 1,
  pending: null as null | { secret: string; readers: string[]; previous: string },
  waits: null as null | { state: string; why?: string },
  raised: [] as string[],
  set: 0,
  copies: 0,
  beforeARemoval: false,
  /** Whether the run is within its payment window, and whether another signer's change of this secret is open. */
  inWindow: true,
  otherOpen: false,
  /** How many times the chain was asked where a run stands. */
  asks: 0,
  unreadable: false,
  approvedHere: true,
  counts: [] as number[],
  stayersAtRaise: null as null | SecretReader[],
  admittedFirst: [] as boolean[],
  /** The account's removal count when the run that set each commitment was raised. */
  setAt: new Map<string, number>(),
  /** Who stays is read for real: the wallet's seats and the keys the account publishes, through readersNow. */
  realReaders: false
}));
/** The stand-in commitment to a secret: its own bytes turned round, never the secret itself. */
const commitmentOf = vi.hoisted(() => (secret: string) => `c${secret.split('').reverse().join('').slice(1)}`);

vi.mock('./company-key-here.js', async (orig) => ({
  ...(await orig<object>()),
  removalWaitsHere: async (_here: unknown, _seat: unknown, o: { readonly admittedFirst?: boolean }) => {
    chain.admittedFirst.push(o.admittedFirst === true);
    return chain.waits ?? { state: 'not-needed' };
  }
}));
vi.mock('./vault-read-here.js', async (orig) => ({
  ...(await orig<object>()),
  chainAtOneBlockHere: async () => ({ accountState: 'ACC' }),
  theVaultReadForItsStart: async () => ({
    view: { onChain: true, state: 'S', nonceCommitment: chain.commitment },
    refusal: null
  })
}));
vi.mock('./removals-on-the-chain.js', () => ({
  removalsOnTheChainHere: async () => chain.counts.shift() ?? chain.removals
}));
vi.mock('./vault-secret-run-record.js', async (orig) => ({
  ...(await orig<object>()),
  heldSecretsOf: async () => [],
  /*
   * As the real one does: it is asked before a secret is made, so a change this signer already has open stops it too.
   */
  noOtherRunStanding: async (_d: unknown, vault: Hex) => {
    const { AnotherSecretOpen } = await import('./vault-start-stops.js');
    if (chain.otherOpen || (chain.pending !== null && chain.inWindow && chain.approvals < chain.needed))
      throw new AnotherSecretOpen(vault, 'another run is open.');
  }
}));
const runOnChain = vi.hoisted(() => () => ({
  proposal: 'p1',
  open: true,
  inWindow: chain.inWindow,
  beforeARemoval: chain.beforeARemoval,
  approvals: chain.approvals,
  needed: chain.needed,
  approvedHere: chain.approvedHere
}));
vi.mock('./vault-start-steps.js', async (orig) => ({
  ...(await orig<object>()),
  standingNow: async (_d: unknown, _v: unknown, run?: { secret: string }) => {
    chain.asks += 1;
    if (chain.unreadable) throw new Error('the chain did not answer');
    return {
      run: run === undefined ? undefined : { commitment: commitmentOf(run.secret) },
      standing: {
        secret: {
          rootIsThisRuns: true,
          run: chain.pending !== null && chain.pending.secret === run?.secret ? runOnChain() : null
        }
      }
    };
  }
}));
const treeOf = vi.hoisted(
  () => (vault: string, secret: string, readers: readonly SecretReader[], previous: string) => ({
    vault,
    commitment: commitmentOf(secret),
    previous,
    copies: readers.map(({ seat, sealingKey }) => ({
      reader: seat,
      parts: sealSecretCopy({ vault, secret, reader: seat, sealingKey }).map((p) => toHex(p)),
      path: []
    }))
  })
);

vi.mock('./vault-secret-run.js', async (orig) => {
  const real = await orig<typeof VaultSecretRunModule>();
  return {
    ...real,
    readersNow: async (...a: Parameters<typeof real.readersNow>) =>
      chain.realReaders ? real.readersNow(...a) : chain.stayers,
    raiseASecretRunHere: async (
      doors: { secretKeptHere: { keepRun(v: string, r: unknown): Promise<void> } },
      vault: string,
      secret: string
    ) => {
      chain.raised.push(secret);
      chain.setAt.set(commitmentOf(secret), chain.removals);
      const readers = chain.stayersAtRaise ?? chain.stayers;
      chain.pending = { secret, readers: readers.map((x) => x.seat), previous: chain.commitment };
      await doors.secretKeptHere.keepRun(vault, treeOf(vault, secret, readers, chain.commitment));
      return { at: { standing: { secret: { run: runOnChain() } } }, run: { ...chain.pending }, said: null };
    },
    secretRunApprovedHere: async (_d: unknown, _v: unknown, at: unknown) => {
      chain.approvals += 1;
      chain.approvedHere = true;
      return at;
    },
    secretSetHere: async (_d: unknown, _v: unknown, at: object, run: { secret: string; readers: string[] }) => {
      chain.commitment = commitmentOf(run.secret);
      chain.secret = run.secret;
      chain.copiesTo = [...run.readers];
      chain.set += 1;
      return { ...at, run: {} };
    },
    everyCopyWritten: async () => {
      chain.written = chain.commitment;
      chain.copies += 1;
    }
  };
});

const VAULT = 'ab'.repeat(32) as Hex;
const TOKEN = 'aa'.repeat(32) as Hex;
/* Each signer's seat, whose leaf is their signer id, with the opener of its own copies their wallet holds. */
const keyOf = (n: number) => aSeat(0x40 + n);
const ADA = keyOf(1);
const BO = keyOf(2);
const CAROL = keyOf(3);
const pk = (k: ASeat) => k.seat;
const seatOf = (reader: string) => [ADA, BO, CAROL].find((k) => k.seat === reader.toLowerCase())!;

/* Each seat's sealing key as the account holds it: every signer here published theirs. */
vi.mock('./sealing-keys-here.js', async (orig) => {
  const real = await orig<typeof SealingKeysHereModule>();
  return {
    ...real,
    sealingKeysHere: async (...a: Parameters<typeof real.sealingKeysHere>) =>
      chain.realReaders ? real.sealingKeysHere(...a) : a[2].map((s) => readerOf(seatOf(s)))
  };
});

const { vaultSecretsRotatedHere } = await import('./vault-secret-rotated-here.js');
type RotationDoors = Parameters<typeof vaultSecretsRotatedHere>[0];

/** The stand-in chain's removal count before it set a secret: the count its run was raised at. */
const secretSetOf = (commitment: string) => chain.setAt.get(commitment) ?? 0;

const storesFor = () => {
  const s = new Map<WireRecord, MemorySealedPoolStore>();
  return (r: WireRecord) => s.get(r) ?? s.set(r, new MemorySealedPoolStore()).get(r)!;
};

/** Ada's device: her records, her wallet, and the chain as her worker reads it. */
const adasDevice = (records = storesFor()) => {
  const wallet = secretsKeptInMemory();
  const worker: VaultBuilderClient = {
    ...unansweredWorker([]),
    secretSetAt: async (i) => secretSetOf(i.commitment),
    secretIsTheVaults: async (i) => commitmentOf(i.secret) === chain.commitment,
    ownChainCopy: async (i) => ({
      commitment: i.of === 'commitment' ? chain.commitment : chain.written,
      parts:
        chain.written === chain.commitment && chain.copiesTo.includes(i.reader.toLowerCase())
          ? sealSecretCopy({
              vault: VAULT,
              secret: chain.secret,
              reader: i.reader,
              sealingKey: seatOf(i.reader).sealingKey
            }).map((p) => toHex(p))
          : null
    })
  };
  const doors: RotationDoors = {
    ...startDoors(),
    ...pacing,
    ...walletReadsTheVault,
    service: serviceFrom([], []),
    me: {
      signerId: ADA.seat,
      wrappingSecret: '01'.repeat(32),
      companyKey: new Uint8Array(32).fill(1),
      ownCopy: ADA.open
    },
    records,
    secretKeptHere: wallet,
    builder: worker,
    directory: anEmptyDirectory,
    leaving: async () => new Set<string>(),
    filings: async () => []
  };
  return { doors, wallet, records };
};

/** A started vault: its first secret filed for Ada, Bo and Carol and set on the chain with every copy written. */
const started = (records: ReturnType<typeof storesFor>, readers = [ADA, BO, CAROL]) => {
  const first = startNonceSecret(
    VAULT,
    readers.map((k) => readerOf(k)),
    0
  );
  void records('nonce-secret').put(VAULT, first);
  const s1 = openNonceSecrets(first, VAULT, ADA).secrets[0]!;
  Object.assign(chain, {
    commitment: commitmentOf(s1),
    written: commitmentOf(s1),
    secret: s1,
    copiesTo: readers.map(pk)
  });
  return s1;
};

const newest = async (records: ReturnType<typeof storesFor>, who: ASeat) =>
  openNonceSecrets((await records('nonce-secret').get(VAULT))!, VAULT, who);

beforeEach(() => {
  Object.assign(chain, {
    removals: 0,
    stayers: [readerOf(ADA), readerOf(BO), readerOf(CAROL)],
    approvals: 1,
    needed: 1,
    pending: null,
    waits: null,
    raised: [],
    set: 0,
    copies: 0,
    beforeARemoval: false,
    inWindow: true,
    otherOpen: false,
    asks: 0,
    unreadable: false,
    approvedHere: true,
    counts: [],
    stayersAtRaise: null,
    setAt: new Map(),
    admittedFirst: [],
    realReaders: false
  });
});

describe("a vault's secret, changed after a signer is removed", () => {
  it('AT A BAR OF ONE, ONE PRESS LEAVES THE VAULT ON A NEW SECRET CAROL CANNOT OPEN, AND A SECOND PRESS DOES NOTHING NEW', async () => {
    const { doors, records, wallet } = adasDevice();
    const s1 = started(records);
    Object.assign(chain, { removals: 1, stayers: [readerOf(ADA), readerOf(BO)] });
    const [out] = await vaultSecretsRotatedHere(doors, [VAULT], 'raise', { leaf: 'cc'.repeat(32) });
    expect(out!.state, `RED WHEN: the rotation stops short (${JSON.stringify(out)})`).toBe('rotated');
    expect(out!.did, 'RED WHEN: the secret is filed before the chain holds it, or a step is skipped').toEqual([
      'new secret set',
      'new secret filed'
    ]);
    expect(chain.copiesTo, "RED WHEN: the new secret's copies are sealed to the signer who left").toEqual([
      pk(ADA),
      pk(BO)
    ]);
    expect(chain.written, 'RED WHEN: the copies are left for later, so the vault stays paused').toBe(chain.commitment);
    const a = await newest(records, ADA);
    expect(
      a.secrets,
      'RED WHEN: the record loses the secret earlier deposits were made under, or files one the chain does not hold'
    ).toEqual([s1, chain.secret]);
    expect(a.removals, 'RED WHEN: the record is not good for the removal the new secret was made after').toBe(1);
    await expect(newest(records, CAROL), 'RED WHEN: the signer who left can open the new secret').rejects.toThrow(
      /no copy is sealed/
    );
    expect(wallet.kept.size, 'RED WHEN: the kept secret stays in the wallet after it is filed').toBe(0);
    const again = await vaultSecretsRotatedHere(doors, [VAULT], 'raise');
    expect(again[0]!.state, 'RED WHEN: a second press raises or files again').toBe('not-owed');
    expect(
      chain.admittedFirst,
      "RED WHEN: a vault's change does not wait for a seat admitted that has filed no entry, while no key change is owed"
    ).toEqual([true, true]);
    expect([chain.raised.length, chain.set, (await records('nonce-secret').versions(VAULT)).length]).toEqual([1, 1, 2]);
  });

  it('A DEPOSIT IS REFUSED AFTER THE REMOVAL AND MADE UNDER THE NEW SECRET AFTER THE ROTATION', async () => {
    const { doors, records } = adasDevice();
    started(records);
    Object.assign(chain, { removals: 1, stayers: [readerOf(ADA), readerOf(BO)] });
    const w = recordsKeypairFrom(new Uint8Array(32).fill(1));
    const me = {
      signerId: ADA.seat,
      wrappingSecret: w.secret,
      companyKey: new Uint8Array(32).fill(1),
      ownCopy: ADA.open
    };
    const signers = async () => [{ id: ADA.seat, wrappingPublicKey: w.publicKey }];
    const deposit = () =>
      depositCoinOnThisDevice({
        vault: VAULT,
        me,
        signers,
        records,
        chain: {
          coin: { nonce: 'ee'.repeat(32) as Hex, token: TOKEN, value: 5n },
          sender: 1n,
          secretMadeAt: secretSetOf(chain.commitment),
          removals: chain.removals
        }
      });
    await expect(
      deposit(),
      'RED WHEN: a deposit is made under a secret the signer who left can open'
    ).rejects.toBeInstanceOf(VaultSecretBeingChanged);
    await vaultSecretsRotatedHere(doors, [VAULT], 'raise');
    const made = await deposit().catch((e: Error) => e);
    expect(
      made instanceof Error ? made.message : made.secretMadeAt,
      'RED WHEN: no deposit can be made once the new secret is set under the count the removal made'
    ).toBe(1);
  });

  it('AT A BAR OF TWO, THE PRESS RAISES AND WAITS; THE KEPT SECRET CARRIES EVERY EARLIER ONE; THE UPKEEP NEVER RAISES OR APPROVES, AND CARRIES ONCE APPROVED', async () => {
    const { doors, records, wallet } = adasDevice();
    const s1 = started(records);
    Object.assign(chain, { removals: 1, stayers: [readerOf(ADA), readerOf(BO)], needed: 2 });
    const [first] = await vaultSecretsRotatedHere(doors, [VAULT], 'raise');
    expect(first, 'RED WHEN: a run short of its approvals is set').toMatchObject({
      state: 'awaiting-approvals',
      approvals: 1,
      needed: 2
    });
    Object.assign(chain, { approvals: 1, needed: 3 });
    const kept = openNonceSecrets([...wallet.kept.values()][0]!, VAULT, ADA);
    expect(kept.secrets.slice(0, 1), "RED WHEN: the wallet's record of the new secret drops an earlier secret").toEqual(
      [s1]
    );
    expect(kept.secrets[1], 'RED WHEN: the kept record is not of the secret raised').toBe(chain.raised[0]);
    await vaultSecretsRotatedHere(doors, [VAULT], 'raise');
    expect(
      chain.raised,
      'RED WHEN: a press after the first, every reader of the run still staying, raises a different secret'
    ).toEqual([chain.raised[0], chain.raised[0]]);
    const before = chain.approvals;
    const finish = await vaultSecretsRotatedHere(doors, [VAULT], 'finish');
    expect([finish[0]!.state, chain.raised.length, chain.approvals], 'RED WHEN: the upkeep raises or approves').toEqual(
      ['awaiting-approvals', 2, before]
    );
    chain.approvals = 3;
    const done = await vaultSecretsRotatedHere(doors, [VAULT], 'finish');
    expect(done[0]!.did, 'RED WHEN: the upkeep does not carry a run this wallet made once it is approved').toEqual([
      'new secret set',
      'new secret filed'
    ]);
    expect((await newest(records, BO)).secrets).toEqual([s1, chain.raised[0]]);
  });

  it('A SIGNER OFF THE LIST OF READERS OWES NOTHING UNTIL THE CHAIN COUNTS A REMOVAL; THEN A RECORD THEY CAN OPEN OWES A NEW SECRET, WHATEVER ITS COUNT SAYS', async () => {
    const { doors, records } = adasDevice();
    started(records);
    chain.stayers = [readerOf(ADA), readerOf(BO)];
    const [before] = await vaultSecretsRotatedHere(doors, [VAULT], 'raise');
    expect(
      [before!.state, chain.raised.length],
      'RED WHEN: a new secret is raised with no removal on the chain since the secret was set'
    ).toEqual(['not-owed', 0]);
    chain.removals = 1;
    const [out] = await vaultSecretsRotatedHere(doors, [VAULT], 'raise');
    expect(
      [out!.state, chain.raised.length],
      'RED WHEN: a secret a signer off the list of readers can open is kept'
    ).toEqual(['rotated', 1]);
    await expect(newest(records, CAROL)).rejects.toThrow(/no copy is sealed/);
  });

  it('WITH NOTHING KEPT TO CARRY, THE UPKEEP SAYS A NEW SECRET IS OWED AND RAISES NOTHING', async () => {
    const { doors, records } = adasDevice();
    started(records);
    Object.assign(chain, { removals: 1, stayers: [readerOf(ADA), readerOf(BO)] });
    const [out] = await vaultSecretsRotatedHere(doors, [VAULT], 'finish');
    expect(out, 'RED WHEN: the upkeep raises a run, or says nothing is owed').toMatchObject({ state: 'owed' });
    expect(chain.raised).toEqual([]);
  });

  it("COPIES OF A SET SECRET ARE WRITTEN FROM THE WALLET'S KEPT TREE WHEN EVERY READER STAYS; A READER WHO LEFT MAKES A NEW RUN OWED", async () => {
    const { doors, records, wallet } = adasDevice();
    started(records);
    const s2 = newNonceSecret();
    const tree = treeOf(VAULT, s2, [readerOf(ADA), readerOf(BO), readerOf(CAROL)], chain.commitment);
    await wallet.keepRun(VAULT, tree);
    Object.assign(chain, { commitment: commitmentOf(s2), secret: s2, copiesTo: [pk(ADA), pk(BO), pk(CAROL)] });
    const [stays] = await vaultSecretsRotatedHere(doors, [VAULT], 'finish');
    expect(stays!.did, 'RED WHEN: copies are written only from the record the service serves').toEqual([
      'copies written',
      'new secret filed'
    ]);
    chain.written = '';
    Object.assign(chain, { removals: 1, stayers: [readerOf(ADA), readerOf(BO)], copies: 0 });
    const [left] = await vaultSecretsRotatedHere(doors, [VAULT], 'finish');
    expect(
      [left!.state, chain.copies],
      'RED WHEN: copies a signer who left can open are written after the removal'
    ).toEqual(['owed', 0]);
  });

  it('A REMOVAL OF A SIGNER WHO NEVER READ THE VAULT STILL OWES A NEW SECRET; A RECORD BEHIND A COUNT THE SECRET WAS SET AFTER IS A RE-FILE CARRYING IT', async () => {
    const { doors, records, wallet } = adasDevice();
    const s1 = started(records, [ADA, BO]);
    await wallet.keepRun(VAULT, treeOf(VAULT, s1, [readerOf(ADA), readerOf(BO)], '0'.repeat(64)));
    Object.assign(chain, { removals: 1, stayers: [readerOf(ADA), readerOf(BO)] });
    const [removed] = await vaultSecretsRotatedHere(doors, [VAULT], 'finish');
    expect(
      [removed!.state, (await newest(records, ADA)).removals],
      "RED WHEN: a secret set before a removal is kept on a record's word of who holds it"
    ).toEqual(['owed', 0]);
    const later = adasDevice();
    chain.setAt.set(commitmentOf(started(later.records, [ADA, BO])), 1);
    const [out] = await vaultSecretsRotatedHere(later.doors, [VAULT], 'finish');
    expect(
      out!.did,
      'RED WHEN: the count is never carried, so deposits stay refused, or a new secret is raised for it'
    ).toEqual(['filed again for the removals counted']);
    expect([(await newest(later.records, ADA)).removals, chain.raised.length]).toEqual([1, 0]);
  });

  it("WAITS FOR THE COMPANY'S KEY TO CHANGE FIRST, AND MAKES NOTHING ON THE SEAT THAT IS LEAVING", async () => {
    const { doors, records } = adasDevice();
    started(records);
    Object.assign(chain, { removals: 1, stayers: [readerOf(ADA), readerOf(BO)], waits: { state: 'ready' } });
    const [out] = await vaultSecretsRotatedHere(doors, [VAULT], 'raise');
    expect(
      out,
      "RED WHEN: a new secret is made while the company's key the leaver holds is still the one sealing"
    ).toMatchObject({ state: 'waits' });
    chain.waits = { state: 'not-this-seat', why: 'this seat is the one leaving' };
    expect(
      (await vaultSecretsRotatedHere(doors, [VAULT], 'raise'))[0],
      "RED WHEN: the leaver's own wallet makes a secret"
    ).toMatchObject({ state: 'not-this-seat' });
    expect(chain.raised).toEqual([]);
  });

  it('A SECRET RAISED IN A RUN SEALED TO A SIGNER WHO IS THEN REMOVED IS NEVER RAISED AGAIN: A FRESH ONE IS MADE, AND NO RECORD CARRIES THE COUNT WHILE A READER HAS LEFT', async () => {
    const { doors, records } = adasDevice();
    started(records);
    Object.assign(chain, { removals: 1, stayers: [readerOf(ADA), readerOf(BO)], needed: 2 });
    expect((await vaultSecretsRotatedHere(doors, [VAULT], 'raise'))[0]!.state).toBe('awaiting-approvals');
    const s2 = chain.raised[0]!;
    /* Bo is removed before the run is carried; it closes. */
    Object.assign(chain, { removals: 2, stayers: [readerOf(ADA)], needed: 1, approvals: 1, pending: null });
    const [second] = await vaultSecretsRotatedHere(doors, [VAULT], 'raise');
    expect(second!.state, JSON.stringify(second)).toBe('rotated');
    expect(
      chain.raised[1],
      'RED WHEN: the secret Bo was given in the first run is raised again after his removal'
    ).not.toBe(s2);
    const filed = await newest(records, ADA);
    expect(filed.secrets.at(-1), 'RED WHEN: the vault ends on a secret Bo was given').toBe(chain.raised[1]);
    await expect(newest(records, BO), 'RED WHEN: Bo can open the record filed after his removal').rejects.toThrow(
      /no copy is sealed/
    );
    expect(filed.removals, 'RED WHEN: the count is carried for a secret a signer who left opens').toBe(2);
  });

  it('A SECRET WHOSE RUN CANNOT BE READ HERE IS NEVER USED AGAIN, AND DOES NOT STOP THE CHANGE: A FRESH ONE IS MADE', async () => {
    const { doors, records } = adasDevice();
    started(records);
    Object.assign(chain, { removals: 1, stayers: [readerOf(ADA), readerOf(BO)], needed: 2 });
    expect((await vaultSecretsRotatedHere(doors, [VAULT], 'raise'))[0]!.state).toBe('awaiting-approvals');
    Object.assign(chain, { needed: 1, approvals: 1, pending: null });
    const unread = { ...doors, secretKeptHere: { ...doors.secretKeptHere!, runsHeld: async () => null } };
    const [out] = await vaultSecretsRotatedHere(unread, [VAULT], 'raise');
    expect(out!.state, 'RED WHEN: one unreadable run stops the change of the secret on this device for good').toBe(
      'rotated'
    );
    expect(chain.raised[1], 'RED WHEN: a secret is raised again though who holds it is not known').not.toBe(
      chain.raised[0]
    );
    expect((await newest(records, ADA)).secrets.at(-1)).toBe(chain.raised[1]);
  });

  it('WHERE THE CHAIN ALREADY HOLDS THE SECRET OF A RUN THAT CANNOT BE READ, THE PERSON IS TOLD A NEW ONE IS OWED AND WHY', async () => {
    const { doors, records, wallet } = adasDevice();
    started(records);
    const s2 = newNonceSecret();
    await wallet.keepRun(VAULT, treeOf(VAULT, s2, [readerOf(ADA), readerOf(BO), readerOf(CAROL)], chain.commitment));
    Object.assign(chain, { commitment: commitmentOf(s2), secret: s2, copiesTo: [pk(ADA), pk(BO), pk(CAROL)] });
    const unread = { ...doors, secretKeptHere: { ...wallet, runsHeld: async () => null } };
    const [out] = await vaultSecretsRotatedHere(unread, [VAULT], 'finish');
    expect(out, 'RED WHEN: copies are written from a run that was not read, or nothing is said').toMatchObject({
      state: 'owed',
      why: expect.stringMatching(
        /sealed copies are not all written, and a signer who left may open them; a signer who stays/
      )
    });
    expect(chain.copies).toBe(0);
  });

  it('A COUNT RE-FILE IS REFUSED WHEN A KEPT RUN OF THE SECRET NAMES A SIGNER WHO LEFT, THOUGH THE RECORD DOES NOT', async () => {
    const { doors, records, wallet } = adasDevice();
    const s1 = started(records, [ADA, BO]);
    await wallet.keepRun(VAULT, treeOf(VAULT, s1, [readerOf(ADA), readerOf(BO), readerOf(CAROL)], '0'.repeat(64)));
    Object.assign(chain, { removals: 1, stayers: [readerOf(ADA), readerOf(BO)] });
    const [out] = await vaultSecretsRotatedHere(doors, [VAULT], 'finish');
    expect(
      [out!.state, (await newest(records, ADA)).removals],
      'RED WHEN: the count is carried for a secret Carol was sealed'
    ).toEqual(['owed', 0]);
  });

  it('A SECRET FILED FROM A RUN NAMING A SIGNER REMOVED AFTER THE CARRY KEEPS THE OLD COUNT, AND A NEW SECRET IS OWED', async () => {
    const { doors, records, wallet } = adasDevice();
    const s1 = started(records);
    const s2 = newNonceSecret();
    await wallet.keepRun(VAULT, treeOf(VAULT, s2, [readerOf(ADA), readerOf(BO), readerOf(CAROL)], chain.commitment));
    Object.assign(chain, {
      commitment: commitmentOf(s2),
      written: commitmentOf(s2),
      secret: s2,
      copiesTo: [pk(ADA), pk(BO), pk(CAROL)]
    });
    Object.assign(chain, { removals: 1, stayers: [readerOf(ADA), readerOf(BO)] });
    const [out] = await vaultSecretsRotatedHere(doors, [VAULT], 'finish');
    const filed = await newest(records, ADA);
    expect(filed.secrets, 'RED WHEN: the secret the chain holds is not filed').toEqual([s1, s2]);
    expect(filed.removals, 'RED WHEN: a record Carol opens is filed good for her removal').toBe(0);
    expect(out!.state, 'RED WHEN: no new secret is owed for a secret Carol holds').toBe('owed');
  });

  it("WHO CAN OPEN A SECRET IS EVERY READER OF EVERY RUN OF IT THIS WALLET KEPT, NOT ONLY THE NEWEST RUN'S", async () => {
    const { doors, records, wallet } = adasDevice();
    started(records);
    const s2 = newNonceSecret();
    await wallet.keepRun(VAULT, treeOf(VAULT, s2, [readerOf(ADA), readerOf(BO), readerOf(CAROL)], chain.commitment));
    await wallet.keepRun(VAULT, treeOf(VAULT, s2, [readerOf(ADA), readerOf(BO)], chain.commitment));
    Object.assign(chain, {
      commitment: commitmentOf(s2),
      written: commitmentOf(s2),
      secret: s2,
      copiesTo: [pk(ADA), pk(BO)]
    });
    Object.assign(chain, { removals: 1, stayers: [readerOf(ADA), readerOf(BO)] });
    const [out] = await vaultSecretsRotatedHere(doors, [VAULT], 'finish');
    expect(
      [out!.state, (await newest(records, ADA)).removals],
      'RED WHEN: an earlier run that sealed the secret to Carol is forgotten'
    ).toEqual(['owed', 0]);
  });

  it('A RUN RAISED BEFORE A REMOVAL IS NEVER CARRIED FROM HERE', async () => {
    const { doors, records } = adasDevice();
    started(records);
    Object.assign(chain, { removals: 1, stayers: [readerOf(ADA), readerOf(BO)], beforeARemoval: true });
    const [out] = await vaultSecretsRotatedHere(doors, [VAULT], 'raise');
    expect([out!.state, chain.set], "RED WHEN: a run raised at a count below the chain's is carried").toEqual([
      'owed',
      0
    ]);
  });

  it('THE UPKEEP NEVER APPROVES A RUN THIS SEAT HAS NOT APPROVED; A PRESS DOES', async () => {
    const { doors, records } = adasDevice();
    started(records);
    Object.assign(chain, { removals: 1, stayers: [readerOf(ADA), readerOf(BO)], needed: 2, approvedHere: false });
    await vaultSecretsRotatedHere(doors, [VAULT], 'raise');
    expect(chain.approvals, 'RED WHEN: a press does not approve a run this seat has not approved').toBe(2);
    Object.assign(chain, { approvals: 1, approvedHere: false });
    const [out] = await vaultSecretsRotatedHere(doors, [VAULT], 'finish');
    expect([out!.state, chain.approvals], 'RED WHEN: the upkeep approves').toEqual(['awaiting-approvals', 1]);
  });

  it("THE WALLET'S NEXT RECORD IS WRAPPED TO THE READERS THE RUN WAS RAISED WITH", async () => {
    const { doors, records, wallet } = adasDevice();
    started(records);
    Object.assign(chain, {
      removals: 1,
      stayers: [readerOf(ADA), readerOf(BO)],
      needed: 2,
      stayersAtRaise: [readerOf(ADA)]
    });
    await vaultSecretsRotatedHere(doors, [VAULT], 'raise');
    expect(
      () => openNonceSecrets([...wallet.kept.values()][0]!, VAULT, BO),
      'RED WHEN: the kept record is wrapped to a signer the run left out'
    ).toThrow(/no copy is sealed/);
  });

  it('STOPS WHEN THE COUNT MOVES WHILE WHO STAYS IS READ', async () => {
    const { doors, records } = adasDevice();
    started(records);
    Object.assign(chain, { removals: 1, stayers: [readerOf(ADA), readerOf(BO)], counts: [1, 2] });
    const [out] = await vaultSecretsRotatedHere(doors, [VAULT], 'raise');
    expect(
      [out!.state, chain.raised.length],
      'RED WHEN: a removal between the count and the readers is missed'
    ).toEqual(['not-rotated', 0]);
  });
});

describe("a vault's secret, changed after a signer is seated", () => {
  it('A SEAT WITH A SEALING KEY AND NO COPY OF THE SECRET ON THE CHAIN OWES A NEW RUN, AFTER WHICH IT OPENS ITS OWN COPY FROM THE CHAIN', async () => {
    const { doors, records } = adasDevice();
    /* Carol was seated, and published her sealing key, after the secret was set for Ada and Bo. */
    const s1 = started(records, [ADA, BO]);
    const [out] = await vaultSecretsRotatedHere(doors, [VAULT], 'raise');
    // RED WHEN: a seat the run holds no copy for owes no new run, so its only copy is the company's records
    expect(out!.state).toBe('rotated');
    expect(chain.copiesTo).toEqual([pk(ADA), pk(BO), pk(CAROL)]);
    expect(chain.secret).not.toBe(s1);
    const copy = await doors.builder.ownChainCopy!({
      vault: VAULT,
      state: 'S',
      reader: CAROL.seat,
      of: 'copies-written'
    });
    // RED WHEN: Carol's copy on the chain does not open with her own seat's key alone
    expect(
      CAROL.open(
        VAULT,
        (copy.parts ?? []).map((p) => fromHex(p as Hex))
      )
    ).toBe(chain.secret);
    const again = await vaultSecretsRotatedHere(doors, [VAULT], 'raise');
    // RED WHEN: a run that reached every seat with a key is owed again
    expect(again[0]!.state).toBe('not-owed');
    expect([chain.raised.length, chain.set]).toEqual([1, 1]);
  });

  it('A SEAT WHOSE PUBLISHED KEY THE SEAL CANNOT USE IS PASSED OVER: NO NEW RUN IS OWED FOR IT', async () => {
    const { doors: ada, records } = adasDevice();
    const seats = [ADA, BO, CAROL].map(pk);
    const doors: RotationDoors = {
      ...ada,
      secretReaders: { ...ada.secretReaders, read: async () => ({ seats }) },
      builder: {
        ...ada.builder,
        sealingKeys: async (_state, asked) =>
          asked.map((s) =>
            s === CAROL.seat
              ? toHex(new Uint8Array(seatOf(s).sealingKey.length).fill(0x5e))
              : toHex(seatOf(s).sealingKey)
          )
      }
    };
    chain.realReaders = true;
    /* Carol was seated after the secret was set for Ada and Bo, and published a key the hybrid seal refuses. */
    started(records, [ADA, BO]);
    const [out] = await vaultSecretsRotatedHere(doors, [VAULT], 'raise');
    // RED WHEN: a seat whose published key no seal can use is counted a reader, so a run is owed that can never reach it
    expect(out!.state).toBe('not-owed');
    expect(chain.raised).toEqual([]);
  });
});

describe("a vault's secret, changed because a signer asks", () => {
  const press = (doors: RotationDoors) => vaultSecretsRotatedHere(doors, [VAULT], 'raise', { asked: true });
  const later = (doors: RotationDoors, timeFor?: (readers: number) => boolean) =>
    vaultSecretsRotatedHere(doors, [VAULT], 'finish', timeFor === undefined ? {} : { timeFor });

  it('A VAULT THAT OWES NOTHING GETS ONE NEW SECRET A PRESS, AND A PRESS THAT DID NOT ASK MAKES NONE', async () => {
    const { doors, records, wallet } = adasDevice();
    const s1 = started(records);
    const [plain] = await vaultSecretsRotatedHere(doors, [VAULT], 'raise');
    expect([plain!.state, chain.raised.length], 'RED WHEN: a press nobody asked a secret of makes one').toEqual([
      'not-owed',
      0
    ]);
    const [out] = await press(doors);
    expect([out!.state, out!.did], 'RED WHEN: asked, the press does nothing or makes a second secret').toEqual([
      'rotated',
      ['new secret set', 'new secret filed']
    ]);
    expect([chain.raised.length, chain.set, chain.written === chain.commitment]).toEqual([1, 1, true]);
    expect((await newest(records, BO)).secrets, 'RED WHEN: the secret before it is lost').toEqual([s1, chain.secret]);
    expect(wallet.kept.size).toBe(0);
    await press(doors);
    expect(chain.raised.length, 'RED WHEN: the signers cannot ask again').toBe(2);
  });

  it('A PRESS THAT FINDS THE COPIES OR THE FILING LEFT FINISHES THEM AND MAKES NO OTHER SECRET', async () => {
    for (const written of [false, true]) {
      const { doors, records, wallet } = adasDevice();
      const s1 = started(records);
      const s2 = newNonceSecret();
      await wallet.keepRun(VAULT, treeOf(VAULT, s2, [readerOf(ADA), readerOf(BO), readerOf(CAROL)], chain.commitment));
      Object.assign(chain, {
        commitment: commitmentOf(s2),
        secret: s2,
        copiesTo: [pk(ADA), pk(BO), pk(CAROL)],
        pending: { secret: s2, readers: [], previous: chain.commitment },
        raised: [],
        ...(written ? { written: commitmentOf(s2) } : {})
      });
      const [out] = await press(doors);
      expect(
        [out!.state, chain.raised.length],
        `RED WHEN: a half-done change starts another, or is told as the new secret asked for (${written})`
      ).toEqual(['not-rotated', 0]);
      expect((await newest(records, ADA)).secrets).toEqual([s1, s2]);
    }
  });

  it('A CHANGE THAT WAITS IS GONE ON WITH, NEVER RAISED TWICE, AND FINISHED BY A LATER ACTION ONCE APPROVED', async () => {
    const { doors, records } = adasDevice();
    started(records);
    Object.assign(chain, { needed: 2 });
    expect((await press(doors))[0]).toMatchObject({ state: 'awaiting-approvals', approvals: 1, needed: 2 });
    expect((await press(doors))[0]!.state).toBe('awaiting-approvals');
    expect(new Set(chain.raised).size, 'RED WHEN: a second press makes a second secret').toBe(1);
    expect((await later(doors))[0]!.state, 'RED WHEN: a change nothing requires leaves other actions unfinished').toBe(
      'not-owed'
    );
    expect(chain.set).toBe(0);
    chain.approvals = 2;
    expect((await later(doors, () => false))[0]!.state, 'RED WHEN: it is set with no time left for its copies').toBe(
      'not-owed'
    );
    expect(chain.set).toBe(0);
    let asked = 0;
    const [out] = await later(doors, (readers) => (asked = readers) > 0);
    expect([out!.state, chain.set, asked], 'RED WHEN: an approved change waits for another press').toEqual([
      'rotated',
      1,
      3
    ]);
  });

  it('ONE THAT CLOSED, OR CANNOT BE READ, OWES NOTHING; ITS SECRET STAYS IN THE WALLET AND THE NEXT PRESS RAISES IT AGAIN', async () => {
    const { doors, records, wallet } = adasDevice();
    started(records);
    Object.assign(chain, { needed: 2 });
    await press(doors);
    Object.assign(chain, { approvals: 2, inWindow: false });
    expect((await later(doors))[0]!.state, 'RED WHEN: a closed change nags at every action').toBe('not-owed');
    Object.assign(chain, { unreadable: true });
    expect((await later(doors))[0]!.state).toBe('not-owed');
    expect([chain.set, wallet.kept.size]).toEqual([0, 1]);
    Object.assign(chain, { unreadable: false, inWindow: true, approvals: 1, needed: 1, pending: null });
    expect((await press(doors))[0]!.state).toBe('rotated');
    expect(new Set(chain.raised).size, 'RED WHEN: a second secret is made while one is kept').toBe(1);
  });

  it('AN APPROVED CHANGE IS NOT SET BY A PRESS WITH TOO LITTLE TIME LEFT FOR ITS COPIES', async () => {
    const { doors, records } = adasDevice();
    started(records);
    const short = await vaultSecretsRotatedHere(doors, [VAULT], 'raise', { asked: true, timeFor: () => false });
    expect([short[0]!.state, chain.set], 'RED WHEN: a press leaves the vault unable to pay').toEqual(['owed', 0]);
    expect((await press(doors))[0]!.state).toBe('rotated');
    expect(new Set(chain.raised).size).toBe(1);
  });

  it("BESIDE ANOTHER SIGNER'S OPEN CHANGE NO SECRET IS MADE, AND THE PERSON IS TOLD ONE IS OPEN", async () => {
    const { doors, records, wallet } = adasDevice();
    started(records);
    chain.otherOpen = true;
    expect((await press(doors))[0]!.state).toBe('already-open');
    expect([wallet.kept.size, chain.raised.length], 'RED WHEN: a secret is made before the look').toEqual([0, 0]);
  });

  it('AFTER A REMOVAL, A PRESS THAT ASKS MAKES THE ONE SECRET THAT IS OWED; A VAULT WITH NONE YET IS LEFT', async () => {
    const { doors, records } = adasDevice();
    started(records);
    Object.assign(chain, { removals: 1, stayers: [readerOf(ADA), readerOf(BO)] });
    expect((await press(doors))[0]!.state).toBe('rotated');
    expect(chain.raised.length, 'RED WHEN: one press sets two secrets').toBe(1);
    Object.assign(chain, { commitment: '0'.repeat(64) });
    expect((await press(doors))[0]!.state).toBe('not-owed');
  });

  it('A COMPANY THAT KEEPS NO CHANGE ASKS THE CHAIN NOTHING MORE AT EACH ACTION', async () => {
    const { doors, records } = adasDevice();
    started(records);
    await later(doors);
    expect(chain.asks, 'RED WHEN: every action reads the chain once more for a change nobody asked for').toBe(0);
  });
});
