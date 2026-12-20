import {
  companyAwaitingItsSecondPress,
  companyBeingCreated,
  companyBeingCreatedLabel,
  companyCreationStanding,
  keptCreationShowsItsFoundingSealed,
  walletShowsFoundingSealed
} from 'vaults-web-shared/company-creation.js';
import { sourceOnPage, whereOnTheChainIn } from 'vaults-web-shared/company-view-on-page.js';
import { canOpenCompanies, type CompanyCreationState, currentUser } from 'vaults-web-shared/keyring.js';
import { SERVICE_READ_BOUND_MS, SERVICE_READ_BOUND_SECONDS } from 'vaults-web-shared/read-bound.js';
import { AuthError } from 'vaults-web-shared/service-transport.js';

import { ACCOUNT_ORIGIN } from './session.js';

/*
 * Where a company's creation stands, for every screen: the service's read only leads, and a company is finished only
 * when the person's wallet, reading the account itself, shows the founding seat's sealed copy of its pay-record key.
 */

/** The mark a company carries in a list. Only this one exists: a company without it is shown as every other. */
export const CREATION_MARK = { notFinished: 'not-finished' } as const;
type CreationMark = (typeof CREATION_MARK)[keyof typeof CREATION_MARK];

/** Which stage a company waits on, in the order it passes them: its account on the network, the account finished, its pay-record key sealed, then the network showing that to the wallet; `read` when where it stands is not known. */
export const STAGE = { deploy: 'deploy', finish: 'finish', key: 'key', shown: 'shown', read: 'read' } as const;
export type Stage = (typeof STAGE)[keyof typeof STAGE];

/**
 * What each standing the service can name means here: whether the company still owes the chain a step (it carries the
 * mark), whether its next step needs the saved keys open, and the stage it waits on while the chain works.
 */
export const CREATION_STANDINGS: Readonly<
  Record<CompanyCreationState, { owesTheChain: boolean; needsTheKeys: boolean; stage: Stage }>
> = {
  'not-created': { owesTheChain: false, needsTheKeys: true, stage: STAGE.read },
  'deploy-sent': { owesTheChain: true, needsTheKeys: false, stage: STAGE.deploy },
  'deploy-expired': { owesTheChain: true, needsTheKeys: true, stage: STAGE.deploy },
  'finish-owed': { owesTheChain: true, needsTheKeys: false, stage: STAGE.finish },
  'finish-expired': { owesTheChain: true, needsTheKeys: true, stage: STAGE.finish },
  'finish-sent': { owesTheChain: true, needsTheKeys: false, stage: STAGE.finish },
  'pay-key-owed': { owesTheChain: true, needsTheKeys: true, stage: STAGE.key },
  finished: { owesTheChain: false, needsTheKeys: true, stage: STAGE.shown },
  unknown: { owesTheChain: false, needsTheKeys: false, stage: STAGE.read }
};

/** Why the service could not be read for a company: the person is signed out (the service answered 401), or the read failed or ran out of time. */
export const READ_FAILURE = { signedOut: 'signed-out', failed: 'failed' } as const;
type ReadFailure = (typeof READ_FAILURE)[keyof typeof READ_FAILURE];

/** The longest the service is waited for on a company's creation before the read counts as failed. */
export { SERVICE_READ_BOUND_MS, SERVICE_READ_BOUND_SECONDS };

export interface CompanyCreation {
  /** The company this answer is about, or null when there is none to ask about. */
  company: string | null;
  /** Where the service reads the creation, or null when it could not be read. */
  standing: CompanyCreationState | null;
  /** This browser holds the company's creation, waiting for the second press in the wallet. */
  awaitingSecondPress: boolean;
  /** This browser holds the company's creation at all, whatever it waits for. */
  kept: boolean;
  /** The service says finished and the wallet's own read of the account shows the founding seat's sealed copy of the pay-record key. */
  confirmedFinished: boolean;
  /** The mark the company carries in a list, or null for none. */
  mark: CreationMark | null;
  /** Present only when the service could not be read for this company, and says why. */
  failure?: ReadFailure;
}

interface Read {
  standing: CompanyCreationState;
  confirmed: boolean;
  /** Every read it rests on was answered, so it is kept for the rest of the sign-in. */
  settled: boolean;
  failure?: never;
}

interface Unread {
  failure: ReadFailure;
}

const wasUnread = (r: Read | Unread): r is Unread => r.failure !== undefined;

let reads: { signIn: object | null; byCompany: Map<string, Promise<Read | Unread>> } = {
  signIn: null,
  byCompany: new Map()
};

/** What was read since this sign-in; signing out, signing in again, or another person signing in, starts from nothing. */
const readsForThisSignIn = (): Map<string, Promise<Read | Unread>> => {
  const signIn = currentUser();
  if (reads.signIn !== signIn) reads = { signIn, byCompany: new Map() };
  return reads.byCompany;
};

/** Puts one company's reading away, for a creation step that moved it on; with no id, nothing: no creation is read as another's. */
export function creationChanged(companyId: string | null): void {
  if (companyId !== null) readsForThisSignIn().delete(companyId);
}

/** True only when the wallet's own read shows the founding seat sealed on the company's account (the kept one for a kept creation); null when the wallet could not be asked. */
async function walletShowsTheFoundingSealed(companyId: string): Promise<boolean | null> {
  try {
    if (companyBeingCreated(companyId)) return await keptCreationShowsItsFoundingSealed(companyId, ACCOUNT_ORIGIN);
    /* A company with no view yet: its account read alone, through the page's one transport. */
    const where = whereOnTheChainIn(await sourceOnPage(companyId).account());
    if (where === null) return null;
    return await walletShowsFoundingSealed(ACCOUNT_ORIGIN, where.company, where.account);
  } catch {
    return null;
  }
}

async function readOnce(companyId: string): Promise<Read | Unread> {
  let standing: CompanyCreationState;
  try {
    ({ state: standing } = await companyCreationStanding(companyId));
  } catch (e) {
    return { failure: e instanceof AuthError ? READ_FAILURE.signedOut : READ_FAILURE.failed };
  }
  if (standing !== 'finished') return { standing, confirmed: false, settled: true };
  /* With the saved keys shut a kept creation cannot be seen, so nothing is confirmed on the service's pair; read again once they are open. */
  if (!canOpenCompanies()) return { standing, confirmed: false, settled: false };
  const sealed = await walletShowsTheFoundingSealed(companyId);
  return { standing, confirmed: sealed === true, settled: sealed !== null };
}

function readOf(companyId: string): Promise<Read | Unread> {
  if (currentUser() === null) return Promise.resolve({ failure: READ_FAILURE.signedOut });
  const held = readsForThisSignIn();
  const had = held.get(companyId);
  if (had !== undefined) return had;
  const read = readOnce(companyId);
  held.set(companyId, read);
  void read.then((r) => {
    if (wasUnread(r) || !r.settled) {
      if (held.get(companyId) === read) held.delete(companyId);
    }
  });
  return read;
}

/** The label the wallet drew for the creation this browser keeps for that company: the keyring's own, read when shown. Null for no company. */
export const keptCreationLabel = (companyId: string | null): string | null =>
  companyId === null ? null : companyBeingCreatedLabel(companyId);

/**
 * What this tab keeps of a company's creation, known at once without the service: whether it is kept and waits for its
 * second press. The standing, a finished company and a mark are left empty for `creationOf` to fill in.
 */
export function creationHere(companyId: string | null): CompanyCreation {
  const id = companyId;
  const kept = id !== null && companyBeingCreated(id);
  return {
    company: id,
    standing: null,
    awaitingSecondPress: kept && companyAwaitingItsSecondPress(id) !== null,
    kept,
    confirmedFinished: false,
    mark: null
  };
}

/**
 * Where a company's creation stands, read once per sign-in until `creationChanged` puts it away; null id, no creation.
 * A failed read (signed out, an error, or no answer within SERVICE_READ_BOUND_MS) marks and confirms nothing.
 */
export async function creationOf(companyId: string | null): Promise<CompanyCreation> {
  const id = companyId;
  if (id === null)
    return {
      company: null,
      standing: null,
      awaitingSecondPress: false,
      kept: false,
      confirmedFinished: false,
      mark: null
    };
  const read = await readOf(id);
  const kept = companyBeingCreated(id);
  const awaitingSecondPress = kept && companyAwaitingItsSecondPress(id) !== null;
  const standing = wasUnread(read) ? null : read.standing;
  const owed = standing !== null && (CREATION_STANDINGS[standing].owesTheChain || (standing === 'not-created' && kept));
  return {
    company: id,
    standing,
    awaitingSecondPress,
    kept,
    confirmedFinished: !wasUnread(read) && read.confirmed,
    mark: owed ? CREATION_MARK.notFinished : null,
    ...(wasUnread(read) ? { failure: read.failure } : {})
  };
}
