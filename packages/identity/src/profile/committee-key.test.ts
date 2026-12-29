import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { signatureVerifyingKey, signData, signingKeyFromBip340, verifySignature } from '@midnightntwrk/ledger-v9';
import { TEST_MNEMONIC } from '@midnightntwrk/testkit-js';
import { schnorr } from '@noble/curves/secp256k1.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { mnemonicToSeedSync } from '@scure/bip39';
import { describe, expect, it } from 'vitest';

import { identityFromWords, Purposes } from '../keys/derivation.js';
import { CommitteeKeyError, committeeKeyFor, committeeSigningKeyFor, readCommitteeKey } from './committee-key.js';
import type { CompanyLabel } from './company-label.js';
import { readCompanyLabel } from './company-label.js';

/* The committee key, checked against a walk that shares no code with the wallet. */
const labelled = (text: string): CompanyLabel => {
  const label = readCompanyLabel(text);
  if (label === null) throw new Error(`${text} is no company's label`);
  return label;
};
/* Two companies' labels, and the account address the first used to be derived from. */
const ADDRESS_A = 'dbe119a304f8e7ea882353435c1d536cf2faf4298236a9aae77670e750af65c8';
const CO_A = labelled(`co_${ADDRESS_A}`);
const CO_B = labelled('co_54ef954a25aefff8e1675af10a852ef29d5de5c63a51b64b978bf7bd0eaeca4e');
const hex = (b: Uint8Array): string => Buffer.from(b).toString('hex');
const text = (s: string) => new TextEncoder().encode(s);
const identity = identityFromWords(TEST_MNEMONIC);

/** The key at SLIP-0021's m / "midnight-identity" / purpose / index, by node's own HMAC. */
const authority = (purpose: string, index: number): Uint8Array => {
  let node = createHmac('sha512', 'Symmetric key seed').update(mnemonicToSeedSync(TEST_MNEMONIC)).digest();
  for (const label of ['midnight-identity', purpose, String(index)]) {
    node = createHmac('sha512', node.subarray(0, 32)).update(`\0${label}`).digest();
  }
  return new Uint8Array(node.subarray(32));
};
const independentSecret = (company: string): Uint8Array =>
  hkdf(sha256, authority('maintenance', 0), text('midnight-identity/vault-committee/v2'), text(company), 32);
const independentUnlock = (company: string): Uint8Array =>
  hkdf(sha256, authority('unlock', 0), text('midnight-identity/unlock/v3'), text(company), 32);
const independentRecordsSeed = (company: string): Uint8Array =>
  hkdf(
    sha256,
    independentUnlock(company),
    text('confidential-accounts/company-records-wrapping/v1'),
    new Uint8Array(0),
    32
  );

/** The key asked for by any string, as a caller that checks no types would ask. */
const keyOfAnything = (label: string): unknown => Reflect.apply(committeeKeyFor, undefined, [identity, label]);

describe('THE COMMITTEE KEY', () => {
  it("is the BIP-340 key of an expansion of its own parent under the company's label, byte for byte", () => {
    /* RED WHEN: the salt is not `v2`, the input is not the whole label as written, or the parent moves. */
    const secret = independentSecret(CO_A);
    expect(committeeSigningKeyFor(identity, CO_A)).toEqual({ tag: 'schnorr', value: hex(secret) });
    expect(committeeKeyFor(identity, CO_A)).toEqual({ tag: 'schnorr', value: hex(schnorr.getPublicKey(secret)) });
  });

  it('is one key per company, has one spelling, and is the same after a rebuild from the words', () => {
    expect(committeeKeyFor(identity, CO_A).value).not.toBe(committeeKeyFor(identity, CO_B).value);
    /* RED WHEN: the reader folds case, so an upper-case label derives a key. */
    expect(() => keyOfAnything(CO_A.toUpperCase())).toThrow(CommitteeKeyError);
    const again = identityFromWords(TEST_MNEMONIC);
    expect(committeeKeyFor(again, CO_A)).toEqual(committeeKeyFor(identity, CO_A));
  });

  it('SHARES NO PARENT WITH ANY KEY A PAGE IS GIVEN: not the unlock key, not the keyring parent, not the records key', () => {
    const secret = committeeSigningKeyFor(identity, CO_A).value;
    expect(secret).toBe(hex(independentSecret(CO_A)));
    expect(hex(identity.authority(Purposes.Maintenance, 0))).toBe(hex(authority('maintenance', 0)));
    for (const other of [
      hex(independentUnlock(CO_A)),
      hex(independentRecordsSeed(CO_A)),
      hex(authority('unlock', 0)),
      hex(authority('keyring', 0)),
      hex(hkdf(sha256, authority('unlock', 0), text('midnight-identity/vault-committee/v2'), text(CO_A), 32))
    ]) {
      expect(other).not.toBe(secret);
    }
    /* And the parent is the maintenance purpose in the code itself, not a copy. */
    const source = readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'committee-key.ts'), 'utf8');
    const body = source.slice(source.indexOf('export function committeeSigningKeyFor'));
    const code = body.slice(0, body.indexOf('\n}')).replace(/\/\*[\s\S]*?\*\//gu, '');
    expect(code).toContain('Purposes.Maintenance');
    expect(code).not.toContain('Purposes.Unlock');
    expect(code).not.toContain('Purposes.Keyring');
  });

  it("IS THE LEDGER'S OWN BIP-340 KEY: the ledger reads the secret and derives the same public half", () => {
    const secret = committeeSigningKeyFor(identity, CO_A);
    /* The ledger may keep the secret's negative, which has the same public half, so only that half is compared. */
    const asTheLedgerKeepsIt = signingKeyFromBip340(Buffer.from(secret.value, 'hex'));
    expect(signatureVerifyingKey(asTheLedgerKeepsIt)).toEqual(committeeKeyFor(identity, CO_A));
    expect(signatureVerifyingKey(secret)).toEqual(committeeKeyFor(identity, CO_A));
  });

  it('LOADS NO WEBASSEMBLY: the ledger is reached for types only, so a page can read a committee key', () => {
    const source = readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'committee-key.ts'), 'utf8');
    const imports = source.split('\n').filter((l) => /^import /u.test(l) && l.includes('ledger-v9'));
    expect(imports.length).toBeGreaterThan(0);
    expect(imports.every((l) => l.startsWith('import type '))).toBe(true);
  });

  it('signs what the ledger checks against the public half', () => {
    const data = text('midnight:contract-update:example');
    const signature = signData(committeeSigningKeyFor(identity, CO_A), data);
    expect(verifySignature(committeeKeyFor(identity, CO_A), data, signature)).toBe(true);
    expect(verifySignature(committeeKeyFor(identity, CO_B), data, signature)).toBe(false);
  });

  it("refuses anything that is not a company's label - an account's address first of all - and derives nothing", () => {
    /* RED WHEN: the reader accepts a bare address, a label with anything around it, or a zero label. */
    for (const bad of [
      '',
      ADDRESS_A,
      ADDRESS_A.toUpperCase(),
      CO_A.slice(1),
      `${CO_A} `,
      ` ${CO_A}`,
      `co_${'0'.repeat(64)}`,
      `CO_${ADDRESS_A}`,
      `co_${ADDRESS_A}00`,
      'g'.repeat(64)
    ]) {
      expect(() => keyOfAnything(bad)).toThrow(CommitteeKeyError);
    }
  });

  it("NO KEY IS DERIVED FROM AN ADDRESS ANY MORE: the label's key is not the key the old derivation gave its address", () => {
    /* RED WHEN: the salt goes back to `v1`, or the prefix is stripped before the expansion. */
    const fromAddress = hkdf(
      sha256,
      authority('maintenance', 0),
      text('midnight-identity/vault-committee/v1'),
      text(ADDRESS_A),
      32
    );
    const fromAddressNewSalt = hkdf(
      sha256,
      authority('maintenance', 0),
      text('midnight-identity/vault-committee/v2'),
      text(ADDRESS_A),
      32
    );
    const mine = committeeSigningKeyFor(identity, CO_A).value;
    expect(mine).not.toBe(hex(fromAddress));
    expect(mine).not.toBe(hex(fromAddressNewSalt));
  });

  it('a committee key read off a wire is a schnorr key of thirty-two bytes and nothing else', () => {
    const key = committeeKeyFor(identity, CO_A);
    expect(readCommitteeKey(key)).toEqual(key);
    expect(readCommitteeKey({ ...key })).toEqual(key);
    expect(readCommitteeKey(null)).toBeNull();
    expect(readCommitteeKey(key.value)).toBeNull();
    expect(readCommitteeKey({ ...key, tag: 'ecdsa' })).toBeNull();
    expect(readCommitteeKey({ ...key, value: key.value.toUpperCase() })).toBeNull();
    expect(readCommitteeKey({ ...key, value: key.value.slice(2) })).toBeNull();
    expect(readCommitteeKey({ ...key, value: `${key.value}00` })).toBeNull();
  });
});
