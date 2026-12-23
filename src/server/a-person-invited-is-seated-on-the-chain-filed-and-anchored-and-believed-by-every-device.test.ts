/**
 * One person invited and seated, followed from the devices to the chain, the directory, the roster and the anchor, over real HTTP.
 * Two probes put a request and an entry before the devices that a link holder who is not the person invited could make: each is refused.
 */
import { identityFromSecret } from 'midnight-identity';
import { committeeKeyFor, committeeSigningKeyFor } from 'midnight-identity/profile/committee-key';
import { signDirectoryEntry } from 'midnight-identity/profile/records-key';
import type { Hex } from 'vaults-core/core/crypto.js';
import { invitationIdOf, newInvitationToken, signSeatInvitation } from 'vaults-core/core/invitation.js';
import { seatInvitationIn } from 'vaults-core/core/proposal-filing.js';
import { openFromInbox } from 'vaults-core/core/sealed-records.js';
import type { PendingSignerPayload } from 'vaults-core/core/types.js';
import { MidnightCommitments } from 'vaults-core/midnight/commitments.js';
import { directoryEntryMade } from 'vaults-core/midnight/seat-directory.js';
import { aJoinersWallet } from 'vaults-core/testing/a-joiners-wallet.js';
import { newSeatKeys } from 'vaults-web-shared/accept-seat.js';
import { fileTheOwedDirectoryEntry } from 'vaults-web-shared/directory-filed-here.js';
import { inviteHere } from 'vaults-web-shared/invitation-on-device.js';
import { acceptAsSignerHere, openInvitationHere } from 'vaults-web-shared/invitation-taken-on-device.js';
import type { PendingSeat } from 'vaults-web-shared/keyring.js';
import { type OwedDirectoryEntry } from 'vaults-web-shared/keyring-blob.js';
import { recordsEnteredFor } from 'vaults-web-shared/record-entered-here.js';
import { anchorTheRecordsHere } from 'vaults-web-shared/records-anchored-here.js';
import { manifestServiceOf, serviceSource } from 'vaults-web-shared/records-source.js';
import { admitSignerHere, foldOffersHere, offerVaultKeysHere } from 'vaults-web-shared/roster-filed-here.js';
import { rosterHere } from 'vaults-web-shared/roster-here.js';
import { refuseASeatNotForTheInvited, seatingOf } from 'vaults-web-shared/seat-request-here.js';
import { seatSignerOnDevice } from 'vaults-web-shared/signer-by-link.js';
import { throughAView } from 'vaults-web-shared/testing/anchor-doors-through-a-view.js';
import { leafOfTheContract, leavesOfTheContract, seatOpenedFor } from 'vaults-web-shared/testing/directory-seats.js';
import { proposalMadeByHere } from 'vaults-web-shared/testing/invitation-approved.js';
import { viewOver, writesOver } from 'vaults-web-shared/testing/writes-over-a-send.js';
import { describe, expect, it } from 'vitest';

import { ACME, aRecordFiledBy, fromAda, ORIGIN } from './a-company-of-two-seats.test-support.js';
import {
  aCompanyWhoseSignersChange,
  ADA,
  ADDRESS,
  anchorDoorsOf,
  api,
  BO,
  CO,
  committeeKeyOfLeaf,
  companyNow,
  deviceOf,
  directoryOf,
  events,
  KEY,
  LABEL,
  readCompany,
  recordsReadBy,
  rosterDoorsOf,
  type Seat,
  seatsOnTheChain,
  sendAs,
  theInviteeTakesTheSeatHere,
  walletOf
} from './a-company-whose-signers-change-on-the-chain.test-support.js';

aCompanyWhoseSignersChange();

/** Dee's wallet, and the key it gives for the company: the key her seat's leaf commits to. */
const DEES_WALLET = identityFromSecret(new Uint8Array(32).fill(4));
const DEES_KEY = committeeKeyFor(DEES_WALLET, LABEL) as { tag: string; value: string };
/** Dees's wallet, which signs the address it takes the seat with. */
const DEES_SIGNS = aJoinersWallet(committeeSigningKeyFor(DEES_WALLET, LABEL).value as Hex, 41);
/** The company key Dee's wallet releases, which her records key is made from. */
const DEES_COMPANY_KEY = new Uint8Array(32).fill(104);

/** The signers `s`'s device believes are seated, as its roster reads them. */
const activeIn = async (s: Seat): Promise<string[]> =>
  (await rosterHere(rosterDoorsOf(s))).account.signers.filter((x) => x.status === 'active').map((x) => x.name);
/** A seat's device, with the roster it reads and admits through. */
const seatingDevice = (s: Seat) => ({ ...deviceOf(s), roster: rosterDoorsOf(s) });

describe("A PERSON INVITED AND SEATED FROM THE SIGNERS' OWN DEVICES, TRACED TO THE CHAIN AND THE ANCHOR", () => {
  it('DEE IS SEATED ON THE CHAIN, ADMITTED TO THE ROSTER, FILES HER OWN ENTRY WITH HER INVITATION, AND EVERY DEVICE BELIEVES HER AND OPENS EVERY BATCH', async () => {
    /* Ada's device invites Dee, its seat signing who the seat is for; Dee's device accepts under her own sign-in and wallet. */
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
    const dee = kept[0]!;
    const leaf = leafOfTheContract(dee.opening!)!;
    committeeKeyOfLeaf.set(leaf, DEES_KEY);
    const signerId = accepted.signerId!;

    /* Probe: the same request with the opening of another wallet's leaf, as a link holder who is not Dee could seal it. */
    const sealed = (await readCompany((r) => r.getAccount()))!;
    const box = sealed.pendingSigners.find((p) => p.id === signerId)!;
    const payload = openFromInbox<PendingSignerPayload>(box.sealed, CO, KEY);
    const seating = seatingOf(await rosterHere(rosterDoorsOf(ADA)), { leaves: leavesOfTheContract });
    await expect(refuseASeatNotForTheInvited(sealed, KEY, box, payload, seating)).resolves.toBeUndefined();
    const another = seatOpenedFor({ tag: 'schnorr', value: '5e'.repeat(32) }, 7).opening;
    /* RED WHEN: an approving device approves a leaf whose opening does not prove it for the wallet the request names. */
    await expect(
      refuseASeatNotForTheInvited(sealed, KEY, box, { ...payload, opening: another }, seating)
    ).rejects.toThrow(/not made for the wallet it names/u);

    /*
     * Ada's device raises the proposal to invite the address Dee's wallet signed, which is her approval; Bo's device approves it. Dee's own
     * wallet then takes the seat, and Bo's device admits her.
     */
    const at = DEES_SIGNS.at;
    /* At the rights Dee's own seat was made with: an approver's, as her invitation offers; at the address her wallet signed. */
    const invite = { scope: dee.scope };
    const raised = await seatSignerOnDevice(seatingDevice(ADA), {
      companyKeys: KEY,
      signerId,
      readOut: accepted.fingerprint,
      invite,
      inviteAddressOf: (c: Hex, salt: Hex) => MidnightCommitments.inviteAddressOf(c, salt)
    });
    expect(raised.state).toBe('waiting-for-approvals');
    /*
     * RED WHEN: the proposal Bo approves is raised under a salt that does not commit to the invitation it carries, so the
     * approvers would agree to an address and rights and never to the role Dee was invited at.
     */
    const raisedUnder = seatInvitationIn(await readCompany((r) => r.listProposals()), CO, KEY, leaf)!;
    expect([raisedUnder.terms.role, raisedUnder.terms.proposal, proposalMadeByHere(raisedUnder)]).toEqual([
      'approver',
      raised.round!.chainId.toLowerCase(),
      raised.round!.chainId.toLowerCase()
    ]);
    /* RED WHEN: the approved proposal is carried out by a signer's device, and not left for the person invited. */
    expect(
      (
        await seatSignerOnDevice(seatingDevice(BO), {
          companyKeys: KEY,
          signerId,
          readOut: accepted.fingerprint,
          invite,
          inviteAddressOf: (c: Hex, salt: Hex) => MidnightCommitments.inviteAddressOf(c, salt)
        })
      ).state
    ).toBe('waiting-for-the-invitee');
    theInviteeTakesTheSeatHere(
      raised.round!.chainId,
      { coinPublicKey: MidnightCommitments.coinPublicKeyOf(at.coinSecretKey), addressSalt: at.addressSalt },
      leaf
    );
    /* RED WHEN: she is not admitted once the chain holds her seat. */
    await admitSignerHere(rosterDoorsOf(BO), { signerId, readOut: accepted.fingerprint });
    expect(events).toEqual(['chain propose', 'chain approve', `chain seatInvited ${leaf}`]);
    expect(seatsOnTheChain()).toContain(leaf);
    /* RED WHEN: the person seated on the chain is not admitted to the roster. */
    expect((await companyNow()).signers.find((x) => x.name === 'dee')?.status).toBe('active');
    /* Admitted, and not yet believed. RED WHEN: a roster entry's wallet is believed before the seat's own directory entry proves it. */
    expect(await activeIn(BO)).not.toContain('dee');

    /* Probe: an entry for Dee's seat, under her own wallet, carrying an invitation that names somebody else, filed first. */
    const statement = signDirectoryEntry(DEES_WALLET, LABEL, ADDRESS, DEES_COMPANY_KEY, dee.signingPublicKey, leaf);
    const forSomebodyElse = signSeatInvitation(
      {
        company: CO,
        invitation: invitationIdOf(newInvitationToken()),
        person: 'mallory',
        name: 'dee',
        role: 'approver',
        leaf: leaf as Hex
      },
      ADA.signingSecret as Hex
    );
    const wrong = directoryEntryMade({
      company: CO,
      person: 'dee',
      committeeKey: DEES_KEY,
      signed: statement,
      opening: dee.opening!,
      signingSecret: dee.signingSecret,
      viewingKey: KEY,
      invited: forSomebodyElse
    });
    const probe = (await readCompany((r) => r.directoryFilingsOf())).length + 1;
    expect(
      (
        await sendAs('dee')(`/api/accounts/${CO}/directory/${probe}`, {
          method: 'POST',
          body: JSON.stringify({ company: CO, version: probe, change: { kind: 'claim', entry: wrong } })
        })
      ).status
    ).toBe(201);

    /* Dee's own device files her entry, with the invitation it reads from the proposal that seated her. */
    let owed: OwedDirectoryEntry | null = {
      person: 'dee',
      company: LABEL,
      signed: { committeeKey: DEES_KEY, entry: statement },
      opening: dee.opening!
    };
    const filed = await fileTheOwedDirectoryEntry(
      CO,
      {
        read: () => owed,
        settle: async () => {
          owed = null;
        }
      },
      async () => ({ signingSecret: dee.signingSecret, viewingKey: KEY }),
      async () => ADA.seat,
      viewOver(api('dee'), CO)
    );
    /* RED WHEN: the proposal that seated her does not carry her invitation with her leaf, so her entry waits for it for good. */
    expect(filed).toBe('filed');
    const own = (await readCompany((r) => r.directoryFilingsOf())).length;
    expect(own).toBe(probe + 1);

    /* Every member's device believes her own entry at the invitation's role, and no device believes the probe's. */
    for (const s of [ADA, BO]) {
      const here = await directoryOf(s)();
      /* RED WHEN: an entry is believed with an invitation that names another person than the entry's. */
      expect(
        here.dir.seats.find((x) => x.seat === leaf),
        s.person
      ).toMatchObject({ person: 'dee', role: 'approver', retired: null });
      expect([...(here.refusedAt ?? [])], s.person).toEqual([probe]);
    }
    /* RED WHEN: the roster does not believe the person seated once her own entry proves her wallet. */
    expect(await activeIn(BO)).toContain('dee');

    /* Dee gives her vault keys from her own device and Ada's device folds them into the roster: her wallet's statement is read from it. */
    const deeAsASeat: Pick<Seat, 'person' | 'n' | 'seat' | 'signingSecret' | 'entered'> = {
      person: 'dee',
      n: 4,
      seat: leaf,
      signingSecret: dee.signingSecret,
      entered: recordsEnteredFor(manifestServiceOf(serviceSource(api('dee'), CO)), CO, dee.signingSecret)
    };
    await offerVaultKeysHere(
      CO,
      {
        signerId,
        signingSecret: dee.signingSecret,
        committeeKey: DEES_KEY,
        ...walletOf(deeAsASeat),
        entry: statement,
        viewingKey: KEY
      },
      viewOver(api('dee'), CO)
    );
    expect(await foldOffersHere(rosterDoorsOf(ADA))).toEqual({ folded: [leaf], refused: [] });

    /* Ada's device anchors Dee's entry; Dee files a record and it is anchored after it. */
    events.length = 0;
    expect((await anchorTheRecordsHere(throughAView(anchorDoorsOf(ADA)))).anchored).toBeGreaterThan(0);
    const deesRecord = await aRecordFiledBy(deeAsASeat, 'prp_filed_by_dee', 'proposal');
    await deeAsASeat.entered.enter([deesRecord]);
    expect((await anchorTheRecordsHere(throughAView(anchorDoorsOf(ADA)))).anchored).toBeGreaterThan(0);
    expect(events).toEqual(['anchored', 'anchored']);

    /* The company's records, checked from their first header on every device, Dee's own among them: every batch opens. */
    for (const s of [ADA, BO, deeAsASeat]) {
      /* RED WHEN: the joiner's entry is not anchored with the company's records, or a batch after it does not open. */
      expect(
        await directoryOf(s)().then(
          (h) => h.records.directory.has(own),
          (e: Error) => e.message
        ),
        s.person
      ).toBe(true);
      const read = await recordsReadBy(s, {
        records: [{ store: 'company', kind: 'proposal', id: 'prp_filed_by_dee' }]
      });
      expect(read.records.stopped, s.person).toBeNull();
      expect(
        read.records.history.get('company:proposal:prp_filed_by_dee')?.map((v) => v.version),
        s.person
      ).toEqual([1]);
    }
  }, 170_000);
});
