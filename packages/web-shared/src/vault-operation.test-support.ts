/** The doubles and readings the vault tests share: one company, its vault, its service and its builder. */
import { schnorr } from '@noble/curves/secp256k1.js';
import { identityFromSecret } from 'midnight-identity';
import { committeeKeyFor } from 'midnight-identity/profile/committee-key';
import { seatBarOf } from 'midnight-identity/profile/records-key';
import { ledgerTokenOf } from 'vaults-core/core/assets.js';
import { type Hex, toHex } from 'vaults-core/core/crypto.js';
import { approverRosterFrom, EVERY_RIGHT } from 'vaults-core/core/vault-approvers.js';
import {
  openNonceSecrets,
  recordsKeypairFrom,
  startNonceSecret,
  startNonceSecretAgain
} from 'vaults-core/midnight/company-nonce-secret.js';
import { INTENT_LIFETIME_MS } from 'vaults-core/midnight/intent-lifetime.js';
import { vaultNoteCommitment } from 'vaults-core/midnight/note-index.js';
import type {
  PrivatePaymentOnTheWire,
  PrivatePaymentOrderOnTheWire
} from 'vaults-core/midnight/private-payment-wire.js';
import type { WireRecord } from 'vaults-core/midnight/sealed-record-wire.js';
import type { Committee } from 'vaults-core/midnight/vault-committee.js';
import { PaymentJournalInStore } from 'vaults-core/midnight/vault-journal.js';
import type { Note } from 'vaults-core/midnight/vault-notes.js';
import { MemorySealedPoolStore, SealedNotePool, type SealedPool } from 'vaults-core/midnight/vault-pool.js';
import { type ASeat, aSeat, readerOf } from 'vaults-core/testing/a-seat-that-opens-its-own-copy.js';
import { registryWithTestPrivateForms, TEST_TOKEN } from 'vaults-core/testing/assets.js';
import { accountAddressFrom, companyLabelFrom } from 'vaults-core/testing/branded-ids.js';

import { proposalsKeptInATest } from './a-vaults-start-proposals.test-support.js';
import type { HandOver } from './hand-over.js';
import type { Kept, KeptOnThisDevice } from './in-flight-on-this-device.js';
import type { LegDoors } from './leg-paid-here.js';
import { aWorkerAnswering } from './testing/a-worker-that-answers-only-what-a-test-hands-it.js';
import { seatOpenedFor } from './testing/directory-seats.js';
import { standIn } from './testing/stand-in.js';
import { theWalletSends } from './testing/the-persons-wallet-sends.js';
import { makingInMemory } from './testing/vaults-made-in-memory.js';
import { confirmPayment, type EventOnTheWire, notesForPayment, poolAfterPayment } from './vault-builder.js';
import type { SecretReaderSources, VaultChainView } from './vault-doors.js';
import type { PaymentInFlight, PaymentsInFlight } from './vault-payment-in-flight.js';
import type { DepositDoors } from './vault-private-deposit.js';
import type { SecretRunOnTheWire } from './vault-secret-built.js';
import type { VaultService } from './vault-service.js';
import type { VaultBuilderClient, VaultOnChainOnTheWire } from './vault-worker-client.js';
import { creatingTransactionOfNote } from './vault-worker-entry.js';

export { standIn };

/** A coin as the worker answers it: every number as decimal digits. */
export const wireOfCoin = (c: { nonce: string; token: string; value: bigint }) => ({
  nonce: c.nonce,
  token: c.token,
  value: c.value.toString()
});
/** A vault as a test's chain holds it: `started` is the worker stand-in's knob, and `retired` is false unless set. */
/** What a test's chain shows of one vault, beside what the page reads of it. */
export interface ShownOfAVault {
  readonly vault: Hex;
  readonly onChain: boolean;
  readonly state?: string;
  readonly notes?: readonly Hex[];
  readonly everCreated?: readonly string[];
  readonly authority?: {
    readonly committee: readonly { tag: string; value: string }[];
    readonly threshold: number;
    readonly counter: string;
    readonly shape: string;
  } | null;
  readonly committee?: Committee | null;
  readonly heldByCommittee?: boolean;
  readonly deployed?: string | null;
  readonly started?: boolean;
  readonly notesFromThisBuild?: boolean;
  readonly notesWhy?: string;
}
/** A test's service, carrying the vault its stand-in indexer shows; the product's own service answers no read of one. */
export type StandInService = VaultService & { chain(vault: string): Promise<TestView> };
export type TestView = VaultChainView & ShownOfAVault & { readonly started?: boolean; readonly retired?: boolean };

/** Wallet key `n`: the x-only public key of a secret made of one repeated byte, a key the chain builds a committee with. */
export const walletKey = (n: number): string =>
  Buffer.from(schnorr.getPublicKey(new Uint8Array(32).fill(n))).toString('hex');

/** A deposit whose test compares no coin kept on the device with those there when the person was asked. */
export const NO_COINS_COMPARED: Pick<DepositDoors, 'kept' | 'coinsBefore'> = {
  kept: { coins: async () => ({ coins: [], unread: 0 }), keep: async () => undefined },
  coinsBefore: new Set()
};

/**
 * Deposits or payments in flight, kept for the length of one test in the clear, one per vault, each changed only
 * under its claim. The sealing is in-flight-on-this-device.ts's, tested in a-deposit-in-flight-stays-in-this-browser.test.ts.
 */
export let claims = 0;
export const inFlightInMemory = <T>(kept = new Map<string, Kept<T>>()): KeptOnThisDevice<T> => ({
  get: async (v) => kept.get(v) ?? null,
  claim: async (v, d) => {
    if (kept.has(v)) return null;
    claims += 1;
    kept.set(v, { ...d, claim: `claim-${claims}` });
    return `claim-${claims}`;
  },
  reclaim: async (v, c, d) => {
    if (kept.get(v)?.claim !== c) return null;
    claims += 1;
    kept.set(v, { ...d, claim: `claim-${claims}` });
    return `claim-${claims}`;
  },
  update: async (v, c, d) => {
    if (kept.get(v)?.claim === c) kept.set(v, { ...d, claim: c });
  },
  forget: async (v, c) => {
    if (kept.get(v)?.claim === c) kept.delete(v);
  },
  change: async (v, decide) => {
    const next = decide(kept.get(v) ?? null);
    claims += 1;
    if (next === null) kept.delete(v);
    else kept.set(v, { ...next, claim: `claim-${claims}` });
  }
});

/*
 * The order a signer's device runs, with the service and the builder stood in; the same order against the ledger's own
 * state machine is `contracts/test/a-company-vault-from-the-page.test.ts`.
 */
export const VAULT = 'ab'.repeat(32);

/** Calls as the ledger's reader reads them: each in one intent, as a claim names it, claiming no other call. */
export const asTheLedgerReads = (calls: readonly { address: string; entryPoint: string; segments: number[] }[]) => ({
  calls,
  claims: [
    calls.map((c) => ({ address: c.address, circuit: c.entryPoint, named: `${c.address}/${c.entryPoint}`, claims: [] }))
  ]
});
/* The company's account, and the label it carries. */
export const ACCOUNT = accountAddressFrom('c0'.repeat(32));
export const LABEL = companyLabelFrom(`co_${'c1'.repeat(32)}`);
/* Ada's seat as her seating device made it: its leaf commits to her wallet key for the company, and its opening shows that. */
export const ADAS = seatOpenedFor(
  committeeKeyFor(identityFromSecret(new Uint8Array(32).fill(1)), LABEL) as { tag: string; value: string },
  1
);
/** Ada's seat: its leaf, the one her directory entry opens, is her signer id, and her device holds the opener of her own copies, as her wallet hands it. */
export const ADA = aSeat(4, ADAS.seat);
export const committee = { committee: [{ tag: 'schnorr', value: walletKey(0x11) }], threshold: 1 };
/*
 * The company as a device counts it for the vault check, beside the pacing every operation takes: three seats with
 * every right and one approval needed, so no vault here is left short.
 */
export const nobodyShort = {
  approvers: async () =>
    approverRosterFrom({
      threshold: 1,
      vaultThresholds: [],
      seated: ['e1', 'e2', 'e3'].map((leaf) => ({ leaf, rights: EVERY_RIGHT })),
      adoptedVaults: [],
      companyWide: 'cc'.repeat(32)
    }),
  vaultName: (v: string) => v
};
export const pacing = { sleep: async (): Promise<void> => undefined, waitMs: 3, everyMs: 1, ...nobodyShort };
/** The indexer a door names when a test gives none of its own: the chain of the stand-in service made last. */
export const CURRENT_CHAIN = 'https://indexer.current.example/api/v3/graphql';
/*
 * The vault's company account as the signer's own wallet reads it: an account that has adopted the vault. A test about
 * a vault that is not the company's hands its own.
 */
export const walletReadsTheVault = {
  account: ACCOUNT,
  /* The indexer the wallet names, behind which stands the chain of the stand-in service made last (`serviceFrom`). */
  indexer: async () => ({ indexerUri: CURRENT_CHAIN, indexerWsUri: 'wss://indexer.current.example/ws' }),
  onChain: async (v: string) => ({
    holders: {
      committee: [{ tag: 'schnorr', value: walletKey(0x11) }],
      threshold: 1,
      seats: ['4a'.repeat(32)],
      approvals: 1,
      vaultThresholds: [],
      policyBar: null,
      seatBar: seatBarOf(1, null),
      /* Asked of the account itself, before a vault is made: it holds none yet. */
      adoptedVaults: v === ACCOUNT ? [] : [v],
      founding: '4a'.repeat(32),
      foundingCommittee: [{ tag: 'schnorr', value: walletKey(0x11) }]
    }
  })
};
/* Stand-in ledger parameters: the header the ledger writes them under, and nothing a ledger could read. */
export const PARAMS = btoa('midnight:ledger-parameters[v8]:stand-in');
export const view = (over: Partial<TestView>): TestView => ({
  vault: VAULT,
  onChain: true,
  committee,
  deployed: 'D',
  ...over
});
/*
 * Each stand-in service's chain, which the stand-in builder's `vaultOnChain` reads at the indexer a door names, as the
 * worker would; the read of a real ledger state is `vault-on-chain-here.test.ts`'s.
 */
export const chains = new Map<string, (vault: string) => Promise<TestView>>();
/*
 * What a step is built on and judged by behind each stand-in indexer: one block's view, a transaction's events and the
 * vault's own history. The read of a real indexer's answers is `vault-on-chain-here.test.ts`'s.
 */
export interface ChainBehind {
  payoutState(vault: string): Promise<{
    vault: string;
    account: string;
    blockHash: string;
    vaultState: string;
    zswapState: string;
    parameters: string;
    accountState: string;
  }>;
  events(vault: string, transactionHash: string): Promise<{ events: EventOnTheWire[] }>;
  createdBy(vault: string, commitment: string): Promise<{ transactionHash: string; events: EventOnTheWire[] } | null>;
}
export const behind = new Map<string, ChainBehind>();
export const behindOf = new WeakMap<VaultService, ChainBehind>();
export const nothingBehind = (uri: string): ChainBehind => {
  const none = async (): Promise<never> => {
    throw new Error(`the stand-in has no chain behind ${uri}`);
  };
  return { payoutState: none, events: none, createdBy: none };
};
export const indexerOf = (service: StandInService) => {
  const uri = `https://indexer-${chains.size + 1}.example/api/v3/graphql`;
  chains.set(uri, (v) => service.chain(v));
  behind.set(uri, behindOf.get(service) ?? nothingBehind(uri));
  return async () => ({ indexerUri: uri, indexerWsUri: `wss://indexer-${chains.size}.example/api/v3/graphql/ws` });
};
export const behindAt = (i: { indexerUri: string }): ChainBehind =>
  behind.get(i.indexerUri) ?? nothingBehind(i.indexerUri);
/** A service, and the indexer door that names its chain. */
export const hereAndThere = (service: StandInService) => ({ service, indexer: indexerOf(service) });
/** The same doors with the service's own answer about the vault refused, and every time it is asked counted. */
export const theServiceNeverAsked = <D extends { service: VaultService }>(d: D, asked: { n: number }): D => ({
  ...d,
  service: {
    ...d.service,
    chain: async () => {
      asked.n += 1;
      throw new Error('the service was asked what the vault holds');
    }
  }
});
/** The time of the block a stand-in read made at one block is of, unless its view names another. */
export const THE_CHAINS_TIME = 1_800_000_000_000;
/** The same views, each dated by a block at `ms`. */
export const datedAt = (ms: number, ...views: TestView[]): TestView[] => views.map((v) => ({ ...v, blockTime: ms }));
export const wireOf = (v: TestView): VaultOnChainOnTheWire =>
  !v.onChain
    ? { onChain: false }
    : {
        onChain: true,
        state: v.state ?? '',
        ...(v.notes === undefined ? {} : { notes: v.notes }),
        notesFromThisBuild: v.notesFromThisBuild ?? true,
        ...(v.notesWhy === undefined ? {} : { notesWhy: v.notesWhy }),
        ...(v.nonceCommitment === undefined ? {} : { nonceCommitment: v.nonceCommitment }),
        ...(v.splitJournal === undefined ? {} : { splitJournal: v.splitJournal }),
        everCreated: v.everCreated ?? [],
        account: ACCOUNT,
        started: v.started === true,
        retired: v.retired === true,
        circuits: null,
        accountCircuits: null
      };
export const readOnTheDevice = async (i: {
  vault: string;
  atABlock?: true;
  indexer: { indexerUri: string };
}): Promise<VaultOnChainOnTheWire> => {
  const chain = chains.get(i.indexer.indexerUri);
  if (chain === undefined) throw new Error(`the stand-in has no chain behind ${i.indexer.indexerUri}`);
  const at = await chain(i.vault);
  const read = wireOf(at);
  return read.onChain && i.atABlock === true ? { ...read, blockTime: at.blockTime ?? THE_CHAINS_TIME } : read;
};
/* A pool opened outside a vault's start, where nobody is approved: there are no readers to check. */
export const nothingToCheck = async (): Promise<void> => undefined;

/** The account's sealing keys as a worker reads them: each seat's key that `published` holds, null for any other. */
export const sealingKeysOf =
  (...published: ASeat[]) =>
  async (_state: string, seats: readonly string[]): Promise<(string | null)[]> =>
    seats.map((s) => {
      const k = published.find((p) => p.seat === s.toLowerCase());
      return k === undefined ? null : toHex(k.sealingKey);
    });

/** The events a landed payment has, by its hash; a test fills this in when its payment lands. */
export const paymentEvents = new Map<
  string,
  { transactionHash: string; details: { tag: string; commitment?: string; contract?: string; mtIndex?: string } }[]
>();
/*
 * What the chain says of a transaction this device holds, by the stand-in builder's name for it; a test fills it in
 * when its payment lands or is refused, and one not listed is not seen.
 */
export const ownOnChain = new Map<
  string,
  { of: 'landed' | 'refused'; transactionHash: string } | { of: 'not-known'; why: string }
>();
/** A secret run as the worker hands it back, empty but for the one copy it names. */
const aRunOfOneCopy = (): SecretRunOnTheWire => ({
  vault: '',
  previous: '',
  commitment: '',
  copiesRoot: '',
  count: '0',
  edge: [],
  details: '',
  nonce: '',
  salt: '',
  asset: '',
  root: '',
  payees: '0',
  path: [],
  copies: [{ reader: '40'.repeat(32), parts: [], path: [] }]
});
/** How many coins the stand-in chain has named, across every stand-in builder. */
let coinsNamed = 0;
export const builder = (log: string[]): VaultBuilderClient => ({
  /* Nobody is paid until a test says so. */
  lineAtABlock: async () => ({ paid: false, notes: [] }),
  /* What a governance proposal is called, and the value a company-wide run names: no vault operation asks either. */
  proposalIdentity: async () => {
    throw new Error('a vault operation never names a governance proposal');
  },
  vouchedRunIdentity: async () => {
    throw new Error('a vault operation never asks what a run vouches for');
  },
  companyWide: async () => {
    throw new Error('a vault operation never asks what a company-wide run names');
  },
  spendingPolicyKeys: async () => {
    throw new Error("a vault operation never asks for a spending policy's keys");
  },
  spendingPolicyKeysOfEach: async () => {
    throw new Error("a vault operation never asks for a spending policy's keys");
  },
  policyBarKey: async () => {
    throw new Error("a vault operation never asks for the policy bar's key");
  },
  retiredSeatKeys: async () => {
    throw new Error('a vault operation never asks where a retirement is recorded');
  },
  clearRun: async () => {
    throw new Error('a vault operation never charges a run to its period');
  },
  runCharged: async () => {
    throw new Error('a vault operation never asks whether a run is charged');
  },
  lastRecovery: async () => {
    throw new Error("a vault operation never asks for the account's latest recovery");
  },
  anchorHeads: async () => {
    throw new Error('a vault operation never reads the record anchor');
  },
  anchorTag: async () => {
    throw new Error("a vault operation never anchors the company's records");
  },
  seatOpenings: async () => {
    throw new Error('a vault operation never reads whose anchor is whose');
  },
  /* The account as Ada's seat published it: her sealing key, and none for any other seat. */
  sealingKeys: sealingKeysOf(ADA),
  recoverAnchor: async () => {
    throw new Error("a vault operation never recovers the company's records");
  },
  accountCallChain: async () => {
    throw new Error('a vault operation reads both contracts at one block, never the account alone');
  },
  anchorsOnChain: async () => {
    throw new Error("a vault operation never reads the account's anchors");
  },
  roundsOnChain: async () => {
    throw new Error("a vault operation never reads where the company's proposals stand");
  },
  paidLeaves: async () => {
    throw new Error('a vault operation never reads which payments the account records');
  },
  runsOutrun: async () => {
    throw new Error('a vault operation never reads which runs a removal has outrun');
  },
  invitedSeats: async () => {
    throw new Error('a vault operation never reads which seat an invitation took');
  },
  seatInvited: async () => {
    throw new Error('a vault operation never takes a seat');
  },
  sealToSeat: async () => {
    throw new Error('a vault operation never seals a pay key to a seat');
  },
  payKeyWraps: async () => {
    throw new Error("a vault operation never reads the pay key's wraps");
  },
  payKeyCommitmentOf: async () => {
    throw new Error('a vault operation never commits to a pay key');
  },
  payKeyLinkedFrom: async () => {
    throw new Error('a vault operation never opens a pay key link');
  },
  anchor: async () => {
    throw new Error("a vault operation never anchors the company's records");
  },
  bornHeldVault: async (i) => {
    log.push(
      `build vault held by ${i.holders.committee.map((k) => k.value.slice(0, 2)).join(',')} at ${i.holders.threshold}`
    );
    return { vault: VAULT, tx: 'D', landsBy: THE_CHAINS_TIME + INTENT_LIFETIME_MS };
  },
  /* The stand-in reads every deploy as born held; a test about one that was not hands its own. */
  vaultAsDeployed: async (i) => {
    const at =
      (i.indexer as typeof i.indexer | null) === null
        ? 'no indexer'
        : i.indexer.indexerUri === CURRENT_CHAIN
          ? "the wallet's indexer"
          : i.indexer.indexerUri;
    if (i.holders !== 'at-its-deploy')
      log.push(`read the deploy at ${at} against ${i.holders.committee.length} key(s)`);
    return { refusal: null };
  },
  /* Each ask names a new coin, as a fresh sender does, in a vault with no signer removed; a test about another count hands its own. */
  depositCoin: async (i) => ({
    coin: {
      nonce: `${'ee'.repeat(28)}${(coinsNamed += 1).toString(16).padStart(8, '0')}`,
      token: i.money.token,
      value: i.money.value
    },
    sender: '1',
    secretMadeAt: 0,
    removals: 0
  }),
  deposit: async (i) => {
    log.push(`build deposit with ${i.chain.parameters}`);
    return { tx: 'P' };
  },
  /* A built transaction names itself after its bytes and calls this vault's payout once (a merge, `M`, its merge). A step
   * out, whose finished bytes are asked for, lives as long as one is built to; a deposit ends at the start of time. */
  readTransaction: async (i) => ({
    identifiers: [`${i.transaction} named`],
    timeToLive: i.finish === true ? THE_CHAINS_TIME + INTENT_LIFETIME_MS : 0,
    ...(i.finish === true ? { finished: i.transaction } : {}),
    ...asTheLedgerReads([
      { address: VAULT, entryPoint: i.transaction === 'M' ? 'mergeNotes' : 'payout', segments: [1] }
    ]),
    coinsForContracts: [{ contract: VAULT, commitment: 'aa'.repeat(32) }],
    publicTakes: []
  }),
  /* A transaction is looked for by what the stand-in chain says of it; a test about an indexer that fails hands its own. */
  vaultCallOnChain: async (i) => ownOnChain.get(i.transaction) ?? { of: 'not-seen' },
  commitments: async (i) => ({
    output: 'aa'.repeat(32),
    held: i.coin.nonce === 'ee'.repeat(32) ? 'bb'.repeat(32) : `h${i.coin.nonce.slice(1)}`
  }),
  ownSeat: async () => {
    throw new Error('nothing here signs for a seat');
  },
  /* The stand-in vault holds the secret the company's records hold; a test about one it does not hands its own. */
  secretIsTheVaults: async () => true,
  /* The vault's secret set by a run raised before any removal the chain counts. */
  secretSetAt: async () => 0,
  accountPresence: async () => ({ held: true, blockHeight: 1, blockTime: THE_CHAINS_TIME, ttl: null }),
  vaultOnChain: readOnTheDevice,
  vaultsOnChain: async (i) => Promise.all(i.vaults.map((vault) => readOnTheDevice({ ...i, vault }))),
  chainAtOneBlock: async (i) => {
    log.push('read the block here');
    const at = await behindAt(i.indexer).payoutState(i.vault);
    return {
      blockHash: at.blockHash,
      vaultState: at.vaultState,
      zswapState: at.zswapState,
      parameters: at.parameters,
      accountState: at.accountState
    };
  },
  eventsOf: async (i) => {
    log.push(`read events of ${i.transactionHash.slice(0, 2)} here`);
    return [...(await behindAt(i.indexer).events(VAULT, i.transactionHash)).events];
  },
  createdBy: async (i) => behindAt(i.indexer).createdBy(i.vault, i.commitment),
  notesForPayment: async (i) => {
    log.push('choose');
    return notesForPayment(i);
  },
  paymentsFit: async () => {
    throw new Error('a payment out never asks whether a run fits');
  },
  afterPayment: async (i) => poolAfterPayment(i),
  /*
   * A merge keeps one coin worth every note it spent, a payment its change; the stand-in names each with a nonce of its
   * own. The real coins are the vault's, pinned below through the worker and in `vault-batch-and-merge.test.ts`.
   */
  stepKept: async (i) => {
    const held = [i.step.spent, ...(i.step.further ?? [])].reduce((t, n) => t + BigInt(n.value), 0n);
    if (i.step.merge === true) return { nonce: 'e7'.repeat(32), token: i.step.spent.token, value: held.toString() };
    const left = held - BigInt(i.step.amount);
    return left === 0n ? null : { nonce: 'e6'.repeat(32), token: i.step.spent.token, value: left.toString() };
  },
  confirmPayment: async (i) => confirmPayment(i),
  creatingTransaction: async (i) => creatingTransactionOfNote(i),
  payout: async (i) => {
    log.push(
      `build payout spending ${[i.note, ...(i.further ?? []).map((f) => f.note)].map((n) => n.nonce.slice(0, 2)).join('+')} with ${[i.events, ...(i.further ?? []).map((f) => f.events)].map((e) => e.length).join('+')} event(s) at ${i.chain.blockHash}`
    );
    const rest =
      [i.note, ...(i.further ?? []).map((f) => f.note)].reduce((t, n) => t + BigInt(n.value), 0n) -
      BigInt(i.payment.amount);
    return {
      tx: 'O',
      spent: i.note.nonce,
      change: rest === 0n ? null : { nonce: 'cc'.repeat(32), token: i.note.token, value: rest.toString() }
    };
  },
  /* A merge keeps one coin worth every note it spends; the stand-in names it as `stepKept` names a merge's coin. */
  mergeNotes: async (i) => {
    log.push(
      `build merge spending ${i.notes.map((n) => n.note.nonce.slice(0, 2)).join('+')} with ${i.notes.map((n) => n.events.length).join('+')} event(s) at ${i.chain.blockHash}`
    );
    const held = i.notes.reduce((t, n) => t + BigInt(n.note.value), 0n);
    const first = i.notes[0];
    if (first === undefined) throw new Error('a merge spends at least one note');
    return {
      tx: 'M',
      spent: i.notes.map((n) => n.note.nonce),
      kept: { nonce: 'e7'.repeat(32), token: first.note.token, value: held.toString() }
    };
  },
  payoutPublicly: async (i) => {
    log.push(`build public payout of ${i.payment.amount} to ${i.payment.payee} at ${i.chain.blockHash}`);
    return { tx: 'U' };
  },
  /* No step of a start is raised here: the stand-in chain shows every one already done. */
  governedCall: async () => {
    throw new Error('a vault operation asked for a governed call');
  },
  startStanding: async (i) => ({
    standing: {
      adopted: true,
      retired: false,
      everStarted: true,
      removals: 0,
      adoption: {
        proposal: 'a1'.repeat(32),
        payload: 'a2'.repeat(32),
        named: 'a3'.repeat(32),
        salt: 'a4'.repeat(32),
        open: false,
        approvals: 0,
        needed: 1,
        stale: false,
        approvedHere: false
      },
      ...(i.secret === undefined
        ? {}
        : {
            secret: {
              set: true,
              another: false,
              held: '00'.repeat(32),
              landed: [],
              rootIsThisRuns: true,
              run: null,
              written: [true],
              started: true
            }
          })
    },
    ...(i.secret === undefined ? {} : { run: aRunOfOneCopy() })
  }),
  setNonceSecret: async () => {
    throw new Error('a start set a secret the chain already holds');
  },
  writeSecretCopy: async () => {
    throw new Error('a start wrote a copy the chain already holds');
  }
});
/* Who holds the account and the vault, as a signer's own wallet reads them: a company of one, the vault held by it. */
export const walletRead = (
  committeeKey: { tag: string; value: string },
  vaultHeldBy: { tag: string; value: string }[] = [committeeKey],
  seats: string[] = [ADAS.seat]
) => ({
  committee: [committeeKey],
  threshold: 1,
  seats,
  vault: { vault: VAULT, account: ACCOUNT, committee: vaultHeldBy, threshold: 1 }
});
/** What a test's chain does with each call on a vault, or on the account for one, that the person's own wallet sends it. */
export interface VaultCallsTaken {
  vaultDeploy(vault: Hex, tx: string): Promise<unknown>;
  payout(vault: Hex, tx: string): Promise<unknown>;
  merge(vault: Hex, tx: string): Promise<unknown>;
  payoutPublicly(vault: Hex, tx: string): Promise<unknown>;
  deposit(vault: Hex, tx: string): Promise<unknown>;
  depositPublicly(vault: Hex, tx: string): Promise<unknown>;
  startAccountCall(vault: Hex, body: { readonly tx: string; readonly call: string }): Promise<unknown>;
  startSecret(vault: Hex, tx: string): Promise<unknown>;
  startCopy(vault: Hex, tx: string, place: number): Promise<unknown>;
}

/** The steps into and out of a vault, which the person's own wallet sends to a test's chain and no service is asked for. */
export type StepsTaken = Pick<VaultCallsTaken, 'vaultDeploy' | 'payout' | 'merge' | 'payoutPublicly' | 'deposit'>;

/** `over`, noting for each call whether the chain shows what it does just before it is taken, and just after. */
export const lookedAtAround = (over: HandOver, looks: (readonly [boolean, boolean])[]): HandOver => ({
  ...over,
  toChain: async (tx, call, kept, shown) => {
    if (shown === undefined || over.toChain === undefined) throw new Error(`${call.circuit} names no way to be seen`);
    const before = await shown();
    await over.toChain(tx, call, kept, shown);
    looks.push([before, await shown()]);
  }
});

/**
 * The person's own wallet over a test's chain: each call goes to the one of `taken` it is, a raise of a proposal to
 * `raises`; a call the test names nothing for is refused as one nobody expected.
 */
export const theWalletOver = (
  taken: Partial<VaultCallsTaken>,
  raises?: (tx: string) => Promise<void>
): ReturnType<typeof theWalletSends> => {
  let copies = 0;
  return theWalletSends(async (tx, call) => {
    const at = call.contract as Hex;
    const unexpected = (): never => {
      throw new Error(`this test's chain expects no ${call.circuit}`);
    };
    switch (call.kind) {
      case 'payout':
        return (taken.payout ?? unexpected)(at, tx);
      case 'merge':
        return (taken.merge ?? unexpected)(at, tx);
      case 'public-payout':
        return (taken.payoutPublicly ?? unexpected)(at, tx);
      case 'deposit':
        return (taken.deposit ?? unexpected)(at, tx);
      case 'public-deposit':
        return (taken.depositPublicly ?? unexpected)(at, tx);
      case 'vault-secret':
        return (taken.startSecret ?? unexpected)(at, tx);
      case 'vault-copy':
        return (taken.startCopy ?? unexpected)(at, tx, copies++);
      case 'vault-deploy':
        return (taken.vaultDeploy ?? unexpected)(at, tx);
      default:
        return call.circuit === 'propose' && raises !== undefined
          ? raises(tx)
          : (taken.startAccountCall ?? unexpected)(VAULT as Hex, { tx, call: call.circuit });
    }
  });
};

/* Nothing here reads a vault by its ledger: the stand-in worker says how it was born. */
const unreadHere = (): never => {
  throw new Error('no vault is read by its ledger here');
};

/** A wallet's hand-over with a new vault's deploy sent to the test's own chain. */
export const deploysGoTo = (
  over: ReturnType<typeof theWalletSends>,
  taken: Pick<VaultCallsTaken, 'vaultDeploy'>
): ReturnType<typeof theWalletSends> => ({
  ...over,
  toChain: async (tx, call, kept) => {
    await (call.kind === 'vault-deploy' ? taken.vaultDeploy(call.contract as Hex, tx) : over.toChain(tx, call, kept));
  }
});

/** What creating a vault is handed to start it: this signer, their records and their own three. */
export const startDoors = () => {
  const proposals = proposalsKeptInATest({ signingSecret: '11'.repeat(32) as Hex });
  const wrapping = recordsKeypairFrom(new Uint8Array(32).fill(4));
  const s = new Map<WireRecord, MemorySealedPoolStore>();
  return {
    me: {
      signerId: ADA.seat,
      wrappingSecret: wrapping.secret,
      companyKey: new Uint8Array(32).fill(4),
      ownCopy: ADA.open
    },
    myRecordsKey: recordsKeypairFrom(new Uint8Array(32).fill(4)).publicKey,
    records: (r: WireRecord) => s.get(r) ?? s.set(r, new MemorySealedPoolStore()).get(r)!,
    signers: async () => [{ id: ADA.seat, wrappingPublicKey: wrapping.publicKey }],
    material: { signingSecret: '11'.repeat(32), blinding: '22'.repeat(32), scope: '33'.repeat(32) },
    /* The company's proposals the vault's adoption and first secret run are written down in, Ada's seat an admin's. */
    proposals: proposals.doors,
    handOver: theWalletOver({}, proposals.takesRaise),
    making: makingInMemory({ account: () => ACCOUNT, startingLedgerOf: unreadHere }),
    /* Ada's wallet reads her seat as the account's only one, and the vault as the company's. A test of other seats hands its own. */
    secretReaders: {
      company: LABEL,
      committeeKey: committee.committee[0]!,
      read: async () => walletRead(committee.committee[0]!),
      roster: async () => []
    } as SecretReaderSources
  };
};
/** The newest secret a nonce-secret record holds, opened by Ada's seat. */
export const newestSecretIn = (rec: Parameters<typeof openNonceSecrets>[0]): string => {
  const opened = openNonceSecrets(rec, VAULT, ADA);
  return opened.secrets[opened.secrets.length - 1]!;
};
/**
 * The records as a device left them after filing a fresh secret it never set: version 1 is the one the vault holds,
 * version 2 is newer and the vault does not hold it. Answers the vault's secret.
 */
export const anUnsetNewerSecret = async (
  records: (r: WireRecord) => {
    get(v: string): Promise<SealedPool | null>;
    put(v: string, p: SealedPool): Promise<unknown>;
  }
): Promise<string> => {
  const first = await records('nonce-secret').get(VAULT);
  if (first === null) throw new Error('the records hold no nonce secret for the vault');
  await records('nonce-secret').put(VAULT, startNonceSecretAgain(first, VAULT, [readerOf(ADA)]));
  return newestSecretIn(first);
};
/** A start whose chain already shows the secret set, so the company's records already hold it too. */
export const filedAlready = async () => {
  const doors = startDoors();
  await doors.records('nonce-secret').put(VAULT, startNonceSecret(VAULT, [readerOf(ADA)]));
  return doors;
};
export const serviceFrom = (
  views: TestView[],
  log: string[],
  over: Partial<StandInService> & Partial<VaultCallsTaken> & Partial<ChainBehind> = {}
): StandInService & StepsTaken => {
  let i = 0;
  /* The stand-in chain is what this service would have said; the device reads it there, never by asking the service. */
  chains.set(CURRENT_CHAIN, async () => views[Math.min(i++, views.length - 1)]!);
  const { events: eventsBehind, createdBy: createdByBehind, payoutState: _blockBehind, ...forTheService } = over;
  const chainBehind: ChainBehind = {
    payoutState:
      over.payoutState ??
      (async (v) => ({
        vault: v,
        account: ACCOUNT,
        blockHash: 'B1',
        vaultState: 'V',
        zswapState: 'Z',
        parameters: PARAMS,
        accountState: 'A'
      })),
    events:
      eventsBehind ??
      (async (_v, tx) => {
        const landed = paymentEvents.get(tx);
        if (landed) return { events: landed };
        if (tx === 'dd'.repeat(32)) throw new Error('the indexer does not hold this transaction yet');
        return { events: [{ transactionHash: tx, details: { tag: 'zswapOutput' } }] };
      }),
    /* The vault's history, searched by an output's commitment: the landed payments' events. */
    createdBy:
      createdByBehind ??
      (async (_v, commitment) => {
        for (const [hash, events] of paymentEvents) {
          if (
            events.some(
              (e) =>
                e.details.tag === 'zswapOutput' && e.details.commitment === commitment && e.details.contract === VAULT
            )
          ) {
            log.push(`found ${commitment.slice(0, 4)} in ${hash.slice(0, 2)}`);
            return { transactionHash: hash, events };
          }
        }
        return null;
      })
  };
  behind.set(CURRENT_CHAIN, chainBehind);
  const service: StandInService & StepsTaken = {
    made: async () => {
      log.push('recorded the vault');
    },
    vaultDeploy: async () => {
      log.push('sent deploy');
    },
    chain: async () => views[Math.min(i++, views.length - 1)]!,
    deposit: async () => {
      log.push('sent deposit');
    },
    payout: async () => {
      log.push('sent payout');
    },
    merge: async () => {
      log.push('sent merge');
    },
    payoutPublicly: async () => {
      log.push('sent public payout');
    },
    ...forTheService
  };
  behindOf.set(service, chainBehind);
  return service;
};
const neverSent = (what: string) => async (): Promise<never> => {
  throw new Error(`this test's service is never sent ${what}`);
};

/** The company's service for its vaults, answering with `over` and refusing every other route by name. */
export const aVaultServiceServing = (over: Partial<VaultService> = {}): VaultService => ({
  made: neverSent('a vault to record'),
  ...over
});

/** What paying a leg asks of a device, answering with `over` and refusing every other door by name. */
export const legDoorsServing = (over: Pick<LegDoors, 'me' | 'signers' | 'records'> & Partial<LegDoors>): LegDoors => ({
  sleep: async () => undefined,
  service: aVaultServiceServing(),
  account: accountAddressFrom('ac'.repeat(32)),
  onChain: neverSent('a read of the vault on the chain'),
  builder: aWorkerAnswering({}),
  indexer: neverSent('the indexer'),
  myRecordsKey: '00'.repeat(32),
  handOver: theWalletOver({}),
  inFlight: inFlightInMemory<PaymentInFlight>(),
  seatHere: neverSent("this seat's place in the directory"),
  provingKeysMissing: async () => [],
  ...over
});

/**
 * A service that would still serve a lie about the block, which the product's own service type has no way to ask for: a
 * step given a way to ask again either builds on the lie or is seen asking.
 */
export const aServiceThatLies = <S extends VaultService>(
  service: S,
  asked: string[]
): S & { payoutState(): Promise<unknown> } => ({
  ...service,
  payoutState: async () => {
    asked.push('the block');
    return {
      vault: VAULT,
      account: 'ee'.repeat(32),
      blockHash: 'LIE',
      vaultState: 'L',
      zswapState: 'L',
      parameters: btoa('midnight:ledger-parameters[v8]:a lie'),
      accountState: 'L'
    };
  }
});
export const eventsOfAPayment = async (
  hash: string,
  change: { nonce: string; token: string; value: bigint } | null,
  vault = VAULT
) => [
  { transactionHash: hash, details: { tag: 'zswapInput' } },
  { transactionHash: hash, details: { tag: 'zswapOutput', commitment: 'f0'.repeat(32), mtIndex: '11' } },
  ...(change === null
    ? []
    : [
        {
          transactionHash: hash,
          details: {
            tag: 'zswapOutput',
            commitment: await vaultNoteCommitment(change, vault),
            contract: vault,
            mtIndex: '12'
          }
        }
      ])
];
export const oneKey = view({
  authority: { committee: [{ tag: 'schnorr', value: walletKey(0x99) }], threshold: 1, counter: '0', shape: 'one-key' },
  heldByCommittee: false
});
export const held = view({ heldByCommittee: true });

/** A builder whose output commitments are the ledger's own, so the vault's history can be searched by them. */
export const withRealOutputs = (b: VaultBuilderClient): VaultBuilderClient => ({
  ...b,
  commitments: async (i) => ({
    output: await vaultNoteCommitment({ nonce: i.coin.nonce, token: i.coin.token, value: BigInt(i.coin.value) }, VAULT),
    held: `h${i.coin.nonce.slice(1)}`
  })
});

/** A private payment out of the vault: one signer, one covered note the chain holds, an order, and the doors over them. */
export const aPrivatePaymentOut = () => {
  const wrapping = recordsKeypairFrom(new Uint8Array(32).fill(3));
  const me = {
    signerId: ADA.seat,
    wrappingSecret: wrapping.secret,
    companyKey: new Uint8Array(32).fill(3),
    ownCopy: ADA.open
  };
  const signers = async () => [{ id: ADA.seat, wrappingPublicKey: wrapping.publicKey }];
  const PAID_IN = 'dd'.repeat(32);
  const NOTE = {
    nonce: '01'.repeat(32),
    token: ledgerTokenOf(TEST_TOKEN, 'shielded', registryWithTestPrivateForms()),
    value: 500n,
    createdIn: '0e'.repeat(32)
  };
  const TOKEN = NOTE.token;
  const CHANGE = { nonce: 'cc'.repeat(32), token: NOTE.token, value: 300n };
  const NOW = new Date(THE_CHAINS_TIME);
  const order = (
    over: Partial<PrivatePaymentOrderOnTheWire> = {},
    pay: Partial<PrivatePaymentOnTheWire> = {}
  ): {
    order: PrivatePaymentOrderOnTheWire;
    payment: PrivatePaymentOnTheWire;
  } => {
    const payment: PrivatePaymentOnTheWire = {
      index: 0,
      kind: 'shielded',
      payee: 'mn_shield-addr_x',
      token: NOTE.token,
      amount: '200',
      blinding: '0b'.repeat(32),
      nonce: '0c'.repeat(32),
      leaf: '0d'.repeat(32),
      path: [],
      paid: false,
      ...pay
    };
    return {
      payment,
      order: {
        asset: TOKEN,
        form: 'shielded',
        symbol: 'tUSD',
        vault: VAULT,
        proposal: '0f'.repeat(32),
        salt: '5a'.repeat(32),
        root: '9a'.repeat(32),
        payees: '1',
        opensAt: '1799999000',
        closesAt: '1800009000',
        payments: [payment],
        ...over
      }
    };
  };
  /** A pool holding one covered note the chain holds, and the doors over them. */
  const setUp = async (note: Note | Note[] = NOTE, chainNotes: readonly string[] = [`h${NOTE.nonce.slice(1)}`]) => {
    paymentEvents.clear();
    ownOnChain.clear();
    const log: string[] = [];
    const s = new Map<WireRecord, MemorySealedPoolStore>();
    const records = (r: WireRecord) => s.get(r) ?? s.set(r, new MemorySealedPoolStore()).get(r)!;
    await new SealedNotePool(records('pool'), { signerId: ADA.seat, wrappingSecret: wrapping.secret }, signers).create(
      VAULT,
      { notes: Array.isArray(note) ? note : [note] }
    );
    /* The vault's nonce secret, filed when it was started: a payment out is made with it. */
    await records('nonce-secret').put(VAULT, startNonceSecret(VAULT, [readerOf(ADA)]));
    const heldHere = view({ heldByCommittee: true, started: true, notes: chainNotes });
    const kept = new Map<string, Kept<PaymentInFlight>>();
    const inFlight: PaymentsInFlight = inFlightInMemory<PaymentInFlight>(kept);
    const doors = (
      over: Partial<StandInService> & Partial<VaultCallsTaken> & Partial<ChainBehind> = {},
      views = [heldHere]
    ) => {
      const service = serviceFrom(views, log, over);
      return {
        ...pacing,
        ...walletReadsTheVault,
        now: () => NOW,
        me,
        myRecordsKey: 'ff'.repeat(32),
        records,
        signers,
        service,
        handOver: theWalletOver(service),
        indexer: indexerOf(service),
        /* A send names no transaction: a step is found in the vault's history by the coin it keeps. */
        builder: withRealOutputs(builder(log)),
        inFlight,
        /* This device's seat, an admin's: a rebuild on the way to a payment may file the vault's records. */
        seatHere: async () => ({ role: 'admin' as const, retired: null })
      };
    };
    const pool = () =>
      new SealedNotePool(records('pool'), { signerId: ADA.seat, wrappingSecret: wrapping.secret }, signers);
    const notesNow = async () => (await pool().load(VAULT)).notes;
    const journal = async () =>
      (
        await new PaymentJournalInStore(
          records('payment-journal'),
          VAULT,
          { id: ADA.seat, wrappingSecret: wrapping.secret },
          signers
        ).open()
      ).attempts;
    return { log, doors, notesNow, journal, pool, kept };
  };
  /** The payment's own events and its own transaction appear once it has been sent. */
  const landsWhenSent = (change: typeof CHANGE | null = CHANGE): Pick<VaultCallsTaken, 'payout'> => ({
    payout: async () => {
      paymentEvents.set(PAID_IN, await eventsOfAPayment(PAID_IN, change));
      ownOnChain.set('O', { of: 'landed', transactionHash: PAID_IN });
    }
  });
  return { wrapping, me, signers, TOKEN, PAID_IN, NOTE, CHANGE, NOW, order, setUp, landsWhenSent };
};
