import { shownAddressesIn } from 'vaults-core/core/networks.js';

/* One formatter for every failure this wallet shows: none is ever a blank, nor `[object Object]`, though many of the wallet
   SDK's errors carry a tag and a cause and no message. */

/** How deep the `cause` chain is walked before the text is cut short. */
const MAX_DEPTH = 8;

/** What is said when a key file served to this wallet is not the one it was built with. */
export const KEYS_NOT_THIS_BUILDS =
  'A key this wallet proves with is not the one it was built with, so it was not used and this proof was not made';

/** What is said when no key served to this wallet is the one a call asks for, most often because it is not there. */
export const KEYS_NOT_HELD = 'This wallet has no key for this call, so this proof was not made';

/** What is said when a key file did not arrive. */
export const KEYS_NOT_FETCHED = 'This wallet could not fetch a key it proves with, so this proof was not made';

/** The errors of Midnight's key providers, by the last part of their names, with what a person is told before the detail. */
const KEY_FAILURES: Readonly<Record<string, string>> = {
  ZkArtifactIntegrityError: KEYS_NOT_THIS_BUILDS,
  ZKArtifactNotFoundError: KEYS_NOT_HELD,
  KeyMaterialIntegrityError: KEYS_NOT_THIS_BUILDS,
  UnknownPublicParametersError: KEYS_NOT_HELD,
  ZkArtifactFetchError: KEYS_NOT_FETCHED,
  KeyMaterialFetchError: KEYS_NOT_FETCHED,
  KeyMaterialTransferError: KEYS_NOT_FETCHED
};

/** Whether a failure's words say that a key was the cause: another try stops at the same place until the host is mended. */
export const saysAKeyFailed = (words: string): boolean =>
  [KEYS_NOT_THIS_BUILDS, KEYS_NOT_HELD, KEYS_NOT_FETCHED].some((key) => words.includes(key));

/** What is said when every other reading of a value came out empty. */
const LAST_RESORT = 'an unnamed failure (the error carried no message, no tag and no cause)';

/** One link of the chain, without its cause: its message first, then the tag or name an error with no message still carries. */
function renderOne(value: unknown): string {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';

  if (typeof value === 'string') return value.trim() === '' ? '' : value;
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    return String(value);
  }
  if (typeof value === 'symbol' || typeof value === 'function') return String(value);

  if (value instanceof Error) {
    const message = textIn(value, 'message');
    const ofAKey = KEY_FAILURES[value.name.split('/').at(-1) ?? ''];
    if (ofAKey !== undefined) return `${ofAKey}. (${message})`;
    return message || tagOf(value);
  }

  /* Not an Error, but it may be shaped like one: the SDK logs `{_tag, error}`, and WebAssembly throws whatever it held. */
  if (typeof value === 'object') {
    const tag = tagOf(value);
    const message = textIn(value, 'message');
    if (message) return tag ? `${tag}: ${message}` : message;

    const nested: unknown = Reflect.get(value, 'error');
    if (nested !== undefined && nested !== value) {
      const inner = renderOne(nested);
      if (inner !== '') return tag !== '' ? `${tag}: ${inner}` : inner;
    }

    const printed = printedForm(value);
    if (printed !== '') return tag !== '' ? `${tag}: ${printed}` : printed;
    if (tag !== '') return tag;
    return '';
  }

  return '';
}

/** What a value holds in one of its fields when that is text, trimmed; nothing otherwise. */
function textIn(value: object, field: string): string {
  const held: unknown = Reflect.get(value, field);
  return typeof held === 'string' ? held.trim() : '';
}

/** The `_tag` an Effect error carries, or the `name` any Error carries. */
function tagOf(value: unknown): string {
  if (typeof value !== 'object' || value === null) return '';
  const name = textIn(value, 'name');
  return textIn(value, '_tag') || (name === 'Error' ? '' : name);
}

/** An object turned into something readable, never through the `toString` every object inherits. */
function printedForm(value: object): string {
  const own = value as { toString?: unknown };
  if (typeof own.toString === 'function' && own.toString !== Object.prototype.toString) {
    try {
      const printed = String(value).trim();
      if (printed !== '' && printed !== '[object Object]') return printed;
    } catch {
      /* a throwing toString is not a reason to lose the failure */
    }
  }
  try {
    const json = JSON.stringify(value, jsonSafe());
    if (typeof json === 'string' && json !== '' && json !== '{}' && json !== 'null') {
      return json.length > 600 ? `${json.slice(0, 600)}…` : json;
    }
  } catch {
    /* cyclic or unserialisable — fall through */
  }
  return '';
}

/** A JSON replacer that survives bigints, functions and cycles. */
function jsonSafe(): (key: string, value: unknown) => unknown {
  const seen = new WeakSet<object>();
  return (_key, value) => {
    if (typeof value === 'bigint') return `${value}n`;
    if (typeof value === 'function') return `[function ${value.name || 'anonymous'}]`;
    if (typeof value === 'object' && value !== null) {
      if (seen.has(value)) return '[circular]';
      seen.add(value);
    }
    return value;
  };
}

/** The next link in the chain: what the failure names as its cause. */
function causeOf(value: unknown): unknown {
  if (typeof value !== 'object' || value === null) return undefined;
  const cause: unknown = Reflect.get(value, 'cause');
  return cause === value ? undefined : cause;
}

/**
 * What a person is told went wrong, never empty: the failure's own reading, then each link of its `cause` chain. An
 * address it names is shown without its query, which is where a network's project token travels.
 */
export function describeFailure(e: unknown): string {
  const parts: string[] = [];
  const seen = new WeakSet<object>();
  let current: unknown = e;

  for (let depth = 0; depth < MAX_DEPTH && current !== undefined; depth += 1) {
    if (typeof current === 'object' && current !== null) {
      if (seen.has(current)) {
        parts.push('[circular cause]');
        break;
      }
      seen.add(current);
    }

    const rendered = renderOne(current);
    if (rendered !== '' && !parts.includes(rendered)) parts.push(rendered);

    const next = causeOf(current);
    if (next === undefined) break;
    if (depth === MAX_DEPTH - 1) {
      parts.push('[further causes not shown]');
      break;
    }
    current = next;
  }

  const text = shownAddressesIn(parts.join(' <- caused by: ').trim());
  return text === '' ? LAST_RESORT : text;
}

/** An error by its name alone, for the console: its words may quote what the wallet holds. */
export const nameOf = (cause: unknown): string => (cause instanceof Error ? cause.name : typeof cause);
