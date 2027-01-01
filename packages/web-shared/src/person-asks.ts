/* What the person signed in asks of the service for themself; kept apart from `records-source.ts` so a page that only
 * signs a person in does not load the records' own code. */
import { accountPath } from 'vaults-core/midnight/account-paths.js';

/** The path that answers who is signed in now. */
export const WHO_IS_SIGNED_IN = '/api/me';

const SIGN_INS = '/api/me/sessions';

/** A request as a page's asks send it: a path, and how to ask it. */
export type PathAsk<R> = (
  path: string,
  init?: { readonly method?: 'GET' | 'PUT' | 'POST'; readonly body?: string; readonly signal?: AbortSignal }
) => Promise<R>;

/** What the person signed in asks of the service for themself: their sign-in, sessions, saved keys, companies, and one
 * company's name for their wallet to check. Each answers as `call` does. */
export interface PersonAsks<R> {
  challenge(): Promise<R>;
  signIn(answer: unknown): Promise<R>;
  me(signal?: AbortSignal): Promise<R>;
  signOut(): Promise<R>;
  savedKeys(): Promise<R>;
  keepSavedKeys(kept: unknown): Promise<R>;
  companies(): Promise<R>;
  companyNamed(company: string): Promise<R>;
  signIns(): Promise<R>;
  endSignIn(id: string, signal: AbortSignal): Promise<R>;
  endOtherSignIns(signal: AbortSignal): Promise<R>;
}

/** How an ask that posts is sent: as a POST, with `body` as its JSON when there is one. */
export const posted = (body?: unknown) => ({
  method: 'POST' as const,
  ...(body === undefined ? {} : { body: JSON.stringify(body) })
});

/** The person's own asks, through `call`. */
export const personAsks = <R>(call: PathAsk<R>): PersonAsks<R> =>
  Object.freeze<PersonAsks<R>>({
    challenge: () => call('/api/auth/wallet/challenge', posted()),
    signIn: (answer) => call('/api/auth/wallet', posted(answer)),
    me: (signal) => call(WHO_IS_SIGNED_IN, signal === undefined ? undefined : { method: 'GET', signal }),
    signOut: () => call('/api/auth/logout', posted()),
    savedKeys: () => call('/api/me/keys'),
    keepSavedKeys: (kept) => call('/api/me/keys', { method: 'PUT', body: JSON.stringify(kept) }),
    companies: () => call('/api/accounts'),
    companyNamed: (company) => call(accountPath(company, '/unlock'), posted()),
    signIns: () => call(SIGN_INS),
    endSignIn: (id, signal) => call(`${SIGN_INS}/${encodeURIComponent(id)}/revoke`, { ...posted(), signal }),
    endOtherSignIns: (signal) => call(`${SIGN_INS}/others/revoke`, { ...posted(), signal })
  });
