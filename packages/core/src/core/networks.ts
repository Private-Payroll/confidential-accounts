/** Every network this application runs on, one checked record each from `networks.json`, and how each is reached. */
import { NETWORKS } from 'midnight-identity/network';

import document from './networks.json' with { type: 'json' };

/** Whether a network settles real money. A test asset may only exist where this is `test`. */
export type NetworkKind = 'test' | 'real';

/** Where to reach a network. */
export interface ReachableEndpoints {
  readonly node: string;
  /** A separate websocket node endpoint; `null` where there is none and `websocketNodeOf` makes it from the node's url. */
  readonly nodeWs: string | null;
  readonly indexer: string;
  readonly indexerWs: string;
  /** Where to ask for test money. `null` on a network that gives none away. */
  readonly faucet: string | null;
}

/** The setting that holds a network's project token and the query parameter that carries it; never the token itself. A
 * query parameter, because a browser cannot set a header on a websocket. */
export interface ProjectTokenRecord {
  readonly setting: string;
  readonly parameter: string;
}

/** Where to reach a network as recorded: its endpoints and, where it asks for one, how its project token is carried. */
export interface NetworkEndpointRecord extends ReachableEndpoints {
  /** `null` on a network that answers without one. */
  readonly projectToken: ProjectTokenRecord | null;
}

export interface NetworkRecord {
  /** The network id the platform's providers and wallets are handed, and the key every per-network file uses. */
  readonly id: string;
  readonly kind: NetworkKind;
  /** What to call the network on a screen. Never parsed, never compared. */
  readonly label: string;
  /** The colour of the test token minted on this network; `null` where there is none, and never set where money is real. */
  readonly testToken: string | null;
  readonly endpoints: NetworkEndpointRecord | null;
  /** The private registries on this network, each 64 lower-case hex characters, none twice; empty where none is deployed. */
  readonly registries: readonly string[];
}

/* Every field must be present, null included, so no reader fills in a missing one; checked as the module loads. */
const isKind = (v: unknown): v is NetworkKind => v === 'test' || v === 'real';
const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object';
const isText = (v: unknown): v is string => typeof v === 'string' && v.length > 0;

function refuse(what: string): never {
  throw new Error(
    `networks.json is not usable: ${what}. A network is one record in one file and every field of ` +
      'a record is required to be present - an endpoint that does not exist is written as null, ' +
      'which is an answer, and a key that is absent is an error. Nothing defaults.'
  );
}

const A_COLOUR = /^[0-9a-f]{64}$/;
const AN_ADDRESS = /^[0-9a-f]{64}$/;

function checkedRegistries(key: string, raw: unknown): readonly string[] {
  if (!Array.isArray(raw)) return refuse(`"${key}" has a registries value that is not a list`);
  const addresses = raw.map((address: unknown) =>
    typeof address === 'string' && AN_ADDRESS.test(address)
      ? address
      : refuse(`"${key}" lists a registry ${JSON.stringify(address)} that is not 64 lower-case hex characters`)
  );
  if (new Set(addresses).size !== addresses.length) refuse(`"${key}" lists one registry twice`);
  return Object.freeze(addresses);
}

function checkedProjectToken(id: string, raw: unknown): ProjectTokenRecord | null {
  if (raw === null) return null;
  if (!isObject(raw)) return refuse(`"${id}" has a projectToken that is neither an object nor null`);
  const name = (key: keyof ProjectTokenRecord): string => {
    const value = raw[key];
    return isText(value) ? value : refuse(`"${id}" has a projectToken whose "${key}" is not a name`);
  };
  return Object.freeze({ setting: name('setting'), parameter: name('parameter') });
}

function checkedEndpoints(id: string, raw: unknown): NetworkEndpointRecord | null {
  if (raw === null) return null;
  if (!isObject(raw)) return refuse(`"${id}" has an endpoints value that is neither an object nor null`);
  for (const key of ['node', 'nodeWs', 'indexer', 'indexerWs', 'faucet', 'projectToken']) {
    if (!Object.hasOwn(raw, key)) refuse(`"${id}" has endpoints with no "${key}" key`);
  }
  const url = (key: 'node' | 'indexer' | 'indexerWs'): string => {
    const value = raw[key];
    return isText(value) ? value : refuse(`"${id}" has endpoints whose "${key}" is not a url`);
  };
  const urlOrNull = (key: 'nodeWs' | 'faucet'): string | null => {
    const value = raw[key];
    if (value === null) return null;
    return isText(value) ? value : refuse(`"${id}" has endpoints whose "${key}" is neither a url nor null`);
  };
  return Object.freeze({
    node: url('node'),
    indexer: url('indexer'),
    indexerWs: url('indexerWs'),
    nodeWs: urlOrNull('nodeWs'),
    faucet: urlOrNull('faucet'),
    projectToken: checkedProjectToken(id, raw.projectToken)
  });
}

function checkedTestToken(key: string, kind: NetworkKind, raw: unknown): string | null {
  if (raw === null) return null;
  if (typeof raw !== 'string' || !A_COLOUR.test(raw)) {
    refuse(`"${key}" has a testToken that is neither 64 lower-case hex characters nor null`);
  }
  if (kind === 'real') {
    refuse(`"${key}" settles real money and names a test token, and a test token may exist only on a test network`);
  }
  return raw;
}

function checkedRecord(key: string, raw: unknown): NetworkRecord {
  if (!isObject(raw)) return refuse(`"${key}" is not a record`);
  const r = raw;
  if (!NETWORKS.some((name) => name === key)) {
    refuse(`"${key}" is not a network this product runs on; the ones it runs on are ${NETWORKS.join(', ')}`);
  }
  for (const field of ['id', 'kind', 'label', 'testToken', 'endpoints', 'registries']) {
    if (!Object.hasOwn(r, field)) refuse(`"${key}" has no "${field}" key`);
  }
  /* A record whose id differs from its key would reach one network and write addresses for another. */
  if (r.id !== key) refuse(`"${key}" carries the id "${String(r.id)}", and a record's key is its id`);
  const kind = r.kind;
  if (!isKind(kind)) {
    return refuse(`"${key}" has kind ${JSON.stringify(r.kind)}, and a network is either "test" or "real"`);
  }
  if (!isText(r.label)) return refuse(`"${key}" has no label`);
  return Object.freeze({
    id: key,
    kind,
    label: r.label,
    testToken: checkedTestToken(key, kind, r.testToken),
    endpoints: checkedEndpoints(key, r.endpoints),
    registries: checkedRegistries(key, r.registries)
  });
}

/**
 * The records a networks document holds, each checked.
 *
 * @throws naming what is missing or malformed
 */
export function recordsFrom(raw: unknown): ReadonlyMap<string, NetworkRecord> {
  if (!isObject(raw)) return refuse('it is not an object');
  const doc = raw;
  if (doc.version !== 1) refuse(`its version is ${JSON.stringify(doc.version)} and this build reads version 1`);
  const networks = doc.networks;
  if (!isObject(networks)) return refuse('it carries no networks object');
  const entries = Object.entries(networks);
  if (entries.length === 0) refuse('it carries no networks at all');
  return new Map(entries.map(([key, value]) => [key, checkedRecord(key, value)]));
}

const parsed: ReadonlyMap<string, NetworkRecord> = recordsFrom(document);

/** Every network this application has a record for, in the order the file writes them. */
export const NETWORK_IDS: readonly string[] = Object.freeze([...parsed.keys()]);

export const isNetworkId = (id: string): boolean => parsed.has(id);

/**
 * A network's record.
 *
 * @throws for a name with no record: a guess would put a deployment on a network nobody asked for
 */
export function networkRecord(id: string): NetworkRecord {
  const found = parsed.get(id);
  if (found === undefined) {
    throw new Error(
      `"${id}" is not a network this application has a record for. The networks it has records for ` +
        `are: ${NETWORK_IDS.join(', ')}. A network is one record in one file, so the way to add one ` +
        'is to add a record - there is no setting that admits a network without one, and none may ' +
        'be added, because a network nobody has written down is a network nobody has decided ' +
        'whether real money settles on.'
    );
  }
  return found;
}

/** Whether a network settles real money, read off its own record. */
export const networkIsReal = (id: string): boolean => networkRecord(id).kind === 'real';

/** The websocket node endpoint: the one recorded, or the node's own url over a websocket. */
export function websocketNodeOf(endpoints: ReachableEndpoints): string {
  return endpoints.nodeWs ?? endpoints.node.replace(/^http/, 'ws');
}

const withToken =
  (parameter: string, token: string) =>
  (url: string): string => {
    const u = new URL(url);
    u.searchParams.set(parameter, token);
    return u.toString();
  };

function tokenFrom(record: NetworkRecord, token: ProjectTokenRecord, setting: (name: string) => unknown): string {
  const value = setting(token.setting);
  if (typeof value === 'string' && value.trim() !== '') return value.trim();
  throw new Error(
    `${record.label} ("${record.id}") answers its node and indexer only for a caller that names a ` +
      `project, and ${token.setting} is not set here, so nothing was asked of it. Set ` +
      `${token.setting} to the network's project token in the environment of this process, or, ` +
      'for the wallet, in the environment it is built in. The token is never written in the record.'
  );
}

/**
 * The endpoints of a network, each carrying its project token where the network asks for one.
 *
 * @param setting reads a setting by name: a process's environment, or a page's build settings
 * @throws for a network with no endpoints recorded, or whose project token `setting` does not hold
 */
export function endpointsOf(id: string, setting: (name: string) => unknown): ReachableEndpoints {
  const record = networkRecord(id);
  if (record.endpoints === null) {
    throw new Error(
      `this application has no endpoints recorded for ${record.label} ("${id}"), so it cannot reach ` +
        'it. The record exists and names the network; what it does not carry is a node, an indexer ' +
        'or a faucet, and nothing here will invent one.'
    );
  }
  const { projectToken, ...recorded } = record.endpoints;
  if (projectToken === null) return Object.freeze(recorded);
  const carry = withToken(projectToken.parameter, tokenFrom(record, projectToken, setting));
  return Object.freeze({
    node: carry(recorded.node),
    nodeWs: recorded.nodeWs === null ? null : carry(recorded.nodeWs),
    indexer: carry(recorded.indexer),
    indexerWs: carry(recorded.indexerWs),
    faucet: recorded.faucet
  });
}

/** An endpoint as it may be shown or written down: without its query, where a project token travels. Text that is not an
 * address keeps what comes before its first `?`. */
export function shownAddress(url: string): string {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return String(url).split('?')[0]!; // not an address: nothing parses, so everything after a query mark goes
  }
  return `${u.origin}${u.pathname}`;
}

const ADDRESS_IN_TEXT = /\b(?:https?|wss?):\/\/[^\s<>"'`)\]]+/giu;
const ENDS_A_SENTENCE = /[.,;:!?]+$/u;

/** A free text with each http(s) or ws(s) address in it as `shownAddress` shows it; an address with no query, and all
 * other text, is left as written. */
export function shownAddressesIn(text: string): string {
  return text.replace(ADDRESS_IN_TEXT, (found) => {
    const tail = ENDS_A_SENTENCE.exec(found)?.[0] ?? '';
    const address = found.slice(0, found.length - tail.length);
    return (/[?#]/u.test(address) ? shownAddress(address) : address) + tail;
  });
}
