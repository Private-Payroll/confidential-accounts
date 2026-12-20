import { TEST_MNEMONIC } from '@midnightntwrk/testkit-js';
import { identityFromWords } from 'midnight-identity/keys/derivation';
import { companyLabelOf, readAccountAddress } from 'midnight-identity/profile/company-label';
import { COPY_CELLS, type KeyringRequest, SEALED_SECRET_BYTES } from 'midnight-identity/profile/request';
import { seatKeysFor } from 'midnight-identity/profile/seat-keys';
import { describe, expect, it } from 'vitest';

import type { Keyring } from '../../../../packages/web-shared/src/keyring-blob.js';
import { ownCopyAmong, releasedCopyOpener } from '../../../../packages/web-shared/src/own-copy-opened.js';
import { SavedKeysDidNotOpen } from '../../../../packages/web-shared/src/saved-keys-refused.js';
import { type Hex, toHex } from '../../../../src/core/crypto.js';
import {
  SEALED_KEY_BYTES,
  sealingKeyPairOf,
  sealPayKeyTo,
  sealSecretCopy,
  SECRET_COPY_CELLS
} from '../../../../src/midnight/on-chain-seal.js';
import { forgetWatched, refuseIfItCarriesASecret, SecretWouldCross } from './nothing-secret-crosses.js';
import { ownCopyOpenerFor } from './own-copy-opener.js';
import { readFor } from './read-for-the-page.js';

const CO = companyLabelOf(new Uint8Array(32).fill(7));
const identity = identityFromWords(TEST_MNEMONIC);
const VAULT = 'ab'.repeat(32) as Hex;
const SECRET = `${'5e'.repeat(31)}00` as Hex;
const LEAF = 'c1'.repeat(32) as Hex;
/* The key seat 3 publishes: its sealing seed's own key pair, derived per company and per seat. */
const published = (n: number) => sealingKeyPairOf(seatKeysFor(identity, CO, n).sealingSeed).publicKey;
const copyFor = (n: number, reader: Hex = LEAF) =>
  sealSecretCopy({ vault: VAULT, secret: SECRET, reader, sealingKey: published(n) });

describe("the wallet opens its seat's copy of a vault's secret and gives out only the secret", () => {
  it('opens a copy sealed to the key this seat publishes, for this seat and vault only', () => {
    const open = ownCopyOpenerFor(identity, CO, 3, LEAF);
    /* RED WHEN: the opener derives any key but this seat's own sealing key, so its copy on the chain does not open. */
    expect(open(VAULT, copyFor(3))).toBe(SECRET);
    /* RED WHEN: a copy sealed to another seat's key, or to this key for another seat's leaf or vault, opens here. */
    expect(open(VAULT, copyFor(4))).toBeNull();
    expect(open(VAULT, copyFor(3, 'c2'.repeat(32) as Hex))).toBeNull();
    expect(open('cd'.repeat(32) as Hex, copyFor(3))).toBeNull();
  });

  it("finds this seat's copy among a run's copies by its leaf, and opens nothing where the device holds no opener", () => {
    const me = { signerId: LEAF.toUpperCase(), ownCopy: ownCopyOpenerFor(identity, CO, 3, LEAF) };
    const hex = (parts: Uint8Array[]) => parts.map((p) => Buffer.from(p).toString('hex'));
    const copies = [
      { reader: 'c2'.repeat(32), parts: hex(copyFor(4, 'c2'.repeat(32) as Hex)) },
      { reader: LEAF, parts: hex(copyFor(3)) }
    ];
    /* RED WHEN: the copy is picked by anything but this seat's leaf, or the page, which holds no opener, opens one. */
    expect(ownCopyAmong(me, VAULT, copies)).toBe(SECRET);
    expect(ownCopyAmong({ signerId: LEAF }, VAULT, copies)).toBeNull();
  });
});

const hexOf = (parts: Uint8Array[]): string[] => parts.map(toHex);
/* Saved keys holding seat 3 of the company, as this wallet made it from its words. */
const savedSeat3: Keyring = {
  accounts: {
    acc_a: {
      signerId: 'sgn_a',
      signingSecret: toHex(seatKeysFor(identity, CO, 3).signingSecret),
      wrappingSecret: toHex(seatKeysFor(identity, CO, 3).wrappingSecret),
      blinding: '0b'.repeat(32),
      scope: '5c'.repeat(32),
      seat: 3
    }
  }
};
const asked = (copies: KeyringRequest['copies']) => ({
  requester: { origin: 'https://app.example', name: 'App', rdns: 'example.app' },
  person: 'usr_a',
  company: CO,
  copies
});
const NOTHING_UNREAD = { unread: () => [], readOnly: false };

describe("the wallet's release carries each vault's secret opened from the seat's own copy the page handed in", () => {
  it('gives vault to secret for a copy sealed to its seat, and leaves out one sealed to another seat', () => {
    const other = 'cd'.repeat(32);
    const copies = [
      { vault: VAULT, reader: LEAF, parts: hexOf(copyFor(3)) },
      { vault: other, reader: LEAF, parts: hexOf(copyFor(4)) }
    ];
    /* RED WHEN: the release leaves the opened copy out, or opens one sealed to a seat this wallet does not hold. */
    expect(readFor(identity, asked(copies), savedSeat3, NOTHING_UNREAD).copies).toEqual({ [VAULT]: SECRET });
    /* RED WHEN: a release for an ask that handed no copies in carries a copies field at all. */
    expect(readFor(identity, asked(undefined), savedSeat3, NOTHING_UNREAD)).not.toHaveProperty('copies');
  });

  it("reads the copy's cells as the vault keeps them", () => {
    /* RED WHEN: the ask's cell count drifts from the cells the vault writes a copy in. */
    expect(COPY_CELLS).toBe(SECRET_COPY_CELLS);
  });
});

describe("the wallet's release carries each pay key opened from the seat's own copy the page handed in", () => {
  const ACCOUNT = 'ac'.repeat(32) as Hex;
  const KEY = `${'4d'.repeat(31)}00` as Hex;
  const payKeyCopyFor = (n: number, account: Hex = ACCOUNT) =>
    toHex(sealPayKeyTo({ account, seat: LEAF, key: KEY, sealingKey: published(n) }));
  const askedPayKeys = (payKeyCopies: KeyringRequest['payKeyCopies'], account: string | null = ACCOUNT) => ({
    ...asked(undefined),
    account: account === null ? null : readAccountAddress(account),
    payKeyCopies
  });

  it('gives copy to key for a copy sealed to its seat at the account, and leaves out any other', () => {
    const mine = payKeyCopyFor(3);
    const copies = [mine, payKeyCopyFor(4), payKeyCopyFor(3, 'cd'.repeat(32) as Hex)].map((sealed) => ({
      seat: LEAF,
      sealed
    }));
    /* RED WHEN: the release leaves the opened key out, or opens one sealed to another seat or at another account. */
    expect(readFor(identity, askedPayKeys(copies), savedSeat3, NOTHING_UNREAD).payKeys).toEqual({ [mine]: KEY });
    /* RED WHEN: a release for an ask with no pay-key copies, or no account, carries a pay keys field at all. */
    expect(readFor(identity, askedPayKeys(undefined), savedSeat3, NOTHING_UNREAD)).not.toHaveProperty('payKeys');
    expect(readFor(identity, askedPayKeys(copies, null), savedSeat3, NOTHING_UNREAD)).not.toHaveProperty('payKeys');
  });

  it('reads a sealed pay key at the length the chain keeps it', () => {
    /* RED WHEN: the ask's sealed length drifts from the length a pay key is sealed to a seat at. */
    expect(SEALED_SECRET_BYTES).toBe(SEALED_KEY_BYTES);
  });
});

describe('the page opens a copy only through what its wallet released for the very cells it asked', () => {
  const copies = [{ vault: VAULT, reader: LEAF, parts: hexOf(copyFor(3)) }];

  it('gives the released secret for the cells asked, and nothing for other cells or another vault', () => {
    const open = releasedCopyOpener(copies, { [VAULT]: SECRET });
    /* RED WHEN: the page's opener answers for cells or a vault it did not hand its wallet. */
    expect(open(VAULT, copyFor(3))).toBe(SECRET);
    expect(open(VAULT, copyFor(4))).toBeNull();
    expect(open('cd'.repeat(32), copyFor(3))).toBeNull();
  });

  it('refuses a release naming a vault the page did not ask', () => {
    /* RED WHEN: a secret for a vault the page never asked about is taken in. */
    expect(() => releasedCopyOpener(copies, { [VAULT]: SECRET, ['cd'.repeat(32)]: SECRET })).toThrow(
      SavedKeysDidNotOpen
    );
  });
});

describe("the wallet's last check refuses an answer carrying the seat's sealing secret it derived", () => {
  it('refuses the sealing seed and the sealing secret key once an opener is made, and nothing else', () => {
    forgetWatched();
    ownCopyOpenerFor(identity, CO, 3, LEAF);
    const seed = seatKeysFor(identity, CO, 3).sealingSeed;
    /* RED WHEN: an answer carrying the seat's sealing seed or its secret key would leave the wallet. */
    expect(() => refuseIfItCarriesASecret({ copies: { [VAULT]: toHex(seed) } })).toThrow(SecretWouldCross);
    expect(() => refuseIfItCarriesASecret({ key: toHex(sealingKeyPairOf(seed).secretKey) })).toThrow(SecretWouldCross);
    expect(() => refuseIfItCarriesASecret({ copies: { [VAULT]: SECRET } })).not.toThrow();
    forgetWatched();
  });
});
