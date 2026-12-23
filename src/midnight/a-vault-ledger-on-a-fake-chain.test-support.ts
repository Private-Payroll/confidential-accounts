/** The fake vault chain the vault client tests run against: the SDK's contract functions faked over a harness that records every call. */
import { createConstructorContext, ecMulGenerator, type WitnessContext } from '@midnight-ntwrk/compact-runtime';
import type * as CompiledContractModule from '@midnightntwrk/compact-js/effect/CompiledContract';
import type * as ContractsModule from '@midnightntwrk/midnight-js-contracts';
import { createVerifierKey } from '@midnightntwrk/midnight-js-types';
import {
  Contract as Vault,
  type Ledger as VaultState,
  ledger as vaultLedgerOf,
  pureCircuits as vaultCircuits,
  type Witnesses
} from 'vaults-contracts/vault';
import { toHex } from 'vaults-core/core/crypto.js';
import type { SignerRef } from 'vaults-core/core/ledger.js';
import type { MidnightConfig } from 'vaults-core/midnight/ledger.js';
import {
  type CreatingTransaction,
  type NoteEvents,
  NoteIndexUnaskable,
  NoteIndexUnreadable,
  type ServedEvent,
  vaultNoteCommitment
} from 'vaults-core/midnight/note-index.js';
import { VAULT_CIRCUITS } from 'vaults-core/midnight/vault-contract.js';
import type {
  DepositAttempt,
  DepositJournal,
  PaymentAttempt,
  PaymentJournal
} from 'vaults-core/midnight/vault-journals.js';
import { VaultLedger } from 'vaults-core/midnight/vault-ledger.js';
import type { NotePool } from 'vaults-core/midnight/vault-note-pool.js';
import type { VaultNotes } from 'vaults-core/midnight/vault-notes.js';
import type { VaultPayment } from 'vaults-core/midnight/vault-payment.js';
import { VaultPoolAdvancedSinceRead, VaultPoolVersionAlreadyFiled } from 'vaults-core/midnight/vault-pool.js';
import { providersAnswering } from 'vaults-core/testing/account-providers-a-test-hands.js';
import { payeeFor, unshieldedPayeeFor } from 'vaults-core/testing/payees.js';
import { served } from 'vaults-core/testing/served-state.js';
import { beforeAll, vi } from 'vitest';

import { aSponsorRefusing } from '../testing/a-sponsor-refusing.js';
import { UNBOUND_VAULT } from '../testing/the-unbound-vault.js';

export const itemAt = <T>(xs: readonly T[], i: number): T => {
  const x = xs[i];
  if (x === undefined) throw new Error(`expected an item at place ${i}, and the list holds ${xs.length}`);
  return x;
};

/** A coin as a vault circuit is handed one, and the place in the commitment tree a spend names. */
export interface SpentCoin {
  nonce: Uint8Array;
  color: Uint8Array;
  value: bigint;
  mt_index: bigint;
}

/** A transaction context carrying the one thing midnight-js reads off it, the encryption mappings. */
interface CallContext {
  getAdditionalMappings(): ReadonlyMap<string, string>;
}

type Circuit = (...raw: unknown[]) => Promise<unknown>;

/** What one harness's fake contract functions answer and record. */
interface FakeChain {
  circuitsOver(witnesses: Witnesses<unknown>): Record<string, Circuit>;
  scopes: { scopeName: string; mappings: ReadonlyMap<string, string> }[];
  lastResult(): unknown;
}

/* Keyed by the provider bundle a harness hands out and by the compiled vault the client binds, so nothing leaks between tests. */
const chains = new WeakMap<object, FakeChain>();
const witnessesOf = new WeakMap<object, Witnesses<unknown>>();

const chainOf = (providers: unknown): FakeChain => {
  const chain = typeof providers === 'object' && providers !== null ? chains.get(providers) : undefined;
  if (chain === undefined)
    throw new Error('these fakes were handed providers no harness made, so no chain answers them');
  return chain;
};

/** The ledger 9 vault's shape: five fields, stored `cell, map, map, cell, map`, as its own constructor makes them. */
const CANONICAL_SLOTS = ['cell', 'map', 'map', 'cell', 'map'] as const;
const shapedLike = (slots: readonly string[]) => ({
  state: { type: () => 'array', asArray: () => slots.map((k) => ({ type: () => k })) }
});

/* The vault's generated reader returns the state the harness serves, and fails on one with no notes set as a decode does; the pure circuits stay real. */
vi.doMock('vaults-contracts/vault', () => ({
  ledger: (d: object) => {
    if ('account' in d && !('notes' in d)) throw new Error('the state has no notes set to decode');
    return d;
  },
  pureCircuits: vaultCircuits,
  Contract: class {
    async initialState() {
      return { currentContractState: { data: shapedLike(CANONICAL_SLOTS) } };
    }
  }
}));

/* The real binding, watched: a fake circuit calls the witnesses the client bound, as the compiled contract would. */
vi.doMock('@midnightntwrk/compact-js/effect/CompiledContract', async (importOriginal) => {
  const actual = await importOriginal<typeof CompiledContractModule>();
  return {
    ...actual,
    withWitnesses: (self: typeof UNBOUND_VAULT, witnesses: Witnesses<unknown>) => {
      const bound = actual.withWitnesses(self, witnesses);
      witnessesOf.set(bound, witnesses);
      return bound;
    }
  };
});

vi.doMock('@midnightntwrk/midnight-js-contracts', async (importOriginal) => {
  const actual = await importOriginal<typeof ContractsModule>();
  return {
    ...actual,
    // Every key this harness serves is the one its providers hand back, so there is no mismatch to find.
    verifyContractState: async () => undefined,
    createCircuitCallTxInterface: (providers: unknown, compiled: object) => {
      const witnesses = witnessesOf.get(compiled);
      if (witnesses === undefined) throw new Error('the client connected a vault it bound no witnesses to');
      return chainOf(providers).circuitsOver(witnesses);
    },
    withContractScopedTransaction: async (
      providers: unknown,
      fn: (txCtx: CallContext) => Promise<void>,
      options: { scopeName?: string; additionalCoinEncPublicKeyMappings?: ReadonlyMap<string, string> } = {}
    ) => {
      const chain = chainOf(providers);
      const mappings = options.additionalCoinEncPublicKeyMappings ?? new Map<string, string>();
      chain.scopes.push({ scopeName: options.scopeName ?? '', mappings });
      await fn({ getAdditionalMappings: () => mappings });
      return chain.lastResult();
    }
  };
});

const noWitness = (): never => {
  throw new Error('the vault built for its ledger runs no circuit');
};

/** A ledger this build's vault constructor makes, which the witnesses are handed as their context. */
let A_LEDGER: VaultState | null = null;

beforeAll(async () => {
  const built = await new Vault<unknown>({ noteToSpend: noWitness, nonceSecret: noWitness }).initialState(
    createConstructorContext({}, '0'.repeat(64)),
    { bytes: new Uint8Array(32) }
  );
  A_LEDGER = vaultLedgerOf(built.currentContractState.data);
});

export const GBP = 'aa'.repeat(32);
/** The token the product launches with, and it is UNSHIELDED by definition. */
export const NIGHT = '99'.repeat(32);
/** A real 32-byte address: a note's blinding is a function of the vault's address, so the reconciliation decodes it. */
export const VAULT = 'a7'.repeat(32);

const contextOf = (): WitnessContext<VaultState, unknown> => {
  if (A_LEDGER === null) throw new Error('a witness was called before the vault had made its ledger');
  return { ledger: A_LEDGER, privateState: undefined, contractAddress: VAULT };
};

/* The VAULT's compiled artefacts, not the account's. The arity guard reads these. */
const VAULT_ARTEFACTS = new URL('../../contracts/managed-vault', import.meta.url).pathname;

/** The client reads only the network from its settings; the services named here are never reached. */
const SETTINGS: MidnightConfig = {
  indexerUrl: 'http://indexer',
  indexerWsUrl: 'ws://indexer',
  proverUrl: 'http://prover',
  nodeUrl: 'http://node',
  zkConfigPath: VAULT_ARTEFACTS,
  networkId: 'preview',
  privateStateId: 'vault-client-tests'
};
/* One payee, one value: a separate coin key beside a separate recipient is the pair that could disagree. */
export const PAYEE = payeeFor(new Uint8Array(32).fill(0x44), 'preview');
/* The same 32 bytes in the other key space, so the dispatch tests pass because the KIND differs, not the value. */
export const PUBLIC_PAYEE = unshieldedPayeeFor(new Uint8Array(32).fill(0x44), 'preview');
export const BY: SignerRef = { signerId: 'kc', leaf: 'ff'.repeat(32) };

/* Every seeded note was created by `SEEDED_TX`, whose events file the notes at 40, 43, 46: neither a position nor a count. */
export const SEEDED_TX = 'd0'.repeat(32);
export const DEP_TX = 'de'.repeat(32);
/** The deposit's other name: 33 bytes, not 32, off a different field of the same result. */
export const DEP_ID = `00${'de'.repeat(32)}`;
export const payHash = (k: number) => k.toString(16).padStart(64, 'c');
/** A payment's 33-byte identifier, the other name its finalised result carries. */
export const payId = (k: number) => `00${payHash(k)}`;
export const seededIndex = (i: number) => 40n + BigInt(i) * 3n;

/* The events the harness in use serves, reached through one constant so every payout passes the same source. */
export let eventsInUse: NoteEvents = {
  eventsOf: async () => {
    throw new Error('no harness built');
  }
};
export const EVENTS: NoteEvents = { eventsOf: (tx) => eventsInUse.eventsOf(tx) };
/** Replaces the events the harness in use serves; a module that imports `eventsInUse` cannot assign it. */
export const useEvents = (events: NoteEvents): void => {
  eventsInUse = events;
};

/** The vault's current nonce secret, as a signer's device opens it from the company's record. */
export const SECRET = '51'.repeat(32);
/** The deposit key the chain holds for `SECRET`, under the commitment the vault names as its secret now. */
const DEPOSIT_KEY_AT = Uint8Array.from(Buffer.from('5c'.repeat(32), 'hex'));
export const DEPOSIT_KEY = ecMulGenerator(vaultCircuits.depositScalarOf(Uint8Array.from(Buffer.from(SECRET, 'hex'))));
/** Stands for the nonce a deposit's coin takes, which is chosen when the deposit is made. */
export const THE_DEPOSITED_NONCE = 'the nonce of the coin this deposit makes';
/** Sixteen levels, each distinct, so a step dropped, reordered or rewritten reads differently. */
export const PATH = Array.from({ length: 16 }, (_, d) => ({
  sibling: 1_000n + BigInt(d),
  siblingSum: BigInt(d * 7),
  goesLeft: d % 3 === 0
}));

export const payment = (amount: bigint): VaultPayment => ({
  proposal: '11'.repeat(32),
  root: '22'.repeat(32),
  payees: 3n,
  opensAt: 1_800_000_000n,
  closesAt: 1_800_604_800n,
  salt: '33'.repeat(32),
  payee: PAYEE,
  token: GBP,
  amount,
  blinding: '55'.repeat(32),
  nonce: '66'.repeat(32),
  runVault: VAULT,
  required: 2n,
  asset: GBP,
  path: PATH
});

/** The circuit argument at place `i`, read as the type the circuit declares, or a refusal naming the place. */
export const bigintAt = (args: readonly unknown[], i: number): bigint => {
  const v = args[i];
  if (typeof v !== 'bigint') throw new Error(`the circuit's argument ${i} is not a number`);
  return v;
};
export const bytesAt = (args: readonly unknown[], i: number): Uint8Array => {
  const v = args[i];
  if (!(v instanceof Uint8Array)) throw new Error(`the circuit's argument ${i} is not bytes`);
  return v;
};
const isCoin = (u: unknown): u is Omit<SpentCoin, 'mt_index'> =>
  typeof u === 'object' &&
  u !== null &&
  Reflect.get(u, 'nonce') instanceof Uint8Array &&
  Reflect.get(u, 'color') instanceof Uint8Array &&
  typeof Reflect.get(u, 'value') === 'bigint';
const isPlace = (u: unknown): u is SpentCoin => isCoin(u) && typeof Reflect.get(u, 'mt_index') === 'bigint';
export const coinAt = (args: readonly unknown[], i: number): Omit<SpentCoin, 'mt_index'> => {
  const v = args[i];
  if (!isCoin(v)) throw new Error(`the circuit's argument ${i} is not a coin`);
  return v;
};
export const placesAt = (args: readonly unknown[], i: number): SpentCoin[] => {
  const v = args[i];
  if (!Array.isArray(v) || !v.every(isPlace)) throw new Error(`the circuit's argument ${i} is not a list of notes`);
  return v;
};

/** A note the harness seeds, or the chain holds, in the one test token. */
interface Held {
  nonce: string;
  value: bigint;
}

/** What the chain, the pool, the journals and the calls do in one harness; each option left out is the ordinary case. */
export interface FakeChainOptions {
  notes?: Held[];
  /** What the fake contract's witnesses do. Defaults to asking for a note. */
  asksForANote?: boolean;
  throws?: string;
  /** What the chain holds for this vault: no state, a failing read, a state with no notes set, or exactly these notes. */
  chain?: 'unreadable' | 'read-throws' | 'no-notes-field' | Held[];
  /** The vault's own retired mark as the chain holds it; unset, the vault was never retired. */
  retired?: boolean;
  /** What the payout's own result says the vault kept: no Zswap state, nothing coming back, or a coin off by one. */
  reads?: 'absent' | 'none' | 'wrong-value';
  /** The store already holds a pool for this vault, so `create` must refuse. */
  poolExists?: boolean;
  /** A pool that cannot be reached at all, as a vault holding only public money has. */
  poolThrows?: boolean;
  /** Where a private payment writes its attempt: a remembering journal, none (refused by name), or one whose write throws. */
  journal?: 'none' | 'refuses';
  /** Where a private deposit files its coin, in the same three shapes as `journal`, remembered in `depositsJournalled`. */
  depositJournal?: 'none' | 'refuses';
  /** 'none': the chain holds no deposit key for the vault's current secret. */
  depositKey?: 'none';
  /** The vault's public balance as its contract state carries it (1,000 of NIGHT when left out), or a way of not having one. */
  publicBalances?:
    'no-provider' | 'unreadable' | 'read-throws' | 'no-balance' | 'not-a-map' | 'bad-row' | [string, bigint][];
  /** What the chain's events say: unreadable, one place later, a question never answered, or a note named by no hash. */
  events?: 'unreadable' | 'moved' | 'unaskable' | 'no-hash-named';
  /** Seeded notes that record no creating transaction, as notes written before it was kept. */
  noCreatingTransaction?: boolean;
  /** Another process writes this note into the pool while the call is proved; `THE_DEPOSITED_NONCE` names the deposit's coin. */
  anotherWriterAddsDuringTheCall?: Held;
  /** Another writer files the next version between a write's own load and its save, this many times running. */
  poolRaceLostTimes?: number;
  /** Another writer lands while the deposit asks the chain; it REPLACES `stored`, since `load` hands back its array. */
  anotherWriterAddsDuringTheChainRead?: Held;
  /** Another writer replaces the pool with exactly these notes while the call is proved, and advances the version. */
  poolBecomesDuringTheCall?: Held[];
  /** What the finalised deposit reports: both names, only the identifier, neither, or the hash as the identifier. */
  depositResult?: 'no-hash' | 'nothing-to-go-on' | 'hash-shaped-identifier';
  /** What a finalised private payment reports about its own transaction, in the first three of those shapes. */
  payoutResult?: 'no-hash' | 'nothing-to-go-on';
  /** The chain's events do not carry this deposit's note, as when the identifier is somebody else's transaction. */
  chainDoesNotFileTheNote?: boolean;
  /** How the DEPLOYED vault's ledger is shaped. Defaults to what this build makes. */
  ledgerSlots?: readonly string[];
  /** The pool and both journals are kept in a real store; every load and save is mirrored so the chain still follows it. */
  keptIn?: { pool: NotePool; payments: PaymentJournal; deposits: DepositJournal };
}

export function harness(opts: FakeChainOptions = {}) {
  let stored: VaultNotes = {
    notes: (opts.notes ?? [{ nonce: '01'.repeat(32), value: 1_000n }]).map((n) => ({
      nonce: n.nonce,
      token: GBP,
      value: n.value,
      ...(opts.noCreatingTransaction ? {} : { createdIn: SEEDED_TX })
    }))
  };
  /* Versioned, refusing a write built on an older read, as `SealedNotePool.save` does. */
  let version = 1;
  const seeded = stored.notes.map((n, i) => ({ coin: n, hash: SEEDED_TX, index: seededIndex(i) }));
  const produced: { coin: { nonce: string; token: string; value: bigint }; hash: string; index: bigint }[] = [];
  const eventReads: CreatingTransaction[] = [];
  const spentCoins: SpentCoin[] = [];
  /** Every nonce secret the fake's payout was handed, as hex, in order. */
  const secretsRead: string[] = [];
  let payouts = 0;
  eventsInUse = {
    eventsOf: async (tx) => {
      eventReads.push(tx);
      const during = opts.anotherWriterAddsDuringTheChainRead;
      if (during) {
        stored = {
          notes: [...stored.notes, { nonce: during.nonce, token: GBP, value: during.value, createdIn: SEEDED_TX }]
        };
        version += 1;
      }
      if (opts.events === 'unreadable') throw new NoteIndexUnreadable('the indexer is not answering');
      if (opts.events === 'unaskable') throw new NoteIndexUnaskable('the indexer will not take this question');
      /* By either name: a deposit whose result carried no hash asks by its identifier, and the chain answers with the hash. */
      const named =
        'hash' in tx
          ? tx.hash
          : tx.identifier === DEP_ID
            ? DEP_TX
            : (Array.from({ length: payouts }, (_, i) => i + 1).find((k) => payId(k) === tx.identifier) ?? 0) > 0
              ? payHash(Array.from({ length: payouts }, (_, i) => i + 1).find((k) => payId(k) === tx.identifier)!)
              : '';
      /* The events still describe this note when what the chain puts on them is not a transaction hash. */
      const hash = opts.events === 'no-hash-named' ? '0x' : named;
      const out: ServedEvent[] = [
        /* Another output of the same transaction, owned by nobody, to be passed over. */
        { transactionHash: hash, details: { tag: 'zswapOutput', commitment: 'ee'.repeat(32), mtIndex: 0n } }
      ];
      for (const o of [...seeded, ...produced].filter((x) => x.hash === named)) {
        out.push({
          transactionHash: hash,
          details: {
            tag: 'zswapOutput',
            commitment: await vaultNoteCommitment(o.coin, VAULT),
            contract: VAULT,
            mtIndex: opts.events === 'moved' ? o.index + 1n : o.index
          }
        });
      }
      return out;
    }
  };
  const saves: VaultNotes[] = [];
  const creates: VaultNotes[] = [];
  let exists = opts.poolExists ?? true;
  let racesLeftToLose = opts.poolRaceLostTimes ?? 0;
  const keptIn = opts.keptIn;
  const watched: NotePool | undefined = keptIn && {
    load: async (a) => {
      const r = await keptIn.pool.load(a);
      stored = { notes: r.notes };
      version = r.readAt.version;
      return r;
    },
    save: async (a, n, builtOn) => {
      await keptIn.pool.save(a, n, builtOn);
      stored = { notes: n.notes };
      version = builtOn.version + 1;
      saves.push(n);
    },
    create: async (a, n) => {
      await keptIn.pool.create(a, n);
      exists = true;
      stored = { notes: n.notes };
      version = 1;
      creates.push(n);
    }
  };
  const pool: NotePool = watched ?? {
    load: async () => ({ notes: stored.notes, readAt: { vault: VAULT, version } }),
    save: async (a, n, builtOn) => {
      if (builtOn.version !== version) throw new VaultPoolAdvancedSinceRead(a, builtOn.version, version);
      /* Two writers whose copies were both current, both filing the next version: the store's claim refuses the loser. */
      if (racesLeftToLose > 0) {
        racesLeftToLose -= 1;
        version += 1; // the other writer's version is now filed
        throw new VaultPoolVersionAlreadyFiled(a, builtOn.version + 1);
      }
      stored = n;
      version += 1;
      saves.push(n);
    },
    /* Mirrors `SealedNotePool.create`'s refusal, so a lost record is never answered with an empty treasury. */
    create: async (a, n) => {
      if (exists) throw new Error(`${a} already has a note pool`);
      exists = true;
      stored = n;
      creates.push(n);
    }
  };

  /* A pool nobody can reach, for the vault that never needed one; each method names the verb reached for. */
  const refusesEverything: NotePool = {
    load: async () => {
      throw new Error('the note pool was LOADED on a path that has none');
    },
    save: async () => {
      throw new Error('the note pool was SAVED on a path that has none');
    },
    create: async () => {
      throw new Error('the note pool was CREATED on a path that has none');
    }
  };

  const calls: { circuit: string; args: unknown[]; ctx: CallContext }[] = [];
  const looksLikeContext = (u: unknown): u is CallContext =>
    typeof u === 'object' && u !== null && typeof Reflect.get(u, 'getAdditionalMappings') === 'function';

  /* The SDK reads the context from position zero and hands the rest to the circuit, so anything else is refused. */
  const dispatch =
    (circuit: string, expectedArity: number) =>
    (...raw: unknown[]): { ctx: CallContext; args: unknown[] } => {
      const [ctx] = raw;
      if (!looksLikeContext(ctx)) {
        throw new Error(
          `${circuit} was called without a transaction context first. midnight-js reads the ` +
            'context from position 0 and nowhere else, so the encryption mapping would be ' +
            'dropped and this would be an extra circuit argument.'
        );
      }
      const args = raw.slice(1);
      if (args.length !== expectedArity) {
        throw new Error(`${circuit} takes ${expectedArity} argument(s), got ${args.length}`);
      }
      return { ctx, args };
    };

  /* A payout's result in its decoded form, with both outputs a payment has, so a reader that ignores `is_left` fails. */
  const payoutResult = (coin: { value: bigint }, amount: bigint, recipient: string, further: { value: bigint }[]) => {
    /* What the vault spends: the note offered, and every live further place the call carried. */
    const kept = coin.value + further.reduce((t, c) => t + c.value, 0n) - amount;
    const outputs: unknown[] = [
      {
        recipient: { is_left: true, left: recipient, right: '' },
        coinInfo: { nonce: 'e0'.repeat(32), type: GBP, value: amount }
      }
    ];
    if (opts.reads !== 'none' && kept > 0n) {
      outputs.push({
        recipient: { is_left: false, left: '', right: VAULT },
        /* A nonce no derivation produces, so a client that derived it again would fail every assertion on it. */
        coinInfo: { nonce: 'ab'.repeat(32), type: GBP, value: opts.reads === 'wrong-value' ? kept + 1n : kept }
      });
    }
    payouts += 1;
    const hash = payHash(payouts);
    if (kept > 0n) {
      produced.push({ coin: { nonce: 'ab'.repeat(32), token: GBP, value: kept }, hash, index: 90n + BigInt(payouts) });
    }
    return {
      public:
        opts.payoutResult === 'no-hash'
          ? { txId: payId(payouts) }
          : opts.payoutResult === 'nothing-to-go-on'
            ? { txId: 'tx_pay' }
            : { txId: 'tx_pay', txHash: hash },
      private: opts.reads === 'absent' ? {} : { nextZswapLocalState: { outputs } }
    };
  };

  /* A direct write to the store, as another process's `save` would land. */
  const anotherWriter = (deposited?: string): void => {
    const becomes = opts.poolBecomesDuringTheCall;
    if (becomes) {
      stored = { notes: becomes.map((n) => ({ nonce: n.nonce, token: GBP, value: n.value, createdIn: SEEDED_TX })) };
      version += 1;
    }
    const added = opts.anotherWriterAddsDuringTheCall;
    if (!added) return;
    const nonce = added.nonce === THE_DEPOSITED_NONCE && deposited !== undefined ? deposited : added.nonce;
    stored = { notes: [...stored.notes, { nonce, token: GBP, value: added.value, createdIn: SEEDED_TX }] };
    version += 1;
  };

  /* The fake deployed vault's circuits, calling the witnesses the client bound as the real ones do. */
  const circuitsOver = (witnesses: Witnesses<unknown>): Record<string, Circuit> => ({
    deposit: async (...raw) => {
      const { ctx, args } = dispatch('deposit', 3)(...raw);
      calls.push({ circuit: 'deposit', args, ctx });
      const made = coinAt(args, 0);
      anotherWriter(toHex(made.nonce));
      /* The chain files the note this deposit made, so the deposit's own check of its events can pass. */
      if (!opts.chainDoesNotFileTheNote) {
        produced.push({
          coin: { nonce: toHex(made.nonce), token: toHex(made.color), value: made.value },
          hash: DEP_TX,
          index: 777n
        });
      }
      if (opts.depositResult === 'nothing-to-go-on') return { public: {} };
      if (opts.depositResult === 'hash-shaped-identifier') return { public: { txId: DEP_TX } };
      if (opts.depositResult === 'no-hash') return { public: { txId: DEP_ID } };
      return { public: { txId: DEP_ID, txHash: DEP_TX } };
    },
    /* `depositUnshielded(token, amount)`: no coin and no note, so nothing local is recorded. */
    depositUnshielded: async (...raw) => {
      const { ctx, args } = dispatch('depositUnshielded', 2)(...raw);
      calls.push({ circuit: 'depositUnshielded', args, ctx });
      if (opts.throws) throw new Error(opts.throws);
      return { public: { txId: 'tx_dep_public' } };
    },
    /* `payoutUnshielded`: run, recipient, token, amount, blinding; it reads no witness and returns no Zswap state. */
    payoutUnshielded: async (...raw) => {
      const { ctx, args } = dispatch('payoutUnshielded', 5)(...raw);
      calls.push({ circuit: 'payoutUnshielded', args, ctx });
      if (opts.throws) throw new Error(opts.throws);
      return { public: { txId: 'tx_pay_public' } };
    },
    payout: async (...raw) => {
      const { ctx, args } = dispatch('payout', 6)(...raw);
      calls.push({ circuit: 'payout', args, ctx });
      anotherWriter();
      if (opts.throws) throw new Error(opts.throws);
      if (opts.asksForANote === false) return { public: { txId: 'tx_pay' } };
      /* 0 run, 1 recipient, 2 token, 3 amount, 4 blinding, 5 further notes; the secret is asked for before a note. */
      const [, secret] = witnesses.nonceSecret(contextOf());
      secretsRead.push(toHex(secret));
      const amount = bigintAt(args, 3);
      const [, coin] = witnesses.noteToSpend(contextOf(), Buffer.from(GBP, 'hex'), amount);
      const further = placesAt(args, 5).filter((c) => c.value > 0n);
      spentCoins.push(coin, ...further);
      return payoutResult(coin, amount, toHex(bytesAt(args, 1)), further);
    }
  });

  /* Which notes the chain holds, as commitments made with the contract's own pure circuits. */
  const chainNotesOf = (): Uint8Array[] => {
    const source = Array.isArray(opts.chain)
      ? opts.chain.map((n) => ({ nonce: n.nonce, token: GBP, value: n.value, index: 0n }))
      : stored.notes;
    const vault = Uint8Array.from(Buffer.from(VAULT, 'hex'));
    return source.map((n) => {
      const coin = {
        nonce: Uint8Array.from(Buffer.from(n.nonce, 'hex')),
        color: Uint8Array.from(Buffer.from(n.token, 'hex')),
        value: n.value
      };
      return vaultCircuits.heldCommitmentOf(coin, vaultCircuits.noteBlindingOf(vault, coin));
    });
  };

  /* `ContractState.balance`: a Map keyed by token-type objects, the fee token among them; a missing map is never zero. */
  const unshielded = (raw: string) => ({ tag: 'unshielded', raw });
  const balanceOf = (): unknown => {
    if (opts.publicBalances === 'not-a-map') return [{ tokenType: NIGHT, balance: 5n }];
    if (opts.publicBalances === 'bad-row') {
      return new Map<unknown, unknown>([
        [unshielded(NIGHT), 5n],
        [unshielded(NIGHT), '7']
      ]);
    }
    const rows: [string, bigint][] = Array.isArray(opts.publicBalances) ? opts.publicBalances : [[NIGHT, 1_000n]];
    return new Map<unknown, unknown>([[{ tag: 'dust' }, 3n], ...rows.map(([raw, v]) => [unshielded(raw), v] as const)]);
  };

  /* The vault's circuits as its operations name them, beside the ledger the generated reader decodes. */
  const chainState = async (): Promise<Record<string, unknown> | null> => {
    if (opts.chain === 'read-throws') throw new Error('indexer said no');
    if (opts.chain === 'unreadable') return null;
    const operations = () => [...VAULT_CIRCUITS];
    if (opts.chain === 'no-notes-field') {
      /* The right shape with no notes set, so the reader fails to decode it rather than the shape gate refusing it. */
      return { operations, data: { ...shapedLike(CANONICAL_SLOTS), account: { bytes: new Uint8Array(32) } } };
    }
    const held = chainNotesOf().map(toHex);
    return {
      operations,
      data: {
        ...shapedLike(opts.ledgerSlots ?? CANONICAL_SLOTS),
        account: { bytes: Uint8Array.from(Buffer.from(VAULT, 'hex')) },
        notes: {
          member: (c: Uint8Array) => held.includes(toHex(c)),
          size: () => BigInt(held.length)
        },
        nonceCommitment: DEPOSIT_KEY_AT,
        depositKeys: {
          member: (c: Uint8Array) => opts.depositKey !== 'none' && toHex(c) === toHex(DEPOSIT_KEY_AT),
          lookup: () => DEPOSIT_KEY
        },
        payments: 0n,
        retired: opts.retired ?? false
      }
    };
  };

  let lastResult: unknown;
  const chain: FakeChain = {
    circuitsOver: (witnesses) =>
      Object.fromEntries(
        Object.entries(circuitsOver(witnesses)).map(([name, run]): [string, Circuit] => [
          name,
          async (...raw) => {
            lastResult = await run(...raw);
            return lastResult;
          }
        ])
      ),
    scopes: [],
    lastResult: () => lastResult
  };

  const providers = async () => {
    const handed = providersAnswering<Vault<unknown>>({
      zkConfigProvider: {
        getVerifierKeys: async (ids) => ids.map((id) => [id, createVerifierKey(new TextEncoder().encode(`vk:${id}`))])
      },
      publicDataProvider:
        opts.publicBalances === 'no-provider'
          ? {}
          : {
              queryContractState: async () =>
                served(
                  await (async () => {
                    if (opts.publicBalances === 'read-throws') throw new Error('indexer said no');
                    if (opts.publicBalances === 'unreadable') return null;
                    const state = await chainState();
                    if (state === null || opts.publicBalances === 'no-balance') return state;
                    return { ...state, balance: balanceOf() };
                  })()
                )
            }
    });
    chains.set(handed, chain);
    return handed;
  };

  /* Each entry notes how many calls had been made when it was written: an attempt written after the call closes nothing. */
  const journalled: (PaymentAttempt & { callsMadeSoFar: number })[] = [];
  const journal: PaymentJournal = {
    record: async (_vault, attempt) => {
      if (opts.journal === 'refuses') throw new Error('the journal cannot be written');
      journalled.push({ ...attempt, callsMadeSoFar: calls.length });
    }
  };
  const depositsJournalled: (DepositAttempt & { callsMadeSoFar: number; savesMadeSoFar: number })[] = [];
  const depositJournal: DepositJournal = {
    file: async (_vault, coin, attemptedAt) => {
      if (opts.depositJournal === 'refuses') throw new Error('the deposit journal cannot be written');
      const attempt = { coin, attemptedAt };
      depositsJournalled.push({ ...attempt, callsMadeSoFar: calls.length, savesMadeSoFar: saves.length });
      return attempt;
    }
  };
  const ledger = new VaultLedger(
    SETTINGS,
    aSponsorRefusing('the vault client pays no fee of its own'),
    providers,
    UNBOUND_VAULT,
    opts.poolThrows ? refusesEverything : pool,
    VAULT_ARTEFACTS,
    keptIn ? keptIn.payments : opts.journal === 'none' ? undefined : journal,
    keptIn ? keptIn.deposits : opts.depositJournal === 'none' ? undefined : depositJournal
  );

  return {
    ledger,
    calls,
    saves,
    creates,
    scopes: chain.scopes,
    eventReads,
    spentCoins,
    secretsRead,
    journalled,
    depositsJournalled,
    current: () => stored,
    /** The nonce the first deposit call's coin took. */
    depositedNonce: () =>
      toHex(
        coinAt(
          itemAt(
            calls.filter((c) => c.circuit === 'deposit'),
            0
          ).args,
          0
        ).nonce
      )
  };
}
