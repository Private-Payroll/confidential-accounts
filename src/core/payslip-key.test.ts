/** The payslip key is derived from the wallet and the company, never minted and kept, so a new device opens payslips issued before it existed. */
import { TEST_MNEMONIC } from '@midnightntwrk/testkit-js';
import { identityFromWords, newWords, Purposes } from 'midnight-identity';
import { parseAsk } from 'midnight-identity/profile/request';
import { unlockKeyFor } from 'midnight-identity/profile/unlock';
import { fromHex, toHex } from 'vaults-core/core/crypto.js';
import { payslipKeypairForWallet } from 'vaults-core/core/payslip-key.js';
import { payslipKeypairFrom } from 'vaults-core/core/payslip-key-derive.js';
import { US_TO_A_WALLET } from 'vaults-core/core/wallet-sign-in-ask.js';
import { UNLOCK_PURPOSE, UNLOCK_WINDOW_MS, unlockAsk } from 'vaults-core/core/wallet-unlock.js';
import { companyLabelFrom } from 'vaults-core/testing/branded-ids.js';
import { describe, expect, it } from 'vitest';

const ORIGIN = 'https://payroll.example';
/* Two companies, by their labels. */
const A1 = companyLabelFrom(`co_${'a1'.repeat(32)}`);
const B2 = companyLabelFrom(`co_${'b2'.repeat(32)}`);
const ELSEWHERE = 'https://payroll.self-hosted.example';

describe('THE DERIVATION IS A PURE FUNCTION OF A WALLET AND A COMPANY', () => {
  it('THE DERIVATION IS PINNED TO FIXED BYTES — the salt is not a thing anyone may tidy', () => {
    // Recorded by OpenSSL, not this code: pins the salt, empty info, sha256, length and curve, the one thing that catches a
    // changed fixed salt (which would leave every issued payslip unopenable).
    expect(payslipKeypairFrom(new Uint8Array(32).fill(0x11))).toEqual({
      secret: '4f9e108132ff27430f4dbe109104521f019068f7f03a3c5ab9fe9bc8f515ce7f',
      publicKey: '1cd075135b08e64262129c9b29ec29c2d6b78bbc113586feb4214b8a56c8ac65'
    });

    // A second input, so a derivation that ignored its input and returned a constant is not mistaken for one that is pinned.
    expect(payslipKeypairFrom(Uint8Array.from({ length: 32 }, (_, i) => i + 1))).toEqual({
      secret: '6de6d8471a70a6ecfc555cfbbd7b58a524020ab45a4be930dc18aff4e7f83d2a',
      publicKey: '029390d27165ecb192191f0ec668610c24735b8bbb899ce6d0b90ab63ef77946'
    });

    // What a changed salt would produce (OpenSSL's answer under `.../v2`), so the test states what it discriminates between.
    expect(payslipKeypairFrom(new Uint8Array(32).fill(0x11)).secret).not.toBe(
      '0a03c86670830de9f3802b238d214999c446ecc8c9a438a7ad61cd578f60283f'
    );
  });

  it('THE SAME WORDS AND THE SAME COMPANY GIVE THE SAME KEY, EVERY TIME', () => {
    // A determinism test, not a recorded vector: the words are random, so it says nothing about which key comes out (§1b does).
    const words = newWords();
    expect(payslipKeypairForWallet(words, A1, ORIGIN).secret).toBe(payslipKeypairForWallet(words, A1, ORIGIN).secret);
  });

  it('THE HOST IS NOT AN INGREDIENT — a self-hosted client derives the same key', () => {
    // RED WHEN the key moves with the host: a customer's copy of their own data would open only at our address.
    const words = newWords();
    expect(payslipKeypairForWallet(words, A1, ELSEWHERE).secret).toBe(
      payslipKeypairForWallet(words, A1, ORIGIN).secret
    );
  });

  it('TWO COMPANIES NEVER SHARE A KEY, and neither do two people', () => {
    const mine = newWords();
    const theirs = newWords();
    const here = payslipKeypairForWallet(mine, A1, ORIGIN).secret;

    expect(payslipKeypairForWallet(mine, B2, ORIGIN).secret).not.toBe(here);
    expect(payslipKeypairForWallet(theirs, A1, ORIGIN).secret).not.toBe(here);
  });

  it('THE PAYSLIP KEY IS NOT THE KEY IT IS DERIVED FROM', () => {
    // No key does two jobs: holding the released key must not be holding the payslip key.
    const released = new Uint8Array(32).fill(7);
    expect(payslipKeypairFrom(released).secret).not.toBe(toHex(released));
  });

  it('and something that is not a released key is refused rather than expanded', () => {
    // A loud refusal: any bytes expand into a usable keypair nothing will ever derive again.
    expect(() => payslipKeypairFrom(new Uint8Array(31))).toThrow(/31 bytes/);
    expect(() => payslipKeypairFrom(new Uint8Array(0))).toThrow(/0 bytes/);
  });
});

/**
 * §1b, the recorded derivation: identity, released key and payslip keypair each pinned to a literal, so a failure says which half moved.
 * Warning: `TEST_MNEMONIC` is the testkit's published all-`abandon` phrase and must never hold funds anywhere.
 */

const VECTOR_COMPANY = A1;

// Built as `payslip-key.ts` builds its ask (it does not export it); §1b.2 and §1b.3 together hold it to production,
// but a drift in `nonce`, `rdns`, `name` or `purpose` is caught by nothing here, since none reaches `unlockKeyFor`.
const vectorAsk = () => {
  const ask = parseAsk(
    unlockAsk({
      ...US_TO_A_WALLET,
      purpose: UNLOCK_PURPOSE,
      nonce: 'derivation-has-no-conversation',
      expiresAt: UNLOCK_WINDOW_MS,
      company: VECTOR_COMPANY,
      account: null
    }),
    ORIGIN,
    0
  );
  if (ask.kind !== 'unlock') throw new Error(`built a ${ask.kind}, not an unlock`);
  return ask;
};

describe('§1b — A FIXED MNEMONIC AND A FIXED COMPANY GIVE A FIXED KEY, RECORDED', () => {
  it('§1b.1 — THE IDENTITY: the words reach the same wallet they reached yesterday', () => {
    // Level one: the wallet's money keys as well as the authority parent, so a failure says whether the seed moved or only the expansion above it.
    const identity = identityFromWords(TEST_MNEMONIC);

    // Upper-cased, double-spaced and padded, so the phrase's own normalisation is exercised, not skipped.
    const untidy = identityFromWords(`  ${TEST_MNEMONIC.toUpperCase().split(' ').join('  ')} \n`);
    expect(toHex(untidy.money.zswap)).toBe(toHex(identity.money.zswap));

    expect({
      zswap: toHex(identity.money.zswap),
      dust: toHex(identity.money.dust),
      night: toHex(identity.money.night)
    }).toEqual({
      zswap: '2beacb32905e6033722884bd597034ab8f260fa54fb59d49a40ebff8db4a6f76',
      dust: '93d9f7becac7ac27bff24c70084866e9578964aee47bcb34ef2ef8a0e009d8c2',
      night: '5542af354abce65485d9900412ff22c09d8432834decf71b44c4c45f3af9d355'
    });

    // The unlock purpose's string is itself a key-derivation separator, so its value is asserted apart from the constant.
    // The literal below is copied from the identity package's independently derived vector table, not read off this code.
    expect(Purposes.Unlock).toBe('unlock');
    expect(toHex(identity.authority(Purposes.Unlock, 0))).toBe(
      '5a719b65a308a86f473253e0448a0eff6c71b34a2fee8ec81d51522f17c83b2a'
    );
  });

  it('§1b.2 — THE RELEASED KEY: this company opens with the same key it opened with', () => {
    // Level two: the released key, which moves with the unlock salt, parent index, company or HKDF, and nothing else here does.
    expect(toHex(unlockKeyFor(identityFromWords(TEST_MNEMONIC), vectorAsk()))).toBe(
      'b2e1858f692ed5c79a443028de9a94cc7ff2414c22b94bc3316c76fb11df5b05'
    );
  });

  it("§1b.3 — THE PAYSLIP KEYPAIR: the key an employee's payslip actually opens with", () => {
    // Level three: the whole path, red alone when payroll's own expansion moved, with §1b.1 or §1b.2 when the identity package did.
    expect(payslipKeypairForWallet(TEST_MNEMONIC, VECTOR_COMPANY, ORIGIN)).toEqual({
      secret: '7dfcd1ab31857dfda6434255ef38c4af7237a34d157726b79fcf0c12b39c4527',
      publicKey: 'ab1419b283641c5136f6652de36b4c6cb182224e65b48bfaf7f8aa3082f4a451'
    });

    // RED WHEN a reader of labels folds case: a label has one spelling, so the other opens nothing.
    expect(() =>
      // @ts-expect-error a label in upper case is no label: the invalid input this refusal is about
      payslipKeypairForWallet(TEST_MNEMONIC, VECTOR_COMPANY.toUpperCase(), ORIGIN)
    ).toThrow();

    // The array spelling production callers pass; a shape covered, not a guard (a broken join throws rather than deriving).
    expect(payslipKeypairForWallet(TEST_MNEMONIC.split(' '), VECTOR_COMPANY, ORIGIN).secret).toBe(
      '7dfcd1ab31857dfda6434255ef38c4af7237a34d157726b79fcf0c12b39c4527'
    );
  });

  it('§1b.4 — THE TWO RECORDED VALUES MEET: literal in, literal out, no live recompute', () => {
    // RED WHEN payroll's own payslip salt moves, or §1b.3 is re-pinned without re-deriving: neither side here is recomputed.
    expect(payslipKeypairFrom(fromHex('b2e1858f692ed5c79a443028de9a94cc7ff2414c22b94bc3316c76fb11df5b05'))).toEqual({
      secret: '7dfcd1ab31857dfda6434255ef38c4af7237a34d157726b79fcf0c12b39c4527',
      publicKey: 'ab1419b283641c5136f6652de36b4c6cb182224e65b48bfaf7f8aa3082f4a451'
    });

    // The relation the product path holds, kept as executing documentation: it detects nothing, so nothing above may be dropped for it.
    expect(payslipKeypairFrom(unlockKeyFor(identityFromWords(TEST_MNEMONIC), vectorAsk()))).toEqual(
      payslipKeypairForWallet(TEST_MNEMONIC, VECTOR_COMPANY, ORIGIN)
    );
  });
});
