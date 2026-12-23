/**
 * A person the chain seated before a signer left is admitted after the company's key changes, with the new key.
 * The change of key does not wait for her, names her request as waiting, and her own device reads that key and every older one.
 */
import { identityFromSecret } from 'midnight-identity';
import { committeeKeyFor, committeeSigningKeyFor } from 'midnight-identity/profile/committee-key';
import { openAccount } from 'vaults-core/core/account.js';
import { answerDigestOf, type SealedAnswer } from 'vaults-core/core/answer-opened.js';
import { type Hex, unwrapKey } from 'vaults-core/core/crypto.js';
import { MidnightCommitments } from 'vaults-core/midnight/commitments.js';
import { payKeyCircuitsHere } from 'vaults-core/midnight/pay-key-commitment.js';
import { aJoinersWallet } from 'vaults-core/testing/a-joiners-wallet.js';
import { type NewSeatKeys, newSeatKeys } from 'vaults-web-shared/accept-seat.js';
import { companyKeyHere } from 'vaults-web-shared/company-key-here.js';
import { rotateTheCompanyKeyHere } from 'vaults-web-shared/company-key-sealed.js';
import { inviteHere } from 'vaults-web-shared/invitation-on-device.js';
import { acceptAsSignerHere, openInvitationHere } from 'vaults-web-shared/invitation-taken-on-device.js';
import type { PendingSeat } from 'vaults-web-shared/keyring.js';
import { admitSignerHere } from 'vaults-web-shared/roster-filed-here.js';
import { rosterHere } from 'vaults-web-shared/roster-here.js';
import { removeSignerOnDevice } from 'vaults-web-shared/signer-removed-on-device.js';
import { leafOfTheContract } from 'vaults-web-shared/testing/directory-seats.js';
import { writesOver } from 'vaults-web-shared/testing/writes-over-a-send.js';
import { directoryHere } from 'vaults-web-shared/vault-page-doors.js';
import { describe, expect, it } from 'vitest';

import { ACME, acmeDirectoryDeps, fromAda, ORIGIN, rosterServedAs } from './a-company-of-two-seats.test-support.js';
import {
  aCompanyWhoseSignersChange,
  ADA,
  BO,
  chains,
  CO,
  committeeKeyOfLeaf,
  companyKeyDoorsOf,
  CY,
  deviceOf,
  KEY,
  LABEL,
  readCompany,
  rosterDoorsOf,
  seatsOnTheChain,
  sendAs
} from './a-company-whose-signers-change-on-the-chain.test-support.js';

aCompanyWhoseSignersChange();

const DEES_KEY = committeeKeyFor(identityFromSecret(new Uint8Array(32).fill(4)), LABEL) as {
  tag: string;
  value: string;
};
/** Dees's wallet, which signs the address it takes the seat with. */
const DEES_SIGNS = aJoinersWallet(
  committeeSigningKeyFor(identityFromSecret(new Uint8Array(32).fill(4)), LABEL).value as Hex,
  41
);

describe('A PERSON SEATED ON THE CHAIN BEFORE A SIGNER LEAVES IS ADMITTED AFTER THE KEY CHANGES', () => {
  it('the change of key does not wait for Dee, names her request, and Ada admits her with the new key, which Dee then reads', async () => {
    const made = await inviteHere(
      ACME,
      ADA,
      'signer',
      { name: 'dee', role: 'approver', person: 'dee' },
      ORIGIN,
      writesOver(fromAda)
    );
    const kept: PendingSeat[] = [];
    const made_: NewSeatKeys[] = [];
    const accepted = await acceptAsSignerHere(
      await openInvitationHere(made.link, sendAs(null)),
      MidnightCommitments,
      {
        newKeys: (w) => {
          const k = newSeatKeys(w);
          made_.push(k);
          return k;
        },
        seal: async (seat) => {
          kept.push(seat as PendingSeat);
        },
        promote: async () => undefined
      },
      sendAs('dee'),
      'dee',
      async () => DEES_KEY,
      DEES_SIGNS.seatAddress
    );
    const leaf = leafOfTheContract(kept[0]!.opening!)!;
    committeeKeyOfLeaf.set(leaf, DEES_KEY);
    const signerId = accepted.signerId!;
    const box = (await readCompany((r) => r.getAccount()))!.pendingSigners.find((p) => p.id === signerId)!
      .sealed as SealedAnswer;
    /* The chain seats Dee's leaf; nobody admits her yet. */
    const held = chains.get(CO)!;
    chains.set(CO, {
      ...held,
      seats: {
        ...held.seats,
        committee: [...held.seats.committee, DEES_KEY],
        seats: [...held.seats.seats, leaf]
      }
    });

    const remove = { viewingKey: KEY, leaf: CY.seat, name: 'cy' };
    expect(await removeSignerOnDevice(deviceOf(ADA), remove)).toMatchObject({ state: 'waiting-for-approvals' });
    expect(await removeSignerOnDevice(deviceOf(BO), remove)).toMatchObject({ state: 'done' });
    /* Bo's device changes the key through the support's own doors, its read of who the roster admitted among them. */
    const rotate = () =>
      rotateTheCompanyKeyHere(
        {
          ...companyKeyDoorsOf(BO),
          accountId: CO,
          material: { signingSecret: BO.signingSecret },
          records: { directory: (asked) => directoryHere(acmeDirectoryDeps(), asked) },
          leaving: async () => new Set()
        },
        { leaf: CY.seat }
      );
    const older = (await readCompany((r) => r.rosterVersions())).at(-2)!;
    for (const [what, read] of [
      ['the service withholds the roster', () => null],
      ['the service serves a roster older than the one the anchor names', () => older],
      [
        'the roster cannot be read',
        () => {
          throw new Error('the roster store is down');
        }
      ]
    ] as const) {
      const served = rosterServedAs(read);
      try {
        /* RED WHEN: a roster read that is withheld, stale or fails is taken as admitting nobody, so the change of key goes past an admitted seat. */
        expect
          .soft(await rotate(), what)
          .toMatchObject({ state: 'waits', why: expect.stringMatching(/could not be read/u) });
      } finally {
        served.stop();
      }
    }
    /* RED WHEN: a seat the chain holds that was never admitted, and so holds no key, makes the change of key wait. */
    expect(await rotate()).toMatchObject({ state: 'rotated', epoch: 1 });
    expect(seatsOnTheChain()).toContain(leaf);
    const change = (await readCompany((r) => r.directoryFilingsOf())).at(-1)!.change;
    if (change.kind !== 'rotate') throw new Error('the last filing is not a change of key');
    /* RED WHEN: the change of key does not name the request waiting under the old inbox, so Dee could never be admitted from it. */
    expect(change.waiting).toEqual([answerDigestOf(box)]);

    const keysOf = (s: typeof ADA) =>
      companyKeyHere({
        ...companyKeyDoorsOf(s),
        accountId: CO,
        material: { signingSecret: s.signingSecret },
        records: deviceOf(s).records!
      });
    const ada = await keysOf(ADA);
    expect(ada.epoch).toBe(1);
    /* RED WHEN: every device refuses the roster while a seat the chain holds waits for its admission across the change. */
    expect((await rosterHere({ ...rosterDoorsOf(ADA), viewingKey: ada })).account.notBelieved).toContain(leaf);
    await admitSignerHere({ ...rosterDoorsOf(ADA), viewingKey: ada }, { signerId, readOut: accepted.fingerprint });
    /* RED WHEN: the person admitted after the change is handed the key the removed signer still holds. */
    const wrapped = (await readCompany((r) => r.getAccount()))!.wrappedKeys.find((w) => w.signerId === signerId)!;
    const handed = unwrapKey(wrapped, made_[0]!.wrappingSecret);
    expect(handed).toBe(ada.key);
    expect(handed).not.toBe(KEY);
    expect(
      openAccount(
        (await readCompany((r) => r.getAccount()))!,
        ada,
        await readCompany((r) => r.newestRoster())
      ).signers.find((x) => x.id === signerId)?.status
    ).toBe('active');
    /* RED WHEN: the roster that admits her is sealed under the key from before the change. */
    expect((await readCompany((r) => r.newestRoster()))!.keyEpoch).toBe(1);

    /* Dee's own device reads the key in force from the copy she was given, and every older key through it. */
    const dee = await companyKeyHere({
      accountId: CO,
      material: { signingSecret: made_[0]!.signingSecret },
      records: { directory: (asked) => directoryHere(acmeDirectoryDeps(), asked) },
      filings: () => readCompany((r) => r.directoryFilingsOf()),
      served: async () => handed as Hex,
      payKeyOpened: async () => null,
      payKeyCircuits: payKeyCircuitsHere,
      revoked: async () => null
    });
    /* RED WHEN: a person admitted after the change cannot read what was sealed before it, or reads no key in force. */
    expect([dee.epoch, dee.keyAt(0)]).toEqual([1, KEY]);
  }, 170_000);
});
