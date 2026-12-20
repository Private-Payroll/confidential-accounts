import type { AccountAddress, CompanyLabel } from 'midnight-identity/profile/company-label';
import { readAccountAddress, readCompanyLabel } from 'midnight-identity/profile/company-label';
import { MOST_SERVED, type ServedHandedIn } from 'midnight-identity/profile/request';
import { z } from 'zod';

import type { Sealed } from '../../../src/core/crypto.js';
import { kindOf } from './keyring-open-steps.js';
import { personOnPage } from './person-on-page.js';
import { notePreparing } from './read-bound.js';
import { ServiceAnswerUnread } from './service-answer-unread.js';

/** A row of the person's companies, with the parts the wallet is handed; a row without them is not handed on. */
const ROW = z.object({ id: z.string(), inboxPublicKey: z.string(), wrappedKeys: z.array(z.unknown()) });

/** A wrap that names its seat; one that names none is for no seat here and is not handed on. */
const SEATED = z.object({ signerId: z.string() });

/** One company's viewing key wrapped to a seat; a wrap for a seat not of this shape refuses the whole ask, so a
 * service never thins the list unseen. */
const WRAP = z.object({
  signerId: z.string(),
  iv: z.string(),
  tag: z.string(),
  body: z.string(),
  ephemeral: z.string()
});

/** Saved keys as the service holds them; the wallet reads them strictly, so nothing about them is changed here. */
const SAVED = z.object({ keyBundle: z.unknown(), version: z.unknown() }).partial();
const BUNDLE = z.looseObject({ iv: z.string(), tag: z.string(), body: z.string() });

const NOT_READ_KEYS =
  "the service named a company's keys in a form your wallet does not read, so your wallet was not asked and nothing was given.";
const NOT_SAVED_KEYS =
  'what the service holds for you here is not sealed saved keys, so nothing was handed to your wallet and nothing was written.';

/** The company as the service names it, by its label and the account that carries it when it has one. */
const NAMED = z.object({ company: z.unknown(), account: z.unknown() }).partial();

/** The action's own company's served keys, for its end answer to give that company's viewing key; none when not served. */
export async function servedForTheAction(accountId: string): Promise<ServedHandedIn[]> {
  return (await servedForTheWallet()).filter((s) => s.accountId === accountId).slice(0, 1);
}

/** Each listed company's viewing key wrapped to its seats, with its inbox public key, for the wallet to open the one
 * wrapped to this person's seat. A list the service will not give is an empty one, and those companies stay locked. */
export async function servedForTheWallet(): Promise<ServedHandedIn[]> {
  let listed: unknown;
  try {
    listed = await personOnPage.companies();
  } catch (e) {
    notePreparing(`reading the companies you belong to failed (${kindOf(e)}), so none is handed to the wallet`);
    return [];
  }
  if (!Array.isArray(listed)) return [];
  const rows: readonly unknown[] = listed.slice(0, MOST_SERVED);
  const out: ServedHandedIn[] = [];
  for (const item of rows) {
    const row = ROW.safeParse(item);
    if (!row.success) continue;
    out.push({
      accountId: row.data.id,
      inboxPublicKey: row.data.inboxPublicKey.toLowerCase(),
      wrappedKeys: row.data.wrappedKeys
        .slice(0, MOST_SERVED)
        .filter((w) => SEATED.safeParse(w).success)
        .map((w) => {
          const wrap = WRAP.safeParse(w);
          if (!wrap.success) throw new ServiceAnswerUnread(NOT_READ_KEYS, { cause: wrap.error });
          return wrap.data;
        })
    });
  }
  return out;
}

/**
 * The company as the service's record names it, for the wallet: its label, and the account that carries it when it
 * has one. The ask sends no body, since nothing this page could say about which company it is should be believed.
 * @throws {ServiceAnswerUnread} when the answer is not a label and, if any, an address.
 */
export async function companyNamedFor(
  accountId: string
): Promise<{ accountId: string; label: CompanyLabel; account: AccountAddress | null }> {
  const read = NAMED.safeParse(await personOnPage.companyNamed(accountId));
  const answer = read.success ? read.data : null;
  const label = readCompanyLabel(answer?.company);
  const account = answer?.account === null || answer?.account === undefined ? null : readAccountAddress(answer.account);
  if (label === null || (answer?.account !== null && answer?.account !== undefined && account === null)) {
    throw new ServiceAnswerUnread(
      'the service did not name this company in a way your wallet can check - its label, and the ' +
        'account that carries it - so your wallet was not asked.',
      read.success ? undefined : { cause: read.error }
    );
  }
  return { accountId, label, account };
}

/**
 * The saved keys as the service holds them now, sealed, with its version, for an action the wallet runs. Read each
 * time rather than from this tab, so the wallet is handed the newest copy and refuses one older than it has opened.
 * @throws {ServiceAnswerUnread} when the service holds something that is not sealed saved keys: nothing is handed to the wallet.
 */
export async function savedKeysForTheWallet(): Promise<{ readonly sealed: Sealed | null; readonly version: number }> {
  const read = SAVED.safeParse(await personOnPage.savedKeys());
  const r = read.success ? read.data : null;
  const version = typeof r?.version === 'number' ? r.version : 0;
  if (!r?.keyBundle) return { sealed: null, version };
  const bundle = BUNDLE.safeParse(r.keyBundle);
  if (!bundle.success) throw new ServiceAnswerUnread(NOT_SAVED_KEYS, { cause: bundle.error });
  return { sealed: bundle.data, version };
}
