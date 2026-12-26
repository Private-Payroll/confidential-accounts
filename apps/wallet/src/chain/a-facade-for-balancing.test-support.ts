/** A stand-in for the wallet facade the balancing press uses, for the tests of a page's deposit. */
import type { FacadeForBalancing } from './deposit-paid-here.js';

const FACADE_CALLS = [
  'state',
  'adoptTransaction',
  'balanceUnboundTransaction',
  'signRecipe',
  'finalizeRecipe',
  'revert'
];

/** A fake facade, held to having every call the press makes. */
export const facadeOf = (fake: Record<string, unknown>): FacadeForBalancing => {
  const hasEveryCall = (x: Record<string, unknown>): x is Record<string, unknown> & FacadeForBalancing =>
    FACADE_CALLS.every((k) => typeof x[k] === 'function');
  if (!hasEveryCall(fake)) throw new Error('the fake facade lacks a call the press makes');
  return fake;
};
