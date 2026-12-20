/* A company of a chosen size held by the service's own routes in memory, and every wallet action run against it with each call it makes counted by route and by door. */
import { ZswapSecretKeys } from '@midnightntwrk/ledger-v9';
import { x25519 } from '@noble/curves/ed25519.js';
import express from 'express';
import { IDBFactory } from 'fake-indexeddb';
import { addressFor } from 'midnight-identity';
import { type Identity, identityFromSecret } from 'midnight-identity/keys/derivation';
import { committeeKeyFor } from 'midnight-identity/profile/committee-key';
import { signJoinCode } from 'midnight-identity/profile/join-code';
import { type ActIntent, intentShapeOf, routeOf } from 'midnight-identity/profile/request';
import type * as SeatKeys from 'midnight-identity/profile/seat-keys';
import { seatKeysFor } from 'midnight-identity/profile/seat-keys';
import type * as Unlock from 'midnight-identity/profile/unlock';
import { checkShieldedAddress } from 'midnight-identity/wallet/address-shape';
import { afterAll, beforeAll, vi } from 'vitest';

import { pureCircuits } from '../../../../contracts/managed/contract/index.js';
import { spendingPolicyKeysOf } from '../../../../packages/web-shared/src/governed-call-arguments.js';
import { inviteHere } from '../../../../packages/web-shared/src/invitation-on-device.js';
import {
  acceptAsPayeeHere,
  openInvitationHere
} from '../../../../packages/web-shared/src/invitation-taken-on-device.js';
import type { Keyring } from '../../../../packages/web-shared/src/keyring-blob.js';
import { anchorTheRecordsHere } from '../../../../packages/web-shared/src/records-anchored-here.js';
import type { AnsweredCall } from '../../../../packages/web-shared/src/records-source.js';
import { superAdminWorkerOver } from '../../../../packages/web-shared/src/super-admin-asks.js';
import { fileVaultInfoHere } from '../../../../packages/web-shared/src/vault-info-filed-here.js';
import { vaultInfoRecordsFor } from '../../../../packages/web-shared/src/vault-info-here.js';
import { judgeIn } from '../../../../packages/web-shared/src/vault-page-doors.js';
import { LEDGER_PARAMETERS_HEADER } from '../../../../packages/web-shared/src/vault-private-deposit.js';
import type {
  InvitedSeatOnTheWire,
  VaultBuilderClient
} from '../../../../packages/web-shared/src/vault-worker-client.js';
import { NIGHT } from '../../../../src/core/assets.js';
import { fromHex, type Hex, toHex, wrapKey } from '../../../../src/core/crypto.js';
import { decideList } from '../../../../src/core/provenance.js';
import { storedSignerLeaf } from '../../../../src/core/signer-leaf.js';
import type { SealedRun } from '../../../../src/core/types.js';
import { MidnightCommitments } from '../../../../src/midnight/commitments.js';
import { startNonceSecret } from '../../../../src/midnight/company-nonce-secret.js';
import { theNetwork } from '../../../../src/midnight/network.js';
import { sealingKeyPairOf, sealPayKeyTo } from '../../../../src/midnight/on-chain-seal.js';
import { payKeyCommitmentOf } from '../../../../src/midnight/pay-key-commitment.js';
import { SealedNotePool } from '../../../../src/midnight/vault-pool.js';
import {
  chainRead,
  fileDatabase,
  FIRST_PAY_KEY,
  mountTheVaultRecords
} from '../../../../src/server/a-company-of-two-seats.test-support.js';
import { ACME, acmeChain, acmeReads, ORIGIN } from '../../../../src/server/a-company-of-two-seats.test-support.js';
import {
  aCompanyWhoseSignersChange,
  ADA,
  ADDRESS,
  anchorDoorsOf,
  aRunPaidOnTheChain,
  BO,
  chains,
  CO,
  committeeKeyOfLeaf,
  CY,
  deviceOf,
  directoryOf,
  events,
  keptNow,
  KEY,
  LABEL,
  openOnTheChain,
  openRunsOnTheChain,
  paidOnChain,
  paidWholeOnTheChain,
  payKeysOnTheChainNow,
  policiesSetOnTheChain,
  recoveryBuiltBy,
  rolesOnTheChain,
  type Seat,
  seatOf,
  sendAs,
  store,
  takenFromTheOwnWallet,
  theChain,
  theInviteeTakesTheSeatHere,
  vaultBuiltBy,
  vaultsAdoptedOnTheChain,
  wrapsOnTheChainOf
} from '../../../../src/server/a-company-whose-signers-change-on-the-chain.test-support.js';
import { companyCheck } from '../../../../src/server/readers-route.js';
import { runRoutes } from '../../../../src/server/run-routes.js';
import { directoryOf as directoryNowOf } from '../../../../src/server/seat-directory-route.js';
import { type AnchorDoorsBare, throughAView } from '../../../../src/testing/anchor-doors-through-a-view.js';
import { bodyField, bodyString } from '../../../../src/testing/answer-body.js';
import { payKeysReadOff } from '../../../../src/testing/pay-keys-a-wallet-reads-off-the-chain.js';
import { unshieldedPayeeFor } from '../../../../src/testing/payees.js';
import { portOf } from '../../../../src/testing/port-of.js';
import { anchorFunctions, anchorSentInATest } from '../../../../src/testing/record-tree-double.js';
import { signedInByTheTestHeader } from '../../../../src/testing/signed-in-here.js';
import { storeReachOver, writesOver } from '../../../../src/testing/writes-over-a-send.js';
import { FOUNDING_SEAT } from '../keyring/founding-seat.js';
import type { CompanyChain } from './company-reach.js';
import { companyReachFor, keptReach } from './company-reach.js';
import { type ActionDefinition, type ActionStep, type StepContext, StepRefused, type Words } from './definition.js';
import { ownWalletOver } from './own-wallet-double.test-support.js';
import { carriedNotAsHeld, loggedInSendOrder, recordsCarried } from './records-carried.test-support.js';
import { MOST_SEATS } from './seat-invited-seat-found.js';
import { madeByTheWords, pinnedIn } from './seats-the-words-make.test-support.js';
import { stepOverItsCall } from './step-views.test-support.js';
import { rebuildDoorsIn, upkeepSteps } from './upkeep.js';
import type * as VaultSecretKept from './vault-secret-kept.js';

/** Vaults whose state the indexer cannot give: an ask of the builder that names one fails, as one undecodable vault fails its ask. */
export const VAULTS_UNREADABLE = new Set<string>();

/* The wallet's chain, builder and own wallet are the company's doubles here; which seat's builder answers is the acting wallet's. */
const doubles = vi.hoisted(() => ({
  chain: null as CompanyChain | null,
  builder: null as VaultBuilderClient | null,
  uncounted: null as CompanyChain | null,
  ownWallet: null as (() => unknown) | null
}));
const why = (key: string) => ({ key });
const madeDouble = <T>(double: T | null): T => {
  if (double === null) throw new Error('the company is not made yet');
  return double;
};
vi.mock('../chain/company-chain.js', () => ({ liveCompanyChain: () => doubles.chain }));
vi.mock('../chain/vault-builder-client.js', () => ({ walletVaultBuilder: () => doubles.builder }));
/* The own wallet's ledger reads the test's calls as JSON: these counts do not prove the ledger reads a proven call's bytes. */
vi.mock('../chain/balance-doors.js', () => ({ liveBalanceDoors: () => madeDouble(doubles.ownWallet)() }));
/* Each seated wallet's words make the company's seat it holds. */
vi.mock('midnight-identity/profile/seat-keys', async (real) => {
  const { seatKeysAsSeated } = await import('./seats-the-words-make.test-support.js');
  const { committeeKeyFor: keyFor } = await import('midnight-identity/profile/committee-key');
  return seatKeysAsSeated(await real<typeof SeatKeys>(), keyFor);
});
/* A seat of this company signed its directory entry for a records key made from a fixed secret, so the key its wallet holds is the one its entry attests; any other wallet holds the key its identity gives. */
const keysOfSeats = vi.hoisted(() => new Map<string, Uint8Array>());
vi.mock('midnight-identity/profile/unlock', async (real) => {
  const actual = await real<typeof Unlock>();
  const { committeeKeyFor: committeeKeyOf } = await import('midnight-identity/profile/committee-key');
  return {
    ...actual,
    unlockKeyFor: (identity: Identity, ask: Parameters<typeof actual.unlockKeyFor>[1]) => {
      const seat = keysOfSeats.get(committeeKeyOf(identity, ask.company).value);
      return seat === undefined ? actual.unlockKeyFor(identity, ask) : Uint8Array.from(seat);
    }
  };
});
vi.mock('./vault-secret-kept.js', async (real) => {
  const actual = await real<typeof VaultSecretKept>();
  const kept = new Map<string, string>();
  const storage = {
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => {
      kept.set(k, v);
    },
    removeItem: (k: string) => {
      kept.delete(k);
    }
  };
  return { ...actual, vaultSecretsKeptFor: (person: string) => actual.vaultSecretsKeptFor(person, storage) };
});

/* The wallet keeps what it holds in the browser's own storage; where the tests run without one, it is kept in memory. */
const stored = new Map<string, string>();
(globalThis as { localStorage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> }).localStorage ??= {
  getItem: (k) => stored.get(k) ?? null,
  setItem: (k, v) => {
    stored.set(k, v);
  },
  removeItem: (k) => {
    stored.delete(k);
  }
};

/* The wallet's settings read the page's address as it loads; this company is served at one fixed address. */
const g = globalThis as { window?: unknown };
const hadAWindow = 'window' in g;
if (!hadAWindow) g.window = { location: { hostname: 'wallet.example', origin: 'https://wallet.example' } };
const { actionFor } = await import('./registry.js');
if (!hadAWindow) delete g.window;

const NETWORK = theNetwork();

/*
 * A person's own wallet in this company: it holds the DUST to pay a call's fee, pays it with one spend, and sends the
 * call to the company's chain, as the doors to a wallet's own funds give it.
 */
doubles.ownWallet = () => {
  const own = ownWalletOver({ takes: takenFromTheOwnWallet }, [], { account: ADDRESS });
  return {
    ...own,
    dustKeys: () => ({}),
    facade: async () => {
      const f = await own.facade();
      return { ...f, dust: { ...f.dust, start: async () => undefined } };
    }
  };
};

/** How many of each kind of record the company holds: people invited and not yet admitted, runs with their paid payments, open one-off payments, and spending policies set for each vault after the first. */
export interface CompanySize {
  readonly people: number;
  readonly vendors?: number;
  readonly vaults?: number;
  readonly proposals?: number;
  readonly runs?: number;
  readonly payments?: number;
  readonly oneOffs?: number;
  readonly policies?: number;
  readonly seats?: number;
  readonly anchoredBatches?: number;
}

/** One person's wallet: who they are, and the keys it keeps for the company, the company's pin among them. */
export interface Wallet {
  readonly person: string;
  readonly identity: Identity;
  readonly secret: Uint8Array;
  kept: Keyring;
}

/** The door a chain, builder or indexer read came through. */
export type Door = 'holders' | 'onChain' | 'builder' | 'indexer';

/** One counted call: the step it was made in (from 1), and the route or the door and what was asked of it. */
export interface Counted {
  readonly step: number;
  readonly route: string;
}
export interface DoorCounted {
  readonly step: number;
  readonly door: Door;
  readonly ask: string;
}

/**
 * One answered call, as the service was asked it: the step, the route it matched, its path and body, the records its
 * answer carried, each named, and how it broke the rule what it carries is held to, or null.
 */
export interface Logged extends Counted {
  readonly method: 'GET' | 'PUT' | 'POST';
  readonly path: string;
  readonly body: string | undefined;
  readonly records: readonly string[];
  readonly carried: number;
  readonly notAsHeld: string | null;
  /** Its place among the calls counted with it, in the order sent: the log is kept in that order, not as answers come back. */
  readonly sent: number;
}

/**
 * What one action did, step by step: each step's title, its service calls by route, its door reads by door, and the
 * records the service's answers to it carried.
 */
export interface StepCount {
  readonly step: number;
  readonly title: string;
  readonly routes: Readonly<Record<string, number>>;
  readonly doors: Readonly<Record<Door, number>>;
  readonly asks: Readonly<Record<string, number>>;
  readonly carried: number;
}
/** What one action did: what it told, its counts step by step, and every call it made, in the order it made them. */
export interface IntentCount {
  readonly told: Record<string, string | number>;
  readonly steps: readonly StepCount[];
  readonly log: readonly Logged[];
}

/** The company as the counts run against it. */
export interface Company {
  readonly size: () => Required<CompanySize>;
  readonly wallet: (person: string) => Wallet;
  readonly seats: () => readonly Seat[];
  readonly vaults: () => readonly Hex[];
  readonly fields: { readonly record: string; readonly company: string; readonly account: string };
  /** Files more people, vendors and vaults until the company holds the size asked and anchors them, then raises runs, payments, one-off payments, spending policies and open proposals as the founding seat does. Refuses when the service and the chain do not hold all it raised. */
  readonly growTo: (size: CompanySize, anchored?: (doors: AnchorDoorsBare) => Promise<unknown>) => Promise<void>;
  /** The service as `person`'s device reaches it, each call counted in `served`. */
  readonly call: (person: string) => AnsweredCall;
  /** The company's key, which every member's device holds. */
  readonly companyKey: Hex;
  /** How many of the company's proposals the service holds open. */
  readonly openProposals: () => Promise<number>;
  /** Every call the service was asked, by any person, since the company was made. */
  readonly served: () => number;
  /** The newest invitation link a wallet showed. */
  readonly lastLink: () => string;
  /** Files one more payee waiting to be admitted, as `payeeWaitingIn` files them, and anchors it. */
  readonly payeeWaiting: () => Promise<PayeeWaiting>;
  /** Raises one more one-off payment as `oneOffRaisedIn` raises it, counted, left open for the approvals it waits for. */
  readonly oneOffRaised: () => Promise<IntentCount>;
  /**
   * What the company holds now, as its pages read it: the people and the vendors invited, the vaults it was grown to and
   * those its account adopted, and the proposals the service holds, every one and those open.
   */
  readonly held: () => Promise<CompanyHeldOnItsPages>;
}

/** What a company holds of each kind its pages read more of as it grows. */
export type CompanyHeldOnItsPages = Readonly<
  Record<'people' | 'vendors' | 'vaults' | 'proposals' | 'open proposals' | 'policies', number>
>;

/** A payee invited by link and accepted with their own wallet's code, waiting for a seat to admit them. */
export interface PayeeWaiting {
  readonly id: string;
  readonly name: string;
  readonly fingerprint: string;
}

const ROUTE_REFUSED = 'not declared';
const DOOR_OF: Readonly<Record<string, Door>> = {
  holders: 'holders',
  callState: 'onChain',
  anchorsOnChain: 'onChain',
  roles: 'indexer',
  payments: 'indexer',
  roundsOnChain: 'indexer',
  invitedSeats: 'indexer',
  runsOutrun: 'indexer',
  vouchedRunIdentity: 'indexer',
  vaultOnChain: 'indexer',
  vaultsOnChain: 'indexer',
  eventsOf: 'indexer',
  createdBy: 'indexer',
  accountCallChain: 'indexer',
  chainAtOneBlock: 'indexer',
  vaultAsDeployed: 'indexer'
};
const doorOf = (ask: string): Door => DOOR_OF[ask] ?? 'builder';

/*
 * The step running now, so a door read lands on it; no step between actions. A door asked while no step is open is kept in
 * `late`, to be refused (`refuseLateDoorAsks`); `inFlight` is the door asks started and not yet answered.
 */
const tally: { step: number | null; doors: DoorCounted[]; late: string[]; inFlight: number } = {
  step: null,
  doors: [],
  late: [],
  inFlight: 0
};

/** How many door asks the open step has counted so far. */
export const doorsAsked = (): number => tally.doors.length;
/** How many door asks have started and not yet answered. */
export const doorsInFlight = (): number => tally.inFlight;
/** Refuses, naming each, any door asked while no step was open since the last call: a read that started after its step ended is in no count. */
export const refuseLateDoorAsks = (): void => {
  const late = tally.late.splice(0);
  if (late.length > 0)
    throw new Error(`a door was asked while no step was open, so the ask is in no count: ${late.join(', ')}`);
};

/** The route a call matches for the named intent, written as its method and pattern, or `not declared`. */
export const routeNameOf = (intent: string, method: string, path: string): string => {
  const shape = intentShapeOf(intent);
  const route = shape === undefined ? null : routeOf(shape, method, path);
  return route === null ? ROUTE_REFUSED : `${route.method} ${route.path}`;
};

/** Wraps a step's transport so every call is counted under the route the runner would match it to and logged with the records its answer carried; a call the intent does not declare is counted, then refused. */
export const countedCalls =
  (intent: string, step: number, call: AnsweredCall, into: Counted[], log?: Logged[]): AnsweredCall =>
  async (method, path, body) => {
    const route = routeNameOf(intent, method, path);
    const sent = into.push({ step, route });
    if (route === ROUTE_REFUSED)
      throw new Error(`the ${intent} act called ${method} ${path}, which it does not declare`);
    const answered = await call(method, path, body);
    if (log !== undefined) {
      const records = answered.status < 300 ? recordsCarried(method, path, body, answered.body) : [];
      const notAsHeld = await carriedNotAsHeld(method, path, body, records);
      const entry: Logged = { step, route, method, path, body, records, carried: records.length, notAsHeld, sent };
      loggedInSendOrder(log, entry);
    }
    return answered;
  };

/** Counts each ask of a double by its door while a step runs and passes it on; the double is looked up at each ask, so the acting wallet's own builder answers. */
const countedDoors = <T extends object>(over: () => T): T => {
  const counted = (ask: string): unknown => {
    const real: unknown = Reflect.get(over(), ask);
    if (typeof real !== 'function') return real;
    return (...a: unknown[]) => {
      if (tally.step !== null) tally.doors.push({ step: tally.step, door: doorOf(ask), ask });
      else tally.late.push(`${doorOf(ask)} ${ask}`);
      const answer: unknown = Reflect.apply(real, over(), a);
      if (typeof bodyField(answer, 'then') !== 'function') return answer;
      tally.inFlight += 1;
      return Promise.resolve(answer).then(
        (v) => {
          tally.inFlight -= 1;
          return v;
        },
        (e: unknown) => {
          tally.inFlight -= 1;
          throw e;
        }
      );
    };
  };
  return new Proxy(over(), {
    get: (_t, ask) => (typeof ask === 'string' ? counted(ask) : undefined),
    has: (_t, ask) => ask in over(),
    ownKeys: () => Reflect.ownKeys(over()),
    getOwnPropertyDescriptor: (_t, ask) =>
      typeof ask === 'string' && ask in over()
        ? { configurable: true, enumerable: true, writable: false, value: counted(ask) }
        : undefined
  });
};

const walletWith = (person: string, fill: number, kept: Keyring = { accounts: {} }): Wallet => {
  const secret = new Uint8Array(32).fill(fill);
  return { person, identity: identityFromSecret(secret), secret, kept };
};
const wrappingSecretOf = (s: Seat): Hex => toHex(new Uint8Array(32).fill(s.n + 40)) as Hex;
/*
 * A seat of the company in its signer's wallet: the seat their words make for the company (`madeByTheWords`), kept in
 * their saved keys with the company pinned to its account, as the founding seat's creation or a seat taken pins it.
 */
const seatedWallet = (s: Seat): Wallet => {
  const w = walletWith(
    s.person,
    s.n,
    pinnedIn(
      {
        accounts: {
          [CO]: {
            signerId: `sgn_${s.person}`,
            signingSecret: s.signingSecret as Hex,
            wrappingSecret: wrappingSecretOf(s),
            blinding: s.opening.blinding as Hex,
            scope: s.opening.scope as Hex,
            opening: s.opening
          }
        }
      },
      LABEL,
      ADDRESS,
      s === ADA ? 'created' : 'invited'
    )
  );
  madeByTheWords(w.identity, LABEL, s.signingSecret);
  return w;
};
const coinKeyOf = (w: Wallet): Hex =>
  String(
    checkShieldedAddress(addressFor(w.identity.moneyAt(0).zswap, NETWORK).bech32, NETWORK).coinPublicKey
  ).toLowerCase() as Hex;
const coinSecretOf = (w: Wallet): Hex => {
  const raw = ZswapSecretKeys.fromSeed(
    w.identity.moneyAt(0).zswap
  ).coinSecretKey.yesIKnowTheSecurityImplicationsOfThis_serialize();
  return toHex(raw.slice(raw.length - 32)) as Hex;
};

/** The shielded address a wallet of this company is invited at. */
export const addressOfWallet = (w: Wallet): string => addressFor(w.identity.moneyAt(0).zswap, NETWORK).bech32;

/* The sealing key each seat taken by an invitation published on the account, by its leaf, as its own wallet makes it. */
const sealingKeyOfTakenSeat = new Map<string, Uint8Array>();
/* The sealing key of the seat of `w` that signs with `signingSecret`, as that wallet makes it from its words. */
const sealingKeyOfSeat = (w: Wallet, signingSecret: string): Uint8Array => {
  const n = Array.from({ length: MOST_SEATS }, (_, i) => i).find(
    (i) => toHex(seatKeysFor(w.identity, LABEL, i).signingSecret).toLowerCase() === signingSecret.toLowerCase()
  );
  if (n === undefined) throw new Error('no seat of this wallet signs with the secret named');
  return sealingKeyPairOf(seatKeysFor(w.identity, LABEL, n).sealingSeed).publicKey;
};

/* The proof the invitee's wallet hands the chain to take a seat: here, the facts the chain double checks. */
const seatProofFrom =
  (invitees: () => readonly Wallet[]) =>
  async (input: InvitedSeatOnTheWire): Promise<string> => {
    const invitee = invitees().find((w) => coinSecretOf(w).toLowerCase() === input.invite.coinSecretKey.toLowerCase());
    if (invitee === undefined) throw new Error('the proof was built with a coin key the address does not hold');
    const leaf = storedSignerLeaf(input.material, MidnightCommitments).toLowerCase();
    committeeKeyOfLeaf.set(leaf, committeeKeyFor(invitee.identity, LABEL));
    sealingKeyOfTakenSeat.set(leaf, sealingKeyOfSeat(invitee, input.material.signingSecret));
    return Buffer.from(
      JSON.stringify({
        proposal: input.proposal,
        leaf,
        threshold: input.newThreshold,
        coinPublicKey: coinKeyOf(invitee),
        addressSalt: input.invite.addressSalt
      })
    ).toString('base64');
  };

/*
 * Each vault as the indexer holds it: this account's, on this build's circuits, holding no notes and no nonce secret yet,
 * with nothing in its journals, and enough Night in public to pay a run.
 */
const vaultAsTheIndexerHoldsIt = () => ({
  onChain: true,
  state: '',
  notes: [],
  notesFromThisBuild: true,
  retired: false,
  everCreated: [],
  account: ADDRESS,
  started: true,
  nonceCommitment: '00'.repeat(32),
  splitJournal: [],
  circuits: null,
  accountCircuits: null,
  publicBalances: [{ token: NIGHT, amount: '1000000000000' }]
});

/* What a builder here is never asked for: each refused by name, so every builder below is a whole client. */
const notBuiltHere = (ask: string) => (): never => {
  throw new Error(`this harness's builder does not answer ${ask}`);
};
const NOTHING_ELSE_ANSWERED = {
  proofsInProgress: notBuiltHere('proofsInProgress'),
  payKeyCommitmentOf: notBuiltHere('payKeyCommitmentOf'),
  payKeyLinkedFrom: notBuiltHere('payKeyLinkedFrom'),
  deploy: notBuiltHere('deploy'),
  handover: notBuiltHere('handover'),
  depositCoin: notBuiltHere('depositCoin'),
  deposit: notBuiltHere('deposit'),
  commitments: notBuiltHere('commitments'),
  stepKept: notBuiltHere('stepKept'),
  chainAtOneBlock: notBuiltHere('chainAtOneBlock'),
  sealingKeys: notBuiltHere('sealingKeys'),
  secretIsTheVaults: notBuiltHere('secretIsTheVaults'),
  notesForPayment: notBuiltHere('notesForPayment'),
  paymentsFit: notBuiltHere('paymentsFit'),
  afterPayment: notBuiltHere('afterPayment'),
  confirmPayment: notBuiltHere('confirmPayment'),
  creatingTransaction: notBuiltHere('creatingTransaction'),
  payout: notBuiltHere('payout'),
  mergeNotes: notBuiltHere('mergeNotes'),
  payoutPublicly: notBuiltHere('payoutPublicly'),
  policyBarKey: notBuiltHere('policyBarKey'),
  governedCall: notBuiltHere('governedCall'),
  clearRun: notBuiltHere('clearRun'),
  runCharged: notBuiltHere('runCharged'),
  lastRecovery: notBuiltHere('lastRecovery'),
  paidLeaves: notBuiltHere('paidLeaves'),
  recoverAnchor: notBuiltHere('recoverAnchor'),
  accountCallChain: notBuiltHere('accountCallChain'),
  startStanding: notBuiltHere('startStanding'),
  setNonceSecret: notBuiltHere('setNonceSecret'),
  writeSecretCopy: notBuiltHere('writeSecretCopy')
} satisfies Partial<VaultBuilderClient>;

/* The account's own list of the vaults it retired: this company retires none; who holds it is not read here. */
const accountListsNoRetiredVault: Parameters<typeof superAdminWorkerOver>[0] = async (request) => {
  if (request.ask !== 'account-committee') throw new Error(`this harness's builder does not answer ${request.ask}`);
  return {
    id: 0,
    ok: true,
    ask: request.ask,
    read: {
      authority: { why: 'who holds the account is not read in this harness' },
      vaults: { adopted: [], retired: [] }
    }
  };
};

const builderFor = (
  s: Seat | null,
  seated: () => Map<string, string>,
  invitees: () => readonly Wallet[],
  sealingKeyOf: (leaf: string) => Uint8Array | null
): VaultBuilderClient => ({
  ...NOTHING_ELSE_ANSWERED,
  ...(s === null ? {} : { ...deviceOf(s).builder, ...recoveryBuiltBy(s), ...vaultBuiltBy(s, sealingKeyOf) }),
  ...anchorFunctions,
  anchor: anchorSentInATest,
  ownSeat: async (m: { signingSecret: string; blinding: string; scope: string }) =>
    seated().get(m.signingSecret.toLowerCase()) ?? storedSignerLeaf(m, MidnightCommitments).toLowerCase(),
  anchorsOnChain: async () => acmeChain.read(),
  invitedSeats: async ({ proposals }: { proposals: readonly string[] }) => acmeReads.invitedSeats(proposals),
  proposalIdentity: acmeReads.proposalIdentity,
  roundsOnChain: async ({ chainIds, seat }: { chainIds: readonly string[]; seat?: string }) =>
    theChain(chainIds, seat === undefined ? undefined : (seated().get(seat.toLowerCase()) ?? s?.seat)),
  companyWide: async () => toHex(pureCircuits.companyWide()).toLowerCase(),
  /* The keys a spending policy is kept under, made with the account's own functions, as the device's worker makes them. */
  spendingPolicyKeys: async (input: Parameters<VaultBuilderClient['spendingPolicyKeys']>[0]) =>
    spendingPolicyKeysOf({ accountPure: pureCircuits }, input),
  spendingPolicyKeysOfEach: async (pairs: Parameters<VaultBuilderClient['spendingPolicyKeysOfEach']>[0]) =>
    pairs.map((input) => ({
      status: 'fulfilled',
      value: spendingPolicyKeysOf({ accountPure: pureCircuits }, input)
    })),
  /* Where the account records each seat's retirement, made with the account's own function, as the device's worker makes it. */
  retiredSeatKeys: async (seats: readonly string[]) =>
    seats.map((seat) => toHex(pureCircuits.retiredSeatKeyOf(fromHex(seat as Hex))).toLowerCase()),
  /* Both contracts at one block: a vault deployed through the service as deployed, any other this company holds as `vaultOnChain` holds it. */
  chainAtOneBlock: async (input: Parameters<VaultBuilderClient['chainAtOneBlock']>[0]) =>
    (s === null ? null : await vaultBuiltBy(s, sealingKeyOf).chainAtOneBlock(input)) ?? {
      blockHash: 'b',
      vaultState: '',
      zswapState: '',
      parameters: Buffer.from(`${LEDGER_PARAMETERS_HEADER}..`).toString('base64'),
      accountState: acmeChain.head(),
      account: ADDRESS
    },
  /* A wrap of the newest pay key sealed by this seat, as its own wallet sends it straight to the chain. */
  sealToSeat: async (input: Parameters<VaultBuilderClient['sealToSeat']>[0]) =>
    Buffer.from(
      JSON.stringify({
        signer: s?.seat,
        order: {
          circuit: 'sealToSeat',
          recipient: input.wrap.recipient,
          wrap: input.wrap.sealed,
          payKey: input.wrap.payKey
        }
      })
    ).toString('base64'),
  /* The chain's pay-key epochs; each seat with a sealing key holds its own wrap of the first, as founding and seating leave it, and every wrap sealed since. */
  payKeyWraps: async () => ({
    newest: {
      epoch: payKeysOnTheChainNow().length - 1,
      commitment: payKeyCommitmentOf(payKeysOnTheChainNow().at(-1)!)
    },
    seats: [...new Set([...seated().values(), ...sealingKeyOfTakenSeat.keys()])].map((leaf) => {
      const sealingKey = sealingKeyOf(leaf.toLowerCase());
      if (sealingKey === null) return { leaf: leaf as Hex, sealingKey: null, wraps: [] };
      const wrap = sealPayKeyTo({ account: ADDRESS as Hex, seat: leaf as Hex, key: FIRST_PAY_KEY, sealingKey });
      return { leaf: leaf as Hex, sealingKey: toHex(sealingKey), wraps: [toHex(wrap), ...wrapsOnTheChainOf(leaf)] };
    }),
    openRuns: openRunsOnTheChain(),
    runsPastTheirTime: []
  }),
  /* The account's `sealingKeys` as each seat's own wallet publishes them, seeded here until a seat publishes its own. */
  sealingKeys: async (_state: string, seats: readonly string[]) =>
    seats.map((leaf) => {
      const key = sealingKeyOf(leaf.toLowerCase());
      return key === null ? null : toHex(key).toLowerCase();
    }),
  vaultOnChain: async () => vaultAsTheIndexerHoldsIt(),
  vaultsOnChain: async ({ vaults }: { vaults: readonly string[] }) => {
    const unreadable = vaults.find((v) => VAULTS_UNREADABLE.has(v.toLowerCase()));
    if (unreadable !== undefined) throw new Error(`the indexer could not read vault ${unreadable}`);
    return vaults.map(() => vaultAsTheIndexerHoldsIt());
  },
  eventsOf: async () => [],
  createdBy: async () => null,
  runsOutrun: async () => ({}),
  vouchedRunIdentity: async () => null,
  seatInvited: seatProofFrom(invitees),
  superAdmins: superAdminWorkerOver(accountListsNoRetiredVault)
});

/* The vault service is reached over the machine's own network with the fetch this file loaded with, whatever a page has put in its place. */
const ownFetch = globalThis.fetch.bind(globalThis);

/* The service as a wallet reaches it: the chain's own sends are taken by the chain double, a vault's records by the vault service. */
const serviceFor =
  (vaultBase: () => string) =>
  (person: string): AnsweredCall =>
  async (method, path, body) => {
    if (method === 'POST' && /^\/api\/invites\/[^/]+\/seat$/u.test(path)) {
      const proof: unknown = JSON.parse(Buffer.from(bodyString(JSON.parse(body!), 'tx'), 'base64').toString('utf8'));
      const threshold = bodyString(proof, 'threshold');
      try {
        theInviteeTakesTheSeatHere(
          bodyString(proof, 'proposal'),
          { coinPublicKey: bodyString(proof, 'coinPublicKey'), addressSalt: bodyString(proof, 'addressSalt') },
          bodyString(proof, 'leaf')
        );
      } catch (e) {
        return { status: 409, body: { error: e instanceof Error ? e.message : String(e) } };
      }
      if (threshold !== '0') {
        const h = chains.get(CO)!;
        chains.set(CO, { ...h, approvals: Number(threshold), seatBar: Math.max(h.seatBar, Number(threshold)) });
      }
      return { status: 200, body: { sent: true } };
    }
    if (method === 'POST' && path === `/api/accounts/${CO}/proven`) {
      const move: unknown = JSON.parse(bodyString(JSON.parse(body!), 'tx'));
      const held = bodyField(move, 'held');
      const approvals = bodyField(held, 'approvals');
      if (typeof approvals !== 'number') throw new Error('the anchor call names no approvals');
      try {
        acmeChain.move(
          bodyString(move, 'previous'),
          bodyString(move, 'batch'),
          { approvals, signerRoot: bodyString(held, 'signerRoot') },
          bodyString(move, 'tag')
        );
      } catch (e) {
        return { status: 409, body: { error: e instanceof Error ? e.message : String(e) } };
      }
      events.push('anchored');
      return { status: 200, body: {} };
    }
    /* The vault records, one by one or many in one read, and the company's runs, are the vault service's. */
    if (
      /^\/api\/accounts\/[^/]+\/vaults\/[^/]+\/records\//u.test(path) ||
      /^\/api\/accounts\/[^/]+\/(vault-records\/read|runs)(\?|$)/u.test(path)
    ) {
      const r = await ownFetch(vaultBase() + path, {
        method,
        ...(body === undefined ? {} : { body }),
        headers: { 'content-type': 'application/json', 'x-test-person': person }
      });
      return { status: r.status, body: await r.json().catch(() => ({})) };
    }
    return sendAs(person)(path, { method, ...(body === undefined ? {} : { body }) });
  };

const databases = new Map<string, IDBFactory>();
/* Each wallet keeps what its device has checked in its own browser storage, kept between its actions. */
const inItsOwnBrowser = (w: Wallet): void => {
  if (!databases.has(w.person)) databases.set(w.person, new IDBFactory());
  (globalThis as { indexedDB?: IDBFactory }).indexedDB = databases.get(w.person);
};

/* The invitation links the wallets showed, newest last. */
const linksShown: string[] = [];

/** A door the wallet's acts on this company never use. */
const notUsedHere = (what: string) => (): never => {
  throw new Error(`no action of this company asks the wallet to ${what}`);
};
const contextFor = (
  w: Wallet,
  intent: ActIntent,
  at: { step: number; steps: number },
  call: AnsweredCall,
  told: Record<string, string | number>
): StepContext => {
  inItsOwnBrowser(w);
  return stepOverItsCall({
    intent,
    asker: { origin: ORIGIN, name: 'Payroll', rdns: 'example.payroll' },
    person: w.person,
    held: {
      identity: w.identity,
      secret: w.secret,
      account: 0,
      wallet: { drewTheLabel: () => false }
    },
    at: at,
    signal: new AbortController().signal,
    relay: async () => {
      throw new Error('an action of this company sends through its calls, never a bare relay');
    },
    call,
    tell: (o: Readonly<Record<string, string | number>>) => {
      Object.assign(told, o);
    },
    show: (words: Words) => {
      const link = words.values?.['link'];
      if (typeof link === 'string') linksShown.push(link);
    },
    confirm: async () => undefined,
    /* The person pays a call's fee from their own DUST when the service's sponsorship does not, as a seal needs. */
    confirmFee: async () => true,
    releaseReadKeys: () => undefined,
    sentByTheWallet: () => undefined,
    seenOnTheChain: () => undefined,
    keyring: {
      open: () => ({
        read: () => w.kept,
        metadata: notUsedHere('read the metadata of the keys'),
        seal: notUsedHere('seal the keys itself'),
        letGo: notUsedHere('let the keys go')
      }),
      keep: async (change: (k: Keyring) => Keyring) => {
        w.kept = change(w.kept);
      }
    }
  });
};

/* Who is acting: the builder that answers is their seat's, or the bare builder of a wallet that holds no seat yet. */
const actor: { is: Wallet | null } = { is: null };
let serviceAs: (person: string) => AnsweredCall = () => {
  throw new Error('the company is not made yet');
};

const countsOf = (
  steps: readonly { readonly title: { readonly key: string } }[],
  calls: readonly Counted[],
  doors: readonly DoorCounted[],
  log: readonly Logged[]
): StepCount[] =>
  steps.map((s, i) => {
    const routes: Record<string, number> = {};
    for (const c of calls) if (c.step === i + 1) routes[c.route] = (routes[c.route] ?? 0) + 1;
    const byDoor: Record<Door, number> = { holders: 0, onChain: 0, builder: 0, indexer: 0 };
    const asks: Record<string, number> = {};
    for (const d of doors) {
      if (d.step !== i + 1) continue;
      byDoor[d.door] += 1;
      asks[`${d.door} ${d.ask}`] = (asks[`${d.door} ${d.ask}`] ?? 0) + 1;
    }
    const carried = log.filter((c) => c.step === i + 1).reduce((n, c) => n + c.carried, 0);
    return { step: i + 1, title: s.title.key, routes, doors: byDoor, asks, carried };
  });

/* Runs steps as `w`'s wallet, with every service call and door read counted against the step that made it. */
async function countedSteps(
  name: string,
  intent: ActIntent,
  steps: readonly ActionStep[],
  w: Wallet,
  told: Record<string, string | number>
): Promise<IntentCount> {
  refuseLateDoorAsks();
  const calls: Counted[] = [];
  const log: Logged[] = [];
  const doors: DoorCounted[] = [];
  actor.is = w;
  const service = serviceAs(w.person);
  try {
    for (const [i, s] of steps.entries()) {
      if (s.notNeeded?.(told) === true) continue;
      tally.step = i + 1;
      tally.doors = doors;
      try {
        await s.run(
          contextFor(
            w,
            intent,
            { step: i + 1, steps: steps.length },
            countedCalls(name, i + 1, service, calls, log),
            told
          )
        );
      } catch (e) {
        if (e instanceof StepRefused)
          throw new Error(
            `the ${name} act stopped at step ${i + 1}: ${e.words.key} ${JSON.stringify(e.words.values ?? {})}`,
            { cause: e }
          );
        throw e;
      }
    }
  } finally {
    tally.step = null;
  }
  return { told, steps: countsOf(steps, calls, doors, log), log };
}

/**
 * Runs the intent the wallet registers under `name` as `by`'s wallet, step by step, with every service call and
 * every door read counted against the step that made it. Refuses, naming the step, when the action refuses.
 */
export async function runIntent(name: string, intent: ActIntent, company: Company, by: string): Promise<IntentCount> {
  return runIntentAs(name, intent, company, by, (steps) => steps);
}

/**
 * Runs the intent the wallet registers under `name` as `runIntent` does, over the steps `stepsOf` makes of the action's
 * own: so a check can be watched to fail on a step list one change away from the action's.
 */
export async function runIntentAs(
  name: string,
  intent: ActIntent,
  company: Company,
  by: string,
  stepsOf: (steps: readonly ActionStep[]) => readonly ActionStep[]
): Promise<IntentCount> {
  const def: ActionDefinition | null = actionFor(name);
  if (def === null) throw new Error(`the wallet registers no ${name} act`);
  const w = company.wallet(by);
  const told: Record<string, string | number> = {};
  const refused = await def.check(intent, contextFor(w, intent, { step: 0, steps: 0 }, serviceAs(w.person), told).held);
  if (refused !== null) throw new Error(`the ${name} act refused before it ran: ${refused.key}`);
  return countedSteps(name, intent, stepsOf(def.steps(intent)), w, told);
}

/** Runs, counted, the upkeep a seat's wallet does at the start and end of its next act, under the routes of giving vault keys. */
export async function runUpkeep(company: Company, by: string): Promise<IntentCount> {
  const intent: ActIntent = { name: 'give-vault-keys', fields: company.fields };
  const w = company.wallet(by);
  const read = keptReach((c) => companyReachFor(c, madeDouble(doubles.chain), madeDouble(doubles.builder), why));
  const upkeep = upkeepSteps({ reach: read.at, renew: read.renew }, {});
  return countedSteps('give-vault-keys', intent, [upkeep.first, upkeep.last], w, {});
}

/**
 * Runs `open` as `by`'s device, with every read of the chain, builder and indexer doubles counted against it, and hands
 * back what it came to with those reads. A screen's opening is counted this way; an action's steps by `runIntent`.
 */
export async function doorsCountedWhile<T>(
  company: Company,
  by: string,
  open: () => Promise<T>
): Promise<{ readonly value: T; readonly doors: readonly DoorCounted[] }> {
  refuseLateDoorAsks();
  const doors: DoorCounted[] = [];
  actor.is = company.wallet(by);
  tally.step = 1;
  tally.doors = doors;
  try {
    return { value: await open(), doors };
  } finally {
    tally.step = null;
  }
}

/**
 * The company's chain and the acting device's builder, each ask counted by its door while one is being counted; and
 * the same chain uncounted, as a person's own wallet reads it to answer what the page asks it.
 */
export const companyDoors = (): {
  readonly chain: CompanyChain;
  readonly builder: VaultBuilderClient;
  readonly walletReads: CompanyChain;
} => ({
  chain: madeDouble(doubles.chain),
  builder: madeDouble(doubles.builder),
  walletReads: madeDouble(doubles.uncounted)
});

const vaultIdOf = (i: number): Hex => (0xa0 + i).toString(16).repeat(32) as Hex;
const sizeOf = (s: CompanySize, seats: number): Required<CompanySize> => ({
  people: s.people,
  vendors: s.vendors ?? 0,
  vaults: s.vaults ?? 0,
  proposals: s.proposals ?? 0,
  runs: s.runs ?? 0,
  payments: s.payments ?? 0,
  oneOffs: s.oneOffs ?? 0,
  policies: s.policies ?? 0,
  seats,
  anchoredBatches: Math.max(1, s.anchoredBatches ?? 1)
});
/** Refuses a size whose records `growTo` cannot file, naming why. */
export const refuseWhatIsNotFiled = (s: CompanySize): void => {
  const want = sizeOf(s, 0);
  if (want.runs > 0 && want.people > 0)
    throw new Error(
      'this company raises no run beside people only invited: a run is drawn only when everyone on the roster is admitted'
    );
  if ((want.runs > 0 || want.oneOffs > 0) && want.vaults === 0)
    throw new Error("a run or a one-off payment is paid from the company's first vault, and this size holds none");
  if (want.payments > want.runs)
    throw new Error('payments are the payments of runs raised, so a size holds no more of them than runs');
  if (want.policies > Math.max(0, want.vaults - 1))
    throw new Error(
      'a spending policy is set for each vault after the first, so a size holds fewer of them than vaults'
    );
};

/* What `growTo` raises through the founding seat's actions, by what each is counted as. */
const RAISED = ['runs', 'runs open', 'payments', 'oneOffs', 'policies', 'proposals'] as const;
type Raised = Readonly<Record<(typeof RAISED)[number], number>>;
/* What the company holds now of what `growTo` raises, as the service and the test's chain hold it: runs, runs open or paid, open one-off payments, vaults with a spending policy, and other open proposals. */
const raisedHeld = async (): Promise<Raised> => {
  const runs = await keptNow.at(CO).read((reads) => reads.listRuns());
  const proposals = new Map((await keptNow.at(CO).read((reads) => reads.listProposals())).map((p) => [p.id, p]));
  const chainIdsOf = (r: SealedRun): string[] =>
    Object.values(r.proposalIds ?? {}).map((id) => String(proposals.get(id)?.chainId ?? '').toLowerCase());
  const open = openOnTheChain();
  const openIds = new Set(open.map((o) => o.id));
  const ofRuns = new Set(runs.flatMap(chainIdsOf));
  return {
    runs: runs.length,
    'runs open': runs.filter((r) => chainIdsOf(r).some((id) => openIds.has(id))).length,
    payments: runs.filter(paidWholeOnTheChain).length,
    oneOffs: open.filter((o) => o.change === 'run' && !ofRuns.has(o.id)).length,
    policies: policiesSetOnTheChain(),
    proposals: open.filter((o) => o.change !== 'run').length
  };
};
/* Refuses, naming each, what `growTo` was to raise and the company does not hold as raised: what it holds now less what it held `before` must be what `raising` says. */
const refuseWhatWasNotRaised = async (before: Raised, raising: Raised): Promise<void> => {
  const now = await raisedHeld();
  const asked = (k: keyof Raised): number => Math.max(0, raising[k]);
  const short = RAISED.filter((k) => now[k] - before[k] !== asked(k));
  if (short.length > 0) {
    throw new Error(
      `the company grown does not hold what was raised: ${short.map((k) => `${k} ${now[k] - before[k]} more, where ${asked(k)} were raised`).join('; ')}`
    );
  }
};

/* One filing of the company's records as the founding seat files it, through the function the product files it with. */
type Filing = () => Promise<unknown>;
const personFiled =
  (i: number): Filing =>
  () =>
    inviteHere(
      ACME,
      ADA,
      'employee',
      {
        name: `Person ${i}`,
        email: `person${i}@acme.co`,
        title: 'Engineer',
        asset: 'TEST',
        baseAmount: 1000n,
        classification: 'full-time',
        startDate: '2026-10-01'
      },
      ORIGIN,
      writesOver(sendAs(ADA.person))
    );
const vendorFiled =
  (i: number): Filing =>
  () =>
    inviteHere(
      ACME,
      ADA,
      'vendor',
      {
        name: `Vendor ${i}`,
        email: null,
        startDate: '2026-10-01',
        terms: { kind: 'one-off' },
        network: NETWORK
      },
      ORIGIN,
      writesOver(sendAs(ADA.person))
    );
const vaultNamed =
  (vault: Hex, i: number): Filing =>
  () =>
    fileVaultInfoHere(
      {
        accountId: CO,
        companyKeys: KEY,
        signingSecret: ADA.signingSecret as Hex,
        directory: directoryOf(ADA),
        entered: ADA.entered,
        records: vaultInfoRecordsFor(
          CO,
          ADA.signingSecret as Hex,
          async (asked) => judgeIn(await directoryOf(ADA)(asked)),
          storeReachOver((path, init) => sendAs(ADA.person)(path, init), CO)
        )
      },
      { vault, name: `Vault ${i}`, description: '', over: null }
    );

/*
 * Payee `n`, invited by the founding seat through the function the product invites with, and accepted from their own
 * wallet with the code it signs for the company; then the company's records are anchored, so no action finds it unanchored.
 */
const payeeWaitingIn = async (n: number): Promise<PayeeWaiting> => {
  const wallet = new Uint8Array(32).fill(60 + n);
  const name = `Payee ${n}`;
  const made = await inviteHere(
    ACME,
    ADA,
    'employee',
    {
      name,
      email: `payee${n}@acme.co`,
      title: 'Engineer',
      asset: NIGHT,
      baseAmount: 1000n,
      classification: 'full-time',
      startDate: '2026-10-01'
    },
    ORIGIN,
    writesOver(sendAs(ADA.person))
  );
  const code = signJoinCode(identityFromSecret(wallet), LABEL, `usr_payee${n}`, {
    kind: 'payee',
    address: unshieldedPayeeFor(toHex(wallet) as Hex, NETWORK).bech32,
    payslipKey: 'cd'.repeat(32)
  });
  const accepted = await acceptAsPayeeHere(
    await openInvitationHere(made.link, sendAs(null)),
    code,
    sendAs(`usr_payee${n}`)
  );
  await anchorTheRecordsHere(throughAView(anchorDoorsOf(ADA)));
  return { id: made.person!, name, fingerprint: accepted.fingerprint };
};

/*
 * The chain as the wallet reads it: the seats the test chain holds, the vaults filed and those its account adopted, its
 * anchor's head, the spending policies its roles hold, and its record of payments.
 */
const chainHolding = (vaults: readonly Hex[]): CompanyChain => ({
  holders: async () => ({ ...(await acmeReads.holders()), adoptedVaults: [...vaults, ...vaultsAdoptedOnTheChain()] }),
  callState: async () => ({ blockHash: 'b', accountState: acmeChain.head(), parameters: 'PP' }),
  roles: async (_a, _l, keys) => rolesOnTheChain(keys),
  /* The account's record of payments as the test's chain holds it: the entries paid, and the rounds it holds open of the proposals the company filed. */
  payments: async () => {
    const rounds = await theChain(
      (await keptNow.at(CO).read((reads) => reads.listProposals())).map((p) => String(p.chainId).toLowerCase())
    );
    const paid = new Set(paidOnChain);
    return (entries) => ({
      ...payKeysReadOff(payKeysOnTheChainNow()),
      held: entries.filter((e) => paid.has(e.toLowerCase())),
      heldBefore: [],
      openRounds: Object.keys(rounds)
        .filter((id) => rounds[id]!.held === 'open')
        .sort(),
      entries: paid.size
    });
  },
  indexer: { indexerUri: 'https://indexer.example', indexerWsUri: 'wss://indexer.example' }
});

/* Each seat's wallet is handed the company's key, wrapped to the wrapping key it keeps. */
const keysWrappedTo = async (seats: readonly Seat[]): Promise<void> => {
  await keptNow.account({
    ...(await keptNow.at(CO).read((reads) => reads.getAccount()))!,
    wrappedKeys: seats.map((s) => ({
      signerId: `sgn_${s.person}`,
      ...wrapKey(KEY, toHex(x25519.getPublicKey(fromHex(wrappingSecretOf(s)))) as Hex)
    }))
  });
};

/* The service's vault records and the company's runs, served on their own, to the company's members only. */
const vaultService = async (): Promise<ReturnType<express.Express['listen']>> => {
  const app = express();
  const signedIn = signedInByTheTestHeader(fileDatabase);
  const member = companyCheck;
  /* The list of the company's runs answers what the store holds by the verdict the service's own route gives on a chain: refused when a run no chain wrote is listed beside one a chain did. */
  app.get('/api/accounts/:id/runs', signedIn, member, async (req, res) => {
    const verdict = decideList('chain', await keptNow.at(String(req.params['id'])).read((reads) => reads.listRuns()));
    if (verdict.listed) res.json(verdict.rows);
    else res.status(409).json({ error: verdict.message, code: verdict.refusal, counts: verdict.counts });
  });
  app.use(
    runRoutes({
      signedIn,
      member,
      store: store(),
      directoryOf: (scope) => directoryNowOf(store(), chainRead, scope),
      wiring: () => 'simulated'
    })
  );
  mountTheVaultRecords(app);
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => resolve(server));
  });
};

/* A vault's start as the founding seat's device files it: its nonce secret, and its record of notes, empty. */
const vaultStartedBy =
  (ada: Wallet, call: AnsweredCall, chain: CompanyChain, builder: VaultBuilderClient, vault: Hex): Filing =>
  async () => {
    const fields = { record: CO, company: LABEL as string, account: ADDRESS as string };
    const ctx = contextFor(ada, { name: 'invite', fields }, { step: 1, steps: 1 }, call, {});
    const r = await keptReach((c) => companyReachFor(c, chain, builder, why)).at(ctx);
    const { publicKey } = sealingKeyPairOf(seatKeysFor(ada.identity, LABEL, r.seat.seat ?? FOUNDING_SEAT).sealingSeed);
    const doors = rebuildDoorsIn(ctx, r, {});
    await doors.records('nonce-secret').put(vault, startNonceSecret(vault, [{ seat: r.leaf, sealingKey: publicKey }]));
    await new SealedNotePool(
      doors.records('pool'),
      { signerId: doors.me.signerId, wrappingSecret: doors.me.wrappingSecret },
      doors.signers
    ).create(vault, { notes: [] });
  };

/* The open proposals a company can be grown by, raised as the founding seat raises them: changes of the approvals asked, then the retiring of each vault. */
const raisableIn = (company: Company): readonly (readonly [ActIntent['name'], Record<string, string>])[] => [
  ...Array.from({ length: company.seats().length }, (_, i) => String(i + 1))
    .filter((t) => t !== '2')
    .map((threshold) => ['change-threshold', { threshold }] as const),
  ...company.vaults().map((vault) => ['retire-vault', { vault }] as const)
];

/* The wallet action `name` run as the founding seat's wallet, on the company's own fields and `more`. */
const byTheFoundingSeat = (
  company: Company,
  name: ActIntent['name'],
  more: Readonly<Record<string, string>>
): Promise<IntentCount> => runIntent(name, { name, fields: { ...company.fields, ...more } }, company, ADA.person);

/*
 * In a company that asks for one approval, raises a change to two, which one seat carries out, so every raise after it
 * waits for a second seat.
 */
async function twoApprovalsAsked(company: Company): Promise<void> {
  if (chains.get(CO)!.approvals < 2) await byTheFoundingSeat(company, 'change-threshold', { threshold: '2' });
}

/* Raises the company's open proposal number `at` (from 0), after two approvals are asked, so it waits for a second seat. */
async function proposalRaisedIn(company: Company, at: number): Promise<void> {
  await twoApprovalsAsked(company);
  const next = raisableIn(company)[at];
  if (next === undefined)
    throw new Error(
      `this company raises at most ${raisableIn(company).length} open proposals: one for each other count of approvals and one for each vault`
    );
  const state = (await byTheFoundingSeat(company, ...next)).told['state'];
  if (state !== 'waiting-for-approvals')
    throw new Error(`a ${next[0]} raised to grow the company was ${String(state)}, not left open`);
}

/* The company's run number `n` (from 0), raised as the founding seat raises one: a payee waiting is admitted first, then the run is drawn on the device and handed back as the service keeps it. */
async function runRaisedIn(company: Company, n: number): Promise<SealedRun> {
  const p = await company.payeeWaiting();
  await byTheFoundingSeat(company, 'admit-person', {
    kind: 'employee',
    person: p.id,
    personName: p.name,
    fingerprint: p.fingerprint
  });
  const now = Math.floor(Date.now() / 1000);
  const raised = await byTheFoundingSeat(company, 'raise-run', {
    period: `2027-${String(3 + n).padStart(2, '0')}`,
    vault: company.vaults()[0]!,
    token: NIGHT,
    form: 'public',
    opensAt: String(now + 3600),
    closesAt: String(now + 86_400)
  });
  const run = (await keptNow.at(CO).read((reads) => reads.listRuns())).find((r) => r.id === raised.told['run']);
  if (raised.told['state'] !== 'raised' || run === undefined)
    throw new Error(`a run raised to grow the company was left at ${JSON.stringify(raised.told)}, not raised`);
  return run;
}

/*
 * A one-off payment of the first vault's public Night to a public payee of its own, the `n`th (from 0), raised from the
 * founding seat's own wallet; the company asks two approvals, so it is left open, waiting for a second seat.
 */
async function oneOffRaisedIn(company: Company, n: number): Promise<IntentCount> {
  const payee = unshieldedPayeeFor(toHex(new Uint8Array(32).fill(90 + n)) as Hex, NETWORK).bech32;
  const raised = await byTheFoundingSeat(company, 'one-off-payment', {
    vault: company.vaults()[0]!,
    token: NIGHT,
    amount: String(10 + n),
    payee,
    reason: `One-off ${n}`
  });
  if (raised.told['state'] !== 'awaiting-approvals')
    throw new Error(
      `a one-off payment raised was left at ${JSON.stringify(raised.told)}, not waiting for its approvals`
    );
  return raised;
}

/*
 * The spending policy number `n` (from 0) set for the vault after it in Night: raised from the founding seat's wallet,
 * then approved and carried out from the second seat's.
 */
async function policySetIn(company: Company, n: number): Promise<void> {
  const vault = company.vaults()[1 + n]!;
  const raised = await byTheFoundingSeat(company, 'set-spending-policy', {
    vault,
    token: NIGHT,
    bands: '100:1,500:2,900:2,1000:3',
    periodLimit: '1000',
    periodStart: '0',
    periodLength: '2592000'
  });
  const approved = await runIntent(
    'approve-proposal',
    {
      name: 'approve-proposal',
      fields: {
        ...company.fields,
        kind: 'spending-policy',
        vault,
        proposal: String(raised.told['proposal'])
      }
    },
    company,
    BO.person
  );
  if (approved.told['state'] !== 'carried-out')
    throw new Error(
      `a spending policy set to grow the company was left at ${JSON.stringify(approved.told)}, not carried out`
    );
}

/** Makes the company and seeds it to `records` before the file's tests run, anchored in `anchoredBatches` batches. With `vaultRows` the service also lists each vault it adopts. Call it once, where the file's tests are declared. */
export function aCompanyOf(records: CompanySize, served: { readonly vaultRows?: boolean } = {}): Company {
  refuseWhatIsNotFiled(records);
  const extra = Array.from({ length: Math.max(0, (records.seats ?? 3) - 3) }, (_, i) =>
    seatOf(`seat${i + 4}`, 20 + i, LABEL, ADDRESS, CO, ADA)
  );
  aCompanyWhoseSignersChange(2, extra, served);
  const seats = (): readonly Seat[] => [ADA, BO, CY, ...extra];
  for (const s of seats()) keysOfSeats.set(s.committeeKey.value, new Uint8Array(32).fill(s.n + 100));
  const wallets = new Map<string, Wallet>();
  const invitees: Wallet[] = [];
  const vaults: Hex[] = [];
  const held = { people: 0, vendors: 0, vaults: 0, proposals: 0, runs: 0, payments: 0, oneOffs: 0, policies: 0 };
  const runsRaised: SealedRun[] = [];
  let oneOffsRaised = 0;
  let size = sizeOf({ people: 0 }, seats().length);
  let received = 0;
  let payees = 0;
  let vaultBase = '';
  let vaultServer: ReturnType<express.Express['listen']> | null = null;

  const seated = (): Map<string, string> => new Map(seats().map((s) => [s.signingSecret.toLowerCase(), s.seat]));
  const builders = new Map<string, VaultBuilderClient>();
  const chain = chainHolding(vaults);
  const service = serviceFor(() => vaultBase);
  const wallet = (person: string): Wallet => {
    const seat = seats().find((s) => s.person === person);
    if (!wallets.has(person)) {
      if (seat !== undefined) wallets.set(person, seatedWallet(seat));
      else {
        const w = walletWith(person, 81 + invitees.length);
        invitees.push(w);
        wallets.set(person, w);
      }
    }
    return wallets.get(person)!;
  };
  const sealingKeyOf = (leaf: string): Uint8Array | null => {
    const s = seats().find((x) => x.seat.toLowerCase() === leaf);
    return s === undefined
      ? (sealingKeyOfTakenSeat.get(leaf) ?? null)
      : sealingKeyOfSeat(wallet(s.person), s.signingSecret);
  };
  const builderOf = (s: Seat | null): VaultBuilderClient => {
    const key = s?.person ?? '';
    if (!builders.has(key))
      builders.set(
        key,
        builderFor(s, seated, () => invitees, sealingKeyOf)
      );
    return builders.get(key)!;
  };
  const fields = { record: CO, company: LABEL as string, account: ADDRESS as string };

  const vaultStarted = (vault: Hex): Filing =>
    vaultStartedBy(wallet(ADA.person), service(ADA.person), chain, builderOf(ADA), vault);
  /* Raises the runs, records their payments paid, raises the one-off payments and sets the spending policies `want` holds, after two approvals are asked. */
  const moneyFiledTo = async (want: Required<CompanySize>, self: Company): Promise<void> => {
    if (want.runs > held.runs || want.oneOffs > held.oneOffs || want.policies > held.policies)
      await twoApprovalsAsked(self);
    for (; held.runs < want.runs; held.runs += 1) runsRaised.push(await runRaisedIn(self, held.runs));
    for (; held.payments < want.payments; held.payments += 1) await aRunPaidOnTheChain(runsRaised[held.payments]!);
    for (; held.oneOffs < want.oneOffs; held.oneOffs += 1) await oneOffRaisedIn(self, oneOffsRaised++);
    for (; held.policies < want.policies; held.policies += 1) await policySetIn(self, held.policies);
  };
  const growTo = async (
    asked: CompanySize,
    self: Company,
    anchored: (doors: AnchorDoorsBare) => Promise<unknown> = (d) => anchorTheRecordsHere(throughAView(d))
  ): Promise<void> => {
    refuseWhatIsNotFiled(asked);
    const want = sizeOf(asked, seats().length);
    const before = await raisedHeld();
    const raising: Raised = {
      runs: want.runs - held.runs,
      'runs open': want.runs - held.runs,
      payments: want.payments - held.payments,
      oneOffs: want.oneOffs - held.oneOffs,
      policies: want.policies - held.policies,
      proposals: want.proposals - held.proposals
    };
    const filings: Filing[] = [];
    for (; held.people < want.people; held.people += 1) filings.push(personFiled(held.people));
    for (; held.vendors < want.vendors; held.vendors += 1) filings.push(vendorFiled(held.vendors));
    for (; held.vaults < want.vaults; held.vaults += 1) {
      const vault = vaultIdOf(held.vaults);
      vaults.push(vault);
      await keptNow.at(CO).write((ops) =>
        ops.putCompanyVault(
          {
            accountId: CO,
            vault,
            deployedAt: `2026-10-01T00:00:${String(held.vaults).padStart(2, '0')}.000Z`,
            deployRef: `ref${held.vaults}`,
            intended: { committee: [], threshold: 1 },
            bornHeld: true
          },
          0
        )
      );
      filings.push(vaultNamed(vault, held.vaults), vaultStarted(vault));
    }
    const per = Math.ceil(filings.length / want.anchoredBatches);
    for (let at = 0; at < filings.length; at += per) {
      for (const f of filings.slice(at, at + per)) await f();
      await anchored(anchorDoorsOf(ADA));
    }
    await moneyFiledTo(want, self);
    for (; held.proposals < want.proposals; held.proposals += 1) await proposalRaisedIn(self, held.proposals);
    await refuseWhatWasNotRaised(before, raising);
    size = want;
  };
  const company: Company = {
    size: () => size,
    wallet,
    seats,
    vaults: () => [...vaults],
    fields,
    growTo: (asked, anchored) => growTo(asked, company, anchored),
    served: () => received,
    lastLink: () => linksShown.at(-1) ?? '',
    call: (person) => serviceAs(person),
    companyKey: KEY as Hex,
    openProposals: async () =>
      (await keptNow.at(CO).read((reads) => reads.listProposals())).filter(
        (p) => (p as { readonly status?: string }).status === 'open'
      ).length,
    payeeWaiting: () => payeeWaitingIn((payees += 1)),
    oneOffRaised: () => oneOffRaisedIn(company, oneOffsRaised++),
    held: async () => ({
      people: (await keptNow.at(CO).read((reads) => reads.listInvites())).filter((i) => i.kind === 'employee').length,
      vendors: (await keptNow.at(CO).read((reads) => reads.listInvites())).filter((i) => i.kind === 'vendor').length,
      vaults: new Set([...vaults, ...vaultsAdoptedOnTheChain()].map((v) => v.toLowerCase())).size,
      proposals: (await keptNow.at(CO).read((reads) => reads.listProposals())).length,
      'open proposals': await company.openProposals(),
      policies: policiesSetOnTheChain()
    })
  };

  beforeAll(async () => {
    serviceAs = (person) => {
      const s = service(person);
      return async (m, p, b) => {
        received += 1;
        return s(m, p, b);
      };
    };
    doubles.chain = countedDoors(() => chain);
    doubles.uncounted = chain;
    /* Each device has a builder of its own, and the wallet keeps the first one it is given, so each builder answers as the seat of the person acting when it is asked. */
    const proxies = new Map<string, VaultBuilderClient>();
    const acting = (): Seat | null => seats().find((s) => s.person === (actor.is?.person ?? '')) ?? null;
    Object.defineProperty(doubles, 'builder', {
      configurable: true,
      get: () => {
        const person = actor.is?.person ?? '';
        if (!proxies.has(person))
          proxies.set(
            person,
            countedDoors(() => builderOf(acting()))
          );
        return proxies.get(person)!;
      }
    });
    await keysWrappedTo(seats());
    vaultServer = await vaultService();
    vaultBase = `http://127.0.0.1:${portOf(vaultServer)}`;
    await growTo(records, company);
    events.length = 0;
  }, 170_000);
  afterAll(
    () =>
      new Promise<void>((resolve) => {
        delete (globalThis as { indexedDB?: IDBFactory }).indexedDB;
        if (vaultServer === null) resolve();
        else vaultServer.close(() => resolve());
      })
  );

  return company;
}
