import { ACT_INTENTS, type IntentShape } from './act-intents.js';
import { isRecord } from './answer-reads.js';
import type { ActCall, ActEnded, ActKeep } from './channel.js';
import {
  ACT_CALL_SCHEMA,
  ACT_ENDED_SCHEMA,
  ACT_KEEP_SCHEMA,
  ACT_REFUSED_CODE,
  ACT_REFUSED_KEY,
  ACT_STOPS,
  MOST_ACT_CALL_BODY,
  MOST_ACT_CALLS,
  MOST_ACT_HANDED_OVER,
  MOST_ACT_STEPS
} from './channel.js';
import { READER_KEYS_INTENT, readReleasedReadKeys } from './read-keys-release.js';
import { readKeysRead, readSealedKeyring } from './unlock.js';
export { routeOf } from './act-intents.js';
export { intentShapeOf } from './act-shape.js';
export { READER_KEYS_INTENT, readReleasedReadKeys } from './read-keys-release.js';

/** What a page reads of an action the wallet runs: the wallet's messages while it runs and the answer it ends on, which the channel (`channel.ts`) also reads before it sends.
 * Apart from the channel's names so a page that only signs in does not load sealed-keys code or the action table. */

/** A count from 1 up to `most`, as every step and hand-over of an action is numbered. */
export const countFrom1 = (n: unknown, most: number): n is number =>
  typeof n === 'number' && Number.isSafeInteger(n) && n >= 1 && n <= most;

/** Reads saved keys an action hands back sealed, for the ask with this nonce; `null` for anything else. */
export function readActKeep(raw: unknown, nonce: string): ActKeep | null {
  if (!isRecord(raw)) return null;
  const m = raw;
  if (m['schema'] !== ACT_KEEP_SCHEMA || m['nonce'] !== nonce) return null;
  if (
    !countFrom1(m['n'], MOST_ACT_HANDED_OVER) ||
    !countFrom1(m['steps'], MOST_ACT_STEPS) ||
    !countFrom1(m['step'], m['steps'] as number)
  )
    return null;
  const ifVersion = m['ifVersion'];
  if (typeof ifVersion !== 'number' || !Number.isSafeInteger(ifVersion) || ifVersion < 0) return null;
  const sealed = readSealedKeyring(m['sealed']);
  if (sealed === null) return null;
  return Object.freeze({
    schema: ACT_KEEP_SCHEMA,
    nonce,
    n: m['n'] as number,
    step: m['step'] as number,
    steps: m['steps'] as number,
    sealed,
    ifVersion
  });
}

/** A call as the page reads it, or null when it is not one: the shape only; whether the action may make it is the page's route check. */
export function readActCall(raw: unknown, nonce: string): ActCall | null {
  if (!isRecord(raw)) return null;
  const m = raw;
  if (m['schema'] !== ACT_CALL_SCHEMA || m['nonce'] !== nonce) return null;
  if (
    !countFrom1(m['n'], MOST_ACT_CALLS) ||
    !countFrom1(m['steps'], MOST_ACT_STEPS) ||
    !countFrom1(m['step'], m['steps'] as number)
  )
    return null;
  const method = m['method'];
  if (method !== 'GET' && method !== 'PUT' && method !== 'POST') return null;
  const path = m['path'];
  if (typeof path !== 'string' || path.length > 512 || !path.startsWith('/api/')) return null;
  const body = m['body'];
  if (body !== undefined && (typeof body !== 'string' || body.length > MOST_ACT_CALL_BODY || method === 'GET'))
    return null;
  return Object.freeze({
    schema: ACT_CALL_SCHEMA,
    nonce,
    n: m['n'] as number,
    step: m['step'] as number,
    steps: m['steps'] as number,
    method,
    path,
    ...(body === undefined ? {} : { body: body as string })
  });
}

const OUTCOME_VAULT = /^[0-9a-f]{64}$/u;
const OUTCOME_CODES = /^[a-z]+(?:-[a-z]+){0,7}(?:,[a-z]+(?:-[a-z]+){0,7}){0,7}$/u;
/** The name of one of the company's records, as an action's fields name one. */
const OUTCOME_RECORD = /^[A-Za-z0-9_-]{1,64}$/u;

/** An action's outcome as its entry allows it, or undefined when there is none, or null when it carries anything else. */
export function readOutcome(
  raw: unknown,
  intent: string
): Readonly<Record<string, string | number>> | undefined | null {
  if (raw === undefined) return undefined;
  const shapes = ACT_INTENTS as Readonly<Record<string, IntentShape>>;
  const kinds = Object.prototype.hasOwnProperty.call(shapes, intent) ? shapes[intent]?.outcome : undefined;
  if (kinds === undefined || !isRecord(raw) || Array.isArray(raw)) return null;
  const out: Record<string, string | number> = {};
  for (const [k, v] of Object.entries(raw)) {
    const kind = Object.prototype.hasOwnProperty.call(kinds, k) ? kinds[k] : undefined;
    if (kind === 'vault' && typeof v === 'string' && OUTCOME_VAULT.test(v)) out[k] = v;
    else if (kind === 'count' && typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= 1_000_000_000)
      out[k] = v;
    else if (kind === 'code' && typeof v === 'string' && OUTCOME_CODES.test(v)) out[k] = v;
    else if (kind === 'record' && typeof v === 'string' && OUTCOME_RECORD.test(v)) out[k] = v;
    else return null;
  }
  return Object.freeze(out);
}

/** Reads how an action ended, for the ask with this nonce and intent; `null` for anything else. */
export function readActEnded(
  raw: unknown,
  expecting: { readonly nonce: string; readonly intent: string }
): ActEnded | null {
  if (!isRecord(raw)) return null;
  const m = raw;
  const outcome = readOutcome(m['outcome'], expecting.intent);
  if (outcome === null) return null;
  const keys = m['keys'] === undefined ? undefined : readKeysRead(m['keys']);
  if (keys === null || (keys !== undefined && (Object.keys(keys.viewing).length > 1 || keys.resealed !== null)))
    return null;
  const readKeys =
    m['readKeys'] === undefined
      ? undefined
      : expecting.intent === READER_KEYS_INTENT && m['ended'] === 'done'
        ? readReleasedReadKeys(m['readKeys'])
        : null;
  if (readKeys === null) return null;
  const told = {
    ...(outcome === undefined ? {} : { outcome }),
    ...(keys === undefined ? {} : { keys }),
    ...(readKeys === undefined ? {} : { readKeys })
  };
  if (m['schema'] !== ACT_ENDED_SCHEMA || m['nonce'] !== expecting.nonce || m['intent'] !== expecting.intent)
    return null;
  if (!countFrom1(m['steps'], MOST_ACT_STEPS) || !countFrom1(m['step'], m['steps'] as number)) return null;
  const unconfirmed = m['unconfirmed'];
  if (
    typeof unconfirmed !== 'number' ||
    !Number.isSafeInteger(unconfirmed) ||
    unconfirmed < 0 ||
    unconfirmed > MOST_ACT_HANDED_OVER
  )
    return null;
  const ended = m['ended'];
  if (ended === 'done') {
    if (m['step'] !== m['steps'] || 'why' in m || unconfirmed !== 0) return null;
    return Object.freeze({
      schema: ACT_ENDED_SCHEMA,
      nonce: expecting.nonce,
      intent: expecting.intent,
      ended,
      step: m['step'] as number,
      steps: m['steps'] as number,
      unconfirmed,
      ...told
    });
  }
  const why = ACT_STOPS.find((stop) => stop === m['why']);
  if (ended !== 'stopped' || why === undefined) return null;
  /* Which refusal a refused check stopped at, kept only in its own shape and only on `check-failed`; anything else is dropped. */
  const refused = m['refused'],
    code = m['code'];
  const said =
    why === 'check-failed' && typeof refused === 'string' && ACT_REFUSED_KEY.test(refused)
      ? { refused, ...(typeof code === 'string' && ACT_REFUSED_CODE.test(code) ? { code } : {}) }
      : {};
  return Object.freeze({
    schema: ACT_ENDED_SCHEMA,
    nonce: expecting.nonce,
    intent: expecting.intent,
    ended,
    step: m['step'] as number,
    steps: m['steps'] as number,
    unconfirmed,
    why,
    ...said,
    ...told
  });
}
