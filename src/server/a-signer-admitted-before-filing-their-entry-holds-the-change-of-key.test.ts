/**
 * A signer admitted but not yet in the directory holds the company's key, so a change of the key waits for them.
 * Eve, admitted after, is believed once Bo's device enters the roster entry lost on the way.
 */
import { identityFromSecret } from 'midnight-identity';
import { committeeKeyFor, committeeSigningKeyFor } from 'midnight-identity/profile/committee-key';
import type { Hex } from 'vaults-core/core/crypto.js';
import { MidnightCommitments } from 'vaults-core/midnight/commitments.js';
import { aJoinersWallet } from 'vaults-core/testing/a-joiners-wallet.js';
import { newSeatKeys } from 'vaults-web-shared/accept-seat.js';
import { inviteHere } from 'vaults-web-shared/invitation-on-device.js';
import { acceptAsSignerHere, openInvitationHere } from 'vaults-web-shared/invitation-taken-on-device.js';
import type { PendingSeat } from 'vaults-web-shared/keyring.js';
import { FiledNotEntered, type RecordsEntered } from 'vaults-web-shared/record-entered-here.js';
import { admitSignerHere } from 'vaults-web-shared/roster-filed-here.js';
import { rosterHere } from 'vaults-web-shared/roster-here.js';
import { removeSignerOnDevice } from 'vaults-web-shared/signer-removed-on-device.js';
import { leafOfTheContract } from 'vaults-web-shared/testing/directory-seats.js';
import { writesOver } from 'vaults-web-shared/testing/writes-over-a-send.js';
import { describe, expect, it } from 'vitest';

import { ACME, fromAda, keptNow, ORIGIN } from './a-company-of-two-seats.test-support.js';
import {
  aCompanyWhoseSignersChange,
  ADA,
  BO,
  chains,
  CO,
  committeeKeyOfLeaf,
  CY,
  deviceOf,
  KEY,
  LABEL,
  rosterDoorsOf,
  sendAs
} from './a-company-whose-signers-change-on-the-chain.test-support.js';

aCompanyWhoseSignersChange();

const DEES_KEY = committeeKeyFor(identityFromSecret(new Uint8Array(32).fill(5)), LABEL) as {
  tag: string;
  value: string;
};
/** Dees's wallet, which signs the address it takes the seat with. */
const DEES_SIGNS = aJoinersWallet(
  committeeSigningKeyFor(identityFromSecret(new Uint8Array(32).fill(5)), LABEL).value as Hex,
  41
);
const EVES_KEY = committeeKeyFor(identityFromSecret(new Uint8Array(32).fill(6)), LABEL) as {
  tag: string;
  value: string;
};
/** Eves's wallet, which signs the address it takes the seat with. */
const EVES_SIGNS = aJoinersWallet(
  committeeSigningKeyFor(identityFromSecret(new Uint8Array(32).fill(6)), LABEL).value as Hex,
  42
);

describe('A SIGNER ADMITTED BEFORE A SIGNER LEAVES, WITH NO ENTRY YET', () => {
  it("holds up the change of the company's key until they file their entry", async () => {
    const made = await inviteHere(
      ACME,
      ADA,
      'signer',
      { name: 'dee', role: 'approver', person: 'dee' },
      ORIGIN,
      writesOver(fromAda)
    );
    const kept: PendingSeat[] = [];
    const accepted = await acceptAsSignerHere(
      await openInvitationHere(made.link, sendAs(null)),
      MidnightCommitments,
      {
        newKeys: newSeatKeys,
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
    const held = chains.get(CO)!;
    chains.set(CO, {
      ...held,
      seats: {
        ...held.seats,
        committee: [...held.seats.committee, DEES_KEY],
        seats: [...held.seats.seats, leaf]
      }
    });
    await admitSignerHere(rosterDoorsOf(ADA), { signerId: accepted.signerId!, readOut: accepted.fingerprint });
    expect(
      (await keptNow.at(CO).read((r) => r.getAccount()))!.wrappedKeys.some((w) => w.signerId === accepted.signerId)
    ).toBe(true);
    const versions = (await keptNow.at(CO).read((r) => r.directoryFilingsOf())).length;

    const remove = { viewingKey: KEY, leaf: CY.seat, name: 'cy' };
    expect(await removeSignerOnDevice(deviceOf(ADA, { changesTheKey: true }), remove)).toMatchObject({
      state: 'waiting-for-approvals'
    });
    const carried = await removeSignerOnDevice(deviceOf(BO, { changesTheKey: true }), remove);
    /* RED WHEN: the change of key reads who was admitted from the entries whose wallets the directory proves, and so goes past an admitted seat with no entry. */
    expect(carried).toMatchObject({
      state: 'done',
      rotation: { state: 'waits', why: expect.stringMatching(/no entry for yet/u) }
    });
    expect(
      (await keptNow.at(CO).read((r) => r.directoryFilingsOf())).slice(versions).some((f) => f.change.kind === 'rotate')
    ).toBe(false);
  }, 170_000);
});

describe('A ROSTER VERSION WHOSE ENTRY WAS LOST', () => {
  it("is entered by another seat's device with the entry its filer signed, and believed there", async () => {
    const made = await inviteHere(
      ACME,
      ADA,
      'signer',
      { name: 'eve', role: 'approver', person: 'eve' },
      ORIGIN,
      writesOver(fromAda)
    );
    const kept: PendingSeat[] = [];
    const accepted = await acceptAsSignerHere(
      await openInvitationHere(made.link, sendAs(null)),
      MidnightCommitments,
      {
        newKeys: newSeatKeys,
        seal: async (seat) => {
          kept.push(seat as PendingSeat);
        },
        promote: async () => undefined
      },
      sendAs('eve'),
      'eve',
      async () => EVES_KEY,
      EVES_SIGNS.seatAddress
    );
    const leaf = leafOfTheContract(kept[0]!.opening!)!;
    committeeKeyOfLeaf.set(leaf, EVES_KEY);
    const held = chains.get(CO)!;
    chains.set(CO, {
      ...held,
      seats: {
        ...held.seats,
        committee: [...held.seats.committee, EVES_KEY],
        seats: [...held.seats.seats, leaf]
      }
    });
    const lost: RecordsEntered = {
      enter: async () => {
        throw new FiledNotEntered('the service did not keep it');
      }
    };
    await expect(
      admitSignerHere(
        { ...rosterDoorsOf(ADA), entered: lost },
        { signerId: accepted.signerId!, readOut: accepted.fingerprint }
      )
    ).rejects.toBeInstanceOf(FiledNotEntered);
    const filed = (await keptNow.at(CO).read((reads) => reads.newestRoster()))!;

    const read = await rosterHere(rosterDoorsOf(BO));
    /* RED WHEN: only the seat that filed a roster version can enter it again, so every other device refuses or passes over it until that seat acts. */
    expect(read).toMatchObject({ followed: null, version: filed.version });
    expect(
      read.opened.signers.some((x) => x.leafCommitment?.toLowerCase() === leaf.toLowerCase() && x.status === 'active')
    ).toBe(true);
  }, 170_000);
});
