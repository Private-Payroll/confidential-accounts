/* A company as a wallet test stands it in: what the test serves answers, and every other door refuses by name. */
import { identityFromSecret, newSecret } from 'midnight-identity/keys/derivation';
import { ACT_ENDED_SCHEMA, type ActEnded, type ActingChannel } from 'midnight-identity/profile/channel';
import { drawCompanyLabel } from 'midnight-identity/profile/company-label';
import type { ActIntent, ActRequest } from 'midnight-identity/profile/request';
import type { Signer } from 'vaults-core/core/types.js';
import { aSealedAccount } from 'vaults-core/testing/a-sealed-account-of-members.js';
import { accountAddressFrom } from 'vaults-core/testing/branded-ids.js';
import type { CompanyKeyHere } from 'vaults-web-shared/company-key-here.js';
import type { Keyring } from 'vaults-web-shared/keyring-blob.js';
import type { OneOffRaisedHere } from 'vaults-web-shared/one-off-under-way.js';
import type { ChargeInFlight } from 'vaults-web-shared/run-charged-here.js';
import type { AnsweredCall } from 'vaults-web-shared/service-asks.js';
import { type SuperAdminWorker, superAdminWorkerOver } from 'vaults-web-shared/super-admin-asks.js';
import { aOneSeatDirectory, ONE_SEATS_COMMITTEE } from 'vaults-web-shared/testing/a-companys-records-read-here.js';
import { aWorkerAnswering } from 'vaults-web-shared/testing/a-worker-that-answers-only-what-a-test-hands-it.js';
import type { SecretKeptHere } from 'vaults-web-shared/vault-doors.js';
import { inFlightInMemory } from 'vaults-web-shared/vault-operation.test-support.js';
import type { DirectoryHere } from 'vaults-web-shared/vault-page-doors.js';
import type { PaymentInFlight } from 'vaults-web-shared/vault-payment-in-flight.js';
import { expect } from 'vitest';

import EN from '../locales/en.json' with { type: 'json' };
import type { ApproveProposalReach } from './approve-proposal.js';
import { askedAsTheRunnerAsks } from './asked-as-the-runner-asks.test-support.js';
import type { CompanyChain, CompanyReach } from './company-reach.js';
import { type ActKeyring, type StepContext, StepRefused } from './definition.js';
import type { InviteReach } from './invite.js';
import type { OneOffPaymentReach } from './one-off-payment.js';
import { paymentRecordOnce } from './payments-on-the-chain.js';
import { NO_VIEW_OPENED, stepOverItsCall } from './step-views.test-support.js';

const secret = newSecret();
/** The keys this wallet holds: one fresh identity, its secret and its first account. */
export const HELD = { identity: identityFromSecret(secret), secret, account: 0 };
/** The company's account on the chain. */
export const ACCOUNT = accountAddressFrom('c0'.repeat(32));
/** The wallet's own words, by key. */
export const WORDS: Readonly<Record<string, string>> = EN;

/** The company's key as this seat holds it: one key, at epoch 0, that it seals with. */
export const aCompanyKeyHere = (): CompanyKeyHere => ({
  epoch: 0,
  key: '11'.repeat(32),
  newest: 0,
  keyAt: () => '11'.repeat(32),
  payKeys: new Map(),
  payKey: null,
  answered: new Map(),
  notSealing: null,
  sealing: () => ({ key: '11'.repeat(32), epoch: 0 })
});

/** The page's request for act `name`, with each field left undefined left out. */
export const intent = (name: ActIntent['name'], fields: Readonly<Record<string, string | undefined>>): ActIntent => ({
  name,
  fields: Object.fromEntries(Object.entries(fields).filter((f): f is [string, string] => f[1] !== undefined))
});

/** The refusal `p` ends in. @throws when it ends in anything but a step refused. */
export const refusedAs = async (p: Promise<unknown>): Promise<StepRefused> => {
  const e = await p.then(
    () => null,
    (x: unknown) => x
  );
  expect(e).toBeInstanceOf(StepRefused);
  if (!(e instanceof StepRefused)) throw new Error('the step was not refused');
  return e;
};

/** The company's judges, as a reach holds them. */
export type CompanyJudges = CompanyReach['judges'];
/** What a roster is read with, as the judges give it. */
export type RosterReadsHere = ReturnType<CompanyJudges['rosterReadsFor']>;

const neverAsked = (door: string) => (): never => {
  throw new Error(`this test's company is never asked for ${door}`);
};
const neverRead = (door: string) => async (): Promise<never> => {
  throw new Error(`this test's company never reads ${door}`);
};

/** A roster's reads answering with `served`, refusing every other read by name. */
export const rosterReadsServing = (served: Partial<RosterReadsHere>): RosterReadsHere => ({
  filings: neverRead("the directory's filings"),
  holders: neverRead('who holds the account'),
  anchored: neverRead('what is anchored'),
  leaves: neverRead("each opening's leaf"),
  retiredOnChain: neverRead('what the account recorded for a retirement'),
  invitedSeats: neverRead("each invitation's seat"),
  proposalIdentity: neverRead("a proposal's identity"),
  ...served
});

/** The company's judges answering with `served`, refusing every other judgement by name. */
export const judgesServing = (served: Partial<CompanyJudges>): CompanyJudges => ({
  keysFoundFor: neverAsked("the company's keys in its filings"),
  retiredOnChainFor: neverAsked('what the account recorded for a retirement'),
  vouchingFor: neverAsked("a run's vouching"),
  tagSeatsFor: neverAsked('the seats a tag names'),
  heldReaderFor: neverAsked('a reader of held records'),
  anchoredHere: neverAsked('what is anchored'),
  anchoredForAReader: neverAsked('what is anchored for a reader'),
  leavesFor: neverAsked("each opening's leaf"),
  identityHere: neverAsked("a proposal's identity"),
  invitedSeatsFor: neverAsked("each invitation's seat"),
  rosterReadsFor: neverAsked("the roster's reads"),
  releasedOnceHere: neverAsked("the company's key released once"),
  companyKeysFor: neverAsked("the company's keys"),
  openedHere: neverAsked('the roster opened'),
  openedQuietlyHere: neverAsked('the roster opened quietly'),
  openedInOrder: neverAsked('the rosters opened in order'),
  seatsAdmittedOn: neverAsked('the seats admitted'),
  filingJudgeFor: neverAsked("a judge of the directory's filings"),
  directoryHereFor: neverAsked("the company's directory"),
  directoryWithItsRecordsFor: neverAsked("the company's directory with its records"),
  ...served
});

/** The company's chain answering with `served`, refusing every other read by name. */
export const aChainServing = (served: Partial<CompanyChain>): CompanyChain => ({
  holders: neverRead('who holds the account on the chain'),
  callState: neverRead("the account's call state"),
  indexer: { indexerUri: 'http://indexer.test', indexerWsUri: 'ws://indexer.test' },
  ...served
});

/**
 * A whole reach of the company `served` names, answering with `served` and refusing every door it does not hold by name.
 * @param served the company's identity, its seat and keys, and the doors the test answers
 */
export const aCompanyReachServing = <
  T extends Partial<CompanyReach> &
    Pick<CompanyReach, 'accountId' | 'label' | 'account' | 'seat' | 'leaf' | 'companyKey' | 'companyKeys'>
>(
  served: T
): CompanyReach & T => {
  const reach = {
    stepView: NO_VIEW_OPENED,
    records: neverRead("the company's records"),
    holders: neverRead('who holds the account'),
    judges: judgesServing({}),
    sealed: aSealedAccount(served.accountId, []),
    served: neverAsked("the service's own key"),
    roster: neverRead('the roster'),
    builder: aWorkerAnswering({}),
    vaultsHere: { declare: neverAsked('the vaults it will read'), read: neverRead('a vault') },
    ownCopy: neverAsked("the seat's own copy of a vault's secret"),
    ownPayKey: neverAsked("the seat's own copy of the company's pay key"),
    chain: aChainServing({}),
    /* No wallet stood in: a step that sends is refused, so a test of one hands its own. */
    handOver: { path: 'chain' as const },
    opener: {
      signerId: served.seat.signerId,
      keyOf: neverAsked('a version key opened'),
      companyCopy: neverAsked("the company's copy of a version key")
    },
    ...served
  };
  return { paymentRecord: paymentRecordOnce(reach), ...reach };
};

/** What a stand-in hands back before the test has set it: never reached, as each test sets it first. */
export const setFirst = <T>(v: T | null, what: string): T => {
  if (v === null) throw new Error(`the test did not set ${what}`);
  return v;
};

/** A door the step under test is not meant to reach: reaching it fails the test, naming it. */
export const nothingElse = (what: string) => (): never => {
  throw new Error(`the step reached ${what}, which this test does not stand in`);
};

/** The page that asks a wallet test's steps, as the runner names it. */
export const ASKER = { origin: 'https://app.example', name: 'Payroll', rdns: 'example.payroll' };

/** What differs between the wallet tests' step contexts; every other door refuses by name. */
export interface StepStandIns {
  readonly intent: ActIntent;
  readonly steps: number;
  /** The step's number; absent, step 3. */
  readonly step?: number;
  readonly tell: StepContext['tell'];
  /** The saved keys as the step reads them. */
  readonly keys: Keyring;
  readonly person?: string | null;
  readonly call?: AnsweredCall;
  readonly confirm?: StepContext['confirm'];
  /** The keys the wallet holds, where the test's own words make them; absent, `HELD`. */
  readonly held?: StepContext['held'];
  readonly sentByTheWallet?: StepContext['sentByTheWallet'];
  readonly movesWhoHolds?: StepContext['movesWhoHolds'];
  readonly show?: StepContext['show'];
  /** The saved keys' door as the step opens them, or null for a window carrying none; absent, the door over `keys`. */
  readonly keyring?: StepContext['keyring'];
  readonly registryEntryOwed?: StepContext['registryEntryOwed'];
}

/** The saved keys' door over `read`, keeping each change with `keep`; any other use of the keys refuses by name. */
export const aKeyringReading = (read: () => Keyring, keep: ActKeyring['keep'] = async () => undefined): ActKeyring => ({
  open: () => ({
    read,
    metadata: nothingElse('reading the metadata of the keys'),
    seal: nothingElse('sealing the keys'),
    letGo: nothingElse('letting the keys go')
  }),
  keep
});

/** A step's whole context as the runner hands it, over the calls `call` answers. */
export const aStepContext = (s: StepStandIns): StepContext => {
  const asks = askedAsTheRunnerAsks(s.intent, s.confirm);
  return stepOverItsCall({
    intent: s.intent,
    asker: ASKER,
    person: s.person === undefined ? 'usr_a' : s.person,
    held: s.held ?? HELD,
    at: { step: s.step ?? 3, steps: s.steps },
    signal: new AbortController().signal,
    call: asks.counted(s.call ?? (async () => ({ status: 200, body: {} }))),
    tell: s.tell,
    show: s.show ?? (() => undefined),
    confirm: asks.confirm,
    releaseReadKeys: nothingElse('handing a page read keys'),
    sentByTheWallet: s.sentByTheWallet ?? nothingElse('sending straight to the chain'),
    movesWhoHolds: s.movesWhoHolds ?? nothingElse('moving who holds the company'),
    keyring: s.keyring !== undefined ? s.keyring : aKeyringReading(() => s.keys),
    ...(s.registryEntryOwed === undefined ? {} : { registryEntryOwed: s.registryEntryOwed })
  });
};

/** An approval's reach whose every kind refuses by name, but for what `over` hands it. */
export const anApprovalReach = (over: Partial<ApproveProposalReach> = {}): ApproveProposalReach => ({
  chain: () => aChainServing({}),
  builder: () => aWorkerAnswering({}),
  pause: nothingElse('a pause'),
  now: () => 0,
  secrets: nothingElse("keeping a vault's secret"),
  commitments: nothingElse("the chain's commitments"),
  afterCarried: nothingElse('a removal carried out'),
  beforeCarried: nothingElse('a removal carried out'),
  ...over
});

/** Where a test keeps no vault's secret: it keeps none, and holds none. */
export const SECRETS_KEPT_NOWHERE: SecretKeptHere = {
  keep: async () => undefined,
  held: async () => null,
  drop: async () => undefined
};

/** A one-off payment's reach whose every door refuses by name, but for what `over` hands it. */
export const aOneOffPaymentReach = (over: Partial<OneOffPaymentReach> = {}): OneOffPaymentReach => ({
  chain: () => aChainServing({}),
  builder: () => aWorkerAnswering({}),
  now: () => 0,
  pause: nothingElse('a pause'),
  secrets: () => SECRETS_KEPT_NOWHERE,
  ...over
});

/** The company's directory as a device reads it, with `seats` seated in it. */
export const aDirectoryWith = async (company: string, seats: DirectoryHere['dir']['seats']): Promise<DirectoryHere> => {
  const one = await aOneSeatDirectory(company, 's1', '0a'.repeat(32));
  return { ...one, dir: { ...one.dir, seats }, holders: { ...one.holders, seats: seats.map((s) => s.seat) } };
};

/** The vault worker's reads of the account, answering that it lists the vaults `listed` names now and refusing every other ask by name. */
export const aSuperAdminWorkerListing = (
  listed: () => { readonly adopted: readonly string[]; readonly retired: readonly string[] }
): SuperAdminWorker =>
  superAdminWorkerOver(async (request) => {
    if (request.ask !== 'account-committee') throw new Error(`this test's worker never answers ${request.ask}`);
    return {
      id: 0,
      ok: true,
      ask: request.ask,
      read: { authority: { why: 'who holds the account is not read in this test' }, vaults: listed() }
    };
  });

/** The channel to the page for an action that runs on one window: `served` answers, and the rest takes what it is handed and says nothing back. */
export const anActingChannel = (served: Pick<ActingChannel, 'call'> & Partial<ActingChannel>): ActingChannel => ({
  step: () => true,
  keep: async () => {
    throw new Error("this test's page is never handed saved keys");
  },
  answer: () => true,
  refuse: () => true,
  over: () => false,
  stop: () => undefined,
  ...served
});

/** An action's `answer` that keeps the one terminal message the action ends with in `ended`. */
export const endedInto =
  (ended: ActEnded[]): ActingChannel['answer'] =>
  (answer) => {
    if ('schema' in answer && answer.schema === ACT_ENDED_SCHEMA) ended.push(answer);
    return true;
  };

/** The page's ask for the wallet to run `intent` whole, hearing its progress, until `expiresAt`. */
export const anActRequest = (asked: ActIntent, expiresAt: number): ActRequest => ({
  schema: 'midnight-identity/disclosure-request/v1',
  kind: 'act',
  requester: ASKER,
  purpose: 'A test.',
  nonce: 'n1',
  expiresAt,
  hearsProgress: true,
  intent: asked
});

/** A company of one seat with every door refusing by name, but for what `served` hands it; its label is drawn afresh unless named. */
export const aCompanyOfOneSeat = (served: Partial<CompanyReach> = {}): CompanyReach =>
  aCompanyReachServing({
    accountId: 'acc_1',
    label: drawCompanyLabel(),
    account: ACCOUNT,
    seat: {
      signerId: 's1',
      signingSecret: '01'.repeat(32),
      wrappingSecret: '02'.repeat(32),
      blinding: '03'.repeat(32),
      scope: 'cc'.repeat(32)
    },
    leaf: 'a1'.repeat(32),
    companyKey: '11'.repeat(32),
    companyKeys: aCompanyKeyHere(),
    ...served
  });

/** A seat of a company's directory, believed with the rights `over` names unless every right. */
export const aDirectorySeat = (
  seat: string,
  over: Partial<DirectoryHere['dir']['seats'][number]> = {}
): DirectoryHere['dir']['seats'][number] => ({
  seat,
  person: 's1',
  signingKey: '0a'.repeat(32),
  wrappingKey: 'ab'.repeat(32),
  committeeKey: ONE_SEATS_COMMITTEE,
  role: 'admin',
  retired: null,
  ...over
});

/** A signer of a company's roster, seated at `leaf`, active unless `over` says otherwise. */
export const aSignerAt = (id: string, leaf: string, over: Partial<Signer> = {}): Signer => ({
  id,
  leafCommitment: leaf,
  userId: null,
  name: id,
  status: 'active',
  signingPublicKey: '0a'.repeat(32),
  wrappingPublicKey: '0b'.repeat(32),
  ...over
});

/** An invitation's reach whose every door refuses by name, but for what `over` hands it. */
export const anInviteReach = (over: Partial<InviteReach> = {}): InviteReach => ({
  chain: () => aChainServing({}),
  builder: () => aWorkerAnswering({}),
  now: () => 0,
  pause: nothingElse('a pause'),
  commitments: nothingElse("the account's commitments"),
  ...over
});

/** Where a payment and a charge on their way are kept, in memory, for a test that makes one. */
export const keptInMemory: NonNullable<OneOffPaymentReach['kept']> = () => ({
  payments: inFlightInMemory<PaymentInFlight>(),
  charges: inFlightInMemory<ChargeInFlight>(),
  oneOffs: inFlightInMemory<OneOffRaisedHere>()
});
