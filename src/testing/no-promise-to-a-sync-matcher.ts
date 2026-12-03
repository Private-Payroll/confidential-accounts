/**
 * Makes every synchronous matcher throw when handed a promise, which it would check as a promise, not its value.
 * The linter cannot see this; `.resolves` and `.rejects` hand the matcher the settled value and are unaffected.
 */

/** The part of the assertion library this guard reaches: its prototype and the helper that wraps a method. */
interface AssertionLibrary {
  readonly Assertion: { readonly prototype: object };
  readonly util: {
    overwriteMethod(
      on: object,
      name: string,
      wrap: (original: (...args: unknown[]) => unknown) => (this: object, ...args: unknown[]) => unknown
    ): void;
    flag(assertion: object, key: string): unknown;
  };
}

/** Matchers that are about the promise itself, or that take a function rather than a value. */
const ABOUT_THE_PROMISE = new Set([
  'toBeInstanceOf',
  'toThrow',
  'toThrowError',
  'toThrowErrorMatchingSnapshot',
  'toThrowErrorMatchingInlineSnapshot'
]);

const isThenable = (v: unknown): boolean =>
  (typeof v === 'object' || typeof v === 'function') &&
  v !== null &&
  typeof (v as { then?: unknown }).then === 'function';

export const refusePromisesToSyncMatchers = (chai: AssertionLibrary): void => {
  const proto = chai.Assertion.prototype;
  const names = Object.getOwnPropertyNames(proto).filter((n) => /^to[A-Z]/.test(n) && !ABOUT_THE_PROMISE.has(n));
  for (const name of names) {
    chai.util.overwriteMethod(
      proto,
      name,
      (original) =>
        function (this: object, ...args: unknown[]) {
          if (isThenable(chai.util.flag(this, 'object'))) {
            throw new Error(
              `expect(...).${name} was given a promise, so it checks the promise rather than what it resolves to. Await the value first, or use expect(...).resolves.${name} or .rejects.${name}.`
            );
          }
          return original.apply(this, args);
        }
    );
  }
};
