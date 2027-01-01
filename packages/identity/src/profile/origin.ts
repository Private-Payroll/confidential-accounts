/** Who is asking, and which page may hold the wallet. An address is parsed by the browser's own `URL` and must be exactly its
 * canonical origin, so a path, a query, credentials or a spelling no browser would send needs no rule of its own. */

/** The hosts a browser treats as secure without TLS. Matched whole: `localhost.evil.com` belongs to whoever registers it. */
const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]']);

/** Long enough for any real origin, short enough that nothing pathological is kept. */
const MAX_ORIGIN = 255;

/** A setting of this build, from the bundle's `import.meta.env` or, on a server, from `process.env`. */
export const buildSetting = (name: string): unknown => {
  const env = (import.meta as { env?: Record<string, unknown> }).env;
  /* `in`, never a truthiness test: a test's stub writes `process.env` alone, and an empty first source would hide it. */
  if (env && name in env) return env[name];
  const proc = (
    globalThis as {
      process?: { env?: Record<string, string | undefined> };
    }
  ).process;
  return proc?.env?.[name];
};

const developmentBuild = (name: string): boolean => buildSetting(name) === '1';

/** The setting a development script turns on, so that a loopback address may ask. A person never types it. */
export const LOCALHOST_FLAG = 'VITE_ALLOW_LOCALHOST_ORIGIN';

/** Whether this build was started by a development script. */
export const localhostOriginsAllowed = (): boolean => developmentBuild(LOCALHOST_FLAG);

/** What a host name or an address may be spelled with. The browser's parser lets a `*` through, which a header reads as every host. */
const HOST = /^(?:[a-z0-9.-]+|\[[0-9a-f:.]+\])$/u;

/** The origin as its own parser sees it, or null when the text is not exactly one origin and nothing else. */
function asOrigin(value: unknown): URL | null {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_ORIGIN) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  /* The whole exactness test: the browser's own spelling of scheme, host and port is all that arrived. */
  if (url.origin !== value || !HOST.test(url.hostname)) return null;
  /* Already failed by the line above; said so that no reader has to work it out. */
  if (url.username !== '' || url.password !== '') return null;
  return url;
}

/** A name beneath `localhost`, as `app.pp.localhost`: the way to run two surfaces under one shared name on one machine.
 * The name must end in the label, which no registered domain can. */
const isLocalhostName = (host: string): boolean => host.endsWith('.localhost') && host.length > '.localhost'.length;

const isLoopback = (url: URL): boolean =>
  url.protocol === 'http:' && (LOOPBACK_HOSTS.has(url.hostname) || isLocalhostName(url.hostname));

/** Whether this is a loopback origin, allowed in this build or not. */
export function isLoopbackOrigin(value: unknown): boolean {
  const url = asOrigin(value);
  return url !== null && isLoopback(url);
}

/** Whether the wallet talks to this origin: `https` always, and a loopback one in a development build alone. */
export function usableOrigin(value: unknown): value is string {
  const url = asOrigin(value);
  if (url === null) return false;
  if (url.protocol === 'https:') return true;
  return isLoopback(url) && localhostOriginsAllowed();
}

/** Why an origin is refused: this build allows no development address, or no secure origin was seen at all. */
export function whyNotUsable(value: unknown): string {
  if (isLoopbackOrigin(value) && !localhostOriginsAllowed()) {
    return (
      'this wallet only talks to a site over a secure connection. It can be built to ' +
      'allow a local development address as well, and this build was not.'
    );
  }
  return (
    'this wallet could not observe a secure origin for whoever is asking, so it cannot ' +
    'tell you who they are. Nothing has been shown to them.'
  );
}

/** Two hosts that share no name a passkey or a cookie could belong to: a fault of configuration, said as a surface starts. */
export class SiteRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SiteRefusal';
  }
}

const isIpLiteral = (host: string): boolean => host.startsWith('[') || /^[0-9.]+$/.test(host);

/**
 * The name two hosts share, which a passkey and a cookie are scoped to, worked out from the hosts so that neither can be set
 * to a name one of them is not under. It does not know the public suffix list: a browser refuses `co.uk` at the first passkey.
 *
 * @throws SiteRefusal when they share no name, only a top-level one, or one of them is an address.
 */
export function sharedSite(first: string, second: string): string {
  const a = first.toLowerCase();
  const b = second.toLowerCase();
  if (a.length === 0 || b.length === 0) {
    throw new SiteRefusal('a surface was configured with no host, so there is no site to share.');
  }
  if (a === b) return a;
  if (isIpLiteral(a) || isIpLiteral(b)) {
    throw new SiteRefusal(
      `${a} and ${b} are not two names under one site - an address is only ever its own - ` +
        'so a passkey or a sign-in made on one cannot be used on the other. Serve both surfaces ' +
        'under one name.'
    );
  }
  const x = a.split('.').reverse();
  const y = b.split('.').reverse();
  const common: string[] = [];
  for (let i = 0; i < Math.min(x.length, y.length) && x[i] === y[i]; i += 1) common.push(x[i]!);
  const site = common.reverse().join('.');
  if (common.length === 0) {
    throw new SiteRefusal(
      `${a} and ${b} share no name, so a passkey or a sign-in made on one cannot be used on the ` +
        'other. Serve both surfaces under one name.'
    );
  }
  if (common.length === 1 && site !== 'localhost') {
    throw new SiteRefusal(
      `${a} and ${b} share only "${site}", which no browser lets a passkey or a sign-in belong ` +
        'to. Serve both surfaces under one name you own.'
    );
  }
  return site;
}

/**
 * The one page allowed to put this wallet inside itself, from a build's configuration, or null for a wallet that stands alone.
 *
 * @throws SiteRefusal when it is not an origin the wallet would take an ask from.
 */
export function embedderFrom(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (!usableOrigin(value)) {
    throw new SiteRefusal(
      `the page this wallet was built to sit inside, ${String(value)}, is not an address it can ` +
        `trust: ${whyNotUsable(value)}`
    );
  }
  return value;
}

/** Whom a passkey is made for: the wallet's own host when it stands alone, otherwise the site it shares with its page, so that
 * one passkey works on both. */
export function relyingPartyIdFor(ownHost: string, embedder: string | null): string {
  if (embedder === null) return ownHost;
  return sharedSite(ownHost, new URL(embedder).hostname);
}

/** The pages that may frame a surface: one, several, or none. */
export type Embedders = string | readonly string[] | null;

/** Who may frame the wallet, as the browser enforces it. It works only as a response header, so whatever serves a build must
 * send it with every document. */
export function frameAncestorsFor(embedders: Embedders): string {
  const named = [embedders ?? []].flat();
  return `frame-ancestors ${named.length === 0 ? "'none'" : named.join(' ')}`;
}

/** The headers every document of a surface is served with. `X-Frame-Options` is for browsers without `frame-ancestors`, and
 * is left off beside an embedder, which it cannot name. */
export function framingHeadersFor(embedders: Embedders): Readonly<Record<string, string>> {
  /* Asks for a thread of the surface's own, so a busy wallet does not hold the page around it. A browser may decline. */
  const ownThread = { 'Origin-Agent-Cluster': '?1' };
  const policy = { 'Content-Security-Policy': frameAncestorsFor(embedders) };
  return embedders === null || embedders.length === 0
    ? { ...policy, 'X-Frame-Options': 'DENY', ...ownThread }
    : { ...policy, ...ownThread };
}
