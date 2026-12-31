/** Stand-ins for the wallet facade that pays, for the tests of a deposit and of a fee. */
import type { FacadeForBalancing } from './deposit-paid-here.js';

/** Makes a fake facade, held to having each of these calls. */
export const facadeWith =
  <Facade extends object>(calls: readonly (keyof Facade & string)[]) =>
  (fake: Record<string, unknown>): Facade => {
    const hasEveryCall = (x: Record<string, unknown>): x is Record<string, unknown> & Facade =>
      calls.every((name) => typeof x[name] === 'function');
    if (!hasEveryCall(fake)) throw new Error('the fake facade lacks a call the press makes');
    return fake;
  };

/** A fake facade that a deposit is paid by. */
export const facadeOf = facadeWith<FacadeForBalancing>([
  'adoptTransaction',
  'balanceUnboundTransaction',
  'signRecipe',
  'finalizeRecipe',
  'revert'
]);
