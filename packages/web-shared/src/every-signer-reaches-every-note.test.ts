/* Two signers' devices over one company's records each reach every note the vault holds, through the worker's own
 * handler over this build's compiled vault; the chain is a stand-in read as the wallet's indexer would give it. */
import {
  type AlignedValue,
  type CompactType,
  CompactTypeBytes,
  CompactTypeUnsignedInteger,
  CompactTypeVector,
  createConstructorContext,
  StateMap,
  StateValue
} from '@midnight-ntwrk/compact-runtime';
import { testBrowser } from 'midnight-identity/store/browser-store.test-support';
import { Contract, pureCircuits } from 'vaults-contracts/vault';
import { sealedShape } from 'vaults-core/core/company-records-served.js';
import { type Hex, newWrappingKeypair, toHex, unseal } from 'vaults-core/core/crypto.js';
import { purposeKey } from 'vaults-core/core/sealed-records.js';
import { openNonceSecrets, refileNonceSecret, startNonceSecret } from 'vaults-core/midnight/company-nonce-secret.js';
import { sealSecretCopy } from 'vaults-core/midnight/on-chain-seal.js';
import { compiledOutputCommitment } from 'vaults-core/midnight/rebuild-from-records.js';
import type { WireRecord } from 'vaults-core/midnight/sealed-record-wire.js';
import { nonceCircuitsFrom } from 'vaults-core/midnight/vault-coin-nonces.js';
import { changeAfterSpending } from 'vaults-core/midnight/vault-made-coins.js';
import {
  MemorySealedPoolStore,
  openPool,
  type PoolSigner,
  SealedNotePool,
  type SealedPoolStore,
  sealPool
} from 'vaults-core/midnight/vault-pool.js';
import { commitmentForNote } from 'vaults-core/midnight/vault-recovery.js';
import { aSeat, readerOf } from 'vaults-core/testing/a-seat-that-opens-its-own-copy.js';
import { aVaultStateWith } from 'vaults-core/testing/a-vault-started-here.js';
import { aDepositRecordedUnder, depositRecordValue } from 'vaults-core/testing/a-vault-that-takes-a-deposit.js';
import { holdersAdopting } from 'vaults-core/testing/account-holders-adopting.js';
import { accountAddressFrom } from 'vaults-core/testing/branded-ids.js';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { workerDepsWith } from './testing/a-worker-built-with-only-what-a-test-hands-it.js';
import { recordsHere } from './testing/records-here.js';
import { treeKeptInMemory } from './tree-kept-here.js';
import { coinsHandedOverHere, coinsToHandOverHere } from './vault-coins-handed-over-here.js';
import { coinsFileRead, coinsFileText, coinsKeptOnThisDevice } from './vault-coins-kept-here.js';
import { type NotesHere, type RebuildDoors, unnamedKeptIn, vaultNotesHere } from './vault-notes-here.js';
import { NOT_SEALED, type NotSealed } from './vault-records-filed-again-here.js';
import { type VaultBuilderClient, vaultBuilderOver, type VaultOnChainOnTheWire } from './vault-worker-client.js';
import { startVaultWorker } from './vault-worker-entry.js';

const VAULT = 'ab'.repeat(32) as Hex;
const ACCOUNT = 'c0'.repeat(32);
const TOKEN = '9b'.repeat(32) as Hex;
const TX = 'd7'.repeat(32);
const COMPANY_KEY = new Uint8Array(32).fill(3);
const INDEXER = {
  indexerUri: 'https://indexer.example/api/v3/graphql',
  indexerWsUri: 'wss://indexer.example/api/v3/graphql/ws'
};
const bytes = (h: string) => Uint8Array.from(h.match(/../gu)!, (x) => Number.parseInt(x, 16));

/* Ada's and Bo's seats: each leaf is the signer's id, and each device holds the opener of its seat's own copies. */
const ADA_SEAT = aSeat(1);
const BO_SEAT = aSeat(2);
const ada = newWrappingKeypair();
const bo = newWrappingKeypair();
const ADA = { signerId: ADA_SEAT.seat, wrappingSecret: ada.secret, companyKey: COMPANY_KEY, ownCopy: ADA_SEAT.open };
const BO = { signerId: BO_SEAT.seat, wrappingSecret: bo.secret, companyKey: COMPANY_KEY, ownCopy: BO_SEAT.open };
const BOTH: PoolSigner[] = [
  { id: ADA_SEAT.seat, wrappingPublicKey: ada.publicKey },
  { id: BO_SEAT.seat, wrappingPublicKey: bo.publicKey }
];

/** The page's own client and the worker's own handler, over this build's compiled vault, at the two ends of a channel. */
const { port1: page, port2: thread } = new MessageChannel();
startVaultWorker(thread, async () => workerDepsWith({}));
thread.start();
page.start();
const worker = vaultBuilderOver(page, 'undeployed');
afterAll(() => {
  page.close();
});

const heldOf = (c: { nonce: string; token: string; value: bigint }) =>
  commitmentForNote(pureCircuits, VAULT, c).toLowerCase();
let outputOf: (c: { nonce: string; token: string; value: bigint }) => string;

const BYTES32 = new CompactTypeBytes(32);
const UINT64 = new CompactTypeUnsignedInteger(2n ** 64n - 1n, 8);
const aligned = <T>(type: CompactType<T>, value: T): AlignedValue => ({
  value: type.toValue(value),
  alignment: type.alignment()
});
/** One entry of one of the vault's maps: the field, its key, and the value held under it. */
type Held = readonly [
  field: 'copies' | 'copiesCount' | 'earlierSecrets' | 'deposits',
  key: Uint8Array,
  value: AlignedValue
];

/** The vault's state, as the chain would hand it over, with each entry put in its map where this build's vault keeps it. */
const vaultStateWith = async (entries: readonly Held[]): Promise<string> => {
  const noWitness = (): never => {
    throw new Error('no circuit runs here');
  };
  const made = await new Contract({ noteToSpend: noWitness, nonceSecret: noWitness }).initialState(
    createConstructorContext({}, '0'.repeat(64)),
    { bytes: bytes(ACCOUNT) }
  );
  const maps = new Map<string, StateMap>();
  for (const [field, key, value] of entries)
    maps.set(field, (maps.get(field) ?? new StateMap()).insert(aligned(BYTES32, key), StateValue.newCell(value)));
  const fields = Object.fromEntries([...maps].map(([field, map]) => [field, StateValue.newMap(map)]));
  return Buffer.from(await aVaultStateWith(made.currentContractState.serialize(), fields)).toString('base64');
};

/** One company: the service's records, the chain as the wallet's indexer would read it, and each signer's doors. */
const aCompany = async (o: { signers?: PoolSigner[]; secretFiled?: boolean } = {}) => {
  if (outputOf === undefined) {
    const output = await compiledOutputCommitment();
    outputOf = (coin) => output(coin, VAULT).toLowerCase();
  }
  const service = new Map<WireRecord, MemorySealedPoolStore>();
  const stores = (r: WireRecord) => service.get(r) ?? service.set(r, new MemorySealedPoolStore()).get(r)!;
  const filed = startNonceSecret(VAULT, [readerOf(ADA_SEAT), readerOf(BO_SEAT)]);
  if (o.secretFiled !== false) await stores('nonce-secret').put(VAULT, filed);
  const secret = openNonceSecrets(filed, VAULT, ADA_SEAT).secrets[0]! as Hex;
  const chain = {
    notes: [] as string[],
    everCreated: [] as string[],
    state: undefined as string | undefined,
    reads: 0,
    nextRead: null as string[] | null | 'throws',
    splitJournal: [] as [string, string][],
    deposits: [] as Held[],
    senders: 0n,
    commitment: toHex(pureCircuits.secretCommitmentOf(bytes(VAULT), bytes(secret)))
  };
  const read = async (): Promise<VaultOnChainOnTheWire> => {
    chain.reads += 1;
    const next = chain.reads > 1 ? chain.nextRead : null;
    if (next === 'throws') throw new Error('the indexer did not answer');
    const notes = next ?? chain.notes;
    return {
      onChain: true,
      state: chain.state ?? (chain.deposits.length > 0 ? await vaultStateWith(chain.deposits) : 'AA=='),
      notes,
      notesFromThisBuild: true,
      retired: false,
      everCreated: chain.everCreated,
      account: ACCOUNT,
      started: true,
      nonceCommitment: chain.commitment,
      splitJournal: chain.splitJournal
    };
  };
  const builder: RebuildDoors['builder'] = {
    ...worker,
    vaultOnChain: read,
    createdBy: async () => ({
      transactionHash: TX,
      events: [{ transactionHash: TX, details: { tag: 'zswapOutput' } }]
    }),
    creatingTransaction: async () => ({ state: 'found', createdIn: TX }),
    eventsOf: async () => []
  } as VaultBuilderClient;
  const signers = async () => o.signers ?? BOTH;
  /* What this device keeps of the company, the notes looked for and named by no record among it. */
  const keptHere = treeKeptInMemory();
  const doors = (me: typeof ADA, over: Partial<RebuildDoors> = {}): RebuildDoors => ({
    account: accountAddressFrom(ACCOUNT),
    onChain: async () => ({ holders: holdersAdopting([VAULT]) }),
    indexer: async () => INDEXER,
    builder,
    me,
    records: stores,
    signers,
    seatHere: async () => ({ role: 'admin', retired: null }),
    ...unnamedKeptIn({ company: 'acc_notes', stores: keptHere }),
    ...over
  });
  const poolOf = (me: typeof ADA) =>
    new SealedNotePool(stores('pool'), { signerId: me.signerId, wrappingSecret: me.wrappingSecret }, signers);
  /* A deposit Ada made against the vault's key, its note on the chain; journalled, and its record on the chain, unless said. */
  const deposited = async (value: bigint, how: { journalled?: boolean; recorded?: boolean; under?: string } = {}) => {
    chain.senders += 1n;
    const made = aDepositRecordedUnder(
      bytes(VAULT),
      bytes(how.under ?? secret),
      { token: TOKEN, value },
      chain.senders
    );
    const coin = made.coin;
    if (how.recorded !== false) chain.deposits.push(['deposits', made.held, depositRecordValue(made.record)]);
    if (how.journalled !== false) {
      const j = stores('deposit-journal');
      const now = await j.get(VAULT);
      const lines = now === null ? [] : openPool(now, ADA_SEAT.seat, ada.secret, { record: 'deposit-journal' }).notes;
      await j.put(
        VAULT,
        sealPool(VAULT, { notes: [...lines, coin] }, BOTH, (now?.version ?? 0) + 1, 'deposit-journal')
      );
    }
    chain.notes.push(heldOf(coin));
    chain.everCreated.push(outputOf(coin));
    return coin;
  };
  return { service, stores, chain, doors, poolOf, deposited, secret };
};

/** This signer's sealed copy of `secret` under `commitment`, at the tree's first place, with a count of one, as `setNonceSecret` and `writeSecretCopy` leave it. */
const copyWritten = (secret: string, commitment: Uint8Array): Held[] => {
  const parts = sealSecretCopy({ vault: VAULT, secret, reader: ADA_SEAT.seat, sealingKey: ADA_SEAT.sealingKey });
  return [
    [
      'copies',
      pureCircuits.copyKeyOf(commitment, bytes(ADA_SEAT.seat), 0n),
      aligned(new CompactTypeVector(parts.length, BYTES32), parts)
    ],
    ['copiesCount', commitment, aligned(UINT64, 1n)]
  ];
};

/** Version `version` of the payment journal, each coin a note an attempted payment was about to spend. */
const spendingLines = (version: number, coins: readonly { nonce: string; token: string; value: bigint }[]) =>
  sealPool(
    VAULT,
    { attempts: coins.map((spent) => ({ spent, amount: 1n, step: 'payment', attemptedAt: 't' })) },
    BOTH,
    version,
    'payment-journal'
  );

beforeEach(() => {
  /* each test makes its own company */
});

describe("EVERY SIGNER'S DEVICE REACHES EVERY NOTE ITS VAULT HOLDS", () => {
  it('A DEPOSIT WHOSE POOL WRITE WAS LOST IS NAMED FROM ITS RECORD ON THE CHAIN IN THE FIRST PASS, FILED AS THE NEXT POOL VERSION WITH ITS CREATING TRANSACTION', async () => {
    const c = await aCompany();
    await c.poolOf(ADA).create(VAULT, { notes: [] });
    const coin = await c.deposited(1_000n, { journalled: false });
    const walks: number[] = [];
    const bos = c.doors(BO);
    const here = await vaultNotesHere(
      {
        ...bos,
        builder: {
          ...bos.builder,
          vaultRebuilt: async (a: Parameters<NonNullable<VaultBuilderClient['vaultRebuilt']>>[0]) => {
            walks.push(a.walk === undefined ? 0 : 1);
            return worker.vaultRebuilt!(a);
          }
        }
      },
      VAULT
    );
    /* RED WHEN: the chain's deposit records are read only inside the walk, so the first pass leaves the deposit unnamed. */
    expect(walks).toEqual([0]);
    expect(here.of).toBe('filed');
    const now = await c.poolOf(BO).load(VAULT);
    /* RED WHEN: the note is filed without its creating transaction, so no payment could spend it. */
    expect(now.notes).toEqual([{ ...coin, createdIn: TX }]);
    expect(now.readAt.version).toBe(2);
    /* Opened again, nothing changes and nothing more is filed. */
    expect((await vaultNotesHere(c.doors(ADA), VAULT)).of).toBe('as-filed');
    expect((await c.stores('pool').versions(VAULT)).length).toBe(2);
  });

  it('A DEPOSIT JOURNAL LINE NAMES NO NOTE: A DEPOSIT WITH NO RECORD ON THE CHAIN STAYS UNNAMED, HOWEVER THE JOURNAL READS', async () => {
    const c = await aCompany();
    await c.poolOf(ADA).create(VAULT, { notes: [] });
    await c.deposited(700n, { recorded: false });
    const here = await vaultNotesHere(c.doors(BO), VAULT);
    /* RED WHEN: a rebuild reads the deposit journal, a record the service keeps, and names a note from it. */
    expect(here.of !== 'not-read' && [here.unexplained, here.notes.length]).toEqual([1, 0]);
  });

  it('A NOTE NO RECORD NAMES SENDS ONE OPEN DOWN THE SLOW PATH, AND NOT THE NEXT OPEN ON THIS PAGE; IT IS SAID AND NEVER FILED', async () => {
    const c = await aCompany();
    await c.poolOf(ADA).create(VAULT, { notes: [] });
    c.chain.notes.push('5a'.repeat(32));
    const walks: number[] = [];
    const spy = c.doors(ADA);
    const counted = {
      ...spy,
      builder: {
        ...spy.builder,
        vaultRebuilt: async (a: Parameters<NonNullable<VaultBuilderClient['vaultRebuilt']>>[0]) => {
          walks.push(a.walk === undefined ? 0 : 1);
          return worker.vaultRebuilt!(a);
        }
      }
    };
    const first: NotesHere = await vaultNotesHere(counted, VAULT);
    expect(first.of !== 'not-read' && first.unexplained).toBe(1);
    expect(first.said.join(' ')).toMatch(/no record this device can read names/);
    await vaultNotesHere(counted, VAULT);
    /* RED WHEN: every open reads every version and walks again for a note nobody's records name (a stranger's deposit). */
    expect(walks).toEqual([0, 1, 0]);
    expect((await c.stores('pool').versions(VAULT)).length).toBe(1);
  });

  it('A NOTE LOOKED FOR IN EVERY VERSION IS LOOKED FOR AGAIN ONCE THE RECORDS IT WAS LOOKED FOR IN HAVE A NEW VERSION', async () => {
    const c = await aCompany();
    await c.poolOf(ADA).create(VAULT, { notes: [] });
    c.chain.notes.push('5d'.repeat(32));
    const walks: number[] = [];
    const spy = c.doors(ADA);
    const counted = {
      ...spy,
      builder: {
        ...spy.builder,
        vaultRebuilt: async (a: Parameters<NonNullable<VaultBuilderClient['vaultRebuilt']>>[0]) => {
          walks.push(a.walk === undefined ? 0 : 1);
          return worker.vaultRebuilt!(a);
        }
      }
    };
    await vaultNotesHere(counted, VAULT);
    await vaultNotesHere(counted, VAULT);
    expect(walks).toEqual([0, 1, 0]);
    await c.stores('payment-journal').put(VAULT, spendingLines(1, []));
    await vaultNotesHere(counted, VAULT);
    /* RED WHEN: a note once looked for is never looked for again, though a version filed since may name it. */
    expect(walks).toEqual([0, 1, 0, 0, 1]);
  });

  it('A SLOW PASS THAT COULD NOT READ EVERY VERSION KEEPS NOTHING, AND THE NEXT OPEN NAMES THE NOTE AN OLDER VERSION NAMES', async () => {
    const c = await aCompany();
    await c.poolOf(ADA).create(VAULT, { notes: [] });
    const coin = await c.deposited(500n, { journalled: false, recorded: false });
    /* The journal's newest version no longer names the note: only every version does. */
    const journal = c.stores('payment-journal');
    await journal.put(VAULT, spendingLines(1, [coin]));
    await journal.put(VAULT, spendingLines(2, []));
    let failing = 1;
    const once: SealedPoolStore = {
      get: (v) => journal.get(v),
      put: (v, rec) => journal.put(v, rec),
      at: (v, version) => journal.at(v, version),
      versions: async (v) => {
        if (failing-- > 0) throw new Error('the service answered 503');
        return journal.versions(v);
      }
    };
    const walks: number[] = [];
    const viewer = c.doors(BO, {
      seatHere: async () => ({ role: 'limited', retired: null }),
      records: (r: WireRecord) => (r === 'payment-journal' ? once : c.stores(r))
    });
    const counted = {
      ...viewer,
      builder: {
        ...viewer.builder,
        vaultRebuilt: async (a: Parameters<NonNullable<VaultBuilderClient['vaultRebuilt']>>[0]) => {
          walks.push(a.walk === undefined ? 0 : 1);
          return worker.vaultRebuilt!(a);
        }
      }
    };
    const first = await vaultNotesHere(counted, VAULT);
    expect(first.of !== 'not-read' && first.unexplained).toBe(1);
    const second = await vaultNotesHere(counted, VAULT);
    /* RED WHEN: a pass that swallowed a failed read is kept as having looked, so the note is never looked for again on this device. */
    expect(walks).toEqual([0, 1, 0, 1]);
    expect(second.of !== 'not-read' && [second.unexplained, second.notes.length]).toEqual([0, 1]);
  });

  it('A NOTE ONE SIGNER LOOKED FOR IS LOOKED FOR AGAIN BY ANOTHER ON THE SAME DEVICE, AND AGAIN ONCE THE NONCE SECRET HAS A NEW VERSION', async () => {
    const c = await aCompany();
    await c.poolOf(ADA).create(VAULT, { notes: [] });
    c.chain.notes.push('5e'.repeat(32));
    const walks: number[] = [];
    const counted = (me: typeof ADA) => {
      const doors = c.doors(me);
      return {
        ...doors,
        builder: {
          ...doors.builder,
          vaultRebuilt: async (a: Parameters<NonNullable<VaultBuilderClient['vaultRebuilt']>>[0]) => {
            walks.push(a.walk === undefined ? 0 : 1);
            return worker.vaultRebuilt!(a);
          }
        }
      };
    };
    await vaultNotesHere(counted(ADA), VAULT);
    await vaultNotesHere(counted(BO), VAULT);
    /* RED WHEN: one signer's look is kept for every signer, though versions the first could not open may open for the second. */
    expect(walks).toEqual([0, 1, 0, 1]);
    const filed = (await c.stores('nonce-secret').get(VAULT))!;
    await c.stores('nonce-secret').put(VAULT, refileNonceSecret(filed, VAULT, ADA_SEAT, filed.version + 1));
    await vaultNotesHere(counted(ADA), VAULT);
    /* RED WHEN: a new version of the nonce secret, which may hold a secret that names the note, is not looked in. */
    expect(walks).toEqual([0, 1, 0, 1, 0, 1]);
  });

  it('A READ WITH NOTES BUT NO SPLIT JOURNAL OR COMMITMENT IS NOT READ, NEVER AN EMPTY JOURNAL', async () => {
    const c = await aCompany();
    await c.poolOf(ADA).create(VAULT, { notes: [] });
    await c.deposited(800n);
    const read = await c.doors(ADA).builder.vaultOnChain({ vault: VAULT, indexer: INDEXER });
    if (!read.onChain) throw new Error('the stand-in chain shows the vault');
    const { splitJournal: _s, ...withoutJournal } = read;
    const here = await vaultNotesHere(c.doors(ADA), VAULT, { ...withoutJournal, vault: VAULT });
    /* RED WHEN: a view without its split journal is rebuilt as though the vault never split. */
    expect(here.of).toBe('not-read');
    expect(here.said.join(' ')).toMatch(/did not give the vault's secret commitment and split journal/);
    await expect(
      worker.vaultRebuilt!({
        vault: VAULT,
        chain: { notes: [], everCreated: [], nonceCommitment: c.chain.commitment },
        secrets: [c.secret],
        versions: [],
        attempted: { payments: [] }
      })
    ).rejects.toThrow(/a journal not read is not an empty one/);
  });

  it('A SLOW PASS THAT NAMES SOME NOTES AND FILES NOTHING KEEPS ONLY THE NOTE IT LEFT UNNAMED, AND THE NEXT OPEN STILL HOLDS THE ONES IT NAMED', async () => {
    const c = await aCompany();
    await c.poolOf(ADA).create(VAULT, { notes: [] });
    await c.deposited(400n);
    const spent = await c.deposited(400n, { journalled: false, recorded: false });
    /* Only an older version of the payment journal names the second note, so only the slow pass does. */
    await c.stores('payment-journal').put(VAULT, spendingLines(1, [spent]));
    await c.stores('payment-journal').put(VAULT, spendingLines(2, []));
    c.chain.notes.push('5c'.repeat(32));
    const walks: number[] = [];
    const viewer = c.doors(BO, { seatHere: async () => ({ role: 'limited', retired: null }) });
    const counted = {
      ...viewer,
      builder: {
        ...viewer.builder,
        vaultRebuilt: async (a: Parameters<NonNullable<VaultBuilderClient['vaultRebuilt']>>[0]) => {
          walks.push(a.walk === undefined ? 0 : 1);
          return worker.vaultRebuilt!(a);
        }
      }
    };
    const first = await vaultNotesHere(counted, VAULT);
    /* A limited seat's open finds both notes, holds them in memory and files nothing. */
    expect(first.of).toBe('not-filed');
    expect(first.of !== 'not-read' && first.notes.length).toBe(2);
    const second = await vaultNotesHere(counted, VAULT);
    /* RED WHEN: a note the slow pass named is kept as one nobody names, so the next open skips the slow pass and drops it. */
    expect(second.of !== 'not-read' && second.notes.length).toBe(2);
    expect(walks).toEqual([0, 1, 0, 1]);
    expect((await c.stores('pool').versions(VAULT)).length).toBe(1);
  });

  it('A REBUILD BELIEVES NO RECORD THE ANCHOR DOES NOT HOLD: A WITHHELD JOURNAL IS SAID, A VERSION A DEVICE PASSES OVER IS NEVER OPENED, AND NOTHING IS FILED ON A POOL IT DID NOT READ', async () => {
    const c = await aCompany();
    await c.poolOf(ADA).create(VAULT, { notes: [] });
    const coin = await c.deposited(1_000n, { journalled: false, recorded: false });
    await c.stores('payment-journal').put(VAULT, spendingLines(1, [coin]));
    const withheld = (r: WireRecord): SealedPoolStore => {
      const inner = c.stores(r);
      if (r !== 'payment-journal') return inner;
      return {
        get: async () => {
          throw new Error('this payment-journal was not given, and it is not read as absent');
        },
        put: (v, x) => inner.put(v, x),
        /* Every version is one a device passes over; the bytes stay with the service, which a rebuild never reads. */
        versions: async (v) =>
          (await inner.versions(v)).map((x) => ({ version: x.version, neverEntered: true as const })),
        versionsAsFiled: (v: string) => inner.versions(v)
      } as SealedPoolStore;
    };
    const here = await vaultNotesHere(c.doors(BO, { records: withheld }), VAULT);
    /* RED WHEN: a withheld journal is read as empty without being said. */
    expect(here.said.join(' ')).toMatch(/payment journal was not read: this payment-journal was not given/);
    /* RED WHEN: a passed-over version's bytes are read (`versionsAsFiled`), so the coin is named from a record no device believes. */
    expect(here.of === 'not-read' ? -1 : here.unexplained).toBe(1);
    expect((await c.stores('pool').versions(VAULT)).length).toBe(1);
    const noPool = (r: WireRecord): SealedPoolStore =>
      r === 'pool'
        ? ({
            ...c.stores(r),
            get: async () => {
              throw new Error('version 1 of this pool is not believed');
            },
            versions: (v: string) => c.stores(r).versions(v),
            put: (v: string, x: never) => c.stores(r).put(v, x)
          } as SealedPoolStore)
        : c.stores(r);
    const unread = await vaultNotesHere(c.doors(BO, { records: noPool }), VAULT);
    /* RED WHEN: a rebuild files over a pool it did not believe. */
    expect(unread.of).toBe('not-filed');
    expect((await c.stores('pool').versions(VAULT)).length).toBe(1);
  });

  it('A NOTE THE INDEXER HAS NOT SHOWN YET STAYS IN THE POOL; ONE THE CHAIN MADE AND A SECOND READ STILL SHOWS GONE IS DROPPED', async () => {
    const c = await aCompany();
    const notYet = { nonce: '11'.repeat(32) as Hex, token: TOKEN, value: 40n, createdIn: TX as Hex };
    const spent = { nonce: '12'.repeat(32) as Hex, token: TOKEN, value: 50n, createdIn: TX as Hex };
    await c.poolOf(ADA).create(VAULT, { notes: [notYet, spent] });
    c.chain.everCreated.push(outputOf(spent));
    const first = await vaultNotesHere(c.doors(ADA), VAULT);
    /* RED WHEN: a note the history has not shown made is dropped (the indexer is behind, the note is the vault's). */
    expect(first.of !== 'not-read' && first.notes.map((n) => n.nonce)).toEqual([notYet.nonce]);
    const c2 = await aCompany();
    await c2.poolOf(ADA).create(VAULT, { notes: [spent] });
    c2.chain.everCreated.push(outputOf(spent));
    c2.chain.nextRead = [heldOf(spent)];
    const raced = await vaultNotesHere(c2.doors(ADA), VAULT);
    /* RED WHEN: a note dropped on one read whose second read shows it held (made after the first) is dropped anyway. */
    expect(raced.of !== 'not-read' && raced.notes.map((n) => n.nonce)).toEqual([spent.nonce]);
    const c3 = await aCompany();
    const second = { nonce: '13'.repeat(32) as Hex, token: TOKEN, value: 60n, createdIn: TX as Hex };
    await c3.poolOf(ADA).create(VAULT, { notes: [spent, second] });
    c3.chain.everCreated.push(outputOf(spent), outputOf(second));
    c3.chain.nextRead = 'throws';
    const unconfirmed = await vaultNotesHere(c3.doors(ADA), VAULT);
    /* RED WHEN: a second read that fails confirms the drop of any note: both notes made after the first read are kept. */
    expect(unconfirmed.of !== 'not-read' && unconfirmed.notes.map((n) => n.nonce)).toEqual([spent.nonce, second.nonce]);
  });

  it('TWO DEVICES REBUILDING AT ONCE FILE ONE VERSION; THE SECOND FILES NOTHING NEW', async () => {
    const c = await aCompany();
    await c.poolOf(ADA).create(VAULT, { notes: [] });
    await c.deposited(700n);
    const [a, b] = await Promise.all([vaultNotesHere(c.doors(ADA), VAULT), vaultNotesHere(c.doors(BO), VAULT)]);
    /* RED WHEN: the device that loses the race gives up, or files the same notes again as a third version. */
    expect([a.of, b.of].sort()).toEqual(['as-filed', 'filed']);
    expect((await c.stores('pool').versions(VAULT)).length).toBe(2);
  });

  it("A SIGNER SEATED AFTER THE LAST WRITE OPENS THE POOL AND THE JOURNALS ONCE ANOTHER SIGNER'S DEVICE HAS OPENED THE VAULT", async () => {
    const c = await aCompany();
    const onlyAda = [BOTH[0]!];
    await new SealedNotePool(
      c.stores('pool'),
      { signerId: ADA_SEAT.seat, wrappingSecret: ada.secret },
      async () => onlyAda
    ).create(VAULT, { notes: [] });
    await c.stores('payment-journal').put(VAULT, sealPool(VAULT, { attempts: [] }, onlyAda, 1, 'payment-journal'));
    await expect(c.poolOf(BO).load(VAULT)).rejects.toThrow(
      new RegExp(`no copy of the key is wrapped for signer ${BO_SEAT.seat}`)
    );
    const here = await vaultNotesHere(c.doors(ADA), VAULT);
    expect(here.of).toBe('as-filed');
    /* RED WHEN: nothing seals the newest pool and journals to a signer the directory seats who cannot open them. */
    expect((await c.poolOf(BO).load(VAULT)).notes).toEqual([]);
    const journal = (await c.stores('payment-journal').get(VAULT))!;
    expect(journal.wrapped.map((w) => w.signerId).sort()).toEqual([ADA_SEAT.seat, BO_SEAT.seat]);
  });

  it('A DEPOSIT WHOSE JOURNAL AND POOL VERSION THE SERVICE WITHHOLDS IS FOUND FROM THE COINS THIS DEVICE KEPT', async () => {
    const c = await aCompany();
    await c.poolOf(ADA).create(VAULT, { notes: [] });
    const coin = await c.deposited(400n, { journalled: false, recorded: false });
    const kept = coinsKeptOnThisDevice(recordsHere(), { wrappingSecret: ada.secret });
    await kept.keep(VAULT, [coin]);
    const without = await vaultNotesHere(c.doors(ADA), VAULT);
    expect(without.of !== 'not-read' && without.unexplained).toBe(1);
    const here = await vaultNotesHere(c.doors(ADA, { kept }), VAULT);
    /* RED WHEN: the coins this device kept are not handed to the rebuild. */
    expect(here.of).toBe('filed');
    expect((await c.poolOf(ADA).load(VAULT)).notes.map((n) => n.nonce)).toEqual([coin.nonce]);
  });

  it('A COIN HANDED OVER BY ANOTHER SIGNER IS KEPT ONLY WHERE THE CHAIN MADE IT; A FORGED ONE NAMES NOTHING', async () => {
    const c = await aCompany();
    await c.poolOf(ADA).create(VAULT, { notes: [] });
    const coin = await c.deposited(250n, { journalled: false });
    const bosKept = coinsKeptOnThisDevice(recordsHere(), { wrappingSecret: bo.secret });
    await bosKept.keep(VAULT, [coin, { nonce: '66'.repeat(32), token: TOKEN, value: 9_999n }]);
    const ACME = { id: 'acc_acme', keys: '5e'.repeat(32) };
    const { text: file, leftOut } = await coinsToHandOverHere({ kept: bosKept }, VAULT, ACME);
    expect(leftOut).toBe(0);
    /* RED WHEN: the file names a coin's nonce or amount, or the vault, in clear. */
    /* RED WHEN: the file carries anything outside its seal but its format and epoch: a coin, the vault, or their fields in clear. */
    const outer = z.record(z.string(), z.unknown()).parse(JSON.parse(file));
    expect(Object.keys(outer).sort()).toEqual(['epoch', 'format', 'sealed']);
    const sealed = sealedShape.strict().parse(outer.sealed);
    expect(Object.keys(sealed).sort()).toEqual(['body', 'iv', 'tag']);
    for (const part of Object.values(sealed)) expect(part).toMatch(/^[0-9a-f]*$/u);
    expect(sealed.body.length).toBeGreaterThan(0);
    /* The seal opens with the company's `vaults` key and holds the coins; with another company's key it does not open. */
    const opened = z
      .object({ vault: z.string(), coins: z.array(z.object({ nonce: z.string() })) })
      .parse(JSON.parse(unseal(sealed, purposeKey(ACME.keys as Hex, ACME.id, 'vaults'))));
    expect([opened.vault, opened.coins.map((x) => x.nonce).sort()]).toEqual([
      VAULT,
      [coin.nonce, '66'.repeat(32)].sort()
    ]);
    expect(() => unseal(sealed, purposeKey(ACME.keys as Hex, 'acc_other', 'vaults'))).toThrow();
    const adasKept = coinsKeptOnThisDevice(recordsHere(), { wrappingSecret: ada.secret });
    /* RED WHEN: a file sealed for another company, or under another company's key, opens. */
    await expect(
      coinsHandedOverHere(c.doors(ADA, { kept: adasKept }), VAULT, file, { id: 'acc_other', keys: '5e'.repeat(32) })
    ).rejects.toThrow(/does not open with this company/);
    await expect(
      coinsHandedOverHere(c.doors(ADA, { kept: adasKept }), VAULT, file, { id: 'acc_acme', keys: '6f'.repeat(32) })
    ).rejects.toThrow(/does not open with this company/);
    const taken = await coinsHandedOverHere(c.doors(ADA, { kept: adasKept }), VAULT, file, ACME);
    /* RED WHEN: a coin the chain never made is kept from a file. */
    expect(taken).toEqual({ kept: 1, refused: 1 });
    expect((await adasKept.coins(VAULT)).coins.map((x) => x.nonce)).toEqual([coin.nonce]);
    expect((await vaultNotesHere(c.doors(ADA, { kept: adasKept }), VAULT)).of).toBe('filed');
    /* A file for another vault is refused whole. */
    await expect(
      coinsHandedOverHere(
        c.doors(ADA, { kept: adasKept }),
        VAULT,
        coinsFileText('cd'.repeat(32) as Hex, [], ACME),
        ACME
      )
    ).rejects.toThrow(/for another vault/);
  });

  it('a file of coins is written with those that open, and says how many it leaves out', async () => {
    const coin = { nonce: '66'.repeat(32), token: TOKEN, value: '9' };
    const kept = { coins: async () => ({ coins: [coin], unread: 2 }), keep: async () => undefined };
    const ACME = { id: 'acc_acme', keys: '5e'.repeat(32) };
    /* RED WHEN: one coin nobody can read stops the others from being handed over, for good. */
    const { text, leftOut } = await coinsToHandOverHere({ kept }, VAULT, ACME);
    expect(leftOut).toBe(2);
    expect(coinsFileRead(text, VAULT, ACME)).toEqual([coin]);
  });

  it("KEPT COINS ARE SEALED UNDER THIS DEVICE'S OWN KEY AND NEVER SENT TO THE SERVICE", async () => {
    const c = await aCompany();
    await c.poolOf(ADA).create(VAULT, { notes: [] });
    const coin = await c.deposited(300n);
    /* A line the deposit journal holds for a coin the chain never made. */
    const never = { nonce: '77'.repeat(32) as Hex, token: TOKEN, value: 5n };
    const j = c.stores('deposit-journal');
    const lines = openPool((await j.get(VAULT))!, ADA_SEAT.seat, ada.secret, { record: 'deposit-journal' }).notes;
    await j.put(VAULT, sealPool(VAULT, { notes: [...lines, never] }, BOTH, 2, 'deposit-journal'));
    const browser = testBrowser();
    const kept = coinsKeptOnThisDevice(recordsHere(browser), { wrappingSecret: ada.secret });
    await kept.keep(VAULT, [coin]);
    const filed = async () =>
      (await Promise.all([...c.service.values()].map(async (x) => (await x.versions(VAULT)).length))).reduce(
        (a, n) => a + n,
        0
      );
    const before = await filed();
    await vaultNotesHere(c.doors(ADA, { kept }), VAULT);
    /* RED WHEN: a rebuild keeps a deposit journal line on this device; only the coin this device kept is there. */
    expect((await kept.coins(VAULT)).coins.map((x) => x.nonce)).toEqual([coin.nonce]);
    const rows = await browser.raw<unknown[]>('midnight-wallet', 'records', 'readonly', (r) => r.getAll());
    const names = await browser.raw('midnight-wallet', 'records', 'readonly', (r) => r.getAllKeys());
    /* RED WHEN: what is kept can be read without this signer's own key, or names the coin or its vault outside its seal. */
    expect(rows).toHaveLength(1);
    expect(JSON.stringify([rows, names])).not.toContain(coin.nonce);
    expect(JSON.stringify([rows, names])).not.toContain(VAULT);
    const bos = coinsKeptOnThisDevice(recordsHere(browser), { wrappingSecret: bo.secret });
    expect(await bos.coins(VAULT)).toEqual({ coins: [], unread: 0 });
    /* RED WHEN: anything kept is filed with the service: only the pool gains its one version. */
    expect(await filed()).toBe(before + 1);
  });

  it("WITH THE NONCE SECRET'S RECORD WITHHELD, THE SECRET IS READ FROM THIS SIGNER'S OWN SEALED COPY ON THE CHAIN, AND A PAYMENT'S CHANGE IS NAMED", async () => {
    const c = await aCompany();
    const paidFrom = { nonce: '21'.repeat(32) as Hex, token: TOKEN, value: 1_000n, createdIn: TX as Hex };
    await c.poolOf(ADA).create(VAULT, { notes: [paidFrom] });
    await c.stores('payment-journal').put(
      VAULT,
      sealPool(
        VAULT,
        {
          attempts: [
            {
              spent: { nonce: paidFrom.nonce, token: TOKEN, value: 1_000n },
              amount: 300n,
              step: 'payment',
              attemptedAt: 't'
            }
          ]
        },
        BOTH,
        1,
        'payment-journal'
      )
    );
    const under = { circuits: nonceCircuitsFrom(pureCircuits), vault: VAULT, secret: c.secret };
    const change = changeAfterSpending(paidFrom, 1_000n, 300n, under)!;
    c.chain.notes = [heldOf(change)];
    c.chain.everCreated = [outputOf(paidFrom), outputOf(change)];
    /* The vault's state, holding this signer's sealed copy of its secret under the secret's commitment. */
    c.chain.state = await vaultStateWith(copyWritten(c.secret, bytes(c.chain.commitment)));
    const secretWithheld = (r: WireRecord): SealedPoolStore =>
      r === 'nonce-secret'
        ? {
            get: async () => {
              throw new Error('this nonce-secret was not given');
            },
            put: async () => undefined,
            versions: async () => []
          }
        : c.stores(r);
    const here = await vaultNotesHere(c.doors(ADA, { records: secretWithheld }), VAULT);
    /* RED WHEN: with the secret's record withheld, nothing reads this signer's sealed copy on the chain, so the change stays unnamed. */
    expect(here.of !== 'not-read' && here.notes.map((n) => [n.nonce, n.value])).toEqual([[change.nonce, 700n]]);
    expect(here.of).toBe('filed');
  });
});

describe("A SIGNER WITH ONLY THEIR WORDS AND THE CHAIN, AFTER THE VAULT'S SECRET CHANGED TWICE, NAMES COINS UNDER EVERY SECRET THAT OPENED", () => {
  /* Three secrets in turn, each a field element, with its last byte zero as the product makes them (vault-start.ts:156-157). */
  const SECRETS = [`${'11'.repeat(31)}00`, `${'22'.repeat(31)}00`, `${'33'.repeat(31)}00`] as Hex[];
  const commitmentOf = (secret: string) => pureCircuits.secretCommitmentOf(bytes(VAULT), bytes(secret));
  /* Each later secret keeps the one before it, masked, under its own commitment, as `setNonceSecret` writes it. */
  const linked = (earlier: string, later: string): Held => [
    'earlierSecrets',
    commitmentOf(later),
    aligned(BYTES32, pureCircuits.sealedEarlierOf(bytes(earlier), bytes(later)))
  ];

  /** One payment under each secret, each leaving change the chain holds; the records hold no secret this signer can read. */
  const aVaultPaidUnderEverySecret = async () => {
    const c = await aCompany({ secretFiled: false });
    const spent = SECRETS.map((_, i) => ({
      nonce: `${(0x41 + i).toString(16)}`.repeat(32) as Hex,
      token: TOKEN,
      value: 1_000n,
      createdIn: TX as Hex
    }));
    await c.poolOf(ADA).create(VAULT, { notes: spent });
    await c.stores('payment-journal').put(
      VAULT,
      sealPool(
        VAULT,
        {
          attempts: spent.map((s) => ({
            spent: { nonce: s.nonce, token: TOKEN, value: 1_000n },
            amount: 300n,
            step: 'payment',
            attemptedAt: 't'
          }))
        },
        BOTH,
        1,
        'payment-journal'
      )
    );
    const change = spent.map((s, i) =>
      changeAfterSpending(s, 1_000n, 300n, {
        circuits: nonceCircuitsFrom(pureCircuits),
        vault: VAULT,
        secret: SECRETS[i]!
      })!
    );
    c.chain.notes = change.map(heldOf);
    c.chain.everCreated = [...spent, ...change].map(outputOf);
    c.chain.commitment = toHex(commitmentOf(SECRETS[2]!));
    return { c, change };
  };

  it("THE NEWEST SECRET, OPENED FROM THIS SIGNER'S OWN COPY ON THE CHAIN, WALKS BACK TO THE TWO BEFORE IT, AND THE CHANGE MADE UNDER EACH IS NAMED AND FILED", async () => {
    const { c, change } = await aVaultPaidUnderEverySecret();
    c.chain.state = await vaultStateWith([
      ...copyWritten(SECRETS[2]!, commitmentOf(SECRETS[2]!)),
      linked(SECRETS[1]!, SECRETS[2]!),
      linked(SECRETS[0]!, SECRETS[1]!)
    ]);
    const here = await vaultNotesHere(c.doors(ADA), VAULT);
    /* RED WHEN: nothing reads the links the vault keeps, so only the change made under the newest secret is named. */
    expect(here.of !== 'not-read' && here.notes.map((n) => n.nonce).sort()).toEqual(change.map((n) => n.nonce).sort());
    expect(here.of).toBe('filed');
  });

  it('A DEPOSIT NO JOURNAL NAMES, MADE UNDER A SECRET SINCE REPLACED TWICE, IS OPENED FROM ITS RECORD WITH THE SECRETS WALKED BACK', async () => {
    const { c, change } = await aVaultPaidUnderEverySecret();
    const coin = await c.deposited(400n, { journalled: false, under: SECRETS[0]! });
    c.chain.state = await vaultStateWith([
      ...copyWritten(SECRETS[2]!, commitmentOf(SECRETS[2]!)),
      linked(SECRETS[1]!, SECRETS[2]!),
      linked(SECRETS[0]!, SECRETS[1]!),
      ...c.chain.deposits
    ]);
    const here = await vaultNotesHere(c.doors(ADA), VAULT);
    /* RED WHEN: the deposit records are opened only with the secret the vault holds now. */
    expect(here.of !== 'not-read' && here.notes.map((n) => n.nonce).sort()).toEqual(
      [...change, coin].map((n) => n.nonce).sort()
    );
  });

  it("WITH THE RECORDS STILL ON THE SECRET BEFORE THE CHAIN'S, THE CHANGE MADE UNDER THE CHAIN'S IS NAMED FROM THIS SIGNER'S OWN COPY", async () => {
    /* The records hold the first secret; the vault was moved on to a new one, not yet filed. */
    const c = await aCompany();
    const paidFrom = { nonce: '51'.repeat(32) as Hex, token: TOKEN, value: 1_000n, createdIn: TX as Hex };
    await c.poolOf(ADA).create(VAULT, { notes: [paidFrom] });
    await c.stores('payment-journal').put(
      VAULT,
      sealPool(
        VAULT,
        {
          attempts: [
            {
              spent: { nonce: paidFrom.nonce, token: TOKEN, value: 1_000n },
              amount: 300n,
              step: 'payment',
              attemptedAt: 't'
            }
          ]
        },
        BOTH,
        1,
        'payment-journal'
      )
    );
    const change = changeAfterSpending(paidFrom, 1_000n, 300n, {
      circuits: nonceCircuitsFrom(pureCircuits),
      vault: VAULT,
      secret: SECRETS[1]!
    })!;
    c.chain.notes = [heldOf(change)];
    c.chain.everCreated = [outputOf(paidFrom), outputOf(change)];
    c.chain.commitment = toHex(commitmentOf(SECRETS[1]!));
    c.chain.state = await vaultStateWith(copyWritten(SECRETS[1]!, commitmentOf(SECRETS[1]!)));
    const here = await vaultNotesHere(c.doors(ADA), VAULT);
    /* RED WHEN: the copy is read only when the records gave no secret, so a change of secret not yet filed leaves the change unnamed. */
    expect(here.of !== 'not-read' && here.notes.map((n) => [n.nonce, n.value])).toEqual([[change.nonce, 700n]]);
  });
});

describe("A VERSION OF A RECORD THE COMPANY'S RECORDS DO NOT BELIEVE IS SAID AND LEFT OUT, AND EVERY OTHER VERSION IS STILL READ", () => {
  it('A NOTE ONLY AN OLDER BELIEVED VERSION OF THE JOURNAL NAMES IS FOUND, WHILE A REFUSED VERSION BETWEEN THEM IS SAID AND NEVER OPENED', async () => {
    const c = await aCompany();
    await c.poolOf(ADA).create(VAULT, { notes: [] });
    const unrecorded = { journalled: false, recorded: false };
    const [older, refusedOnly, newest] = [
      await c.deposited(400n, unrecorded),
      await c.deposited(500n, unrecorded),
      await c.deposited(600n, unrecorded)
    ];
    /* The refused version's note is not on the chain: what it names is never taken. */
    c.chain.notes = c.chain.notes.filter((n) => n !== heldOf(refusedOnly));
    const journal = c.stores('payment-journal');
    for (const [i, coin] of [older, refusedOnly, newest].entries())
      await journal.put(VAULT, spendingLines(i + 1, [coin]));
    /* The page's own store answers this way when the company's records refuse version 2 (`HttpSealedPoolStore.versionsBelieved`). */
    const believing = (r: WireRecord): SealedPoolStore =>
      r !== 'payment-journal'
        ? c.stores(r)
        : ({
            get: (v: string) => journal.get(v),
            put: (v: string, x: never) => journal.put(v, x),
            versions: async () => {
              throw new Error('version 2 of this payment-journal is not believed, because its filer was not seated');
            },
            versionsBelieved: async (v: string) => ({
              versions: (await journal.versions(v)).filter((x) => x.version !== 2),
              refused: [{ version: 2, why: 'its filer was not seated' }]
            })
          } as SealedPoolStore);
    const here = await vaultNotesHere(c.doors(ADA, { records: believing }), VAULT);
    /* RED WHEN: one refused version loses every version, so the note only the oldest names stays unnamed. */
    expect(here.of !== 'not-read' && here.notes.map((n) => n.value).sort()).toEqual([400n, 600n]);
    /* RED WHEN: the refused version is dropped without a word. */
    expect(here.said.join(' ')).toMatch(
      /version 2 of this vault's payment-journal is not believed, because its filer was not seated, so it is left out/
    );
  });
});

describe("THIS SIGNER'S OWN COPY THAT OPENS TO A SECRET THE VAULT DOES NOT HOLD IS SAID, NEVER NAMED WITH", () => {
  it("WITH THE RECORDS ON THE VAULT'S SECRET AND A COPY SEALING ANOTHER, THE RECORDS STILL NAME THE COINS AND THE COPY IS SAID", async () => {
    const c = await aCompany();
    await c.poolOf(ADA).create(VAULT, { notes: [] });
    const coin = await c.deposited(400n);
    /* The copy sealed to this signer holds a secret that is not the vault's, under the vault's commitment. */
    c.chain.state = await vaultStateWith([
      ...copyWritten(`${'44'.repeat(31)}00`, bytes(c.chain.commitment)),
      ...c.chain.deposits
    ]);
    const here = await vaultNotesHere(c.doors(ADA), VAULT);
    expect(here.of !== 'not-read' && here.notes.map((n) => n.nonce)).toEqual([coin.nonce]);
    /* RED WHEN: a copy that is not the vault's secret is put first and nothing is said, so this signer never learns the copy they would recover from opens nothing. */
    expect(here.said.join(' ')).toMatch(
      /own sealed copy of the vault's secret on the chain opens to a secret that is not the one the vault holds now/
    );
  });
});

describe('THE SLOW PASS IS NEVER GIVEN LESS THAN THE FAST PASS', () => {
  it('WHEN EVERY VERSION OF THE PAYMENT JOURNAL CANNOT BE LISTED, THE NOTE ITS NEWEST VERSION NAMES IS STILL HELD AFTER THE SLOW PASS', async () => {
    const c = await aCompany();
    await c.poolOf(ADA).create(VAULT, { notes: [] });
    const coin = await c.deposited(400n, { journalled: false, recorded: false });
    await c.stores('payment-journal').put(VAULT, spendingLines(1, [coin]));
    /* A note no record names sends the read down the slow path. */
    c.chain.notes.push('5c'.repeat(32));
    const unlisted = (r: WireRecord): SealedPoolStore =>
      r !== 'payment-journal'
        ? c.stores(r)
        : ({
            get: (v: string) => c.stores(r).get(v),
            put: (v: string, x: never) => c.stores(r).put(v, x),
            versions: async () => {
              throw new Error('the list of versions was not given');
            }
          } as SealedPoolStore);
    const here = await vaultNotesHere(c.doors(ADA, { records: unlisted }), VAULT);
    expect(here.said.join(' ')).toMatch(/every version of this vault's payment-journal was not read/);
    /* RED WHEN: the slow pass is given no journal when the versions cannot be listed, so the note the fast pass named is dropped. */
    expect(here.of !== 'not-read' && here.notes.map((n) => n.nonce)).toEqual([coin.nonce]);
  });
});

describe("A READ OF A VAULT'S NOTES FILES NOTHING", () => {
  it('A READ GIVEN NO SEAT FINDS THE SAME NOTES A FILING DEVICE WOULD, FILES NO VERSION OF ANY RECORD, AND SAYS THE FILING IS OWED', async () => {
    const c = await aCompany({ signers: [{ id: ADA_SEAT.seat, wrappingPublicKey: ada.publicKey }] });
    await c.poolOf(ADA).create(VAULT, { notes: [] });
    const coin = await c.deposited(1_000n);
    const { seatHere: _seat, ...reading } = c.doors(ADA);
    const before = (await c.stores('pool').versions(VAULT)).length;
    const read = await vaultNotesHere({ ...reading, signers: async () => BOTH }, VAULT);
    /* RED WHEN: a read with no seat files the rebuilt pool, or the pool again for a signer who cannot open it yet (the re-file a newly seated signer waits on). */
    expect((await c.stores('pool').versions(VAULT)).length).toBe(before);
    expect((await c.stores('deposit-journal').versions(VAULT)).length).toBe(1);
    /* RED WHEN: a read that files nothing also finds nothing: the note it would have filed is still shown. */
    expect(read.of).toBe('not-filed');
    expect(read.of !== 'not-read' && read.notes).toEqual([{ ...coin, createdIn: TX }]);
    /* RED WHEN: the read says the seat may not file, as though the person's role were the reason, not that a read files nothing. */
    expect(read.said.join(' ')).toMatch(/a read files nothing/);
    expect(read.said.join(' ')).not.toMatch(/its role files none/);
  });
});

describe('A READ SAYS IN A CODE, NOT ONLY IN WORDS, THAT A RECORD IS NOT SEALED TO EVERY SIGNER', () => {
  const onlyAda = [BOTH[0]!];
  const poolForAdaOnly = async (c: Awaited<ReturnType<typeof aCompany>>) => {
    await new SealedNotePool(
      c.stores('pool'),
      { signerId: ADA_SEAT.seat, wrappingSecret: ada.secret },
      async () => onlyAda
    ).create(VAULT, { notes: [] });
  };

  it('A READ WITH NO SEAT, FOR A SIGNER WHO CANNOT OPEN THE POOL YET, CARRIES THE CODE FOR "NOT FILED HERE"', async () => {
    const c = await aCompany();
    await poolForAdaOnly(c);
    const { seatHere: _seat, ...reading } = c.doors(ADA);
    const read = await vaultNotesHere(reading, VAULT);
    /* RED WHEN: a record left unsealed to a seated signer because a read files nothing is told in words only, so the wallet's upkeep cannot see it is still owed. */
    expect(read.unsealed).toEqual<NotSealed[]>([NOT_SEALED.notFiledHere]);
  });

  it('A SIGNERS LIST THAT CANNOT BE READ CARRIES THE CODE FOR "SIGNERS NOT READ"', async () => {
    const c = await aCompany();
    await c.poolOf(ADA).create(VAULT, { notes: [] });
    const signers = async (): Promise<PoolSigner[]> => {
      throw new Error('the directory could not be read');
    };
    const read = await vaultNotesHere(c.doors(ADA, { signers }), VAULT);
    /* RED WHEN: a read that could not learn who the signers are says so in words only, so the upkeep reports it done. */
    expect(read.unsealed).toContain(NOT_SEALED.signersNotRead);
  });

  it('A RECORD THAT COULD NOT BE FILED AGAIN FOR A NEW SIGNER CARRIES THE CODE FOR "NOT FILED"', async () => {
    const c = await aCompany();
    await poolForAdaOnly(c);
    const failing = (r: WireRecord): SealedPoolStore => {
      const store = c.stores(r);
      return r === 'pool'
        ? {
            get: (v) => store.get(v),
            versions: (v) => store.versions(v),
            at: (v, version) => store.at(v, version),
            put: async () => {
              throw new Error('the service refused');
            }
          }
        : store;
    };
    const read = await vaultNotesHere(c.doors(ADA, { records: failing }), VAULT);
    /* RED WHEN: a refiling the service refused is told in words only, so the upkeep reports it done while a signer still cannot open the record. */
    expect(read.unsealed).toContain(NOT_SEALED.notFiledFailed);
  });

  it('A COMPANY WHOSE RECORDS EVERY SIGNER CAN OPEN CARRIES NO CODE AND NO SENTENCE ABOUT IT', async () => {
    const c = await aCompany();
    await c.poolOf(ADA).create(VAULT, { notes: [] });
    const read = await vaultNotesHere(c.doors(ADA), VAULT);
    /* RED WHEN: a read of a fully sealed company reports a record as unsealed, so the upkeep never reports done. */
    expect(read.of).toBe('as-filed');
    expect(read.unsealed).toEqual([]);
  });
});
