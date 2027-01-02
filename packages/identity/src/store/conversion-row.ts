/** What the wallet keeps of one conversion: which rows can be read, and which go with the wallet to another browser. */
import type { ConversionState } from '../profile/act-intents-converter.js';
import { isFields } from '../value-checks.js';

type Fields = Readonly<Record<string, unknown>>;

const HOW_IT_ENDED: Readonly<Record<Exclude<ConversionState, 'may-still-land' | 'no-record'>, true>> = {
  landed: true,
  refused: true,
  'never-landed': true,
  'not-sent': true
};
const isText = (value: unknown): boolean => typeof value === 'string';
const isEnding = (value: unknown): boolean =>
  value === null || (typeof value === 'string' && Object.hasOwn(HOW_IT_ENDED, value));

const isRequest = (value: unknown): boolean =>
  isFields(value) &&
  (value.kind === 'wrap' || value.kind === 'redeem') &&
  ['networkId', 'converter', 'token', 'amount', 'to', 'nonce'].every((field) => isText(value[field]));

/**
 * Whether a row is a complete conversion. A row that is not could be about any conversion, so it is counted and never
 * ignored.
 */
export const isConversion = (value: unknown): boolean =>
  isFields(value) &&
  isText(value.payment) &&
  Number.isSafeInteger(value.account) &&
  isRequest(value.request) &&
  Array.isArray(value.txIds) &&
  value.txIds.every(isText) &&
  (value.landsBy === null ? value.txIds.length === 0 : Number.isSafeInteger(value.landsBy)) &&
  isEnding(value.ended);

/** The ids of the tries a row holds, whatever else is in it. */
export const triesOf = (value: unknown): readonly string[] =>
  isFields(value) && Array.isArray(value.txIds) ? value.txIds.map(String) : [];

const isOnItsWay = (value: unknown): boolean => isFields(value) && value.ended === null && triesOf(value).length > 0;

/**
 * Only a conversion that was tried and has not ended goes to another browser. The chain can tell any browser what
 * became of it.
 */
export const conversionThatGoes = (value: unknown): unknown => (isOnItsWay(value) ? value : undefined);

const numberOf = ({ request }: Fields): unknown => (isFields(request) ? request.nonce : undefined);

/**
 * Which of two conversions to keep. One on its way here stays; one that ended is not replaced by its own older, still
 * open copy. Any other that arrives is taken, as a finished one is soon found out but a dropped one never is.
 */
export function conversionToKeep(here: unknown, coming: unknown): unknown {
  if (isOnItsWay(here) || !isOnItsWay(coming) || !isFields(coming)) return here;
  const isOver = isFields(here) && here.ended !== null && numberOf(here) === numberOf(coming);
  return isOver ? here : coming;
}
