/** The company's own legs: what its wallet balances, and which booking it lets go when a step after the balance fails. */
import { describe, expect, it } from 'vitest';

import { type BalancingWallet, type Booking, CUSTOMER_TOKEN_KINDS, SponsoredCustomerWallet } from './wallet.js';

const isBooking = (x: unknown): x is Booking => typeof x === 'object' && x !== null;

/** A transaction as the providers hand it over: something that writes itself out as bytes. */
const tx = (n: number) => ({ serialize: () => Uint8Array.of(n) });

const STEPS = [
  'adoptTransaction',
  'balanceUnboundTransaction',
  'signRecipe',
  'finalizeRecipe',
  'revert'
] as const satisfies readonly (keyof BalancingWallet)[];

const complete = (standIn: object): standIn is BalancingWallet =>
  STEPS.every((step) => typeof Reflect.get(standIn, step) === 'function');

/** A stand-in for the wallet SDK's facade that records what it was asked, in the SDK's own call shapes. */
const wallet = (over: object = {}) => {
  const reverted: unknown[] = [];
  const calls: string[] = [];
  const options: unknown[] = [];
  const standIn = {
    adoptTransaction(bytes: Uint8Array, stage: string) {
      calls.push('adoptTransaction');
      return { adopted: [...bytes], stage };
    },
    balanceUnboundTransaction(handle: unknown, asked: unknown) {
      calls.push('balanceUnboundTransaction');
      options.push(asked);
      return Promise.resolve({ booking: handle });
    },
    signRecipe(recipe: unknown) {
      calls.push('signRecipe');
      return Promise.resolve({ signed: recipe });
    },
    finalizeRecipe(recipe: unknown) {
      calls.push('finalizeRecipe');
      return Promise.resolve({ finalised: recipe });
    },
    revert(booking: unknown) {
      calls.push('revert');
      reverted.push(booking);
      return Promise.resolve();
    },
    ...over
  };
  if (!complete(standIn)) throw new Error('the stand-in wallet lacks a step the company takes');
  return { standIn, reverted, calls, options };
};

const company = (w: BalancingWallet) =>
  new SponsoredCustomerWallet(w, () => Promise.reject(new Error('the stand-in signs nothing')), {
    coinPublicKey: 'not-a-secret: a test literal',
    encryptionPublicKey: 'not-a-secret: a test literal'
  });

describe('the company balances only what it owns', () => {
  /* RED WHEN: the token kinds are dropped from the balance, so its default pays the fee from the company's coins too. */
  it('balances shielded and unshielded, and never dust', async () => {
    const w = wallet();
    await company(w.standIn).balanceOwnLegs(tx(1), new Date());
    expect(w.options).toMatchObject([{ tokenKindsToBalance: ['shielded', 'unshielded'] }]);
  });

  /* RED WHEN: the company's constant is widened to DUST, which the fee payer balances. */
  it('and the constant it shares with the fee payer leaves DUST out', () => {
    expect([...CUSTOMER_TOKEN_KINDS]).not.toContain('dust');
  });

  /* RED WHEN: the caller's deadline is replaced by one computed here. */
  it("passes the caller's deadline through untouched", async () => {
    const ttl = new Date('2026-01-01T00:00:00Z');
    const w = wallet();
    await company(w.standIn).balanceOwnLegs(tx(1), ttl);
    expect(w.options).toMatchObject([{ ttl }]);
  });
});

describe('a booking the company made and did not spend is let go', () => {
  /* RED WHEN: a signing that fails leaves the company's coins booked. */
  it('releases when signing throws', async () => {
    const w = wallet({ signRecipe: () => Promise.reject(new Error('the keystore refused')) });
    await expect(company(w.standIn).balanceOwnLegs(tx(1), new Date())).rejects.toThrow(/keystore refused/);
    expect(w.reverted).toHaveLength(1);
  });

  /* RED WHEN: the company releases again what the wallet SDK released itself when finalising failed. */
  it('releases nothing itself when finalising throws, which the wallet SDK has already released', async () => {
    const w = wallet({ finalizeRecipe: () => Promise.reject(new Error('the proof would not build')) });
    await expect(company(w.standIn).balanceOwnLegs(tx(1), new Date())).rejects.toThrow(/would not build/);
    expect(w.calls).not.toContain('revert');
  });

  /* RED WHEN: the release names the transaction it was handed rather than the recipe the balance produced. */
  it('releases the object the balance produced, not the one it was handed', async () => {
    const w = wallet({ signRecipe: () => Promise.reject(new Error('no')) });
    await expect(company(w.standIn).balanceOwnLegs(tx(9), new Date())).rejects.toThrow();
    expect(w.reverted).toEqual([{ booking: { adopted: [9], stage: 'Unbound' } }]);
  });

  /* RED WHEN: the release runs on success too, marking free the coins about to be spent. */
  it('releases nothing when the balance succeeded', async () => {
    const w = wallet();
    await company(w.standIn).balanceOwnLegs(tx(1), new Date());
    expect(w.calls).not.toContain('revert');
  });

  /* RED WHEN: a release that fails replaces the failure that caused it. */
  it('a release that fails does not replace the failure that caused it', async () => {
    const w = wallet({
      signRecipe: () => Promise.reject(new Error('the real problem')),
      revert: () => Promise.reject(new Error('the cleanup also failed'))
    });
    await expect(company(w.standIn).balanceOwnLegs(tx(1), new Date())).rejects.toThrow(/the real problem/);
  });

  /* RED WHEN: `release` stops being public, or stops reaching the wallet SDK's revert. */
  it('and the owner of both phases can release one this method already returned', async () => {
    const w = wallet();
    const c = company(w.standIn);
    const booked = await c.balanceOwnLegs(tx(1), new Date());
    if (!isBooking(booked)) throw new Error('the balance handed back nothing a release can name');
    await c.release(booked);
    expect(w.reverted).toEqual([booked]);
  });
});
