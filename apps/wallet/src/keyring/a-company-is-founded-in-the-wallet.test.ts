/* A company is founded in the wallet: its seat and first pay key made from the wallet's words for the label it drew,
 * the founding signed with the seat, and both kept in the saved keys it seals again before anything is sent. */
import { identityFromSecret, newSecret } from 'midnight-identity/keys/derivation';
import { committeeKeyFor } from 'midnight-identity/profile/committee-key';
import { drawCompanyLabel } from 'midnight-identity/profile/company-label';
import type { KeyringRequest } from 'midnight-identity/profile/request';
import { firstPayKeyFor, seatKeysFor } from 'midnight-identity/profile/seat-keys';
import { describe, expect, it } from 'vitest';

import { pureCircuits as vault } from '../../../../contracts/managed-vault/contract/index.js';
import { openKeyring, sealKeyring } from '../../../../packages/web-shared/src/keyring-blob.js';
import { fromHex, HEX64, toHex, unwrapKey } from '../../../../src/core/crypto.js';
import { foundingStateRefusal, openStateRecord } from '../../../../src/core/founding-state.js';
import { assetBlindingOf } from '../../../../src/midnight/commitments.js';
import { payKeyCommitmentOf } from '../../../../src/midnight/pay-key-commitment.js';
import { verifiedCompanyFiler } from '../../../../src/midnight/sealed-record-wire.js';
import { foundTheCompanyInTheWallet, NotFoundedHere } from './found-company.js';
import { foundingSeatOf } from './founding-seat.js';
import type { KeyringMark, KeyringMarks } from './held-keyring.js';
import { keyringSealKeyFor } from './seal-key.js';

const PAGE = 'https://app.payroll.example';
const secret = newSecret();
const identity = identityFromSecret(secret);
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
    drawLabel: true,
    founding: { name: 'Acme Ltd', signer: { name: 'Priya', role: 'admin' } },
    keyring: { sealed: null, version: 0 },
    ...over
  }) as KeyringRequest;
const KEY = toHex(keyringSealKeyFor(identity, ask()));
const marks = (): KeyringMarks & { seen: Map<string, KeyringMark> } => {
  const seen = new Map<string, KeyringMark>();
  return {
    seen,
    markOf: (p) => seen.get(p) ?? null,
    raise: (p, m) => {
      seen.set(p, m);
    }
  };
};

describe('A COMPANY IS FOUNDED IN THE WALLET', () => {
  /* RED WHEN: the seat kept is not seat 0 of the wallet's words for the label, the founding is not signed by it, or the saved keys sealed hold another seat or no founding. */
  it('makes the founding seat from its words, signs the founding with it, and keeps both in the saved keys it seals again', async () => {
    const label = drawCompanyLabel();
    const done = await foundTheCompanyInTheWallet({ identity, request: ask(), label, marks: marks() });
    const words = seatKeysFor(identity, label, 0);
    const seat = await foundingSeatOf(identity, label);
    expect(seat.signingSecret).toBe(toHex(words.signingSecret));
    expect(done.founded.seat).toMatchObject({
      signingPublicKey: seat.signingPublicKey,
      wrappingPublicKey: seat.wrappingPublicKey,
      leaf: seat.leaf
    });
    expect(verifiedCompanyFiler(done.founded.roster)).toBe(seat.signingPublicKey);
    expect(foundingStateRefusal(done.founded.state, done.accountId, seat.signingPublicKey)).toBeNull();
    const companyKey = unwrapKey(done.founded.account.wrappedKeys[0]!, seat.wrappingSecret);
    expect(String(openStateRecord(done.founded.state, companyKey).blinding.payRecordKey)).toMatch(HEX64);
    const kept = openKeyring(done.sealed, KEY).keyring;
    expect(kept.accounts[done.accountId]).toMatchObject({
      signerId: done.founded.seat.signerId,
      signingSecret: seat.signingSecret,
      blinding: seat.blinding
    });
    expect(kept.creations?.[done.accountId]).toMatchObject({
      label,
      person: 'usr_a',
      made: false,
      deploy: null,
      signed: null,
      recorded: false,
      foundingKey: { tag: 'schnorr', value: String(committeeKeyFor(identity, label).value).toLowerCase() }
    });
    expect(done.ifVersion).toBe(0);
  });

  /* RED WHEN: the first pay key is not the one the words and the label make again, is not one field element, or is not
   * in the saved keys the founding seals, beside the asset blinding and the commitment derived from it. */
  it('keeps the first pay key, made again from the words and the label, in the saved keys before anything is sent', async () => {
    const label = drawCompanyLabel();
    const done = await foundTheCompanyInTheWallet({ identity, request: ask(), label, marks: marks() });
    const key = toHex(firstPayKeyFor(identity, label));
    expect(vault.isNonceSecretShape(fromHex(key))).toBe(true);
    const creation = openKeyring(done.sealed, KEY).keyring.creations?.[done.accountId];
    expect(creation).toMatchObject({ made: false, deploy: null, signed: null });
    const founding = creation!.request.founding;
    const seat = await foundingSeatOf(identity, label);
    const { blinding } = openStateRecord(
      founding.state,
      unwrapKey(founding.account.wrappedKeys[0]!, seat.wrappingSecret)
    );
    expect(blinding.payRecordKey).toBe(key);
    expect(blinding.assetBlinding).toBe(assetBlindingOf(key));
    expect(founding.start.payKeyCommitment).toBe(payKeyCommitmentOf(key));
  });

  /* RED WHEN: a founding seals over the saved keys handed in instead of beside what they hold, or ignores the version they were handed at. */
  it('writes the new seat beside every seat already kept, one write on, over the version handed in', async () => {
    const held = sealKeyring(
      {
        accounts: {
          acc_old: {
            signerId: 's',
            signingSecret: '11'.repeat(32),
            wrappingSecret: '22'.repeat(32),
            blinding: '33'.repeat(32),
            scope: '44'.repeat(32)
          }
        },
        counter: 4
      },
      KEY
    );
    const done = await foundTheCompanyInTheWallet({
      identity,
      request: ask({ keyring: { sealed: held.sealed, version: 7 } }),
      label: drawCompanyLabel(),
      marks: marks()
    });
    const kept = openKeyring(done.sealed, KEY).keyring;
    expect(Object.keys(kept.accounts).sort()).toEqual(['acc_old', done.accountId].sort());
    /* Sealed once at 5 to be handed in, so the founding is the write after it. */
    expect((kept as { counter?: number }).counter).toBe(6);
    expect(done.ifVersion).toBe(7);
  });

  /* RED WHEN: a company is founded with no name or founding signer the page gave, or with no saved keys to keep its seat in. */
  it('founds nothing when the page did not say what the company is called, or handed no saved keys', async () => {
    const { founding: _f, ...noFounding } = ask();
    const { keyring: _k, ...noKeys } = ask();
    for (const request of [noFounding, noKeys] as KeyringRequest[]) {
      await expect(
        foundTheCompanyInTheWallet({ identity, request, label: drawCompanyLabel(), marks: marks() })
      ).rejects.toBeInstanceOf(NotFoundedHere);
    }
  });

  /* RED WHEN: saved keys older than ones this device has opened are founded over, which would drop a seat they no longer hold. */
  it('refuses saved keys older than ones this device has opened', async () => {
    const m = marks();
    m.raise('usr_a', { counter: 9, digest: 'ab'.repeat(32) });
    const held = sealKeyring({ accounts: {}, counter: 2 }, KEY);
    await expect(
      foundTheCompanyInTheWallet({
        identity,
        request: ask({ keyring: { sealed: held.sealed, version: 1 } }),
        label: drawCompanyLabel(),
        marks: m
      })
    ).rejects.toThrow(/not the copy this wallet last opened/u);
  });
});
