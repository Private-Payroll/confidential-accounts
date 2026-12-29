/** The page's half of a person's identity: the sign-in, and what the person's wallet read from their saved keys for
 * this tab. Nothing here opens the saved keys or signs as a seat; it is memory only, so a reload asks the wallet again. */
import type { StepAt } from 'midnight-identity/profile/channel';
import type { AccountAddress, CompanyLabel } from 'midnight-identity/profile/company-label';
import type { CopyHandedIn, FoundingAsked, PayKeyCopyHandedIn } from 'midnight-identity/profile/request';
import type { KeyringHandedIn, KeysRead, SealedKeyring, UnreadName } from 'midnight-identity/profile/unlock';
import { type Hex, type Sealed, toHex } from 'vaults-core/core/crypto.js';
import { US_TO_A_WALLET } from 'vaults-core/core/wallet-sign-in-ask.js';
import { z } from 'zod';

import { walletCallsOnPage } from './asks-on-page.js';
import { readsAreStale, STALE } from './company-reads-stale.js';
import { ServiceNotReached } from './hand-over.js';
import { personOnPage } from './person-on-page.js';
import { notePreparing } from './read-bound.js';
import {
  AnotherPersonError,
  AuthError,
  CouldNotCheckError,
  ServiceRefused,
  theSignInIsHeldBy
} from './service-transport.js';
import { challengeOf, HANDED_OVER, signedInNowOf, signedInOf } from './sign-in-answers.js';
import { actInTheWallet, type ActOutcome } from './wallet-act.js';
import {
  doneWaiting,
  forgetTheWalletsIndexer,
  openTheWallet,
  putAway,
  theWalletNamedItsIndexer
} from './wallet-asks.js';
import { askWalletToSignIn, type Openable, WalletClosed, type WalletDialog } from './wallet-sign-in.js';
/* The screen that draws the waiting needs the type, and it should not have to
 * know which file below this one the wallet plumbing lives in. */
export type { WalletDialog } from './wallet-sign-in.js';
/* **THE WALLET IS SHOWN INSIDE THIS PAGE.** Every journey below defaults to it;
 * a test hands in a window of its own and drives the same conversation. */
import { walletInThisPage } from './wallet-frame.js';
import { askWalletForKeys, UnlockRefused } from './wallet-unlock.js';

/** A company as this device opened it: the entries it believes, and each entry it refused with why, for a screen to say. */
export type { OpenedAccount } from './company-judges.js';
export type { CompanyCreationState } from 'vaults-core/core/company-founding.js';

import type { SealedAccount } from 'vaults-core/core/types.js';

import { type CompanyAsked, companyToOpen, type NewerKeysOf, servedWithChecks } from './company-asked.js';
export type { NewerKeysOf } from './company-asked.js';
import { kindOf, NOT_ASKED_AT, OPEN_STEP, type OpenStep } from './keyring-open-steps.js';
import {
  committeeKeyReleasedFor,
  companyKeyReleasedFor,
  forgetTheReleasedKeys,
  holdTheCompanyKey
} from './keys-released-here.js';
import { onlyCompanyLabels, rememberedCompanies } from './my-payslips.js';
import { copiesAskedOf, releasedOpeners } from './own-copy-opened.js';
import { writesNoSavedKeys } from './saved-keys-not-written-here.js';
import { NOT_THE_SAME_WALLET, SavedKeysDidNotOpen, SavedKeysWentBack, WENT_BACK } from './saved-keys-refused.js';
import { companyNamedFor, savedKeysForTheWallet, servedForTheAction, servedForTheWallet } from './saved-keys-served.js';
export { SavedKeysDidNotOpen, SavedKeysWentBack } from './saved-keys-refused.js';
export { committeeKeyReleasedFor, companyKeyReleasedFor };
export {
  ownCopyReleasedFor,
  ownPayKeyReleasedFor,
  payKeyAskedOf,
  watchCompanyKeyReleased
} from './keys-released-here.js';
import { schnorrKeyOf } from './committee-key-given.js';
export { schnorrKeyOf } from './committee-key-given.js';
export { finishPendingSeat, oweDirectoryEntry, pendingSeatsFor } from './saved-keys-not-written-here.js';
export { companyNamedFor, savedKeysForTheWallet, servedForTheAction } from './saved-keys-served.js';
import { type Keyring, type OwedDirectoryEntry, type SeatPublicHalves } from './keyring-blob.js';
import { keyringFromMetadata, seatShown } from './keyring-metadata.js';
/* The keyring's format is defined once, beside this file, and read by the person's wallet too. */
export type { AccountKeys, Keyring, PendingSeat, SavedAccountKeys, SavedCreation } from './keyring-blob.js';
export type { SeatPublicHalves } from './keyring-blob.js';
export { creationsInOneRecord } from './keyring-blob.js';

export interface Me {
  id: string;
  email?: string | null;
  name: string;
}

const KEPT = z.object({ version: z.number() });

/** Whether this tab has a live session: set by a sign-in or `resumeSession`, cleared by a sign-out or the first `401`. */
let sessionLive = false;
/** What the wallet read from the saved keys for this tab, or null before it has: public halves, believed viewing keys,
 * a holder name. `partial` when an action's end answer left its own company alone. */
let read: {
  seats: Record<string, SeatPublicHalves>;
  viewing: Record<string, Hex>;
  holder: string;
  unread: readonly UnreadName[];
  readOnly: boolean;
  partial?: true;
} | null = null;
/**
 * **THE PARTS OF THE SAVED KEYS THAT OPEN NOTHING, AS THE WALLET LAST SAID THEM** (`metadataFrom`): the creations and
 * what is owed. Held as a keyring with no seats in it, so the reads below keep their shape; it never holds a seat.
 */
let keyring: Keyring = { accounts: {} };
let me: Me | null = null;
/** The version of the saved keys this tab last saw, sent with every write so the service refuses one that did not see
 * the last, and two devices never silently overwrite each other. */
let bundleVersion = 0;
/** The version of the saved keys `keyring` was read from, or null when what is held may not be what any version holds. */
let keyringVersion: number | null = null;
/** The address this tab signed in as, or null; in memory only. After a reload it is back only when the screen that
 * signed in carried it across and handed it to `resumeSession`. */
let walletAddress: string | null = null;
/** What the service holds saved for this person, as opened by the wallet: `none`, `some`, or null until opened. Once
 * opened, a company missing from it is missing everywhere this service could offer it. */
let savedKeys: 'none' | 'some' | null = null;
/** Whether what this tab holds was read by the wallet it signed in with. It decides only whether a person's first keys
 * may be saved from here: before anything is saved, nothing else checks which wallet answered. */
let keyCheckedAgainstSignIn = false;
/** Why this tab last forgot its session, when a service answer made it: after a `409` the cookie is somebody else's,
 * and a sign-out sent from here would end their session. */
let forgotBecause: 'no-session' | 'another-person' | null = null;

/** Creation changes this tab is asking the wallet to make, each over the version of the saved keys it was judged on and
 * over no other. Memory only: a reload forgets them. */
export const tidyOwed = new Map<string, { readonly what: 'aside' | 'forget'; readonly version: number }>();

export const currentUser = () => me;
export const signedInWallet = () => walletAddress;
/** The saved keys' parts that open nothing, as the wallet last said them: what a creation in progress reads its own state from. */
export const keptKeyring = (): Keyring => keyring;
/** The version of the saved keys `keptKeyring` was read from; null when that is not known. */
export const keptKeyringVersion = (): number | null => keyringVersion;
/**
 * Whether a person's first keys may be saved from this tab: some are saved already, or this tab signed the person in
 * and so can tell which wallet answers (`keyCheckedAgainstSignIn`).
 */
export const firstKeysMaySaveFromHere = (): boolean => savedKeys === 'some' || keyCheckedAgainstSignIn;
export const isSignedIn = () => sessionLive && me !== null;
/** Whether this tab can open a company: only once the wallet read the saved keys for it, since a sign-in opens nothing.
 * A read an action left for its own company alone opens that company (`accountId`) and no other. */
export const canOpenCompanies = (accountId?: string): boolean =>
  read !== null &&
  (read.partial !== true || (accountId !== undefined && Object.prototype.hasOwnProperty.call(read.viewing, accountId)));

/**
 * What the wallet could not read of the saved keys it read for this tab, each part kept as it was, and whether it read an
 * older copy it will not save over; null before it has read them.
 */
export const savedKeysNotAllRead = (): { readonly unread: readonly UnreadName[]; readonly readOnly: boolean } | null =>
  read === null ? null : { unread: read.unread, readOnly: read.readOnly };

/**
 * **THIS SIGNER'S SEAT FOR A COMPANY, AS THE WALLET READ IT: ITS PUBLIC HALVES AND SCOPE, AND NOTHING ELSE**, or null
 * when the saved keys the wallet read for this tab hold no seat for it. Nothing here signs, opens or proves.
 */
export const seatHeldHere = (accountId: string): SeatPublicHalves | null =>
  read !== null && Object.prototype.hasOwnProperty.call(read.seats, accountId) ? read.seats[accountId]! : null;

/** The companies the saved keys the wallet read hold a seat in, by id, and whether that is all of them; null before any read. */
export const companiesWithASeatHere = (): { readonly ids: readonly string[]; readonly all: boolean } | null =>
  read === null ? null : { ids: Object.keys(read.seats), all: read.partial !== true };

/** The public half of this signer's seat for a company, by which a read finds its directory entry, and nothing that
 * signs or proves; null when the saved keys the wallet read hold no seat for it. */
export async function seatShownHere(accountId: string): Promise<{ readonly signingPublicKey: Hex } | null> {
  const seat = seatHeldHere(accountId);
  return seat === null ? null : Object.freeze({ signingPublicKey: seat.signingPublicKey.toLowerCase() as Hex });
}

/**
 * **A COMPANY'S VIEWING KEY AS THE WALLET OPENED IT FOR THIS TAB**: the one wrapped to this signer's seat, given only when
 * it made the company's inbox public key. Throws when the wallet gave none, so a read refuses rather than guesses.
 */
export function viewingKeyFor(account: Pick<SealedAccount, 'id' | 'wrappedKeys'>): Hex {
  if (seatHeldHere(account.id) === null) throw new Error('no keys for this account on this device');
  const key = read?.viewing[account.id];
  if (key === undefined) throw new Error('you have not been granted access to this account yet');
  return key;
}

/** How long `resumeSession` waits before each new ask when the service could not check, then gives up. */
export const RESUME_BACKOFF_MS: readonly number[] = [600, 1500, 4000];
/* ---------------- sign in and out ---------------- */

/** Signs a person in with their wallet: a nonce from the service, signed by the wallet, checked by the service.
 * Nothing is believed here; `inviteToken` lets a reused subwallet be refused at sign-in. */
export async function signInWithWallet(
  walletOrigin: string,
  inviteToken?: string,
  /* The window, injected so the whole conversation can be driven in a test
   * with no browser — the shape `openKeysWithWallet` has too. */
  view: Openable = walletInThisPage(window)
): Promise<Me> {
  /* Opened in the click, before anything is awaited: a dialog opened after an `await` is blocked as a pop-up. */
  const dialog = openTheWallet(view, walletOrigin);
  try {
    const challenge = challengeOf(await personOnPage.challenge());
    const response = await askWalletToSignIn(
      view,
      walletOrigin,
      {
        nonce: challenge.nonce,
        /* The wallet refuses an ask that has already expired, so the deadline is
         * the challenge's own rather than a second number that could disagree. */
        expiresAt: Date.parse(challenge.expiresAt),
        name: US_TO_A_WALLET.name,
        rdns: US_TO_A_WALLET.rdns,
        purpose: 'So this company knows it is you. Nothing else is asked for.'
      },
      dialog
    );
    return await finishWalletSignIn(challenge, response, inviteToken);
  } catch (e) {
    putAway(dialog);
    throw e;
  } finally {
    doneWaiting();
  }
}

/** Everything after the wallet answered. Split out so the ask above reads as
 * one thing: open the window, get the answer, hand it to the server. */
async function finishWalletSignIn(
  challenge: { handle: string; nonce: string },
  response: unknown,
  inviteToken?: string
): Promise<Me> {
  const r = await personOnPage.signIn({
    handle: challenge.handle,
    nonce: challenge.nonce,
    response,
    ...(inviteToken ? { inviteToken } : {})
  });
  const signedIn = signedInOf(r);
  return takeTheSignIn({ user: signedIn.user, address: signedIn.address ?? null });
}

/** A sign-in another screen in this tab made over the same routes, taken as this module takes its own. An answer
 * without a person or an address is refused, and this tab is left as it was. */
export function signedInByAnotherScreen(answer: unknown): Me {
  const a = HANDED_OVER.safeParse(answer);
  if (!a.success) {
    throw new Error('the sign-in answer handed over names no person or no address, so this tab did not take it.');
  }
  return takeTheSignIn(a.data);
}

/** What this tab keeps from a sign-in the service answered, however this tab asked for it. */
function takeTheSignIn(r: { readonly user: Me; readonly address: string | null }): Me {
  /* NO TOKEN IS READ OFF THE ANSWER. A browser's sign-in answer does not carry
   * one: the server set the sign-in as a cookie this page cannot read. */
  sessionLive = true;
  walletAddress = r.address;
  savedKeys = null;
  keyCheckedAgainstSignIn = false;
  /* A sign-in releases nothing. The unlock is what does. */
  forgetTheReleasedKeys();
  /* Nothing is read from the saved keys at a sign-in: see `canOpenCompanies`. */
  read = null;
  keyring = { accounts: {} };
  keyringVersion = null;
  tidyOwed.clear();
  me = r.user;
  bundleVersion = 0;
  /* Whatever this tab read of a company, it read as whoever was signed in before. */
  readsAreStale({ company: null, why: STALE.signedIn, signedIn: true });
  return r.user;
}

/** The address a sign-in was for and whom for, carried across a reload by the screen that made it: the service does
 * not say the address again. */
export interface SignInCarried {
  readonly personId: string;
  readonly address: string;
}

/** Picks up this browser's sign-in after a reload, opening no company. `carried` gives back the address only for the
 * person signed in now. Null for nobody; any other failure is thrown, so a service that is down is not a sign-out. */
export async function resumeSession(
  carried: SignInCarried | null = null,
  wait: (ms: number) => Promise<void> = (ms) =>
    new Promise((done) => {
      setTimeout(done, ms);
    })
): Promise<Me | null> {
  for (let attempt = 0; ; attempt++) {
    try {
      const r = signedInNowOf(await personOnPage.me());
      sessionLive = true;
      me = r.user;
      if (
        carried !== null &&
        carried.personId === me.id &&
        typeof carried.address === 'string' &&
        carried.address !== ''
      ) {
        walletAddress = carried.address;
      }
      return me;
    } catch (e) {
      if (e instanceof AuthError) return null;
      const notChecked = e instanceof CouldNotCheckError || e instanceof ServiceNotReached || e instanceof TypeError;
      if (!notChecked || attempt >= RESUME_BACKOFF_MS.length) throw e;
      await wait(RESUME_BACKOFF_MS[attempt]!);
    }
  }
}

/** Has the person's wallet read their saved keys for this tab, handed the sealed copy and the served viewing keys.
 * `opening` names the company opened, whose key the wallet gives only when its own chain read confirms it. */
export async function openKeysWithWallet(
  walletOrigin: string,
  /* The window, and the page's own origin, injected so the whole conversation
   * can be driven in a test with no browser. */
  view: Openable = walletInThisPage(window),
  atOrigin: string = window.location.origin,
  /* The dialog a longer journey already opened in its own click. */
  already?: WalletDialog,
  /* The record id of the company the person opened, whose vault balances are opened with the saved keys. */
  opening?: string,
  /* What the company's newer keys are sealed in for this seat, so the one question opens those too. */
  newerKeysOf?: NewerKeysOf
): Promise<void> {
  if (!sessionLive) throw new Error('not signed in');

  /* Opened in the click, before anything is awaited: a dialog opened after an `await` is blocked as a pop-up. */
  const dialog = openTheWallet(view, walletOrigin, already);
  const what = opening === undefined ? 'opening your saved keys' : 'opening a company';
  const at = { step: OPEN_STEP.naming as OpenStep };
  try {
    const company = await companyToOpen(opening, newerKeysOf, (why) => {
      notePreparing(`${what}: ${why}`);
    });
    await openKeysOnceOpen(walletOrigin, view, atOrigin, dialog, company, undefined, company !== null, (step) => {
      at.step = step;
    });
  } catch (e) {
    /* Before the ask, or an ask that was never put together: the wallet was asked nothing. */
    const before =
      at.step !== OPEN_STEP.answered &&
      (at.step !== OPEN_STEP.asking || !(e instanceof WalletClosed || e instanceof UnlockRefused));
    notePreparing(
      `${what}: stopped while ${at.step} (${kindOf(e)})${before ? ', before anything was asked of the wallet' : ''}`
    );
    /* A dialog a longer journey opened is that journey's to put away. */
    if (!already) {
      try {
        if (before) dialog.notAsking?.(NOT_ASKED_AT[at.step]);
      } finally {
        putAway(dialog);
      }
    }
    throw e;
  } finally {
    doneWaiting();
  }
}

/** The creation changes this tab asked for, made by the wallet where the saved keys agreed: written over the copy
 * handed in, and forgotten here once kept. Answers the version the service holds now, or null when it did not keep them. */
async function keepTheResealed(
  got: KeysRead,
  tidy: readonly { readonly record: string; readonly what: 'aside' | 'forget' }[],
  version: number
): Promise<number | null> {
  if (got.resealed === null) return version;
  const kept = await keepWhatTheWalletSealed(got.resealed.sealed, got.resealed.ifVersion);
  if (kept === null) return null;
  for (const t of tidy) tidyOwed.delete(t.record);
  return kept;
}

export async function openKeysOnceOpen(
  walletOrigin: string,
  view: Openable,
  atOrigin: string,
  dialog: WalletDialog,
  /** The company whose keys are wanted too, as the service's record names it; `'new'` when the wallet is to draw a
   * label for a company this tab is starting; or null. */
  company: CompanyAsked | 'new' | null,
  /** With `'new'`: what the company is founded with, and the saved keys as the service holds them, for the wallet to write its seat into. */
  founding?: { readonly asked: FoundingAsked; readonly keyring: KeyringHandedIn },
  /** Whether the company is the one the person opened, named beside opening the saved keys: its key may be withheld. */
  companyIfOnChain = false,
  /** Told each step as it starts, so a caller can say which one a stop came at. */
  step?: (at: OpenStep) => void
): Promise<{
  drawn: CompanyLabel | null;
  committeeKey: { tag: string; value: string } | null;
  founding: { founded: Readonly<Record<string, unknown>>; sealed: SealedKeyring; ifVersion: number } | null;
  /** With `'new'`: what the wallet read from the saved keys it sealed with the new seat, taken in only once they are kept. */
  read: KeysRead | null;
}> {
  step?.(OPEN_STEP.signedIn);
  const who = me;
  if (who === null) throw new Error('not signed in');
  /* The address this tab signed in as, or null: it gates and never derives, since the wallet answers only when it holds it. */
  const signedInAs = walletAddress;
  /* The saved keys a founding was handed are the copy the wallet reads: one read for the press, the one it seals over. */
  step?.(OPEN_STEP.savedKeys);
  const handedIn = founding !== undefined ? founding.keyring : await savedKeysForTheWallet();
  /* **A READ THAT HAS GONE BACKWARDS IS NOT HANDED ON.** Saved keys only ever grow, one accepted write at a time; an
   * older version, or nothing where the wallet has read something for this tab, is the server answering from before. */
  step?.(OPEN_STEP.savedKeysOlder);
  if (read !== null && (handedIn.version < bundleVersion || (savedKeys === 'some' && handedIn.sealed === null))) {
    throw new SavedKeysWentBack(WENT_BACK);
  }
  step?.(OPEN_STEP.companies);
  /* A change judged on another version of the saved keys is never asked for: a newer copy may stand in this one. */
  const tidy = [...tidyOwed]
    .filter(([, owed]) => owed.version === handedIn.version)
    .map(([record, { what }]) => ({ record, what }));
  const asked = company === 'new' || company === null ? {} : copiesAskedOf(company);
  const keys =
    founding !== undefined
      ? undefined
      : { keyring: handedIn, served: servedWithChecks(await servedForTheWallet(), company), tidy, ...asked };
  step?.(OPEN_STEP.asking);
  const released = await askWalletForKeys(
    view,
    walletOrigin,
    {
      person: who.id,
      signedInAs,
      company: company === 'new' ? 'new' : (company?.label ?? null),
      account: company === 'new' || company === null ? null : company.account,
      atOrigin,
      name: US_TO_A_WALLET.name,
      rdns: US_TO_A_WALLET.rdns,
      ...(company === 'new' && founding !== undefined ? { founding } : {}),
      ...(keys === undefined ? {} : { keys }),
      ...(companyIfOnChain ? { companyIfOnChain: true } : {})
    },
    dialog
  );
  step?.(OPEN_STEP.answered);
  /* A sign-out, or another person's sign-in, while the wallet was open: this
   * tab is no longer the one that asked, and nothing it was given is used. */
  if (me !== who) throw new AuthError('not signed in');
  const got = released.read;
  if (got === null)
    throw new SavedKeysDidNotOpen('your wallet did not say what your saved keys hold, so nothing from it was used.');
  /* A tab the wallet already read for must hear from the same wallet: a different one's name for this person differs. */
  if (read !== null && got.holder !== read.holder) throw new SavedKeysDidNotOpen(NOT_THE_SAME_WALLET);
  const opened = releasedOpeners(asked, got);
  if (got.indexer !== undefined) theWalletNamedItsIndexer(got.indexer);
  const version = await keepTheResealed(got, tidy, handedIn.version);
  if (signedInAs !== null) keyCheckedAgainstSignIn = true;
  if (company === 'new') {
    /* A founding's read is of saved keys not yet kept: taken in by `keepWhatTheWalletFounded` once they are. */
    savedKeys = handedIn.sealed !== null ? 'some' : 'none';
    return { drawn: released.company, committeeKey: released.committeeKey, founding: released.founding, read: got };
  }
  takeTheRead(got, handedIn.sealed !== null, version ?? handedIn.version);
  /* What the wallet read had its changes made and they were not kept, so it is not what any version holds. */
  if (version === null) keyringVersion = null;
  /* Kept only with its company: the wallet that gave it opened this person's saved keys in the same answer. A company
   * key given beside no saved keys has nothing to be checked against, so it is not kept. */
  if (company !== null && released.companyKey !== null && savedKeys === 'some') {
    const { copies: _asked, payKeyCopies: _payKeysAsked, keyChecks: _checks, ...named } = company;
    holdTheCompanyKey({ ...named, key: toHex(released.companyKey), committeeKey: released.committeeKey, ...opened });
  }
  /* For a named company, the key the person holds a seat with, worked out by the wallet from the company's label. */
  return { drawn: null, committeeKey: company === null ? null : released.committeeKey, founding: null, read: null };
}

/** Takes in what the wallet read: the metadata through the page's own allow-list (`metadataFrom`), and a company's
 * viewing key the answer did not name kept from the same wallet's earlier answer. */
export function takeTheRead(got: KeysRead, some: boolean, version: number): void {
  const kept = keyringFromMetadata(got.metadata);
  const seats: Record<string, SeatPublicHalves> = {};
  for (const [id, s] of Object.entries(got.seats)) seats[id] = seatShown(s);
  read = {
    seats,
    viewing: { ...(read !== null && read.holder === got.holder ? read.viewing : {}), ...got.viewing },
    holder: got.holder,
    unread: got.unread,
    readOnly: got.readOnly
  };
  keyring = kept;
  savedKeys = some ? 'some' : 'none';
  bundleVersion = version;
  keyringVersion = version;
}

/** Takes in what an action left in the saved keys, from the same wallet. In a tab the wallet has not read for, it takes
 * the creations and, with the action's own company's seat and viewing key, a read of that company alone. */
export function takeWhatTheActionLeft(outcome: ActOutcome, accountId: string | null): void {
  const left = outcome.keys;
  if (left === undefined) return;
  if (Object.keys(left.viewing).some((id) => id !== accountId)) return;
  if (read === null || read.partial === true) {
    keyring = keyringFromMetadata(left.metadata);
    keyringVersion = bundleVersion;
    if (accountId === null) return;
    const seat = Object.prototype.hasOwnProperty.call(left.seats, accountId) ? left.seats[accountId]! : null;
    const key = left.viewing[accountId];
    if (seat === null || key === undefined || (read !== null && read.holder !== left.holder)) return;
    read = {
      seats: {
        ...(read?.seats ?? {}),
        [accountId]: seatShown(seat)
      },
      viewing: { ...(read?.viewing ?? {}), [accountId]: key },
      holder: left.holder,
      unread: left.unread,
      readOnly: left.readOnly,
      partial: true
    };
    return;
  }
  if (left.holder !== read.holder) return;
  takeTheRead(left, true, bundleVersion);
}

/** This company's key and this person's vault committee key, from the wallet that reads their saved keys for this
 * tab; a tab that already holds them asks nothing. */
export async function companyKeysForVaults(
  accountId: string,
  walletOrigin: string,
  view: Openable = walletInThisPage(window),
  atOrigin: string = window.location.origin,
  /** This seat's sealed copies of vaults' secrets off the chain: asked of the wallet even where the key is held. */
  copies: readonly CopyHandedIn[] = [],
  /** This seat's sealed copies of pay keys in changes of the company's key: asked the same way. */
  payKeyCopies: readonly PayKeyCopyHandedIn[] = []
): Promise<{
  companyKey: Hex;
  committeeKey: { tag: string; value: string };
  /** The company's label, which the keys are derived from. */
  company: CompanyLabel;
  /** The account that carries the label: what a new vault is pinned to and a deposit is checked against. */
  account: AccountAddress;
}> {
  if (!sessionLive) throw new Error('not signed in');
  const company = await companyNamedFor(accountId);
  /* Everything done with these keys reaches the company's account on the chain, so a company with none gets no keys here. */
  if (company.account === null) {
    throw new Error('this company has no account on the chain yet, so nothing about its vaults can be done here.');
  }
  let companyKey = companyKeyReleasedFor(accountId);
  let committeeKey = committeeKeyReleasedFor(accountId);
  if (companyKey === null || committeeKey === null || copies.length > 0 || payKeyCopies.length > 0) {
    const dialog = openTheWallet(view, walletOrigin);
    try {
      await openKeysOnceOpen(walletOrigin, view, atOrigin, dialog, {
        ...company,
        ...(copies.length > 0 ? { copies } : {}),
        ...(payKeyCopies.length > 0 ? { payKeyCopies } : {})
      });
    } catch (e) {
      putAway(dialog);
      throw e;
    } finally {
      doneWaiting();
    }
    companyKey = companyKeyReleasedFor(accountId);
    committeeKey = committeeKeyReleasedFor(accountId);
  }
  if (companyKey === null || committeeKey === null) {
    throw new Error("your wallet did not give this company's keys, so nothing about its vaults can be done here.");
  }
  return { companyKey, committeeKey, company: company.label, account: company.account };
}

/** The key this person will hold a seat on an inviting company with, from their wallet, asked with the company as the
 * invitation names it. Nothing is checked here: the wallet checks the invitation when first asked to sign for it. */
export async function walletKeyForAnInvitation(
  company: { readonly accountId: string; readonly label: CompanyLabel; readonly account: AccountAddress },
  walletOrigin: string,
  view: Openable = walletInThisPage(window),
  atOrigin: string = window.location.origin
): Promise<{ tag: 'schnorr'; value: string }> {
  if (!sessionLive) throw new Error('not signed in');
  const dialog = openTheWallet(view, walletOrigin);
  try {
    const { committeeKey } = await openKeysOnceOpen(walletOrigin, view, atOrigin, dialog, { ...company });
    const key = schnorrKeyOf(committeeKey);
    if (key === null)
      throw new Error(
        'your wallet gave no key for this company, so no seat was made. Update your wallet and try again.'
      );
    return key;
  } catch (e) {
    putAway(dialog);
    throw e;
  } finally {
    doneWaiting();
  }
}

/** Forgets everything this tab holds, locally only: it is also what runs on a `401`, where calling the service to sign
 * out again would recurse. `signOut()` is for the button. */
export function forgetLocally() {
  sessionLive = false;
  read = null;
  keyring = { accounts: {} };
  keyringVersion = null;
  me = null;
  walletAddress = null;
  forgetTheReleasedKeys();
  savedKeys = null;
  keyCheckedAgainstSignIn = false;
  tidyOwed.clear();
  forgetTheWalletsIndexer();
  readsAreStale({ company: null, why: STALE.signInEnded, signedIn: false });
}

theSignInIsHeldBy({
  person: () => me,
  isLive: () => sessionLive,
  lost: (why) => {
    forgetLocally();
    forgotBecause = why;
  }
});

/** Signs out at the service, so a sign-in dropped here is not left valid, and forgets locally either way. It says
 * whether the service ended it, since this page cannot end an `HttpOnly` cookie itself. */
export async function signOut(): Promise<{ ended: boolean; anotherPerson: boolean }> {
  /* A tab that has already forgotten who it was sends nothing: the service would end whichever session the cookie
   * holds, after a `409` somebody else's. It answers from what made it forget. */
  if (me === null) {
    const because = forgotBecause;
    forgetLocally();
    return { ended: because === 'no-session', anotherPerson: because === 'another-person' };
  }
  let ended: boolean;
  let anotherPerson = false;
  try {
    await personOnPage.signOut();
    ended = true;
  } catch (e) {
    anotherPerson = e instanceof AnotherPersonError;
    ended = e instanceof AuthError && !anotherPerson;
  } finally {
    forgetLocally();
  }
  return { ended, anotherPerson };
}

/* ---------------- the keyring ---------------- */

/** The companies that pay the signed-in person: from their saved keys once the wallet has read them for this tab, and
 * what this browser holds for them alone. Never another person's. */
export function companiesThatPayYou(storage?: Pick<Storage, 'getItem'> | null): string[] {
  if (me === null) return [];
  const saved = read === null ? [] : onlyCompanyLabels(keyring.paidBy ?? []);
  return [...new Set([...saved, ...rememberedCompanies(me.id, storage)])];
}

/** The doors over this person's owed directory entry for `accountId`, as the wallet read it: letting it go refuses here. */
export const directoryEntryOwed = (accountId: string) => ({
  read: (): OwedDirectoryEntry | null => keyring.directoryEntriesOwed?.[accountId] ?? null,
  settle: async (): Promise<void> => {
    await writesNoSavedKeys();
  }
});

/** Keeps saved keys the wallet sealed, written only over the version it was handed, so a change made meanwhile is
 * refused rather than erased. Returns the version the service now holds, or null when it refused the write. */
export async function keepWhatTheWalletSealed(sealed: Sealed, ifVersion: number): Promise<number | null> {
  let answer: unknown;
  try {
    answer = await personOnPage.keepSavedKeys({ keyBundle: sealed, ifVersion });
  } catch (e) {
    if (e instanceof ServiceRefused) return null;
    throw e;
  }
  const kept = KEPT.safeParse(answer);
  const version = kept.success ? kept.data.version : ifVersion + 1;
  if (version > bundleVersion) bundleVersion = version;
  return version;
}

/** Runs one action on a company in the person's wallet over one window: the wallet is handed the sealed saved keys
 * and asks this page for each service call its route list names. This page builds, signs and proves nothing. */
export async function actOnACompanyInTheWallet(
  intent: { readonly name: string } & Readonly<Record<string, string>>,
  walletOrigin: string,
  opts: { readonly onStep?: (at: StepAt) => void } = {},
  view: Openable = walletInThisPage(window)
): Promise<ActOutcome> {
  if (!sessionLive || me === null) throw new Error('not signed in');
  const person = me.id;
  const dialog = openTheWallet(view, walletOrigin);
  const send = walletCallsOnPage(() => (me === null ? null : me.id));
  try {
    const handedIn = await savedKeysForTheWallet();
    const own = typeof intent['record'] === 'string' ? intent['record'] : null;
    const served = own === null ? [] : await servedForTheAction(own);
    const ended = await actInTheWallet(
      view,
      walletOrigin,
      {
        intent,
        call: async (request) => {
          if (me === null || me.id !== person)
            throw new Error('the person signed in changed, so nothing more is sent for this action.');
          return send(request);
        },
        savedKeys: {
          person,
          keyring: handedIn,
          served,
          keep: async (sealed, ifVersion) => {
            if (me === null || me.id !== person) return null;
            return keepWhatTheWalletSealed(sealed, ifVersion);
          }
        },
        ...(opts.onStep === undefined ? {} : { onStep: opts.onStep }),
        minutes: 30,
        name: US_TO_A_WALLET.name,
        rdns: US_TO_A_WALLET.rdns
      },
      dialog
    );
    takeWhatTheActionLeft(ended, own);
    return ended;
  } catch (e) {
    putAway(dialog);
    throw e;
  } finally {
    doneWaiting();
    /* Whatever the action wrote, this page read the company before it: what it read is stale, and whoever holds it is told. */
    if (typeof intent['record'] === 'string')
      readsAreStale({ company: intent['record'], why: STALE.actedInTheWallet, signedIn: true });
  }
}

/** Puts money into a vault from the person's wallet, as the private-deposit or public-deposit action: the amount is a
 * whole number of the token's smallest units, and the wallet builds, proves, pays and sends it. */
export function depositInTheWallet(
  ask: {
    readonly kind: 'private' | 'public';
    readonly record: string;
    readonly company: CompanyLabel;
    readonly account: AccountAddress;
    readonly vault: string;
    /** The vault's name as this page shows it, which the wallet checks against the company's records; null when it shows none. */
    readonly called: string | null;
    readonly token: string;
    readonly units: bigint;
  },
  walletOrigin: string,
  opts: { readonly onStep?: (at: StepAt) => void } = {},
  view: Openable = walletInThisPage(window)
): Promise<ActOutcome> {
  return actOnACompanyInTheWallet(
    {
      name: `${ask.kind}-deposit`,
      record: ask.record,
      company: ask.company,
      account: ask.account,
      vault: ask.vault,
      token: ask.token,
      amount: ask.units.toString(),
      ...(ask.called === null ? {} : { called: ask.called })
    },
    walletOrigin,
    opts,
    view
  );
}
