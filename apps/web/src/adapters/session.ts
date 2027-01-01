/** The page's sign-in and the companies it has read. */
import type { ChangeCost, changeHoldersOf } from 'vaults-core/core/change-costs.js';
import { US_TO_A_WALLET } from 'vaults-core/core/wallet-sign-in-ask.js';
import { WHO_IS_SIGNED_IN } from 'vaults-web-shared/person-asks.js';
import { personAnsweredOnPage } from 'vaults-web-shared/person-on-page.js';
import { readsAnswered, serviceRead, SIGN_OUT_WAITS_MS } from 'vaults-web-shared/read-bound.js';
import {
  closeWalletFrame,
  framesIn,
  keepAWalletWaiting,
  keepNoWalletWaiting,
  mountWalletFrame,
  onWalletFrame,
  walletFrameState,
  walletInThisPage
} from 'vaults-web-shared/wallet-frame.js';
import {
  askWalletToSignIn,
  openWalletDialog,
  WalletClosed,
  type WalletDialog
} from 'vaults-web-shared/wallet-sign-in.js';

import { CHANGE_ASKED, SEAT_CHANGE } from './change-asked.js';
import { keepSignIn } from './kept-sign-in.js';
import { tabStorage } from './kept-skips.js';
import type { ActRefusal } from './refusals.js';

/* The shared keyring and creations, loaded after the service's first answer so the first download carries no code
 * that opens a company. */
const keyring = () => import('vaults-web-shared/keyring.js');
const creation = () => import('vaults-web-shared/company-creation.js');

/**
 * The companies this visit opened as a reader, by id. Loaded with the keyring, after the service's first answer, so the
 * first download does not carry the code that releases a reader's keys.
 */
export const companiesReadThisVisit = async (): Promise<readonly string[]> =>
  (await import('vaults-web-shared/reader-keys-released.js')).companiesReadThisVisit();

/* Who is signed in, signing in with the person's account and signing out: this file talks to the service, holds no
 * key and opens no company, and hands the keyring each sign-in and each forgetting. */

/** The service's addresses and the words of its protocol, never shown. */
const SERVICE = {
  anotherPerson: 'another-person',
  mixedRecords: 'records-from-more-than-one-ledger',
  staleChallenge: 'stale-challenge',
  expiredClaim: 'expired-claim'
} as const;

/** Where the person's account is served, set when the page is built. Empty when it is not set. */
export const ACCOUNT_ORIGIN = (import.meta.env.VITE_WALLET_ORIGIN ?? '').replace(/\/+$/, '');

/** An act's options for the wallet: each step it tells is passed on as the two numbers a screen counts by. */
export const stepsTo = (onStep: ((step: number, steps: number) => void) | undefined) =>
  onStep === undefined ? {} : { onStep: (at: { step: number; steps: number }) => onStep(at.step, at.steps) };

/** A person signed in. */
export interface Person {
  id: string;
  /** Their name, as their account gave it. */
  name: string;
}

/** A company the person signs for, as the service lists it: its name is sealed, and opens only with the person's account. */
export interface Company {
  id: string;
  /** When it was made, as the service wrote it. */
  createdAt: string;
  /** How many sign for it. Public, as the chain publishes it. */
  signers: number;
}

/** Why signing in did not happen, one of a fixed set a screen says in its own words. */
export const REFUSAL = {
  notSetUp: 'not-set-up',
  noWindow: 'no-window',
  windowGone: 'window-gone',
  declined: 'declined',
  expired: 'expired',
  ranOut: 'ran-out',
  answeredTooLate: 'answered-too-late',
  unreadable: 'unreadable',
  silent: 'silent',
  gaveUp: 'gave-up',
  didNotFinish: 'did-not-finish',
  refused: 'refused',
  tooMany: 'too-many',
  unavailable: 'unavailable',
  unreachable: 'unreachable'
} as const;

export type SignInRefusal = (typeof REFUSAL)[keyof typeof REFUSAL];

/** What an answer from this file is. */
export const OF = {
  signedIn: 'signed-in',
  refused: 'refused',
  recordsApart: 'records-apart',
  nobody: 'nobody',
  unreachable: 'unreachable',
  signedOut: 'signed-out',
  notConfirmed: 'not-confirmed'
} as const;

export type SignedIn =
  | { of: typeof OF.signedIn; person: Person; firstTime: boolean }
  | { of: typeof OF.refused; why: SignInRefusal; retryAfterSeconds: number | null };

/** Who is signed in, found when the page loads. */
export type WhoIsSignedIn =
  | { of: typeof OF.signedIn; person: Person; companies: readonly Company[] }
  /** Signed in, but the service will not list their companies together: some were written on a chain and some were not. */
  | { of: typeof OF.recordsApart }
  | { of: typeof OF.nobody }
  | { of: typeof OF.unreachable };

/** The one person this tab was prepared for, sent with every request. */
let prepared: string | null = null;

/** How long to wait before each new ask when the service could not check the sign-in (or could not be reached), then give up. */
const CHECK_AGAIN_AFTER_MS: readonly number[] = [600, 1500, 4000];

const notChecked = (r: { status: number; body: Record<string, unknown> } | null): boolean =>
  r === null || (r.status === 503 && r.body.code === 'could-not-check');

/** The person's own asks, each saying the person this tab was prepared for. */
const asks = personAnsweredOnPage(() => prepared);

/** Ask the service; a failure to reach it is `null`. A read (`reads`) is bounded as every read of the service is. */
const isFields = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object';

/** The id a listed row carries, or null. */
const idOf = (row: unknown): string | null => (isFields(row) && typeof row.id === 'string' ? row.id : null);

async function ask(
  asked: (signal?: AbortSignal) => Promise<{ readonly status: number; readonly body: unknown }>,
  reads = false
): Promise<{ status: number; body: Record<string, unknown> } | null> {
  const once = async (signal?: AbortSignal): Promise<{ status: number; body: Record<string, unknown> }> => {
    const r = await asked(signal);
    const answer = r.body;
    return {
      status: r.status,
      body: isFields(answer) ? answer : {}
    };
  };
  try {
    return await (reads ? serviceRead(WHO_IS_SIGNED_IN, once) : once());
  } catch {
    return null;
  }
}

const whoIsSignedInNow = () => ask((signal) => asks.me(signal), true);

const personFrom = (user: unknown): Person | null => {
  const u = (user ?? {}) as { id?: unknown; name?: unknown };
  return typeof u.id === 'string' && typeof u.name === 'string' ? { id: u.id, name: u.name } : null;
};

/** The service's rows, each read for what may be shown without opening it; a row that is not one is left out. */
export function companiesFrom(rows: unknown): Company[] {
  if (!Array.isArray(rows)) return [];
  const out: Company[] = [];
  for (const row of rows as unknown[]) {
    const r = (row ?? {}) as { id?: unknown; createdAt?: unknown; signerCount?: unknown };
    const signers = r.signerCount;
    if (typeof r.id !== 'string' || typeof r.createdAt !== 'string' || typeof signers !== 'number') continue;
    if (Number.isSafeInteger(signers)) out.push({ id: r.id, createdAt: r.createdAt, signers });
  }
  return out;
}

/** The service's rows of the one list of companies, as last asked for, and whom they were listed for. Each row's name is sealed. */
let listed: { person: string; rows: readonly unknown[] } = { person: '', rows: [] };
/* Each listed company's read for the list as last asked for, by id, and whether it is done; dropped when the list is asked for again. */
const listedReads = new Map<string, { done: boolean; read: Promise<ListedRead> }>();
/* The seat bars read for the list as last asked for, and whom for; dropped when the list is asked for again. */
let approvalsRead: { person: string; map: Promise<ReadonlyMap<string, SeatBarRead>> } | null = null;

/** Who is signed in, asked of the service; when another tab has since signed somebody else in, asked again for them. */
export async function whoIsSignedIn(
  wait: (ms: number) => Promise<void> = (ms) =>
    new Promise((done) => {
      setTimeout(done, ms);
    })
): Promise<WhoIsSignedIn> {
  let r = await whoIsSignedInNow();
  for (const ms of CHECK_AGAIN_AFTER_MS) {
    if (!notChecked(r)) break;
    await wait(ms);
    r = await whoIsSignedInNow();
  }
  if (r !== null && r.status === 409 && r.body.code === SERVICE.anotherPerson) {
    prepared = null;
    r = await whoIsSignedInNow();
  }
  if (r === null) return { of: OF.unreachable };
  if (r.status === 401) {
    prepared = null;
    keepNoWalletWaiting();
    keepSignIn(tabStorage(), null);
    (await keyring()).forgetLocally();
    return { of: OF.nobody };
  }
  if (r.status === 409 && r.body.code === SERVICE.mixedRecords) return { of: OF.recordsApart };
  const person = r.status === 200 ? personFrom(r.body.user) : null;
  if (person === null) return { of: OF.unreachable };
  prepared = person.id;
  if (ACCOUNT_ORIGIN !== '') keepAWalletWaiting(ACCOUNT_ORIGIN, window);
  /* The keyring holds keys for one person; a tab now signed in as somebody else drops them. One just loaded holds nobody's. */
  const { currentUser, forgetLocally } = await keyring();
  const held = currentUser();
  if (held !== null && held.id !== person.id) forgetLocally();
  listed = { person: person.id, rows: Array.isArray(r.body.accounts) ? (r.body.accounts as unknown[]) : [] };
  approvalsRead = null;
  listedReads.clear();
  return { of: OF.signedIn, person, companies: await withCreationsKeptHere(person.id, companiesFrom(r.body.accounts)) };
}

/**
 * Every creation this device keeps and the service does not list (one whose first post never arrived) joins the list by
 * its id, once: the service's own row wins. Only creations of the person signed in, and only while their saved keys are open.
 */
async function withCreationsKeptHere(personId: string, rows: Company[]): Promise<Company[]> {
  try {
    const { currentUser } = await keyring();
    const { companiesBeingCreated } = await creation();
    if (currentUser()?.id !== personId) return rows;
    const have = new Set(rows.map((c) => c.id));
    const unlisted = companiesBeingCreated()
      .filter((id) => !have.has(id))
      .map((id): Company => ({ id, createdAt: '', signers: 1 }));
    return unlisted.length === 0 ? rows : [...rows, ...unlisted];
  } catch {
    return rows;
  }
}

/** What of the saved keys the wallet could not read, beyond a listed company's own seat, and whether it read them only. */
export interface SavedKeysKept {
  /** Each part by the wallet's name for it, `seat` when it is a seat on a company. */
  readonly unread: readonly { readonly part: string; readonly name: string | null; readonly seat: boolean }[];
  readonly readOnly: boolean;
}

/**
 * Each company's name by id, and, for each company in the list whose name did not open here, why; `kept` once the wallet
 * has read saved keys with a part it could not read, or that it reads only.
 */
export type CompanyNames = ReadonlyMap<string, string> & {
  readonly whyNot: ReadonlyMap<string, ActRefusal>;
  readonly kept?: SavedKeysKept;
};

/** No names, and no reasons: what a list shows before its names are read. */
export const NO_NAMES: CompanyNames = Object.assign(new Map<string, string>(), {
  whyNot: new Map<string, ActRefusal>()
});

/** One listed company as one read of it found it: how its roster opened here (or why it did not), and who holds it (null when the wallet could not say). */
interface ListedRead {
  readonly opened: { readonly id: string; readonly name?: unknown } | null;
  readonly whyNot: unknown;
  readonly holders: ({ readonly approvals: number } & Parameters<typeof changeHoldersOf>[0]) | null;
}

/** A listed company read through one view of its own, at the place on the chain its row names, without asking the
 * wallet for a key; `afresh` reads again over a read that is done. */
async function listedRead(row: unknown, id: string, afresh: boolean): Promise<ListedRead> {
  const kept = listedReads.get(id);
  if (kept !== undefined && !(afresh && kept.done)) return kept.read;
  const { openedFromRow, readThroughAViewOf } = await import('./filing-judge.js');
  /* The row already names where the company is on the chain, so its view reads no account to find it. */
  const mine = {
    done: false,
    read: readThroughAViewOf(
      id,
      async (view): Promise<ListedRead> => {
        let opened: ListedRead['opened'] = null;
        let whyNot: unknown = null;
        try {
          opened = await openedFromRow(view, row);
        } catch (e) {
          whyNot = e;
        }
        let holders: ListedRead['holders'] = null;
        try {
          holders = await view.holders();
        } catch {
          /* a company the wallet cannot read, or with no account on the chain yet, has no holders read */
        }
        return { opened, whyNot, holders };
      },
      row
    )
  };
  listedReads.set(id, mine);
  const over = (): void => {
    mine.done = true;
  };
  void mine.read.then(over, over);
  return mine.read;
}

/** The name of each company in the one list, opened with the saved keys or kept with its creation, never the service's
 * own field; with why each other did not open, and what of the saved keys the wallet could not read. */
export async function companyNamesFor(personId: string): Promise<CompanyNames> {
  const out = new Map<string, string>();
  const whyNot = new Map<string, ActRefusal>();
  let notAllRead: SavedKeysKept | undefined;
  const names = (): CompanyNames =>
    Object.assign(out, { whyNot }, notAllRead === undefined ? {} : { kept: notAllRead });
  if (listed.person !== personId) return names();
  const ids = listed.rows.map(idOf).filter((id): id is string => id !== null);
  const modules = await Promise.all([import('./keyring-person.js'), import('./filing-judge.js')]).catch(() => null);
  if (modules === null) return names();
  const [{ keyringFor }, { ACT_REFUSAL, refusalOf }] = modules;
  try {
    if (!(await keyringFor(personId))) {
      for (const id of ids) whyNot.set(id, ACT_REFUSAL.notSignedIn);
      return names();
    }
    const notRead = (await keyring()).savedKeysNotAllRead();
    const seatUnread = new Set(notRead?.unread.filter((n) => n.part === 'accounts').map((n) => n.name));
    const { companyNameKeptHere, companiesBeingCreated } = await creation();
    for (const kept of companiesBeingCreated()) {
      const name = companyNameKeptHere(kept);
      if (name !== null) out.set(kept, name);
    }
    for (const row of listed.rows) {
      const id = idOf(row);
      if (id === null) continue;
      /* A company whose roster this device does not believe has no name shown, with why, and the others are still read. */
      const { opened, whyNot: why } = await listedRead(row, id, true);
      if (why !== null) whyNot.set(id, refusalOf(why));
      else if (opened === null)
        whyNot.set(id, seatUnread.has(id) ? ACT_REFUSAL.seatKeptUnread : ACT_REFUSAL.noKeysHere);
      if (opened !== null && typeof opened.name === 'string' && opened.name.trim() !== '') {
        out.set(opened.id, opened.name);
        continue;
      }
      /* A company not finished has no sealed record to open yet: it is named by the creation this device kept, never by the service's own field. */
      const kept = companyNameKeptHere(id);
      if (kept !== null) out.set(id, kept);
    }
    const elsewhere = notRead?.unread.filter((n) => whyNot.get(n.name ?? '') !== ACT_REFUSAL.seatKeptUnread) ?? [];
    if (notRead !== null && (elsewhere.length > 0 || notRead.readOnly))
      notAllRead = {
        unread: elsewhere.map((n) => ({ ...n, seat: n.part === 'accounts' })),
        readOnly: notRead.readOnly
      };
  } catch (e) {
    for (const id of ids) if (!whyNot.has(id)) whyNot.set(id, refusalOf(e));
  }
  for (const id of out.keys()) whyNot.delete(id);
  return names();
}

/** The one read of the approvals each company needs, for the list as last asked for; dropped when the list is asked for again. */
export interface SeatBarRead {
  readonly needed: number;
  readonly because: ChangeCost['because'];
}

/** The seat bar of each listed company, by id, worked out by `whatAChangeCosts` from what the person's own wallet reads
 * off the chain; none for a company it cannot read, and the wallet asked once per company. */
export function approvalsNeededFor(personId: string): Promise<ReadonlyMap<string, SeatBarRead>> {
  if (listed.person !== personId) return Promise.resolve(new Map());
  if (approvalsRead !== null && approvalsRead.person === personId) return approvalsRead.map;
  const rows = listed.rows;
  const map = (async (): Promise<ReadonlyMap<string, SeatBarRead>> => {
    const out = new Map<string, SeatBarRead>();
    try {
      const [{ keyringFor }, { changeHoldersOf, whatAChangeCosts }] = await Promise.all([
        import('./keyring-person.js'),
        import('vaults-core/core/change-costs.js')
      ]);
      if (!(await keyringFor(personId))) return out;
      /* One company at a time: each read opens a wallet frame of its own, so a long list never has more than one open. */
      for (const row of rows) {
        const r = (row ?? {}) as { id?: unknown; companyLabel?: unknown; contractAddress?: unknown };
        if (typeof r.id !== 'string' || typeof r.companyLabel !== 'string' || typeof r.contractAddress !== 'string')
          continue;
        try {
          const { holders } = await listedRead(row, r.id, false);
          if (holders === null || !Number.isSafeInteger(holders.approvals) || holders.approvals < 1) continue;
          const { needed, because } = whatAChangeCosts(changeHoldersOf(holders), {
            kind: CHANGE_ASKED.seating,
            seat: SEAT_CHANGE.remove
          });
          if (Number.isSafeInteger(needed) && needed >= 1) out.set(r.id, { needed, because });
        } catch {
          /* a company the wallet cannot read has no figure shown */
        }
      }
    } catch {
      /* no figure is shown */
    }
    return out;
  })();
  approvalsRead = { person: personId, map };
  /* Nothing read is not kept, so a list read while the keys were still locked is read again. */
  void map.then((m) => {
    if (m.size === 0 && approvalsRead?.map === map) approvalsRead = null;
  });
  return map;
}

/** What the account is told about who is asking. The account shows these as the asker's own words, beside the address it saw. */
export interface Asking {
  name: string;
  purpose: string;
}

/** The dialog open for a sign-in in flight, so the person can stop waiting for it. */
let inFlight: WalletDialog | null = null;
const waiting = new Set<(waitingNow: boolean) => void>();
const nowWaiting = (dialog: WalletDialog | null): void => {
  inFlight = dialog;
  for (const w of waiting) w(dialog !== null);
};

/** Follow whether a sign-in is waiting on the person's account; returns the way to stop. */
export function onWaiting(watch: (waitingNow: boolean) => void): () => void {
  waiting.add(watch);
  return () => {
    waiting.delete(watch);
  };
}

/** Stop waiting: the account is put away and the sign-in in flight refuses. With nothing in flight, the account is put away. */
export function stopWaiting(): void {
  if (inFlight !== null) inFlight.giveUp();
  else closeWalletFrame();
}

const refusalOf = (e: unknown): SignInRefusal => {
  if (!(e instanceof WalletClosed)) return REFUSAL.didNotFinish;
  switch (e.refusal.of) {
    case 'declined':
      return REFUSAL.declined;
    case 'expired':
      return e.refusal.while === 'open' ? REFUSAL.ranOut : REFUSAL.expired;
    case 'unreadable':
    case 'not-allowed':
      return REFUSAL.unreadable;
    case 'no-wallet-tab':
      return REFUSAL.noWindow;
    case 'window-gone':
      return REFUSAL.windowGone;
    case 'gave-up':
      return REFUSAL.gaveUp;
    case 'silent':
      return REFUSAL.silent;
    default:
      return REFUSAL.didNotFinish;
  }
};

const retryAfter = (body: Record<string, unknown>): number | null => {
  const seconds = body.retryAfterSeconds;
  return typeof seconds === 'number' && Number.isSafeInteger(seconds) ? seconds : null;
};

/** Signs in with the person's account. The challenge is asked for before the account is shown, so the account's one
 * "listening" note always finds the shared code listening. */
export async function signIn(asking: Asking): Promise<SignedIn> {
  if (ACCOUNT_ORIGIN === '') return { of: OF.refused, why: REFUSAL.notSetUp, retryAfterSeconds: null };
  const refused = (why: SignInRefusal, retryAfterSeconds: number | null = null): SignedIn => ({
    of: OF.refused,
    why,
    retryAfterSeconds
  });
  prepared = null;
  const challenge = await ask(() => asks.challenge());
  if (challenge === null) return refused(REFUSAL.unreachable);
  if (challenge.status === 429) return refused(REFUSAL.tooMany, retryAfter(challenge.body));
  if (challenge.status !== 200) return refused(REFUSAL.unavailable);
  const { handle, nonce, expiresAt } = challenge.body as { handle?: unknown; nonce?: unknown; expiresAt?: unknown };
  if (typeof handle !== 'string' || typeof nonce !== 'string' || typeof expiresAt !== 'string')
    return refused(REFUSAL.unavailable);

  const view = walletInThisPage(window);
  const dialog = openWalletDialog(view, ACCOUNT_ORIGIN);
  nowWaiting(dialog);
  try {
    let response: unknown;
    try {
      response = await askWalletToSignIn(
        view,
        ACCOUNT_ORIGIN,
        {
          nonce,
          expiresAt: Date.parse(expiresAt),
          name: asking.name,
          rdns: US_TO_A_WALLET.rdns,
          purpose: asking.purpose
        },
        dialog
      );
    } catch (e) {
      return refused(refusalOf(e));
    }
    const answer = await ask(() => asks.signIn({ handle, nonce, response }));
    if (answer === null) return refused(REFUSAL.unreachable);
    if (answer.status === 429) return refused(REFUSAL.tooMany, retryAfter(answer.body));
    if (answer.status === 401)
      return refused(
        answer.body.code === SERVICE.staleChallenge || answer.body.code === SERVICE.expiredClaim
          ? REFUSAL.answeredTooLate
          : REFUSAL.refused
      );
    const person = answer.status === 200 ? personFrom(answer.body.user) : null;
    if (person === null) return refused(REFUSAL.unavailable);
    prepared = person.id;
    /* An answer the keyring will not take leaves it knowing nobody: the tab stays signed in, and a company opens once the
     * keyring picks the sign-in up from the service. */
    /* Whatever the keyring held for somebody else is dropped first, a company they left unfinished included. */
    const { currentUser, forgetLocally, signedInByAnotherScreen } = await keyring();
    if (currentUser()?.id !== person.id) forgetLocally();
    keepSignIn(tabStorage(), null);
    try {
      signedInByAnotherScreen(answer.body);
      /* Kept only once the keyring has taken it, so what is kept is what the keyring holds. */
      const address = answer.body.address;
      if (typeof address === 'string') keepSignIn(tabStorage(), { personId: person.id, address });
    } catch {
      forgetLocally();
    }
    return { of: OF.signedIn, person, firstTime: answer.body.created === true };
  } finally {
    /* However it ended, the account is put away: an ask that finished has closed it already, and a second close is not a second event. */
    dialog.giveUp();
    nowWaiting(null);
  }
}

/** Whether signing out worked: the service ended the sign-in, or could not be reached and the sign-in may still be live. */
export type SignedOut = { of: typeof OF.signedOut } | { of: typeof OF.notConfirmed };

/** Signs out once the service reads in flight have answered; this tab and the keyring forget the person however the
 * service answers. */
export async function signOut(): Promise<SignedOut> {
  await readsAnswered(SIGN_OUT_WAITS_MS);
  const r = await ask(() => asks.signOut());
  prepared = null;
  keepNoWalletWaiting();
  keepSignIn(tabStorage(), null);
  (await keyring()).forgetLocally();
  return r !== null && (r.status === 200 || r.status === 401) ? { of: OF.signedOut } : { of: OF.notConfirmed };
}

/** Where the person's account is shown: the place for its frames, handed to the shared code once, when it is on the page. */
export const accountFrame = {
  mount: (place: HTMLElement | null): void => mountWalletFrame(place && framesIn(place)),
  close: closeWalletFrame,
  onState: onWalletFrame,
  state: walletFrameState
} as const;
