/** What an action a page may ask for is made of: its fields, the calls it may have the page make, and what its end may tell. */

/** What one field of an action may be; `words` is the page's own text, shown as the page's and never read as fact. */
export type IntentFieldKind =
  | 'company'
  | 'account'
  | 'vault'
  | 'seat'
  | 'amount'
  | 'token'
  | 'record'
  | 'words'
  | 'join-code'
  | 'payment'
  | 'yes-or-no';

/**
 * A call to the service an action may ask the page to make for it, `:name` standing for one path segment.
 * None hands a transaction to the chain: the wallet sends its own. Every answer is checked before it is relied on.
 */
export interface CallRoute {
  readonly method: 'GET' | 'PUT' | 'POST';
  readonly path: string;
  /**
   * A POST that only reads: the service answers it and keeps nothing of it. Every other call that is not a GET writes,
   * and the wallet counts it as something that left it.
   */
  readonly reads?: true;
  /** The only query parameters a call to it may carry, each once with a plain value; none unless named. */
  readonly query?: readonly string[];
}

/**
 * What one part of an action's outcome may be: sixty-four hex characters (a vault's address, or a transaction the chain
 * names), a whole number, a short code, or the name of one of the company's records (a run or a proposal it raised).
 */
export type OutcomeKind = 'vault' | 'count' | 'code' | 'record';

/** The fields one action takes (each required unless `optional`), and the only calls the page may make for it. */
export interface IntentShape {
  readonly fields: Readonly<Record<string, IntentFieldKind>>;
  /** The fields an ask may leave out; every other field is required. */
  readonly optional?: readonly string[];
  /** The service calls the page makes for this action; any other is refused by both sides. */
  readonly calls?: readonly CallRoute[];
  /** What the action's end may tell the page besides its counts, all of it public: the only parts it may carry. */
  readonly outcome?: Readonly<Record<string, OutcomeKind>>;
}

const SEGMENT = /^[A-Za-z0-9._~-]{1,128}$/u;

/** Whether `shape` lists `route` itself: the same method and the same path, as written in its list. */
export const listsRoute = (shape: IntentShape, route: Pick<CallRoute, 'method' | 'path'>): boolean =>
  (shape.calls ?? []).some((c) => c.method === route.method && c.path === route.path);

/**
 * The route of `shape` a call matches, or null: same method, same path segment by segment, each `:name` one plain segment;
 * encoded, empty or dot segments, and a query the route does not name, match nothing.
 */
export function routeOf(shape: IntentShape, method: string, path: string): CallRoute | null {
  if (typeof path !== 'string' || path.length > 512 || !path.startsWith('/api/')) return null;
  const [bare, query, more] = path.split('?');
  if (more !== undefined) return null;
  const parts = bare!.split('/').slice(1);
  if (parts.some((p) => !SEGMENT.test(p) || p === '.' || p === '..')) return null;
  const asked = query === undefined ? [] : query.split('&').map((q) => q.split('='));
  if (asked.some((q) => q.length !== 2 || !/^[a-z]{1,16}$/u.test(q[0]!) || !SEGMENT.test(q[1]!))) return null;
  const names = asked.map((q) => q[0]!);
  if (new Set(names).size !== names.length) return null;
  for (const route of shape.calls ?? []) {
    if (route.method !== method) continue;
    const want = route.path.split('/').slice(1);
    if (want.length !== parts.length) continue;
    if (!names.every((n) => (route.query ?? []).includes(n))) continue;
    if (want.every((w, i) => (w.startsWith(':') ? true : w === parts[i]))) return route;
  }
  return null;
}

/** Whether a call to the route may change something at the service: every call but a GET and one marked `reads`. A run asks
 * the person its one question about what it read only before the first of these. */
export const writesIn = (route: CallRoute): boolean => route.method !== 'GET' && route.reads !== true;

/** Whether a call only enters in the company's records what its filer filed and signed before. It does nothing the person
 * is asked about, so an action may still ask its one question after it. */
export const entersOnly = (route: CallRoute): boolean => writesIn(route) && route.path.endsWith('/manifest/entries');
