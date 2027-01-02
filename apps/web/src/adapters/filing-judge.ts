/**
 * How this page reads a company: it opens views of it, and builds the checks that decide which records, signers and
 * keys are believed.
 */
import type { AccountAddress, CompanyLabel } from 'midnight-identity/profile/company-label';
import type { WalletIndexer } from 'midnight-identity/profile/unlock';
import type { CompanyKeys } from 'vaults-core/core/company-key.js';
import { servedAccountOf } from 'vaults-core/core/company-records-served.js';
import type { Hex } from 'vaults-core/core/crypto.js';
import type { Account, SealedAccount } from 'vaults-core/core/types.js';
import { companyJudges, openAccountWith, seatsAdmittedWith } from 'vaults-web-shared/company-judges.js';
import { type CompanyKeyHere, payKeyCircuitsOf } from 'vaults-web-shared/company-key-here.js';
import { watchReadsStale } from 'vaults-web-shared/company-reads-stale.js';
import type { JudgeView } from 'vaults-web-shared/company-view-judges.js';
import {
  accountOnPage,
  indexerOnPage,
  type OnTheChain,
  onTheChain,
  openOnPage,
  type PageDoors,
  sourceOnPage,
  vaultOnPage,
  vaultRoundOnPage,
  whereOnTheChainIn
} from 'vaults-web-shared/company-view-on-page.js';
import {
  companyKeyReleasedFor,
  companyKeysForVaults,
  companyNamedFor,
  type NewerKeysOf,
  type OpenedAccount,
  ownPayKeyReleasedFor,
  payKeyAskedOf,
  seatHeldHere,
  viewingKeyFor,
  watchCompanyKeyReleased
} from 'vaults-web-shared/keyring.js';
import { payKeyReleasedHere } from 'vaults-web-shared/own-copy-opened.js';
import { newerKeysIn, payKeyCopiesIn } from 'vaults-web-shared/pay-key-copies-asked.js';
import { type RosterReads, signersCheckNoted } from 'vaults-web-shared/roster-here.js';
import { type FreshJudge, readsJoinedIn, type ReadsThroughTheView } from 'vaults-web-shared/sealed-store-reach.js';
import type { DirectoryRead } from 'vaults-web-shared/vault-page-doors.js';
import type { VaultOnChainOnTheWire } from 'vaults-web-shared/vault-worker-client.js';

import { FAULT, Fault } from '../faults.js';
import { treeKeptOnThisPage } from './kept-on-this-page.js';
import { ACCOUNT_ORIGIN } from './session.js';
import { theVaultBuilder } from './vault-builder.js';

/*
 * The codes for why a company did not open here, exported from this file so that a list of companies loads only one.
 */
export { ACT_REFUSAL, refusalOf } from './refusals.js';

/*
 * The checks every device reads a company with, built for one view from what this page has: the view, the vault worker,
 * and what the wallet read from the saved keys.
 */

/** One company as one opening of a screen on this page reads it. */
export type PageView = JudgeView;

/* The reason given to whoever goes on reading through a view this page has ended. */
export const ENDED = {
  keyReleased: "the wallet released the company's key",
  readDone: 'its read is done',
  movedOn: 'the page moved on'
} as const;

type Judges = ReturnType<typeof companyJudges>;
const judgesFor = new WeakMap<PageView, Judges>();

/** How a record store reaches the company's records here: through the opening's view alone, for reads only, so it carries no way to file. */
export const storeReachIn = (view: PageView): ReadsThroughTheView => {
  const { vaultRecord, companyRecord, company, heldAgain } = readsJoinedIn({ current: () => view });
  return { vaultRecord, companyRecord, company, heldAgain };
};

const isSealedAccount = (v: unknown): v is SealedAccount => typeof v === 'object' && v !== null;

/** The company's sealed record as answered; what it says is judged where each part is opened. @throws Fault when none was */
export const sealedAccountOf = (answered: unknown): SealedAccount => {
  if (!isSealedAccount(answered)) throw new Fault(FAULT.serviceAnsweredNoAccount);
  return answered;
};

/** The company's account as the service keeps it, read once for the view; it does not wait for the wallet. */
export const sealedIn = async (view: PageView): Promise<SealedAccount> => sealedAccountOf(await accountOnPage(view));

/** Tells the shared checks not to open the wallet. */
const QUIETLY = 'not-opened';

/* Each door reaches its module at the moment it is used, never when this file loads. */
const pageDoors: PageDoors = {
  walletOrigin: ACCOUNT_ORIGIN,
  builder: () => theVaultBuilder(),
  kept: treeKeptOnThisPage,
  held: (view, where) => judgesOf(view).heldReaderFor(view.company, where.account),
  directory: async (view) => {
    const opened = judgesOf(view).openedInOrder(await sealedIn(view), QUIETLY);
    if (opened === null) throw new Fault(FAULT.directoryWithNoKeysHere);
    return (await opened.directory())();
  }
};

/** The view itself for its own company; a judge asked about any other company is a mistake in this code, and reads nothing. */
export const onlyItsOwn =
  <V extends { readonly company: string }>(view: V) =>
  (companyId: string): V => {
    if (companyId !== view.company) throw new Fault(FAULT.judgeAskedAnotherCompany);
    return view;
  };

/** The filing key of the seat this tab holds on the company, or null before the wallet read it. */
const ownFilingKeyIn = (companyId: string): string | null => seatHeldHere(companyId)?.signingPublicKey ?? null;

/**
 * What opens the company's newer keys for this seat, for the question that opens the company: read
 * with no view, which would ask that same wallet who holds the company while its window is open.
 */
export const newerKeysToOpen = (companyId: string): ReturnType<NewerKeysOf> =>
  sourceOnPage(companyId)
    .filings()
    .then((filings) => newerKeysIn(filings, ownFilingKeyIn(companyId)));

/** The judges of one view: every one of them reads the company through it, and through it alone. */
function judgesOf(view: PageView): Judges {
  const made = judgesFor.get(view);
  if (made !== undefined) return made;
  const roster = { view: onlyItsOwn(view), keysFor: seatHeldHere, servedKeyFor: viewingKeyFor };
  const judges = companyJudges({
    view: onlyItsOwn(view),
    indexer: () => indexerOnPage(view),
    builder: () => theVaultBuilder(),
    payKeyCircuits: payKeyCircuitsOf(() => theVaultBuilder()),
    keysFor: (companyId) => seatHeldHere(companyId),
    /* This seat's served copy of the company's key, as the wallet opened it, only ever checked against the directory before it is used. */
    servedKeyFor: viewingKeyFor,
    released: (companyId) => companyKeyReleasedFor(companyId),
    askReleased: async (companyId) => (await companyKeysForVaults(companyId, ACCOUNT_ORIGIN)).companyKey as Hex,
    payKeyOpened: async (companyId, copy, ask) => {
      const { account } = await companyNamedFor(companyId);
      if (account === null) return null;
      return payKeyReleasedHere(copy, {
        held: () => ownPayKeyReleasedFor(companyId),
        asked: (sealed) => payKeyAskedOf(companyId, sealed),
        ask: ask
          ? async (copies) => {
              const every = payKeyCopiesIn(await view.filings(), ownFilingKeyIn(companyId), copies);
              return companyKeysForVaults(companyId, ACCOUNT_ORIGIN, undefined, undefined, [], every);
            }
          : null
      });
    },
    treeKept: treeKeptOnThisPage,
    openAccount: (...a) => openAccountWith(roster, ...a),
    seatsAdmittedFor: (...a) => seatsAdmittedWith(roster, ...a),
    noAccount: () => {
      throw new Fault(FAULT.companyKeysWithNoAccount);
    }
  });
  judgesFor.set(view, judges);
  return judges;
}

/** A new view of `companyId` for one opening of a screen; `where`, when known, saves the view reading the account to find the company. */
export const openViewOf = (companyId: string, where?: OnTheChain): PageView => openOnPage(companyId, pageDoors, where);

/** `read` through a view of `companyId` opened for it alone and ended when done; `listedAs`, a row of the person's companies, names where it is. */
export const readThroughAViewOf = async <T>(
  companyId: string,
  read: (view: PageView) => Promise<T>,
  listedAs?: unknown
): Promise<T> => {
  const view = openViewOf(companyId, whereOnTheChainIn(listedAs) ?? undefined);
  try {
    return await read(view);
  } finally {
    view.end(ENDED.readDone);
  }
};

/** Tells `ends` each time the screen's view of `companyId` must end, with why and whether the screen opens another; returns the way to stop. */
export const watchViewEndsFor = (companyId: string, ends: (why: string, again: boolean) => void): (() => void) => {
  const stops = [
    watchCompanyKeyReleased((accountId) => {
      if (accountId === companyId) ends(ENDED.keyReleased, true);
    }),
    watchReadsStale((stale) => {
      if (stale.company === null || stale.company === companyId) ends(stale.why, stale.signedIn);
    })
  ];
  return () => {
    for (const stop of stops) stop();
  };
};

/** The company as the wallet is asked to name it: its record, label and account on the chain; null while it has no account there. */
export const namedIn = async (
  view: PageView
): Promise<({ readonly record: string } & Pick<OnTheChain, 'company' | 'account'>) | null> => {
  const where = await onTheChain(view);
  return where === null ? null : { record: view.company, company: where.company, account: where.account };
};

/** Where the view's company is on the chain, or null while it has no account there. */
export const onTheChainIn = (view: PageView): Promise<OnTheChain | null> => onTheChain(view);

/**
 * The indexer this person's own wallet reads the chain through, as it said when the view asked it who holds the
 * company, or null when it said none: the one place a vault is read from on this device. No other address is ever used.
 */
export const walletIndexerIn = (view: PageView): Promise<WalletIndexer | null> => indexerOnPage(view);

/**
 * A vault on the chain at the wallet's indexer, read through the view with every vault the account adopted, once for
 * every tile of the opening; `round` is 0, or one `vaultReadAgainIn` handed out (`vaultOnPage`).
 */
export const vaultOnChainIn = (
  view: PageView,
  vault: string,
  indexer: WalletIndexer,
  round = 0
): Promise<VaultOnChainOnTheWire> => vaultOnPage(view, vault, indexer, round);

/** A new round of reading the vaults again on this opening, for one press to read again (`vaultRoundOnPage`). */
export const vaultReadAgainIn = (view: PageView): number => vaultRoundOnPage(view);

/** What a roster is read with on this page. */
export const rosterReadsIn = (view: PageView, where: OnTheChain): RosterReads =>
  judgesOf(view).rosterReadsFor(view.company, where.company, where.account);
/**
 * The company as this page believes it, with its signers from the roster record only. A refusal is written to the
 * console report and then thrown.
 */
export const openedHere = (view: PageView, sealed: SealedAccount): Promise<OpenedAccount | null> =>
  signersCheckNoted(() => judgesOf(view).openedHere(sealed), sealed.id);
/** The company opened as a page load reads it: the wallet is never asked (`openedQuietlyHere`). */
export const openedQuietly = (view: PageView, sealed: SealedAccount): Promise<OpenedAccount | null> =>
  signersCheckNoted(() => judgesOf(view).openedQuietlyHere(sealed), sealed.id);

/** A listed company's row, read as the service serves an account, then opened as `openedQuietly` opens it. @throws when the row is not an account. */
export const openedFromRow = async (view: PageView, row: unknown): Promise<OpenedAccount | null> =>
  openedQuietly(view, servedAccountOf(row));

/** Whether a filing's signer is one the company's directory believes, as this page reads it. */
export const filingJudgeFor = (
  view: PageView,
  company: CompanyLabel,
  account: AccountAddress,
  viewingKey: CompanyKeys,
  roster: () => Promise<Pick<Account, 'signers'>>
): FreshJudge => judgesOf(view).filingJudgeFor(view.company, company, account, viewingKey, roster);
/** The company's directory as this page believes it, read through the view at each call. */
export const directoryHereFor = (
  view: PageView,
  company: CompanyLabel,
  account: AccountAddress,
  viewingKey: CompanyKeys,
  roster: () => Promise<Pick<Account, 'signers'>>
): DirectoryRead => judgesOf(view).directoryHereFor(view.company, company, account, viewingKey, roster);
/** The company's directory with every record it names read beside it, which gives a stop in the records as a state and does not refuse the read. */
export const directoryWithItsRecordsFor = (
  view: PageView,
  company: CompanyLabel,
  account: AccountAddress,
  viewingKey: CompanyKeys,
  roster: () => Promise<Pick<Account, 'signers'>>
): DirectoryRead => judgesOf(view).directoryWithItsRecordsFor(view.company, company, account, viewingKey, roster);
/** The company's key of each epoch this page can use, every one found in the directory's filings and believed there. */
export const companyKeysFor = (
  view: PageView,
  sealed: SealedAccount,
  keys: { readonly signingPublicKey: Hex }
): Promise<CompanyKeyHere> => judgesOf(view).companyKeysFor(view.company, sealed, keys);

/** The company's keys as a page load reads them: the wallet is never asked, and a copy it has not released on this visit is named in `notOpened`. */
export const companyKeysQuietlyFor = (
  view: PageView,
  sealed: SealedAccount,
  keys: { readonly signingPublicKey: Hex }
): Promise<CompanyKeyHere> => judgesOf(view).companyKeysFor(view.company, sealed, keys, QUIETLY);
