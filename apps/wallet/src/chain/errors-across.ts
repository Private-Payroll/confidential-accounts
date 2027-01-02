/** How an error crosses between the screen and the wallet's worker, where none crosses as itself. */
import { StorageError } from 'midnight-identity/store';
import { causesOf } from 'vaults-core/midnight/wallet-sdk-failure.js';
import { MayStillLand } from 'vaults-web-shared/hand-over.js';

import { describeFailure } from '../lib/failure-text.js';
import { BalanceRefused, NoOneCoinCovers } from './balance-refused.js';
import { FeeRefused, OwnFeeNotPaid } from './fee-refused.js';
import { FailedOnTheChain } from './own-wallet.js';
import { SendRefused } from './send-record.js';

/** An error as plain values. */
export interface CrossedError {
  readonly name: string;
  readonly message: string;
  /** What it carries beside its words, as the wallet SDK's tag is. */
  readonly fields: Readonly<Record<string, unknown>>;
  /** Set on what an asker threw as it answered: the number of that question, by which it is known again when it comes back. */
  readonly thrownHere?: number;
  readonly cause?: CrossedError;
  readonly errors?: readonly CrossedError[];
}

/**
 * The errors callers check by class, by name; any other arrives as a plain `Error`. Each class here must say whether
 * anything was sent, because after the person's yes an unlisted error is treated as one that does not know.
 */
const CLASSES: ReadonlyMap<string, object> = new Map<string, object>(
  Object.entries({
    BalanceRefused: BalanceRefused.prototype,
    FailedOnTheChain: FailedOnTheChain.prototype,
    FeeRefused: FeeRefused.prototype,
    MayStillLand: MayStillLand.prototype,
    NoOneCoinCovers: NoOneCoinCovers.prototype,
    OwnFeeNotPaid: OwnFeeNotPaid.prototype,
    SendRefused: SendRefused.prototype,
    StorageError: StorageError.prototype
  })
);

const DEEPEST = 8;
const TOLD_APART = new Set(['name', 'message', 'stack', 'cause', 'errors', 'thrownHere']);

const plain = (value: unknown): boolean =>
  value === null ||
  ['string', 'number', 'bigint', 'boolean', 'undefined'].includes(typeof value) ||
  (typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype && Object.values(value).every(plain));

/** An error, or whatever was thrown, as plain values that can be posted. */
export function acrossAs(thrown: unknown, deep = 0): CrossedError {
  if (!(thrown instanceof Error)) return { name: 'Error', message: describeFailure(thrown), fields: {} };
  const tag: unknown = Reflect.get(thrown, '_tag');
  const thrownHere: unknown = Reflect.get(thrown, 'thrownHere');
  const fields = Object.fromEntries(
    Object.entries({ ...thrown, ...(typeof tag === 'string' && { _tag: tag }) }).filter(
      ([key, value]) => !TOLD_APART.has(key) && plain(value)
    )
  );
  /* A failed Effect wraps the error it failed with, so that inner error is passed on as the cause. */
  const [failure] = causesOf(thrown);
  const cause = failure === thrown ? thrown.cause : failure;
  return {
    name: thrown.name,
    message: thrown.message,
    fields,
    ...(typeof thrownHere === 'number' && { thrownHere }),
    ...(cause !== undefined && deep < DEEPEST && { cause: acrossAs(cause, deep + 1) }),
    ...(thrown instanceof AggregateError &&
      deep < DEEPEST && { errors: thrown.errors.map((one) => acrossAs(one, deep + 1)) })
  };
}

/** Whether its class is made again, so that a caller can ask what it is. */
export const isMadeAgain = ({ name }: CrossedError): boolean => CLASSES.has(name);

/** The error made again on this side, of its own class where a caller asks for it. */
export function madeAgain({ name, message, fields, thrownHere, cause, errors }: CrossedError): Error {
  const options = cause === undefined ? {} : { cause: madeAgain(cause) };
  const error =
    errors === undefined ? new Error(message, options) : new AggregateError(errors.map(madeAgain), message, options);
  const itsClass = CLASSES.get(name);
  if (itsClass !== undefined) Object.setPrototypeOf(error, itsClass);
  return Object.assign(error, fields, { name, ...(thrownHere !== undefined && { thrownHere }) });
}
