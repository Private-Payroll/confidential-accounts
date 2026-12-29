import { x25519 } from '@noble/curves/ed25519.js';
import { identityFromSecret, newSecret } from 'midnight-identity/keys/derivation';
import { drawCompanyLabel } from 'midnight-identity/profile/company-label';
import type { KeyringRequest } from 'midnight-identity/profile/request';
import { keyringHolderFor, keyringKeyFor, readKeysRead } from 'midnight-identity/profile/unlock';
import { fromHex, randomBytes, seal, toHex, wrapKey } from 'vaults-core/core/crypto.js';
import { inboxPublicKey } from 'vaults-core/core/sealed-records.js';
import {
  type Keyring,
  metadataFrom,
  openKeyring,
  type SavedCreation,
  sealedDigestOf,
  sealKeyring
} from 'vaults-web-shared/keyring-blob.js';
import { describe, expect, it } from 'vitest';

import { foundTheCompanyInTheWallet } from './found-company.js';
import { SavedKeysRefused } from './held-keyring.js';
import type { KeyringMark, KeyringMarks } from './keyring-marks.js';
import { keysReadForThePage } from './read-for-the-page.js';
import { keyringSealKeyFor } from './seal-key.js';

/* What the wallet hands a page of the saved keys: public halves, believed viewing keys and the parts that open nothing,
 * with the asked creation changes sealed again; never a key that signs, opens the saved keys or proves. */
const PAGE = 'https://app.payroll.example';
const secret = newSecret();
const identity = identityFromSecret(secret);
const SEAT = {
  signerId: 'sig_1',
  signingSecret: '11'.repeat(32),
  wrappingSecret: '22'.repeat(32),
  blinding: '33'.repeat(32),
  scope: '44'.repeat(32)
};
const VIEWING = toHex(randomBytes(32));
const ask = (over: Partial<KeyringRequest> = {}): KeyringRequest =>
  ({
    schema: 'midnight-identity/disclosure-request/v1',
    kind: 'keyring',
    requester: { origin: PAGE, name: 'Payroll', rdns: 'example.payroll' },
    purpose: 'x',
    nonce: 'k1',
    expiresAt: Date.now() + 600_000,
    person: 'usr_a',
    signedInAs: null,
    company: null,
    account: null,
    drawLabel: false,
    ...over
  }) as KeyringRequest;
const KEY = toHex(keyringSealKeyFor(identity, ask()));
const marks = (): KeyringMarks => {
  const seen = new Map<string, KeyringMark>();
  return {
    markOf: (p) => seen.get(p) ?? null,
    raise: (p, m) => {
      seen.set(p, m);
    }
  };
};
const FOUNDED = await foundTheCompanyInTheWallet({
  identity,
  label: drawCompanyLabel(),
  marks: marks(),
  request: ask({
    drawLabel: true,
    founding: { name: 'Acme Ltd', signer: { name: 'Priya', role: 'admin' } },
    keyring: { sealed: null, version: 0 }
  })
});
const keptByTheFounding = (): SavedCreation => {
  const kept = openKeyring(FOUNDED.sealed, KEY).keyring.creations?.[FOUNDED.accountId];
  if (kept === undefined) throw new Error('the founding kept no creation');
  return kept;
};
const creation = (accountId: string, signed: boolean): SavedCreation => ({
  ...keptByTheFounding(),
  accountId,
  made: true,
  signed: signed ? [{ tx: 'x', signature: { tag: 'schnorr', value: 'aa'.repeat(64) } }] : null
});
const held = (): Keyring => ({
  accounts: { acc_A: SEAT },
  creations: { acc_U: creation('acc_U', false), acc_S: creation('acc_S', true) }
});
const handedIn = (k: Keyring) => ({ sealed: sealKeyring(k, KEY).sealed, version: 4 });
const served = () => [
  {
    accountId: 'acc_A',
    inboxPublicKey: inboxPublicKey(VIEWING, 'acc_A'),
    wrappedKeys: [{ signerId: 'sig_1', ...wrapKey(VIEWING, toHex(x25519.getPublicKey(fromHex(SEAT.wrappingSecret)))) }]
  }
];
const secretsOf = (k: Keyring): string[] =>
  Object.values(k.accounts).flatMap((s) => [s.signingSecret, s.wrappingSecret, s.blinding]);

describe('THE PAGE IS GIVEN NOTHING SECRET OF THE SAVED KEYS', () => {
  it("answers with the seat's public halves, the believed viewing key, the metadata and its public name, and no secret", () => {
    const read = keysReadForThePage({
      identity,
      request: ask({ keyring: handedIn(held()), served: served() }),
      marks: marks()
    })!.read;
    expect(Object.keys(read.seats)).toEqual(['acc_A']);
    expect(read.viewing).toEqual({ acc_A: VIEWING });
    expect(read.holder).toBe(keyringHolderFor(identity, ask()));
    expect(read.resealed).toBeNull();
    const wire = JSON.stringify(read);
    /* RED WHEN: a seat's secret, or the key the saved keys open with, is in what the page is given. */
    for (const s of [...secretsOf(held()), KEY]) expect(wire).not.toContain(s);
  });

  it('makes the creation changes the page asked for only where the saved keys agree, and hands them back sealed', () => {
    const read = keysReadForThePage({
      identity,
      marks: marks(),
      request: ask({
        keyring: handedIn(held()),
        served: [],
        tidy: [
          { record: 'acc_U', what: 'forget' },
          { record: 'acc_S', what: 'forget' }
        ]
      })
    })!.read;
    /* RED WHEN: the asked changes are not made, or one is made on a creation something was signed for. */
    const again = openKeyring(read.resealed!.sealed, KEY).keyring;
    expect(Object.keys(again.creations ?? {})).toEqual(['acc_S']);
    expect(again.accounts).toEqual(held().accounts);
    expect(read.resealed!.ifVersion).toBe(4);
    expect(Object.keys(metadataFrom(read.metadata).creations)).toEqual(['acc_S']);
  });

  it('answers with nothing read when the page handed no saved keys in', () => {
    expect(keysReadForThePage({ identity, request: ask(), marks: marks() })).toBeNull();
  });

  it("a founding's answer holds the new company's viewing key and seat by their public halves only", () => {
    const id = FOUNDED.accountId;
    /* RED WHEN: the page is not given the new company's viewing key, so opening it costs a window. */
    expect(Object.keys(FOUNDED.read.viewing)).toEqual([id]);
    expect(Object.keys(FOUNDED.read.seats)).toEqual([id]);
    const kept = openKeyring(FOUNDED.sealed, KEY).keyring;
    /* RED WHEN: the new seat's secrets are in what the page is given. */
    for (const s of secretsOf(kept)) expect(JSON.stringify(FOUNDED.read)).not.toContain(s);
  });
});

describe('SAVED KEYS SEALED UNDER THE OLD KEY COME BACK SEALED UNDER THE NEW ONE', () => {
  it('re-seals a copy under the old key with every seat as it was, though nothing else was asked', () => {
    const OLD = toHex(keyringKeyFor(identity, ask()));
    const handed = { sealed: sealKeyring(held(), OLD).sealed, version: 4 };
    const read = keysReadForThePage({ identity, request: ask({ keyring: handed, served: [] }), marks: marks() })!.read;
    /* RED WHEN: a copy under the key pages were once given is left under it, or comes back changed. */
    expect(read.resealed).not.toBeNull();
    const again = openKeyring(read.resealed!.sealed, KEY).keyring;
    expect(again.accounts).toEqual(held().accounts);
    expect(() => openKeyring(read.resealed!.sealed, OLD).keyring).toThrow();
    expect(read.resealed!.ifVersion).toBe(4);
  });

  it('once the answer with the copy re-sealed has gone, the mark says so and no copy under the old key opens here again', () => {
    const OLD = toHex(keyringKeyFor(identity, ask()));
    const handed = { sealed: sealKeyring(held(), OLD).sealed, version: 4 };
    const m = marks();
    const here = keysReadForThePage({ identity, request: ask({ keyring: handed, served: [] }), marks: m })!;
    /* RED WHEN: the mark is raised before the answer has gone, so an answer the page never had strands the old copy. */
    expect(m.markOf('usr_a')?.under).toBeUndefined();
    here.handedOver();
    /* RED WHEN: the re-seal on this path raises nothing, so this device goes on opening copies under the old key. */
    expect(m.markOf('usr_a')).toEqual({
      counter: 2,
      digest: sealedDigestOf(here.read.resealed!.sealed),
      under: 2
    });
    /* RED WHEN: a device that has moved the copy to the new key opens one still under the old key, or refuses it as anything but an older copy. */
    expect(() => keysReadForThePage({ identity, request: ask({ keyring: handed, served: [] }), marks: m })).toThrow(
      SavedKeysRefused
    );
    expect(() => keysReadForThePage({ identity, request: ask({ keyring: handed, served: [] }), marks: m })).toThrow(
      /before this device moved them to the key no page holds, so they are an older copy/
    );
    /* The copy the page was handed opens, and the mark moves on with it. */
    const kept = { sealed: here.read.resealed!.sealed, version: 5 };
    expect(
      keysReadForThePage({ identity, request: ask({ keyring: kept, served: [] }), marks: m })!.read.resealed
    ).toBeNull();
  });
});

describe('SAVED KEYS THE WALLET CANNOT READ WHOLE, OR READS ONLY', () => {
  const OLDER_SEEN = { counter: 9, digest: 'ab'.repeat(32), under: 2 as const };
  const seen = (mark: KeyringMark): KeyringMarks => {
    const m = marks();
    void m.raise('usr_a', mark);
    return m;
  };

  it('names an entry that does not read, and still gives the page every other company', () => {
    const broken = { ...SEAT, signingSecret: undefined, seat: 'two' };
    const handed = {
      sealed: seal(JSON.stringify({ accounts: { acc_A: SEAT, acc_B: broken }, counter: 1 }), KEY),
      version: 4
    };
    const read = keysReadForThePage({
      identity,
      request: ask({ keyring: handed, served: served() }),
      marks: marks()
    })!.read;
    /* RED WHEN: one entry that does not read stops the other companies reaching the page. */
    expect(Object.keys(read.seats)).toEqual(['acc_A']);
    expect(Object.keys(read.viewing)).toEqual(['acc_A']);
    /* RED WHEN: the entry that did not read is not named to the page, or the page's reader drops the name. */
    expect(readKeysRead(JSON.parse(JSON.stringify(read)))?.unread).toEqual([{ part: 'accounts', name: 'acc_B' }]);
    expect(read.readOnly).toBe(false);
  });

  it('reads an older copy under the current key only: no tidy, nothing sealed again, no mark raised', () => {
    const m = seen(OLDER_SEEN);
    const tidy = [{ record: 'acc_U', what: 'forget' as const }];
    const here = keysReadForThePage({
      identity,
      request: ask({ keyring: handedIn(held()), served: [], tidy }),
      marks: m
    })!;
    /* RED WHEN: an older copy stops the person, or the page is not told it is read only. */
    expect(here.read.readOnly).toBe(true);
    expect(Object.keys(here.read.seats)).toEqual(['acc_A']);
    /* RED WHEN: a tidy is made, or a copy sealed, over an older copy. */
    expect(here.read.resealed).toBeNull();
    expect(Object.keys(metadataFrom(here.read.metadata).creations).sort()).toEqual(['acc_S', 'acc_U']);
    here.handedOver();
    expect(m.markOf('usr_a')).toEqual(OLDER_SEEN);
  });

  it('still refuses an older copy sealed under the old key, which could move pins', () => {
    const OLD = toHex(keyringKeyFor(identity, ask()));
    const handed = { sealed: sealKeyring(held(), OLD).sealed, version: 4 };
    const refusal = (mark: KeyringMark): unknown => {
      try {
        return keysReadForThePage({ identity, request: ask({ keyring: handed, served: [] }), marks: seen(mark) });
      } catch (e) {
        return e;
      }
    };
    for (const mark of [OLDER_SEEN, { counter: 9, digest: 'ab'.repeat(32) }]) {
      const e = refusal(mark);
      /* RED WHEN: a copy under the old key is opened to be read, where an older one is refused before anything is read. */
      expect(e).toBeInstanceOf(SavedKeysRefused);
      expect(e instanceof Error ? e.message : '').not.toMatch(/opened to read only/u);
    }
  });
});
