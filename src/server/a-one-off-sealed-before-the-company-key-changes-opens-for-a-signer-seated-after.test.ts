import { identityFromSecret } from 'midnight-identity';
import { committeeKeyFor, committeeSigningKeyFor } from 'midnight-identity/profile/committee-key';
import type { KeysHeld } from 'vaults-core/core/company-key.js';
import { type Hex, unwrapKey } from 'vaults-core/core/crypto.js';
import { MidnightCommitments } from 'vaults-core/midnight/commitments.js';
import {
  newOneOffId,
  newOneOffSeed,
  ONE_OFF_KIND,
  type OneOffGiven,
  openOneOff
} from 'vaults-core/midnight/one-off-record.js';
import { payKeyCircuitsHere } from 'vaults-core/midnight/pay-key-commitment.js';
import type { RecordsAsked } from 'vaults-core/midnight/records-held.js';
import { aJoinersWallet } from 'vaults-core/testing/a-joiners-wallet.js';
import { registryWithTestPrivateForms, TEST_TOKEN } from 'vaults-core/testing/assets.js';
import { payeeFor } from 'vaults-core/testing/payees.js';
import { type NewSeatKeys, newSeatKeys } from 'vaults-web-shared/accept-seat.js';
import { companyKeyHere } from 'vaults-web-shared/company-key-here.js';
import { rotateTheCompanyKeyHere } from 'vaults-web-shared/company-key-sealed.js';
import { HttpCompanyRecordStore } from 'vaults-web-shared/http-company-record-store.js';
import { inviteHere } from 'vaults-web-shared/invitation-on-device.js';
import { acceptAsSignerHere, openInvitationHere } from 'vaults-web-shared/invitation-taken-on-device.js';
import type { PendingSeat } from 'vaults-web-shared/keyring.js';
import { oneOffHere } from 'vaults-web-shared/one-off-here.js';
import { fileOneOffHere, type OneOffFilingDoors } from 'vaults-web-shared/one-off-raised-here.js';
import { anchorTheRecordsHere } from 'vaults-web-shared/records-anchored-here.js';
import { admitSignerHere } from 'vaults-web-shared/roster-filed-here.js';
import { removeSignerOnDevice } from 'vaults-web-shared/signer-removed-on-device.js';
import { throughAView } from 'vaults-web-shared/testing/anchor-doors-through-a-view.js';
import { leafOfTheContract } from 'vaults-web-shared/testing/directory-seats.js';
import { storeReachOver, writesOver } from 'vaults-web-shared/testing/writes-over-a-send.js';
import { type DirectoryHere, directoryHere, judgeIn } from 'vaults-web-shared/vault-page-doors.js';
import { describe, expect, it } from 'vitest';

import {
  ACME,
  acmeDirectoryDeps,
  fromAda,
  ORIGIN,
  readCompany,
  recordsUnder
} from './a-company-of-two-seats.test-support.js';
import {
  aCompanyWhoseSignersChange,
  ADA,
  anchorDoorsOf,
  BO,
  chains,
  CO,
  committeeKeyOfLeaf,
  companyKeyDoorsOf,
  CY,
  deviceOf,
  KEY,
  LABEL,
  rosterDoorsOf,
  sendAs
} from './a-company-whose-signers-change-on-the-chain.test-support.js';

/**
 * A one-off's record is sealed under the company's key at the epoch it is filed in; a signer admitted after the key changes opens it through the rotation.
 * The removed signer, holding the old key, opens neither the newer one nor anything sealed after the change.
 */

aCompanyWhoseSignersChange();

const REGISTRY = registryWithTestPrivateForms();
const DEES_KEY = committeeKeyFor(identityFromSecret(new Uint8Array(32).fill(4)), LABEL) as {
  tag: string;
  value: string;
};
/** Dees's wallet, which signs the address it takes the seat with. */
const DEES_SIGNS = aJoinersWallet(
  committeeSigningKeyFor(identityFromSecret(new Uint8Array(32).fill(4)), LABEL).value as Hex,
  41
);
const companyDirectory = (asked?: RecordsAsked): Promise<DirectoryHere> => directoryHere(acmeDirectoryDeps(), asked);

/** A device's doors for reading a one-off: the company's directory, the service's store as `person` reads it, and the keys it holds. */
const readingAs = (person: string, keys: KeysHeld) => {
  const records = new HttpCompanyRecordStore(
    CO,
    storeReachOver((path, init) => sendAs(person)(path, init), CO),
    null,
    async (asked) => judgeIn(await companyDirectory(asked))
  );
  return {
    accountId: CO,
    directory: companyDirectory,
    records: { at: (k: never, id: string, v: number) => records.at(k, id, v) },
    keys,
    registry: REGISTRY,
    open: openOneOff
  };
};
const filingAs = (who: typeof ADA, keys: KeysHeld): OneOffFilingDoors => {
  const records = new HttpCompanyRecordStore(
    CO,
    storeReachOver((path, init) => sendAs(who.person)(path, init), CO),
    who.signingSecret as Hex,
    async (asked) => judgeIn(await companyDirectory(asked))
  );
  return {
    accountId: CO,
    directory: companyDirectory,
    records: { at: (k, id, v) => records.at(k, id, v), put: (rec) => records.put(rec), served: async () => null },
    keys,
    signingSecret: who.signingSecret as Hex,
    entered: who.entered,
    keyEpoch: 0,
    registry: REGISTRY
  };
};
const given = (amount: bigint): OneOffGiven => ({
  vault: 'fa'.repeat(32) as Hex,
  asset: TEST_TOKEN,
  amount,
  form: 'private',
  payee: { ref: null, name: null, address: payeeFor('b3'.repeat(32), 'undeployed').bech32, network: 'undeployed' },
  reason: 'Invoice 2026-130',
  proposal: { id: 'prp_ROTATIONABCD', chainId: 'c6'.repeat(32) as Hex },
  run: { opensAt: 1_000n, closesAt: 2_000n, required: 0n },
  seed: newOneOffSeed()
});

describe("A ONE-OFF SEALED BEFORE THE COMPANY'S KEY CHANGES OPENS FOR A SIGNER SEATED AFTER IT", () => {
  it('DEE, ADMITTED AFTER CY IS REMOVED AND THE KEY ROTATES, OPENS THE ONE-OFF SEALED AT EPOCH 0 THROUGH THE ROTATION AND THE ONE SEALED AT EPOCH 1, AND CY OPENS NEITHER LATER ONE', async () => {
    /* Before the change: Ada's device files a one-off sealed at epoch 0, and it is anchored. */
    const before = newOneOffId();
    expect(await fileOneOffHere(filingAs(ADA, KEY), { id: before, given: given(41n) })).toMatchObject({
      state: 'filed',
      version: 1
    });
    await anchorTheRecordsHere(throughAView(anchorDoorsOf(ADA)));
    expect((await (await recordsUnder()).versions(ONE_OFF_KIND, before)).map((r) => r.keyEpoch)).toEqual([0]);

    /* Dee accepts a seat and the chain seats her leaf; Cy is removed, and Bo's device changes the key. */
    const made = await inviteHere(
      ACME,
      ADA,
      'signer',
      { name: 'dee', role: 'approver', person: 'dee' },
      ORIGIN,
      writesOver(fromAda)
    );
    const kept: PendingSeat[] = [];
    const keys: NewSeatKeys[] = [];
    const accepted = await acceptAsSignerHere(
      await openInvitationHere(made.link, sendAs(null)),
      MidnightCommitments,
      {
        newKeys: (w) => {
          const k = newSeatKeys(w);
          keys.push(k);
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
    expect(
      await rotateTheCompanyKeyHere(
        {
          ...companyKeyDoorsOf(BO),
          accountId: CO,
          material: { signingSecret: BO.signingSecret },
          records: { directory: companyDirectory },
          leaving: async () => new Set()
        },
        { leaf: CY.seat }
      )
    ).toMatchObject({ state: 'rotated', epoch: 1 });
    const ada = await companyKeyHere({
      ...companyKeyDoorsOf(ADA),
      accountId: CO,
      material: { signingSecret: ADA.signingSecret },
      records: deviceOf(ADA).records!
    });
    expect(ada.epoch).toBe(1);
    /* After the change, before Dee is admitted: Ada's device files a one-off sealed at epoch 1, and it is anchored. */
    const after = newOneOffId();
    expect(await fileOneOffHere(filingAs(ADA, ada), { id: after, given: given(42n) })).toMatchObject({
      state: 'filed',
      version: 1
    });
    await anchorTheRecordsHere(throughAView(anchorDoorsOf(ADA)));
    expect((await (await recordsUnder()).versions(ONE_OFF_KIND, after)).map((r) => r.keyEpoch)).toEqual([1]);
    /* Dee is admitted, and handed the key in force. */
    await admitSignerHere(
      { ...rosterDoorsOf(ADA), viewingKey: ada },
      { signerId: accepted.signerId!, readOut: accepted.fingerprint }
    );
    const handed = unwrapKey(
      (await readCompany((r) => r.getAccount()))!.wrappedKeys.find((w) => w.signerId === accepted.signerId)!,
      keys[0]!.wrappingSecret
    ) as Hex;

    /* Dee's device holds only the key she was handed, and every older one through it. */
    const dee = await companyKeyHere({
      accountId: CO,
      material: { signingSecret: keys[0]!.signingSecret },
      records: { directory: companyDirectory },
      filings: () => readCompany((r) => r.directoryFilingsOf()),
      served: async () => handed,
      payKeyOpened: async () => null,
      payKeyCircuits: payKeyCircuitsHere,
      revoked: async () => null
    });
    expect([dee.epoch, dee.key]).toEqual([1, handed]);
    expect(handed).not.toBe(KEY);
    /* RED WHEN: a one-off sealed before the change does not open for a signer holding only the newer key, so they cannot account for it. */
    expect(await oneOffHere(readingAs('dee', dee), before)).toMatchObject({ state: 'read', oneOff: { amount: 41n } });
    /* RED WHEN: a one-off is opened with any key but its own epoch's, so one sealed after the change does not open with the key in force. */
    expect(await oneOffHere(readingAs('dee', dee), after)).toMatchObject({ state: 'read', oneOff: { amount: 42n } });
    /* RED WHEN: the removed signer, holding only the key from before the change, opens what is sealed after it. */
    expect(await oneOffHere(readingAs('cy', KEY), after)).toMatchObject({
      state: 'unread',
      why: expect.stringMatching(/does not open with the company's key/u)
    });
  }, 170_000);
});
