/** A company made on its founding signer's device keeps its state only as the first record that signer's seat signed, and the service reads its copy from it. */
import { FieldKeyError } from 'midnight-identity/profile/field-key';
import { foundTheCompanyHere } from 'vaults-core/core/company-founding.js';
import { companyKeyOfPayKey } from 'vaults-core/core/company-key.js';
import { type Hex, newSigningKeypair, newWrappingKeypair, unwrapKey, wrapKey } from 'vaults-core/core/crypto.js';
import { newStateBlinding } from 'vaults-core/core/founding-parts.js';
import { foundingStateRefusal, signedFoundingState, stateRecordId } from 'vaults-core/core/founding-state.js';
import { openRoster } from 'vaults-core/core/roster-record.js';
import { accountStartOf, assetBlindingOf } from 'vaults-core/midnight/commitments.js';
import { signedWithItsEntry } from 'vaults-core/midnight/record-manifest.js';
import { type SealedCompanyRecord } from 'vaults-core/midnight/sealed-record-wire.js';
import { companyLabelFrom } from 'vaults-core/testing/branded-ids.js';
import { describe, expect, it } from 'vitest';

const LABEL = companyLabelFrom(`co_${'3d'.repeat(32)}`);
const FIRST_PAY_KEY: Hex = `${'2a'.repeat(31)}00`;

const founded = () => {
  const signing = newSigningKeypair();
  const wrapping = newWrappingKeypair();
  const f = foundTheCompanyHere({
    name: 'Acme Ltd',
    signer: { name: 'Priya' },
    userId: 'usr_founder',
    label: LABEL,
    seat: { signingPublicKey: signing.publicKey, wrappingPublicKey: wrapping.publicKey, leaf: '4e'.repeat(32) },
    signingSecret: signing.secret,
    firstPayKey: FIRST_PAY_KEY,
    assetBlindingOf,
    startOf: accountStartOf
  });
  const viewingKey = unwrapKey(f.account.wrappedKeys[0]!, wrapping.secret) as Hex;
  return { f, signing, viewingKey };
};

const resigned = (rec: SealedCompanyRecord, edit: Partial<SealedCompanyRecord>, secret: Hex): SealedCompanyRecord => {
  const { filedBy: _was, ...unsigned } = rec;
  return signedWithItsEntry({ ...unsigned, ...edit }, secret);
};

describe('THE FIRST STATE, AS ITS FOUNDING SEAT SIGNED IT', () => {
  it('IS THE FIRST VERSION AT THE FOUNDING EPOCH, FOR THIS COMPANY, SIGNED BY THE FOUNDING SEAT', () => {
    const { f, signing } = founded();
    /* RED WHEN: the record a founding device makes is not one its own check believes. */
    expect(foundingStateRefusal(f.state, f.account.id, f.seat.signingPublicKey)).toBeNull();
    expect([f.state.kind, f.state.id, f.state.version, f.state.keyEpoch, f.state.wrapped]).toEqual([
      'state',
      stateRecordId(0),
      1,
      0,
      []
    ]);
    const cases: [string, unknown, string][] = [
      /* RED WHEN: a state signed by any seat other than the founding one is believed. */
      [
        'another seat signed it',
        resigned(f.state, {}, newSigningKeypair().secret),
        'signed by a seat other than the founding signer'
      ],
      /* RED WHEN: a state whose sealed bytes changed after signing is believed. */
      [
        'its bytes changed',
        { ...f.state, sealed: { ...f.state.sealed, body: `${f.state.sealed.body}00` } },
        'not signed, or its signature does not cover it'
      ],
      /* RED WHEN: an unsigned state is believed. */
      ['unsigned', { ...f.state, filedBy: undefined }, 'not signed'],
      /* RED WHEN: a later version is taken for the first. */
      ['a later version', resigned(f.state, { version: 2 }, signing.secret), 'not the first version'],
      /* RED WHEN: a state for another company is taken for this one's. */
      ['another company', resigned(f.state, { company: 'acc_other' }, signing.secret), 'another company'],
      /* RED WHEN: a state wrapped to readers is taken for the one sealed under the viewing key. */
      [
        'wrapped to a reader',
        resigned(
          f.state,
          { wrapped: [{ signerId: 'aa'.repeat(32), wrapped: wrapKey('a key', newWrappingKeypair().publicKey) }] },
          signing.secret
        ),
        'carries no wrapped keys'
      ],
      /* RED WHEN: a first state sealed at a later key epoch, filed under the founding state's name, is taken for the company's first. */
      [
        'sealed at a later epoch',
        resigned(f.state, { keyEpoch: 1 }, signing.secret),
        'not sealed at the epoch a company is founded at'
      ]
    ];
    for (const [why, rec, says] of cases) {
      expect(foundingStateRefusal(rec, f.account.id, f.seat.signingPublicKey), why).toContain(says);
    }
  });

  it("IS SIGNED ONLY BY THE SEAT'S OWN SECRET, AND ONLY AT THE FOUNDING EPOCH", () => {
    const { signing } = founded();
    /* RED WHEN: a state sealed at a later epoch is signed as a company's first. */
    expect(() =>
      signedFoundingState(
        'acc_x',
        { keyEpoch: 1, sealed: { iv: '00'.repeat(12), tag: '', body: '00' } },
        signing.secret
      )
    ).toThrow(/founded at key epoch 0/);
    /* RED WHEN: a company is made with a seat key its secret does not make, so its state is signed by nobody it names. */
    expect(() =>
      foundTheCompanyHere({
        name: 'Acme Ltd',
        signer: { name: 'Priya' },
        userId: 'usr_founder',
        label: LABEL,
        seat: {
          signingPublicKey: newSigningKeypair().publicKey,
          wrappingPublicKey: newWrappingKeypair().publicKey,
          leaf: '4e'.repeat(32)
        },
        signingSecret: signing.secret,
        firstPayKey: FIRST_PAY_KEY,
        assetBlindingOf,
        startOf: accountStartOf
      })
    ).toThrow(/is not the one its secret makes/);
  });
});

describe('THE FIRST ROSTER, AS ITS FOUNDING SEAT SIGNED IT', () => {
  it("NAMES THE FOUNDING SEAT WITH NO ROLE: A SEAT'S ROLE IS THE ONE THE COMPANY'S DIRECTORY HOLDS", () => {
    const { f, viewingKey } = founded();
    const [seat] = openRoster(f.roster, viewingKey).signers;
    /* RED WHEN: the device that founds the company writes a role into its roster, a second place a seat's role is held. */
    expect(seat).toMatchObject({ name: 'Priya', userId: 'usr_founder' });
    expect(seat).not.toHaveProperty('role');
  });
});

describe("THE COMPANY'S FIRST PAY KEY", () => {
  it('is refused unless it is one field element, so no company is made with a key its circuits refuse', () => {
    /* RED WHEN: a company is made with a first pay key whose last byte is set. */
    const unshaped = `${'2a'.repeat(31)}01`;
    expect(() => newStateBlinding(assetBlindingOf, unshaped)).toThrow(FieldKeyError);
    expect(newStateBlinding(assetBlindingOf, FIRST_PAY_KEY).payRecordKey).toBe(FIRST_PAY_KEY);
  });

  it('derives the first company key and the first payout seed from it, so a holder of that key rebuilds both', () => {
    const { viewingKey } = founded();
    const blinding = newStateBlinding(assetBlindingOf, FIRST_PAY_KEY);
    /* RED WHEN: the founding device makes its first company key at random (broken: newSymmetricKey). */
    expect(viewingKey).toBe(companyKeyOfPayKey(FIRST_PAY_KEY));
    /* RED WHEN: the state keeps a payout seed beside the pay key every seed derives from. */
    expect(Object.keys(blinding).sort()).toEqual(['assetBlinding', 'payRecordKey']);
  });
});
