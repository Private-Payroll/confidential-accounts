/* A company being created on this device: founded in the wallet by the first press, finished there by the second, and
 * what is kept of a creation that has not finished, offered here until it is finished, started again or dropped. */
import type { StepAt } from 'midnight-identity/profile/channel';
import type { AccountAddress, CompanyLabel } from 'midnight-identity/profile/company-label';
import { readAccountAddress } from 'midnight-identity/profile/company-label';
import type { KeysRead, SealedKeyring } from 'midnight-identity/profile/unlock';
import { z } from 'zod';

import { COMPANY_CREATION_STATES, type CompanyCreationState } from '../../../src/core/company-founding.js';
import type { SignerRole } from '../../../src/core/types.js';
import { creationOnPage, walletCallsOnPage } from './asks-on-page.js';
import { accountReadByTheWallet, walletShowsFoundingSealed } from './chain-before-a-view.js';
import { readsAreStale, STALE } from './company-reads-stale.js';
import {
  canOpenCompanies,
  companyNamedFor,
  currentUser,
  firstKeysMaySaveFromHere,
  keepWhatTheWalletSealed,
  keptKeyring,
  openKeysOnceOpen,
  savedKeysForTheWallet,
  schnorrKeyOf,
  servedForTheAction,
  takeTheRead,
  takeWhatTheActionLeft,
  tidyOwed
} from './keyring.js';
import { type SavedCreation } from './keyring-blob.js';
import { NotOnTheService, sessionIsLive } from './service-transport.js';
import type { AccountPresenceOnTheWire } from './vault-worker-client.js';
import { actInTheWallet, type ActOutcome } from './wallet-act.js';
import { doneWaiting, openTheWallet, putAway, walletsIndexerNamed } from './wallet-asks.js';
import { walletInThisPage } from './wallet-frame.js';
import { type Openable, US_TO_A_WALLET, WalletClosed } from './wallet-sign-in.js';

/** Whether `person` is the one signed in here now, read afresh each time because a sign-in can change under a step. */
const signedInAs = (person: string): boolean => {
  const me = currentUser();
  return me !== null && me.id === person;
};

/** Refuses saving a person's first keys from a tab that did not sign them in, and so cannot tell which wallet answers. */
export class FirstKeysNeedTheSignIn extends Error {}

const FIRST_KEYS_NEED_THE_SIGN_IN =
  'nothing is saved for you here yet, and this tab did not sign you ' +
  'in, so it cannot make sure that the wallet answering is the one you signed in with before your ' +
  'first keys are saved under its key. Nothing has been created or saved. Sign in again in this tab, ' +
  'with the same wallet address, and try again.';

/** The company this tab is waiting to finish was started by somebody other than the person signed in now. */
export class CompanyStartedBySomebodyElse extends Error {}

const STARTED_BY_SOMEBODY_ELSE =
  'the company waiting to be finished in this tab was started by ' +
  'somebody else, who is not the person signed in here now. Its keys are never saved into yours. ' +
  'Nothing has been saved; the person who started it can sign in again in this tab to finish it.';

/** Starting a creation again was asked for a company this browser keeps no creation for. */
export class NoCreationKeptHere extends Error {}

/** What a company is made from: its name, who signs for it, and how many signatures it needs. */
export interface CompanyToFound {
  name: string;
  signers: { name: string; role: SignerRole }[];
  threshold: number;
}

/** A company as its founding signer's press made it: the label their wallet drew, and what its account is deployed from. */
interface Founded {
  readonly accountId: string;
  readonly label: CompanyLabel;
  /** The key the founding signer sits on the company's committee with, which alone holds the account from its first transaction. */
  readonly foundingKey: { tag: 'schnorr'; value: string };
  /** The founding signer's seat in the account, as this device made it. */
  readonly foundingLeaf: string;
}

/** Creations this tab saw finished on the chain: no longer offered here; the wallet drops them when it finishes one. */
const finishedHere = new Set<string>();
/** Creations set aside whose deploy this tab saw land: offered to finish again here; the wallet takes them up. */
const takenUpHere = new Set<string>();
/** Creations this tab sent to the service, so a later relay does not send them again. */
const sentHere = new Set<string>();

/** This person's creation of the company as the wallet last read it, less what this tab asked to drop or saw finished;
 * one set aside only once this tab took it up again. */
const theCreation = (accountId: string): SavedCreation | undefined => {
  if (tidyOwed.has(accountId) || finishedHere.has(accountId)) return undefined;
  const c = keptKeyring().creations?.[accountId];
  if (c === undefined) return undefined;
  if (c.setAside !== true) return c;
  if (!takenUpHere.has(accountId)) return undefined;
  const { setAside: _taken, ...active } = c;
  return active as SavedCreation;
};

/** Founds the company in the wallet, in the window the press opens, keeps the saved keys it sealed with the new seat,
 * and only then tells the service; the founding seat's keys never reach this page. */
async function foundCompany(
  spec: CompanyToFound,
  walletOrigin: string,
  view: Openable,
  atOrigin: string
): Promise<Founded> {
  const me = currentUser();
  if (!sessionIsLive() || me === null) throw new Error('not signed in');
  /* The window opens in the press every time: the label is the wallet's to draw, even in a tab it already read for. */
  const startedBy = me.id;
  const dialog = openTheWallet(view, walletOrigin);
  try {
    const handedIn = await savedKeysForTheWallet();
    const signer = spec.signers[0]!;
    const {
      drawn,
      committeeKey,
      founding,
      read: foundedRead
    } = await openKeysOnceOpen(walletOrigin, view, atOrigin, dialog, 'new', {
      asked: { name: spec.name, signer: { name: signer.name, role: signer.role } },
      keyring: handedIn
    });
    if (drawn === null)
      throw new Error(
        "Your wallet did not make up a label for the new company, so nothing was created. Close the wallet's window, reload this page and start the company again."
      );
    const foundingKey = schnorrKeyOf(committeeKey);
    if (foundingKey === null) {
      throw new Error(
        'Your wallet drew a label for the new company but gave no key to hold it with, so nothing was created. ' +
          "Close the wallet's window, reload this page and start the company again."
      );
    }
    if (founding === null) {
      throw new Error(
        'Your wallet drew a label for the new company but did not hand back what it founded it with, so nothing ' +
          "was created. Close the wallet's window, reload this page and start the company again."
      );
    }
    /* Asked before anything is kept, so a refusal costs nothing. */
    if (!firstKeysMaySaveFromHere()) throw new FirstKeysNeedTheSignIn(FIRST_KEYS_NEED_THE_SIGN_IN);
    return await keepWhatTheWalletFounded(drawn, foundingKey, founding, startedBy, foundedRead!);
  } catch (e) {
    putAway(dialog);
    throw e;
  } finally {
    doneWaiting();
  }
}

/** Keeps the saved keys the wallet sealed over the version it named, reads the creation back, checks it against the
 * label and key the wallet gave, and sends it to the service. */
async function keepWhatTheWalletFounded(
  label: CompanyLabel,
  foundingKey: { tag: 'schnorr'; value: string },
  founding: { founded: Readonly<Record<string, unknown>>; sealed: SealedKeyring; ifVersion: number },
  person: string,
  foundedRead: KeysRead
): Promise<Founded> {
  const account = z.object({ id: z.string() }).safeParse(founding.founded['account']);
  const accountId = account.success ? account.data.id : null;
  if (accountId === null) {
    throw new Error(
      'Your wallet founded the company without an id it can be kept under, so nothing was created. ' +
        'Reload this page and start the company again.'
    );
  }
  /* The saved keys the wallet sealed are the starter's: somebody else signed in on this tab since is never written over with them. */
  if (!signedInAs(person)) throw new CompanyStartedBySomebodyElse(STARTED_BY_SOMEBODY_ELSE);
  const kept = await keepWhatTheWalletSealed(founding.sealed, founding.ifVersion);
  if (kept === null) {
    throw new Error(
      'Your saved keys, with your seat in the new company, were not kept by the service: they changed on another ' +
        'device since this page read them, or the service refused them. Nothing was created. Reload this page, which reads ' +
        'your newest saved keys, and start the company again.'
    );
  }
  /* What the wallet read from the saved keys it sealed, taken in now they are kept: the new seat and its creation. */
  takeTheRead(foundedRead, true, kept);
  const saved = theCreation(accountId);
  if (saved === undefined || saved.label !== label || saved.foundingKey.value !== foundingKey.value) {
    throw new Error(
      'the company was founded but what was kept of it could not be read back as the company your wallet drew, ' +
        'so nothing was sent. Reload this page and start the company again.'
    );
  }
  refuseWhenNotTheStarter(saved);
  await sendTheCompany(saved, 'new');
  /* A sign-in by somebody else while the service was answering: this tab acts for them now, and nothing more is done here. */
  if (!signedInAs(person)) throw new CompanyStartedBySomebodyElse(STARTED_BY_SOMEBODY_ELSE);
  return { accountId, label, foundingKey, foundingLeaf: saved.request.founding.seat.leaf };
}

/**
 * A creation is written only into the saved keys of the person who started it: a step that returns after somebody
 * else was signed in and opened their keys would otherwise leave them holding it, unable to create a company.
 */
function refuseWhenNotTheStarter(c: SavedCreation): void {
  if (c.person !== undefined && !signedInAs(c.person)) throw new CompanyStartedBySomebodyElse(STARTED_BY_SOMEBODY_ELSE);
}

/**
 * Drops what was kept of a creation: one finished is no longer offered here (the wallet drops it from the saved keys
 * when it finishes it); one whose deploy was never built is asked of the wallet in this tab's next ask (`tidyOwed`).
 */
async function forgetCreation(accountId: string): Promise<void> {
  const kept = keptKeyring().creations?.[accountId];
  if (kept !== undefined) refuseWhenNotTheStarter(kept);
  if (kept?.setAside === true) return;
  if (kept !== undefined && kept.signed === null && !kept.recorded) tidyOwed.set(accountId, 'forget');
  else finishedHere.add(accountId);
}

/**
 * Sets one creation aside: asked of the wallet in this tab's next ask (`tidyOwed`), which keeps all of it under its own
 * company id, marked `setAside`, so it is not lost and no other creation is touched. This tab reads it as set aside at once.
 */
async function setCreationAside(accountId: string): Promise<void> {
  const kept = theCreation(accountId);
  if (kept === undefined) return;
  refuseWhenNotTheStarter(kept);
  tidyOwed.set(accountId, 'aside');
}

/** Takes up a creation set aside because its account turned up on the chain: offered here to finish again, the wallet
 * clearing its mark when it finishes it. Only that creation is touched. */
export async function takeUpACreationSetAside(accountId: string): Promise<boolean> {
  const aside = keptKeyring().creations?.[accountId];
  if (aside === undefined) return false;
  if (tidyOwed.get(accountId) === 'aside') {
    /* Set aside here and not yet in the saved keys: the change is no longer asked of the wallet. */
    refuseWhenNotTheStarter(aside);
    tidyOwed.delete(accountId);
    return true;
  }
  if (aside.setAside !== true || takenUpHere.has(accountId)) return false;
  refuseWhenNotTheStarter(aside);
  takenUpHere.add(accountId);
  return true;
}

/**
 * Sends the request that made the company, as it was kept, unless this tab sent it or the service already holds the
 * company. Nothing is written into the saved keys for it: the service's own answer says whether it holds it.
 */
async function sendTheCompany(saved: SavedCreation, known: 'new' | 'ask' = 'ask'): Promise<SavedCreation> {
  if (saved.made || sentHere.has(saved.accountId)) return saved;
  if (known === 'ask') {
    try {
      await creationOnPage.standing(saved.accountId);
      sentHere.add(saved.accountId);
      return saved;
    } catch (e) {
      if (!(e instanceof NotOnTheService)) throw e;
    }
  }
  await creationOnPage.created(saved.request);
  sentHere.add(saved.accountId);
  return saved;
}

/** What reads the chain for a kept creation this page is asked to start again; the account is built, signed and
 * proved in the wallet, never here. */
export interface AccountCreationBuilder {
  /**
   * Whether the chain holds a contract at the account, at the indexer the person's wallet names: with the time of the
   * newest block it names and the newest time to live of the kept transactions. Throws when the indexer cannot say.
   */
  accountPresence?(input: {
    account: string;
    indexer: { indexerUri: string; indexerWsUri: string };
    transactions: string[];
  }): Promise<AccountPresenceOnTheWire>;
}

/** The company this person started and has not finished, owed its second press, with the account the wallet built once
 * it has: every creation still kept, since the wallet drops one as the last step of finishing it. */
export const companyAwaitingItsSecondPress = (
  accountId: string
): { accountId: string; account: AccountAddress | null } | null => {
  const saved = theCreation(accountId) ?? null;
  return saved !== null ? { accountId: saved.accountId, account: saved.deploy?.account ?? null } : null;
};

/** Every company this person is creating on a chain, each kept on its own, in the order they were started. A creation set aside is not among them. */
export const companiesBeingCreated = (): string[] =>
  Object.keys(keptKeyring().creations ?? {}).filter((id) => theCreation(id) !== undefined);

/** Whether this company is one this person is creating on a chain, kept with their saved keys, until its creation is finished. A creation set aside is not. */
export const companyBeingCreated = (accountId: string): boolean => theCreation(accountId) !== undefined;

/** The label the wallet drew for the company being created, as kept here; null when no creation of it is kept. */
export const companyBeingCreatedLabel = (accountId: string): CompanyLabel | null =>
  theCreation(accountId)?.label ?? null;

/** The name the person gave a company this device keeps a creation of, set aside or not; null when it keeps none. Never
 * the service's word for it, nor a roster opened here. */
export const companyNameKeptHere = (accountId: string): string | null =>
  keptKeyring().creations?.[accountId]?.request.name ?? null;

/** The first press: founds the company in the wallet with its founding signer alone, sends nothing to the chain, and
 * returns the label the wallet drew; each creation is kept on its own, beside any other. */
export async function startCompanyHeldFromTheStart(
  spec: CompanyToFound,
  walletOrigin: string,
  view: Openable = walletInThisPage(window),
  atOrigin: string = window.location.origin
): Promise<{ accountId: string; label: CompanyLabel }> {
  /* Before the wallet is opened: a company is created with its founding signer only. */
  if (spec.signers.length !== 1 || spec.threshold !== 1) {
    throw new Error(
      'a company is created with you as its only signer, at a threshold of one; everybody else joins by ' +
        'invitation, their seat made on their own device. Nothing was created.'
    );
  }
  const founded = await foundCompany(spec, walletOrigin, view, atOrigin);
  return { accountId: founded.accountId, label: founded.label };
}

/** Drops a kept creation from which nothing reached the chain; refuses when none is kept or anything was signed or
 * sent, which carries on. The company's keys stay kept, since the service may already list it. */
export async function forgetAnUnsentCreation(accountId: string): Promise<void> {
  const saved = theCreation(accountId);
  if (saved === undefined) throw new Error('this browser keeps no creation for this company.');
  if (saved.signed !== null || saved.recorded) {
    throw new Error(
      "this company's later steps were signed or sent, so it is carried on, not started again. Nothing was dropped."
    );
  }
  await forgetCreation(accountId);
}

/** What starting a kept creation again came to. */
export type StartedAgain =
  /** What was kept of it is dropped; the first press can make a company again. */
  | { readonly of: 'dropped' }
  /** Its account is on the chain, so it is finished, never dropped. */
  | { readonly of: 'on-the-chain' }
  /** Nothing shows it on the chain, but what was sent can still land for this many minutes. */
  | { readonly of: 'may-still-land'; readonly minutes: number }
  /** The chain could not be read well enough to say nothing landed. */
  | { readonly of: 'not-confirmed' };

/** The service's own margin past a transaction's time to live before it counts it as run out. */
const THE_SERVICES_MARGIN_MS = 5 * 60_000;

/** Every copy of a creation this tab handed on for the wallet, by company, which may be newer than the kept one: a
 * creation is never set aside while any can still land. Kept for the life of the tab and sent nowhere. */
const CREATIONS_HANDED_ON = new Map<string, string[]>();

/** The service's creation standings in which the account's deploy has not landed. */
const DEPLOY_NOT_LANDED: ReadonlySet<CompanyCreationState> = new Set<CompanyCreationState>([
  'not-created',
  'deploy-sent',
  'deploy-expired'
]);

/** The service's creation standings in which the account's deploy has landed. */
const DEPLOY_LANDED: ReadonlySet<CompanyCreationState> = new Set<CompanyCreationState>([
  'finish-owed',
  'finish-expired',
  'finish-sent',
  'pay-key-owed',
  'finished'
]);

/** Starts a kept creation again for its starter: one never signed is dropped; one signed or sent is set aside only when
 * the chain, read at the wallet's indexer, shows no account and nothing sent can still land; anything unsure keeps it. */
export async function startAnUnfinishedCreationAgain(
  accountId: string,
  walletOrigin: string,
  builder: AccountCreationBuilder | null,
  view?: Openable,
  atOrigin?: string
): Promise<StartedAgain> {
  const saved = theCreation(accountId);
  if (saved === undefined) throw new NoCreationKeptHere('this browser keeps no creation for this company.');
  refuseWhenNotTheStarter(saved);
  if (saved.signed === null && !saved.recorded) {
    await forgetAnUnsentCreation(accountId);
    return { of: 'dropped' };
  }
  const standing = (await companyCreationStanding(accountId)).state;
  if (DEPLOY_LANDED.has(standing)) return { of: 'on-the-chain' };
  if (!DEPLOY_NOT_LANDED.has(standing) || saved.deploy === null) return { of: 'not-confirmed' };
  const account = saved.deploy.account;
  try {
    await accountReadByTheWallet(walletOrigin, { company: saved.label, account }, view, atOrigin);
    return { of: 'on-the-chain' };
  } catch (e) {
    if (!(e instanceof WalletClosed && e.refusal.of === 'unreadable')) return { of: 'not-confirmed' };
  }
  const indexer = walletsIndexerNamed();
  if (indexer === null || builder === null || builder.accountPresence === undefined) return { of: 'not-confirmed' };
  let seen: AccountPresenceOnTheWire;
  try {
    seen = await builder.accountPresence({
      account,
      indexer,
      transactions: [
        ...new Set([
          saved.deploy.tx,
          ...(saved.signed ?? []).map((one) => one.tx),
          ...(CREATIONS_HANDED_ON.get(accountId) ?? [])
        ])
      ]
    });
  } catch {
    return { of: 'not-confirmed' };
  }
  if (seen.held) return { of: 'on-the-chain' };
  if (seen.ttl === null || !Number.isFinite(seen.ttl) || !Number.isFinite(seen.blockTime))
    return { of: 'not-confirmed' };
  const endsAt = seen.ttl + THE_SERVICES_MARGIN_MS;
  if (seen.blockTime < endsAt)
    return { of: 'may-still-land', minutes: Math.max(1, Math.ceil((endsAt - seen.blockTime) / 60_000)) };
  /* A copy the wallet built again in another tab is not read here; the service holds it, and says whether it can still be sent. */
  if (standing === 'deploy-sent') return { of: 'not-confirmed' };
  const now = theCreation(accountId);
  if (now === undefined) return { of: 'dropped' };
  /* Carried again while the chain was read: what was read is not what is kept now. */
  const signedTxs = (c: SavedCreation): string => (c.signed ?? []).map((one) => one.tx).join(' ');
  if (now.deploy?.tx !== saved.deploy.tx || signedTxs(now) !== signedTxs(saved)) return { of: 'not-confirmed' };
  await setCreationAside(accountId);
  return { of: 'dropped' };
}

export { walletShowsFoundingSealed };

/** Asks the wallet whether the founding seat has sealed on the account this browser kept for the creation; null
 * when nothing is kept here, false when the kept creation built no deploy. */
export async function keptCreationShowsItsFoundingSealed(
  accountId: string,
  walletOrigin: string,
  view?: Openable,
  atOrigin?: string
): Promise<boolean | null> {
  const saved = theCreation(accountId);
  if (saved === undefined) return null;
  if (saved.deploy === null) return false;
  return await walletShowsFoundingSealed(walletOrigin, saved.label, saved.deploy.account, view, atOrigin);
}

/** Drops what was kept to carry a finished creation on, only once the wallet itself shows the founding seat sealed
 * on the kept account; true when something was dropped. The company's keys stay kept. */
export async function forgetAFinishedCreation(
  accountId: string,
  walletOrigin: string,
  view?: Openable,
  atOrigin?: string
): Promise<boolean> {
  if (theCreation(accountId) === undefined) return false;
  if ((await keptCreationShowsItsFoundingSealed(accountId, walletOrigin, view, atOrigin)) !== true) {
    throw new Error(
      "your wallet does not show your sealed copy of this company's pay-record key on its account, so what was kept of its creation is kept. Nothing was dropped."
    );
  }
  if (theCreation(accountId) === undefined) return false;
  await forgetCreation(accountId);
  return true;
}

/** The second press: the wallet builds, sends and finishes the account and seals its pay-record key as one action; this
 * page relays each transaction where the wallet says and makes only the calls it asks for this company. */
export async function finishCompanyInTheWallet(
  accountId: string,
  walletOrigin: string,
  opts: { readonly onStep?: (at: StepAt) => void } = {},
  view: Openable = walletInThisPage(window),
  _atOrigin: string = window.location.origin
): Promise<ActOutcome> {
  const me = currentUser();
  if (!sessionIsLive() || me === null) throw new Error('not signed in');
  const saved = theCreation(accountId);
  if (saved === undefined && canOpenCompanies())
    throw new NoCreationKeptHere('this browser keeps no creation for this company.');
  if (saved !== undefined) refuseWhenNotTheStarter(saved);
  const person = me.id;
  const dialog = openTheWallet(view, walletOrigin);
  const send = walletCallsOnPage(() => currentUser()?.id ?? null);
  try {
    const label = saved !== undefined ? saved.label : (await companyNamedFor(accountId)).label;
    const handedIn = await savedKeysForTheWallet();
    const served = await servedForTheAction(accountId);
    const ended = await actInTheWallet(
      view,
      walletOrigin,
      {
        intent: { name: 'finish-company', company: label },
        relay: (transaction, at) => relayForTheCreation(accountId, transaction, at),
        call: async (request) => {
          if (!signedInAs(person))
            throw new Error('the person signed in changed, so nothing more is sent for this action.');
          /* Only for the company this press finishes: the wallet names the company by its label, this page by its record. */
          if (!creationOnPage.isItsOwn(accountId, request.path))
            throw new Error('finishing this company calls the service for this company alone.');
          return send(request);
        },
        savedKeys: {
          person,
          keyring: handedIn,
          served,
          /* Kept only for the person the action runs for: somebody else signed in on this tab since is never written over. */
          keep: async (sealed, ifVersion) => {
            if (!signedInAs(person)) return null;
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
    takeWhatTheActionLeft(ended, accountId);
    return ended;
  } catch (e) {
    putAway(dialog);
    throw e;
  } finally {
    doneWaiting();
    /* The finish gives the company its account on the chain: whatever this page read of the company before is stale, and whoever holds it is told. */
    readsAreStale({ company: accountId, why: STALE.actedInTheWallet, signedIn: true });
  }
}
/* The standings in which the service has already been handed every later step of the account, so none is owed again. */
const LATER_STEPS_HANDED: ReadonlySet<CompanyCreationState> = new Set<CompanyCreationState>([
  'finish-sent',
  'pay-key-owed',
  'finished'
]);

/** Hands each transaction of finishing a company to where the wallet says it goes; true once the service has taken it,
 * false for any step this page does not know, which stops the action there. */
export async function relayForTheCreation(
  accountId: string,
  transaction: string,
  at: { readonly what?: string; readonly also?: readonly string[] }
): Promise<boolean> {
  const handed = async (asked: Promise<unknown>): Promise<boolean> => {
    await asked;
    return true;
  };
  switch (at.what) {
    case 'creation':
    case 'creation-again': {
      if (at.also === undefined) return false;
      /* Kept before it is handed on: a copy the service may have sent can land whatever its answer was. */
      CREATIONS_HANDED_ON.set(accountId, [...(CREATIONS_HANDED_ON.get(accountId) ?? []), transaction, ...at.also]);
      /* The service records the account against the company it was told was founded; tell it first if it was not. */
      const saved = theCreation(accountId);
      if (saved !== undefined) await sendTheCompany(saved);
      /* Where it goes is what the service holds, not what the wallet did: a replaceable deploy is replaced by the one
       * carried again; anything else goes to the creation, which records a first deploy or sends the recorded one again. */
      const held = await companyCreationStanding(accountId);
      const replaces = held.state !== 'not-created' && held.replaceable === true;
      return handed(creationOnPage.handedOn(accountId, { deploy: transaction, inserts: at.also }, replaces));
    }
    case 'creation-finish': {
      /* Handed again after a stop: already with the service, so nothing more is sent and the wallet carries on. */
      if (LATER_STEPS_HANDED.has((await companyCreationStanding(accountId)).state)) return true;
      return handed(creationOnPage.finished(accountId, { insert: transaction }));
    }
    case 'pay-key-seal':
      return handed(creationOnPage.payKey(accountId, { call: 'sealToSeat', tx: transaction }));
    default:
      return false;
  }
}

/** A state the service named, or `unknown` for anything this page does not know. */
const creationStateOf = (s: unknown): CompanyCreationState => COMPANY_CREATION_STATES.find((k) => k === s) ?? 'unknown';

/** **WHETHER A COMPANY IS FINISHED**, as the service reads its record and the chain. */
export async function companyCreationStanding(
  accountId: string
): Promise<{ account: AccountAddress | null; state: CompanyCreationState; replaceable?: boolean }> {
  let answer: unknown;
  try {
    answer = await creationOnPage.standing(accountId);
  } catch (e) {
    /* A company this browser keeps that the service never stored (the first press's send failed) is not created. */
    if (e instanceof NotOnTheService && theCreation(accountId) !== undefined)
      return { account: null, state: 'not-created' };
    throw e;
  }
  const fields = z.record(z.string(), z.unknown()).safeParse(answer);
  if (!fields.success) throw new Error("the service's answer on this company's creation is not one this page reads.");
  const state = creationStateOf(fields.data['state']);
  const replaceable = fields.data['replaceable'];
  const account = readAccountAddress(fields.data['account']);
  return typeof replaceable === 'boolean' ? { account, state, replaceable } : { account, state };
}
