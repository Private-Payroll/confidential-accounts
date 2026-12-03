/* A company as a wallet test stands it in: what the test serves answers, and every other door refuses by name. */
import { identityFromSecret, newSecret } from 'midnight-identity/keys/derivation';
import type { ActIntent } from 'midnight-identity/profile/request';
import { expect } from 'vitest';

import type { CompanyKeyHere } from '../../../../packages/web-shared/src/company-key-here.js';
import type { Keyring } from '../../../../packages/web-shared/src/keyring-blob.js';
import type { AnsweredCall } from '../../../../packages/web-shared/src/records-source.js';
import { aSealedAccount } from '../../../../src/testing/a-sealed-account-of-members.js';
import { aWorkerAnswering } from '../../../../src/testing/a-worker-that-answers-only-what-a-test-hands-it.js';
import { accountAddressFrom } from '../../../../src/testing/branded-ids.js';
import EN from '../locales/en.json' with { type: 'json' };
import type { ApproveProposalReach } from './approve-proposal.js';
import type { CompanyChain, CompanyReach } from './company-reach.js';
import { type StepContext, StepRefused } from './definition.js';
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
  seeds: [],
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
  invitedSeats: neverRead("each invitation's seat"),
  proposalIdentity: neverRead("a proposal's identity"),
  ...served
});

/** The company's judges answering with `served`, refusing every other judgement by name. */
export const judgesServing = (served: Partial<CompanyJudges>): CompanyJudges => ({
  keysFoundFor: neverAsked("the company's keys in its filings"),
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
): CompanyReach & T => ({
  stepView: NO_VIEW_OPENED,
  records: neverRead("the company's records"),
  holders: neverRead('who holds the account'),
  judges: judgesServing({}),
  sealed: aSealedAccount(served.accountId, []),
  served: neverAsked("the service's own key"),
  roster: neverRead('the roster'),
  builder: aWorkerAnswering({}),
  vaultsHere: { declare: neverAsked('the vaults it will read'), read: neverRead('a vault') },
  chain: aChainServing({}),
  opener: {
    signerId: served.seat.signerId,
    keyOf: neverAsked('a version key opened'),
    companyCopy: neverAsked("the company's copy of a version key")
  },
  ...served
});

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
  readonly tell: StepContext['tell'];
  /** The saved keys as the step reads them. */
  readonly keys: Keyring;
  readonly person?: string | null;
  readonly call?: AnsweredCall;
  readonly confirm?: StepContext['confirm'];
  /** The keys the wallet holds, where the test's own words make them; absent, `HELD`. */
  readonly held?: StepContext['held'];
  readonly relay?: StepContext['relay'];
  readonly sentByTheWallet?: StepContext['sentByTheWallet'];
}

/** A step's whole context as the runner hands it at step 3, over the calls `call` answers. */
export const aStepContext = (s: StepStandIns): StepContext =>
  stepOverItsCall({
    intent: s.intent,
    asker: ASKER,
    person: s.person === undefined ? 'usr_a' : s.person,
    held: s.held ?? HELD,
    at: { step: 3, steps: s.steps },
    signal: new AbortController().signal,
    relay: s.relay ?? nothingElse('a bare relay'),
    call: s.call ?? (async () => ({ status: 200, body: {} })),
    tell: s.tell,
    show: () => undefined,
    confirm: s.confirm ?? (async () => undefined),
    releaseReadKeys: nothingElse('handing a page read keys'),
    sentByTheWallet: s.sentByTheWallet ?? nothingElse('sending straight to the chain'),
    seenOnTheChain: nothingElse('waiting to be seen on the chain'),
    movesWhoHolds: nothingElse('moving who holds the company'),
    keyring: {
      open: () => ({
        read: () => s.keys,
        metadata: nothingElse('reading the metadata of the keys'),
        seal: nothingElse('sealing the keys'),
        letGo: nothingElse('letting the keys go')
      }),
      keep: async () => undefined
    }
  });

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
