/** The codes two people compare: each a pure function of what it stands for, so any client works out the same one; wide enough
 * that nobody can make a second value share it; and never an input to a key. */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { sampleContractAddress } from '@midnightntwrk/ledger-v9';
import { TEST_MNEMONIC } from '@midnightntwrk/testkit-js';
import { sha256 } from '@noble/hashes/sha2.js';
import { describe, expect, it } from 'vitest';

import { addressFor } from '../index.js';
import { identityFromWords } from '../keys/derivation.js';
import { NETWORK } from '../wallet/network.js';
import { type AccountAddress, type CompanyLabel, readAccountAddress, readCompanyLabel } from './company-label.js';
import { addressFingerprint, companyFingerprint, FingerprintError, tidyFingerprint } from './fingerprint.js';
import type { UnlockRequest } from './request.js';
import { parseAsk } from './request.js';
import { unlockKeyFor } from './unlock.js';

const accountAt = (address: string): AccountAddress => readAccountAddress(address)!;
const labelOf = (address: string): CompanyLabel => readCompanyLabel(`co_${address}`)!;
const ADDRESS_A = accountAt('dbe119a304f8e7ea882353435c1d536cf2faf4298236a9aae77670e750af65c8');
const ADDRESS_B = accountAt('54ef954a25aefff8e1675af10a852ef29d5de5c63a51b64b978bf7bd0eaeca4e');
const CO_A = labelOf(`${'1'.repeat(8)}${ADDRESS_A.slice(8)}`);
const CO_B = labelOf(`${'2'.repeat(8)}${ADDRESS_B.slice(8)}`);
/** The code of a pair of any strings, as a caller that checks no types would ask for it. */
const codeOf = (label: string, account: string): unknown =>
  Reflect.apply(companyFingerprint, undefined, [label, account]);
const A = 'https://payroll-a.example';
const NOW = 1_755_000_000_000;
const identity = identityFromWords(TEST_MNEMONIC);

const askFor = (company: string): UnlockRequest => {
  const ask = parseAsk(
    {
      schema: 'midnight-identity/disclosure-request/v1',
      kind: 'unlock',
      requester: { name: 'Payroll A', rdns: 'example.payroll-a' },
      purpose: 'So we can show you your payslips.',
      company,
      nonce: 'n1',
      expiresAt: NOW + 60_000
    },
    A,
    NOW
  );
  if (ask.kind !== 'unlock') throw new Error('that is no unlock ask');
  return ask;
};

const hex = (b: Uint8Array): string => Buffer.from(b).toString('hex');

describe('IT IS A RENDERING OF THE LABEL AND THE ACCOUNT TOGETHER, AND OF NOTHING ELSE', () => {
  it('TWO CLIENTS COMPUTE THE SAME FINGERPRINT FROM THE SAME PAIR', () => {
    /* Worked out again here from the domain, the hash and the alphabet written out, as another client would.
     * RED WHEN: the domain, the order or separator of label and account, the alphabet or the width changes. */
    const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
    const independent = (label: string, account: string): string => {
      const digest = sha256(
        new TextEncoder().encode(`midnight-identity/company-fingerprint/v2/${label}/${account.toLowerCase()}`)
      );
      let bits = 0n;
      for (let i = 0; i < 13; i += 1) bits = (bits << 8n) | BigInt(digest[i]!);
      bits >>= 4n;
      const out: string[] = [];
      for (let i = 0; i < 20; i += 1) {
        out.unshift(ALPHABET[Number(bits & 31n)]!);
        bits >>= 5n;
      }
      return [0, 4, 8, 12, 16].map((i) => out.slice(i, i + 4).join('')).join('-');
    };

    let checked = 0;
    for (let i = 0; i < 50; i += 1) {
      const label = labelOf(sampleContractAddress());
      const account = accountAt(sampleContractAddress());
      expect(companyFingerprint(label, account), label).toBe(independent(label, account));
      checked += 1;
    }
    expect(checked).toBe(50);

    /* And the recorded values for the two companies the screens are tested
     * with, so a change to any part of this is a diff somebody has to explain. */
    expect(companyFingerprint(CO_A, ADDRESS_A)).toBe('1RMG-DWB5-QF84-YXAS-X3T1');
    expect(companyFingerprint(CO_B, ADDRESS_B)).toBe('NJTE-0KNH-Q1WT-8GAE-5PPS');
  });

  it("THE SAME LABEL ON ANOTHER ACCOUNT IS ANOTHER FINGERPRINT, SO ONE COMPANY CANNOT WEAR ANOTHER'S", () => {
    /* RED WHEN: the account is left out of what is rendered. */
    expect(companyFingerprint(CO_A, ADDRESS_B)).not.toBe(companyFingerprint(CO_A, ADDRESS_A));
    /* RED WHEN: the label is left out of what is rendered. */
    expect(companyFingerprint(CO_B, ADDRESS_A)).not.toBe(companyFingerprint(CO_A, ADDRESS_A));
  });

  it('TWO LABELS, OR TWO ACCOUNTS, DIFFERING IN ONE CHARACTER DO NOT SHARE ONE', () => {
    /* RED WHEN: a value one character away renders a code that is the same, or nearly. */
    const seen = new Set<string>([companyFingerprint(CO_A, ADDRESS_A)]);
    let checked = 0;
    for (let at = 0; at < 64; at += 1) {
      for (const digit of '0123456789abcdef') {
        if (ADDRESS_A[at] === digit) continue;
        const near = `${ADDRESS_A.slice(0, at)}${digit}${ADDRESS_A.slice(at + 1)}`;
        for (const print of [companyFingerprint(CO_A, accountAt(near)), companyFingerprint(labelOf(near), ADDRESS_A)]) {
          expect(seen.has(print), `${near} collided`).toBe(false);
          seen.add(print);
          checked += 1;
        }
      }
    }
    expect(checked).toBe(2 * 64 * 15);
    expect(seen.size).toBe(2 * 64 * 15 + 1);
  });

  it('IS THE SAME FOR BOTH SPELLINGS OF ONE ACCOUNT, AND A LABEL HAS ONLY ONE', () => {
    expect(codeOf(CO_A, ADDRESS_A.toUpperCase())).toBe(companyFingerprint(CO_A, ADDRESS_A));
    /* RED WHEN: the label is folded rather than refused. */
    expect(() => codeOf(CO_A.toUpperCase(), ADDRESS_A)).toThrow(FingerprintError);
  });

  it('IS TWENTY SYMBOLS OF A THIRTY-TWO SYMBOL ALPHABET — ONE HUNDRED BITS', () => {
    /* RED WHEN: the code is made shorter: nothing commits to one before it is shown, so the width is all a forger must beat. */
    const print = companyFingerprint(CO_A, ADDRESS_A);
    expect(print).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){4}$/u);
    expect(print.replace(/-/gu, '')).toHaveLength(20);
    for (let i = 0; i < 200; i += 1) {
      expect(companyFingerprint(labelOf(sampleContractAddress()), accountAt(sampleContractAddress()))).not.toMatch(
        /[ILOU]/u
      );
    }
  });

  it('refuses a label where the account belongs and an address where the label belongs, rather than rendering either', () => {
    /* RED WHEN: either reader accepts the other's shape, or anything malformed, and a person compares a code of nothing. */
    for (const bad of ['', 'payroll-a', ADDRESS_A, CO_A.slice(0, 66), `${CO_A}0`, `0x${ADDRESS_A}`]) {
      expect(() => codeOf(bad, ADDRESS_A), bad).toThrow(FingerprintError);
    }
    for (const bad of [
      '',
      CO_A,
      ADDRESS_A.slice(0, 63),
      `${ADDRESS_A}0`,
      `0x${ADDRESS_A}`,
      ADDRESS_A.replace('d', 'g')
    ]) {
      expect(() => codeOf(CO_A, bad), bad).toThrow(FingerprintError);
    }
  });
});

describe('AND IT IS NEVER AN INPUT TO THE KEY', () => {
  it('THE DERIVATION DOES NOT IMPORT IT, AND THE SOURCE SAYS SO', () => {
    /* RED WHEN: the key is derived from the code, which is shorter and reads better, and holds a hundred bits. */
    const source = readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'unlock.ts'), 'utf8');
    expect(source).not.toContain('fingerprint');
    expect(source).not.toContain('companyFingerprint');
  });

  it('and the released bytes are unchanged by any of this', () => {
    /* The keys for these two labels, recorded from an independent walk of
     * the derivation: if the fingerprint ever reached the derivation these move. */
    expect(hex(unlockKeyFor(identity, askFor(CO_A)))).toBe(
      '347b798eae3ae0772f06e919328963fbd56fac95fb3062eb8d6c3880e6d408c9'
    );
    expect(hex(unlockKeyFor(identity, askFor(CO_B)))).toBe(
      'c681c227b3601a75ac543579ee6eb50708e6ae777009c4ff028ce9475e629a6e'
    );
  });
});

describe('THE CODE FOR A RECEIVING ADDRESS', () => {
  /** Real shielded addresses, out of the wallet's own derivation. */
  const shielded = (account: number): string => addressFor(identity.moneyAt(account).zswap, NETWORK).bech32;

  it('TWO DIFFERENT ADDRESSES NEVER RENDER THE SAME CODE', () => {
    /* RED WHEN: a second address renders the code of the first, so a swapped one passes every comparison. Two families: the
     * wallet's own neighbouring accounts, and addresses one character apart. */
    const seen = new Map<string, string>();
    const distinct = (address: string): void => {
      const code = addressFingerprint(address);
      const already = seen.get(code);
      expect(
        already === undefined || already === address,
        `${address} renders the same code as ${String(already)}`
      ).toBe(true);
      seen.set(code, address);
    };

    /* Every wallet this interface offers, which is where a wrong-by-one-slot
     * address comes from. */
    for (let account = 2; account <= 9; account += 1) distinct(shielded(account));

    /* And a near-miss walk over one of them: change one character, get an
     * unrelated code rather than a nearly-identical one. */
    const one = shielded(2);
    let checked = 0;
    for (let at = one.length - 20; at < one.length; at += 1) {
      for (const c of 'acdefghjklmnpqrstuvwxyz023456789') {
        if (one[at] === c) continue;
        distinct(`${one.slice(0, at)}${c}${one.slice(at + 1)}`);
        checked += 1;
      }
    }
    expect(checked).toBeGreaterThan(600);
    expect(seen.size).toBe(checked + 8);
  });

  it('BOTH SIDES COMPUTE IT THE SAME WAY, FROM THE ADDRESS AND FROM NOTHING ELSE', () => {
    /* RED WHEN: the domain, the alphabet or the width moves: both sides read one constant, so they would move together and
     * nobody would see a mismatch. */
    const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
    const independent = (address: string): string => {
      const digest = sha256(
        new TextEncoder().encode(`midnight-identity/receiving-address-fingerprint/v1/${address.toLowerCase()}`)
      );
      let bits = 0n;
      for (let i = 0; i < 13; i += 1) bits = (bits << 8n) | BigInt(digest[i]!);
      bits >>= 4n;
      const out: string[] = [];
      for (let i = 0; i < 20; i += 1) {
        out.unshift(ALPHABET[Number(bits & 31n)]!);
        bits >>= 5n;
      }
      return [0, 4, 8, 12, 16].map((i) => out.slice(i, i + 4).join('')).join('-');
    };
    for (let account = 2; account <= 6; account += 1) {
      const address = shielded(account);
      expect(addressFingerprint(address), address).toBe(independent(address));
    }
  });

  it('IS THE SAME SHAPE AS THE COMPANY ONE, AND IS NOT THE SAME STRING', () => {
    /* RED WHEN: the two kinds share a domain, so one code means a company and an address. */
    const address = shielded(2);
    expect(addressFingerprint(address)).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){4}$/u);
    expect(addressFingerprint(address).replace(/-/gu, '')).toHaveLength(20);
    const bothWays = `${CO_A}/${ADDRESS_A}`;
    expect(addressFingerprint(bothWays)).not.toBe(companyFingerprint(CO_A, ADDRESS_A));
  });

  it('refuses anything that is not an address, rather than rendering it', () => {
    /* RED WHEN: a string that is no address is rendered into a code somebody would compare and believe. */
    for (const bad of ['', 'nowhere', CO_A.slice(0, 39), `mn_shield addr_${CO_A}`, `mn_shield-addr_${CO_A}\n`]) {
      expect(() => addressFingerprint(bad), JSON.stringify(bad)).toThrow(FingerprintError);
    }
  });
});

describe('a code as somebody pasted it', () => {
  const shielded = (account: number): string => addressFor(identity.moneyAt(account).zswap, NETWORK).bech32;

  it('THE SPELLINGS OF ONE CODE ARE ONE CODE, AND A HALF-CODE IS NOT A CODE', () => {
    /* RED WHEN: a stray space or a lost separator reads as another code, and an admin learns to click past a mismatch. */
    const code = addressFingerprint(shielded(2));
    const bare = code.replace(/-/gu, '');
    for (const spelling of [
      code,
      ` ${code} `,
      `${code}\n`,
      code.toLowerCase(),
      bare,
      bare.toLowerCase(),
      code.replace(/-/gu, ' '),
      `"${code}"`
    ]) {
      expect(tidyFingerprint(spelling), JSON.stringify(spelling)).toBe(code);
    }

    /* And what is NOT one comes back null, so a screen can say so while the
     * person is still standing in front of it. */
    for (const bad of [
      '',
      'not a code',
      bare.slice(0, 19),
      `${bare}Z`,
      bare.replace(/[0-9A-Z]$/u, 'I'),
      bare.replace(/[0-9A-Z]$/u, 'U')
    ]) {
      expect(tidyFingerprint(bad), JSON.stringify(bad)).toBeNull();
    }
  });
});
