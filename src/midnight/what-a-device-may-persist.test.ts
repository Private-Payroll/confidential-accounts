/** A write that would put a signer's own material, a forged membership path or the company's pay key into a store is refused. */
import { privateStateFor } from 'vaults-contracts/test/simulator';
import type { AccountPrivateState } from 'vaults-contracts/witnesses';
import {
  NEVER_PERSISTED_FIELDS,
  neverPersistedFieldsIn,
  persistableAccountHalf,
  refuseToPersistWhatMustNotBeStored,
  SIGNER_ONLY_FIELDS,
  signerSecretsIn
} from 'vaults-core/midnight/what-a-device-may-persist.js';
import { describe, expect, it } from 'vitest';

/** A real device record, not a shape written here to match the assertion. */
const deviceRecord = (): AccountPrivateState => privateStateFor(1);

/** A stand-in for the write the SDK makes after a settled call: it keeps whatever it is handed. */
const aStoreThatWritesWhatItIsGiven = () => {
  const written = new Map<string, unknown>();
  return {
    written,
    set(key: string, value: unknown) {
      written.set(key, value);
    }
  };
};

describe('what a device may write down', () => {
  it("the signer material named is exactly the four that are one person's", () => {
    expect(Object.keys(SIGNER_ONLY_FIELDS).sort()).toEqual(['blinding', 'rights', 'scope', 'secretKey'].sort());
  });

  it("and the full list adds the two that forge a membership path and the company's pay keys, each with its reason", () => {
    /* RED WHEN a field that must never be written down drops off the list, or loses its reason. */
    expect(Object.keys(NEVER_PERSISTED_FIELDS).sort()).toEqual([
      'blinding',
      'payKeys',
      'pinAnyLeaf',
      'pinnedPath',
      'rights',
      'scope',
      'secretKey'
    ]);
    expect(NEVER_PERSISTED_FIELDS.pinnedPath).toMatch(/signer tree moves/);
    expect(NEVER_PERSISTED_FIELDS.secretKey).toMatch(/lives only in their keyring/);
    expect(NEVER_PERSISTED_FIELDS.payKeys).toMatch(/sealed in the company's own state/);
  });

  it("drops the company's pay keys from what is written, and refuses a write that still carries them", () => {
    const record = { ...deviceRecord(), payKeys: { '0': new Uint8Array(32).fill(7) } };
    /* RED WHEN the company's pay key can reach the store a call's record is written back to. */
    expect(Object.keys(persistableAccountHalf(record))).not.toContain('payKeys');
    expect(() => refuseToPersistWhatMustNotBeStored({ payKeys: {} }, 'the store')).toThrow(
      /payKeys \(the company's pay key/
    );
  });

  /* Asserted exactly, so a field added to the record goes red here until someone says which half it belongs to. */
  it('keeps the account half and nothing else, from a real record', () => {
    const kept = persistableAccountHalf(deviceRecord());
    expect(
      Object.keys(kept).sort(),
      'the record a device holds has changed shape. Say which half the new field belongs to: ' +
        "the account's, which is staged before a call and has to survive a proof, or the kind " +
        'that must not have a second copy in the store a call writes back to'
    ).toEqual(['assetBlinding', 'assetId', 'changeAmount', 'changeBatchDigest', 'proposalSalt']);
  });

  it('leaves the record it was given untouched, because the call is still reading it', () => {
    const record = deviceRecord();
    persistableAccountHalf(record);
    expect(signerSecretsIn(record)).toEqual(['secretKey', 'blinding', 'scope']);
    expect(neverPersistedFieldsIn(record)).toEqual([
      'secretKey',
      'blinding',
      'scope',
      'pinnedPath',
      'pinAnyLeaf',
      'payKeys'
    ]);
  });

  /* What a truthiness check walks past is a field present and empty, undefined or null: each is still handed to a store. */
  it('names an empty secret key, which a truthiness check would walk past', () => {
    expect(signerSecretsIn({ secretKey: new Uint8Array(0) })).toEqual(['secretKey']);
  });

  it('names a scope that is present and undefined, for the same reason', () => {
    expect(signerSecretsIn({ proposalSalt: new Uint8Array(32), scope: undefined })).toEqual(['scope']);
  });

  it('names a pinnedPath that is present and null', () => {
    expect(neverPersistedFieldsIn({ proposalSalt: new Uint8Array(32), pinnedPath: null })).toEqual(['pinnedPath']);
  });

  it('names all three secrets on a real record, zero-filled or not', () => {
    expect(signerSecretsIn({ ...deviceRecord(), scope: new Uint8Array(32) })).toEqual([
      'secretKey',
      'blinding',
      'scope'
    ]);
  });

  it('REFUSES a set that would write the record unchanged, naming every field it carries', () => {
    const store = aStoreThatWritesWhatItIsGiven();
    const record = deviceRecord();

    expect(() => {
      refuseToPersistWhatMustNotBeStored(record, 'the private state store');
      store.set('account:1', record);
    }).toThrow(/secretKey .*blinding .*scope .*pinnedPath .*pinAnyLeaf/);

    expect(store.written.size, 'the refusal fired and the write happened anyway').toBe(0);
  });

  it.each(['secretKey', 'blinding', 'scope', 'pinnedPath', 'pinAnyLeaf'] as const)(
    'REFUSES a set carrying only %s, so dropping four of the five is not enough',
    (field) => {
      const store = aStoreThatWritesWhatItIsGiven();
      const record = { proposalSalt: new Uint8Array(32), [field]: new Uint8Array(32) };

      expect(() => {
        refuseToPersistWhatMustNotBeStored(record, 'the private state store');
        store.set('account:1', record);
      }).toThrow(new RegExp(`\\b${field}\\b`));

      expect(store.written.size).toBe(0);
    }
  );

  it('says why, not only what, so the next reader does not move one back', () => {
    expect(() => refuseToPersistWhatMustNotBeStored({ pinnedPath: null }, 'the store')).toThrow(
      /pinnedPath \(a membership path that stops verifying when the signer tree moves\)/
    );
  });

  /* RED WHEN the refusal fires on everything: the account half must still reach the store. */
  it('lets the account half through, and what lands in the store carries none of the five', () => {
    const store = aStoreThatWritesWhatItIsGiven();
    const toWrite = persistableAccountHalf(deviceRecord());

    refuseToPersistWhatMustNotBeStored(toWrite, 'the private state store');
    store.set('account:1', toWrite);

    expect(store.written.size).toBe(1);
    expect(neverPersistedFieldsIn(store.written.get('account:1'))).toEqual([]);
    expect(store.written.get('account:1')).toMatchObject({ proposalSalt: deviceRecord().proposalSalt });
  });

  it('says nothing about a record that never carried any of them', () => {
    expect(neverPersistedFieldsIn({ proposalSalt: new Uint8Array(32) })).toEqual([]);
    expect(() => refuseToPersistWhatMustNotBeStored({ proposalSalt: new Uint8Array(32) }, 'anything')).not.toThrow();
  });
});
