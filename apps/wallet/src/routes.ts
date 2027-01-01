/** The table of routes. They are in the hash, since no server stands behind the wallet to answer for another address. */

/** Every page that has an address; `kit` is linked from nowhere, for whoever works on the components. */
export const KNOWN = [
  'home',
  'activity',
  'explore',
  'settings',
  'send',
  'secure',
  'words',
  'recover',
  /* On the device that wants a wallet, and on the one that has it. */
  'add-device',
  'offer-device',
  'address-book',
  'saved-records',
  'kit',
  'profile',
  'approve'
] as const;
export type RouteName = (typeof KNOWN)[number];

export interface Route {
  readonly name: RouteName | 'not-found';
  /** The path as typed, for the screen that says it leads nowhere. */
  readonly path: string;
  /** The wallet that the page of the words is for; null for the one the tab looks at. */
  readonly walletId: string | null;
  /** Whether a company waits in another tab for whoever came to that page. */
  readonly waiting: boolean;
}

/** `#/secure` is `secure`. Empty, `#` and `#/` are home. */
export function parseRoute(hash: string): Route {
  const path = hash.replace(/^#\/?/, '').replace(/\/+$/, '');
  const of = (name: Route['name'], walletId: string | null = null, waiting = false): Route => ({
    name,
    path: `/${path}`,
    walletId,
    waiting
  });
  if (path === '') return of('home');
  const words = /^words\/([\w-]+?)(\/waiting)?$/u.exec(path);
  if (words !== null) return of('words', words[1] ?? null, words[2] !== undefined);
  return of(KNOWN.find((known) => known === path) ?? 'not-found');
}

export const hrefOf = (name: RouteName): string => (name === 'home' ? '#/' : `#/${name}`);
/** The page of one wallet's words. @param waiting a company waits in the tab this is opened from. */
export const wordsHref = (walletId: string, { waiting = false } = {}): string =>
  `${hrefOf('words')}/${walletId}${waiting ? '/waiting' : ''}`;
