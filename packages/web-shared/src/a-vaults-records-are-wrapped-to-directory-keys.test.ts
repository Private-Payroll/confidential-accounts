import { identityFromSecret } from 'midnight-identity';
import { committeeKeyFor } from 'midnight-identity/profile/committee-key';
import { seatBarOf, signDirectoryEntry, signRecordsKey } from 'midnight-identity/profile/records-key';
import { describe, expect, it } from 'vitest';

import type { Hex } from '../../../src/core/crypto.js';
import { newSigningKeypair, newWrappingKeypair, toHex } from '../../../src/core/crypto.js';
import { invitationIdOf, newInvitationToken } from '../../../src/core/invitation.js';
import { recordsKeypairFrom } from '../../../src/midnight/company-nonce-secret.js';
import { directoryEntryMade, type DirectoryFiling } from '../../../src/midnight/seat-directory.js';
import type { Note } from '../../../src/midnight/vault-notes.js';
import { MemorySealedPoolStore, SealedNotePool } from '../../../src/midnight/vault-pool.js';
import { accountAddressFrom, companyLabelFrom } from '../../../src/testing/branded-ids.js';
import { leavesOfTheContract, seatOpenedFor } from '../../../src/testing/directory-seats.js';
import { noRetirementOnChain } from '../../../src/testing/directory-seats.js';
import {
  invitedAsRaised,
  invitedSeatsOfTheTestChain,
  proposalIdentityOfTheContract
} from '../../../src/testing/invitation-approved.js';
import { anchoredEntering } from '../../../src/testing/record-tree-double.js';
import { deviceSignerFrom, directoryHere, readersIn } from './vault-page-doors.js';

// A vault's pool and journals are wrapped to the records key in each signer's own directory entry; the directory and
// the chain are held in memory, and the pool is sealed and opened with the real record code.
const LABEL = companyLabelFrom(`co_${'c1'.repeat(32)}`);
const ACCOUNT = accountAddressFrom('c0'.repeat(32));
const CO = 'acc_wrapped';
/** The company's viewing key, which a member's device holds and opens every entry's proof with. */
const VIEWING = '5e'.repeat(32) as Hex;
const VAULT = 'ab'.repeat(32);

/** A seat; every seat but the founding one carries the invitation the seat `invitedBy` signed for its person. */
const signer = (n: number, invitedBy?: { readonly filingSecret: Hex }) => {
  const identity = identityFromSecret(new Uint8Array(32).fill(n));
  const companyKey = new Uint8Array(32).fill(n + 100);
  const committeeKey = committeeKeyFor(identity, LABEL) as { tag: string; value: string };
  /* The seat as a seating device makes it: its leaf commits to this wallet key, and its opening shows that. */
  const { seat, opening } = seatOpenedFor(committeeKey, n);
  const filing = newSigningKeypair();
  const statement = signDirectoryEntry(identity, LABEL, ACCOUNT, companyKey, filing.publicKey, seat);
  const entry = directoryEntryMade({
    company: CO,
    person: `p${n}`,
    committeeKey,
    signed: statement,
    opening,
    signingSecret: filing.secret,
    viewingKey: VIEWING,
    ...(invitedBy === undefined
      ? {}
      : {
          invited: invitedAsRaised(
            {
              company: CO,
              invitation: invitationIdOf(newInvitationToken()),
              person: `p${n}`,
              name: `p${n}`,
              role: 'admin',
              leaf: seat as Hex
            },
            invitedBy.filingSecret
          )
        })
  });
  return {
    filingSecret: filing.secret,
    seat,
    committeeKey,
    statement,
    claim: (version: number): DirectoryFiling => ({ company: CO, version, change: { kind: 'claim', entry } }),
    attested: { committeeKey, statement: signRecordsKey(identity, LABEL, ACCOUNT, companyKey, seat) },
    device: deviceSignerFrom(seat, toHex(companyKey))
  };
};
const ADA = signer(1);
const BO = signer(2, ADA);
const CY = signer(3, ADA);

const directory =
  (o: { seats?: string[]; committee?: (typeof ADA.committeeKey)[]; attested?: (typeof ADA.attested)[] } = {}) =>
  () =>
    directoryHere({
      accountId: CO,
      label: LABEL,
      viewingKey: VIEWING,
      filings: async () => [ADA.claim(1), BO.claim(2), CY.claim(3)],
      holders: async () => ({
        account: ACCOUNT,
        approvals: 1,
        vaultThresholds: [],
        policyBar: null,
        seatBar: seatBarOf(1, null),
        threshold: 1,
        adoptedVaults: [VAULT],
        founding: ADA.seat,
        foundingCommittee: [ADA.committeeKey],
        seats: o.seats ?? [ADA.seat, BO.seat, CY.seat],
        committee: o.committee ?? [ADA.committeeKey, BO.committeeKey, CY.committeeKey]
      }),
      attested: async () => o.attested ?? [ADA.attested, BO.attested, CY.attested],
      /* Who records are wrapped to reads no record: the company's records hold no entry. */
      anchored: anchoredEntering(CO),
      leaves: leavesOfTheContract,
      retiredOnChain: noRetirementOnChain,
      proposalIdentity: proposalIdentityOfTheContract,
      invitedSeats: invitedSeatsOfTheTestChain
    });

describe("who a vault's records are wrapped to", () => {
  /* RED WHEN: a reader is named by the roster's id or wrapping key rather than the seat and records key the signer's own wallet signed into their entry. */
  it('every seat this device believes, under its seat, to the records key its entry names', async () => {
    expect(await readersIn(directory()).signers()).toEqual(
      [ADA, BO, CY].map((s) => ({ id: s.seat, wrappingPublicKey: s.statement.wrappingKey }))
    );
    /* The records key an entry names is the one the signer's released company key gives: the key their device opens with. */
    for (const s of [ADA, BO, CY])
      expect(s.statement.wrappingKey).toBe(recordsKeypairFrom(s.device.companyKey).publicKey);
  });

  /* RED WHEN: a copy is wrapped to a seat the account no longer holds, or whose entry names a records key its own wallet did not attest. */
  it('leaves out a seat not held now and one whose records key is not attested; a seat whose wallet is on no committee is wrapped to', async () => {
    const without = async (o: Parameters<typeof directory>[0]) =>
      (await readersIn(directory(o)).signers()).map((r) => r.id);
    expect(await without({ seats: [ADA.seat, BO.seat] })).toEqual([ADA.seat, BO.seat]);
    /* RED WHEN: a signer whose wallet key is not on the committee is left out of the vault's records. */
    expect(await without({ committee: [ADA.committeeKey, CY.committeeKey] })).toEqual([ADA.seat, BO.seat, CY.seat]);
    expect(await without({ attested: [ADA.attested, BO.attested] })).toEqual([ADA.seat, BO.seat]);
  });

  /* RED WHEN: a pool one signer's device writes cannot be opened by another signer's device with the records key its wallet released, or opens with a roster wrapping secret. */
  it("a pool written on one signer's device opens on another's with its own records key, and with no roster key", async () => {
    const store = new MemorySealedPoolStore();
    const notes: Note[] = [{ nonce: '01'.repeat(32), token: 'c1'.repeat(32), value: 5n }];
    const readers = readersIn(directory());
    await new SealedNotePool(store, ADA.device, readers.signers).create(VAULT, { notes });
    expect((await new SealedNotePool(store, BO.device, readers.signers).load(VAULT)).notes).toEqual(notes);
    await expect(
      new SealedNotePool(
        store,
        { signerId: BO.seat, wrappingSecret: newWrappingKeypair().secret },
        readers.signers
      ).load(VAULT)
    ).rejects.toThrow();
  });
});
