/* A seat taken by address is admitted only on the invitation its approved proposal carries, under the id that invitation's
   salt makes: never on another, and never stopped for good by a record filed under that id or by a chain not read. */
import { sealingWith } from 'vaults-core/core/company-key.js';
import { type Hex, toHex } from 'vaults-core/core/crypto.js';
import {
  invitationIdOf,
  invitationProposalSalt,
  type SeatByAddressChange,
  seatByAddressChangeOf,
  seatInvitationRefusal,
  signSeatInvitation
} from 'vaults-core/core/invitation.js';
import { newSeatInvitation, SeatKeyNotFromTheInvitee } from 'vaults-core/core/seat-invite-proof.js';
import { proposalEntry } from 'vaults-core/midnight/record-manifest.js';
import { ReadRanOutOfTime } from 'vaults-web-shared/read-bound.js';
import { admitSignerHere } from 'vaults-web-shared/roster-filed-here.js';
import { rosterHere } from 'vaults-web-shared/roster-here.js';
import {
  approveSeatInvitationOnDevice,
  raiseSeatInvitationOnDevice
} from 'vaults-web-shared/seat-invited-on-device.js';
import { SeatNotReadOnTheChain } from 'vaults-web-shared/seat-not-read-on-the-chain.js';
import { seatingOf, waitingHere, WaitingIdTaken } from 'vaults-web-shared/seat-request-here.js';
import { beforeAll, describe, expect, it } from 'vitest';

import { acmeReads, keptNow } from './a-company-of-two-seats.test-support.js';
import {
  aCompanyWhoseSignersChange,
  ADA,
  BO,
  CO,
  companyNow,
  CY,
  events,
  ID,
  KEY,
  rosterDoorsOf
} from './a-company-whose-signers-change-on-the-chain.test-support.js';
import {
  addressOf,
  coinKeyAt,
  EVE,
  HAL,
  inviteAddressOf,
  invited,
  IVY,
  KIT,
  PAT,
  ROY,
  seated,
  seatingDevice,
  seatTaken,
  secondRecordFor,
  signedAgain,
  withCommitments
} from './a-signer-invited-by-address.test-support.js';
aCompanyWhoseSignersChange();

describe('A SEAT TAKEN BY ADDRESS IS ADMITTED ONLY ON THE INVITATION ITS PROPOSAL CARRIES', () => {
  let eve: Awaited<ReturnType<typeof invited>>;

  beforeAll(async () => {
    eve = await seated(EVE);
  }, 120_000);

  it(
    'RED WHEN: a seat taken by address is admitted on an invitation other than the one the approved proposal carries, naming a person nobody approved',
    { timeout: 120_000 },
    async () => {
      const hal = await invited(HAL);
      await approveSeatInvitationOnDevice(seatingDevice(BO), { viewingKey: KEY, shown: hal.shown }, inviteAddressOf);
      /* Ada's seat signs a second invitation for the same proposal, address, role and rights, naming another person, with a seat secret made for that name, and Hal's request carries it. */
      const renamed = signSeatInvitation({ ...hal.offer.invited.terms, name: 'mallory' }, ADA.signingSecret as Hex);
      const seat = newSeatInvitation(sealingWith(KEY, 0).key, CO, 'mallory', 'approver', renamed.terms.invitation);
      const forged = {
        ...hal,
        offer: { ...hal.offer, name: 'mallory', invited: renamed, seat: { nonce: seat.nonce, secret: seat.secret } }
      };
      const signerId = await seatTaken(HAL, forged, { sealed: { name: 'mallory' } });
      await expect(admitSignerHere(withCommitments(ADA), { signerId, readOut: '', name: 'mallory' })).rejects.toThrow(
        /not the invitation the proposal its seat was approved on carries/u
      );
      expect((await companyNow()).signers.find((x) => x.name === 'mallory')?.status).not.toBe('active');
    }
  );

  it(
    "RED WHEN: a record under the approved proposal's id, filed and signed by a key that is no seat, stops a seat the approvers approved from being admitted",
    { timeout: 120_000 },
    async () => {
      const ivy = await invited(IVY);
      await approveSeatInvitationOnDevice(seatingDevice(BO), { viewingKey: KEY, shown: ivy.shown }, inviteAddressOf);
      const signerId = await seatTaken(IVY, ivy);
      /* The service serves a second record under the same id on the network, its invitation naming another person, filed and signed by a key of nobody's. */
      const { rec, filing } = await secondRecordFor(
        ivy,
        'mallory',
        toHex(new Uint8Array(32).fill(9)) as Hex,
        'prp_decoydecoyde'
      );
      await keptNow.proposal({ ...rec, ...filing, id: 'prp_decoydecoyde', status: 'executed' });
      await admitSignerHere(withCommitments(ADA), { signerId, readOut: '', name: IVY.name });
      expect((await companyNow()).signers.find((x) => x.name === IVY.name)).toMatchObject({ status: 'active' });
    }
  );

  it(
    'a seat is admitted with the role the approvers approved though, after the network seated it, a seat that may invite files another invitation under its id',
    { timeout: 120_000 },
    async () => {
      const kit = await invited(KIT);
      await approveSeatInvitationOnDevice(seatingDevice(BO), { viewingKey: KEY, shown: kit.shown }, inviteAddressOf);
      const signerId = await seatTaken(KIT, kit);
      /* After the network seated Kit, Ada's seat files a second record under the same id, its invitation naming another person. */
      const { rec, filing } = await secondRecordFor(kit, 'mallory', ADA.signingSecret as Hex, 'prp_secondrecor2');
      await keptNow.proposal({ ...rec, ...filing, id: 'prp_secondrecor2', status: 'executed' });
      await ADA.entered.enter([proposalEntry(CO, filing)]);
      const doors = withCommitments(ADA);
      const takesAny = {
        ...doors,
        reads: {
          ...doors.reads,
          proposalIdentity: async (change: SeatByAddressChange, salt: string) => ({
            ...(await acmeReads.proposalIdentity(change, salt)),
            chainId: String(kit.proposal.chainId).toLowerCase()
          })
        }
      };
      /* RED WHEN: two invitations believed under the seated id are told apart by a choice, and the person is seated with one of them. */
      await expect(admitSignerHere(takesAny, { signerId, readOut: '', name: KIT.name })).rejects.toThrow(
        /Two proposals this device believes, each filed and signed by a seat that may invite, carry different invitations/u
      );
      expect((await companyNow()).signers.find((x) => x.name === KIT.name)?.status).not.toBe('active');
      /* RED WHEN: a record filed after the seat, whose invitation does not make the seated id, is believed, so the person is never admitted. */
      await admitSignerHere(doors, { signerId, readOut: '', name: KIT.name });
      expect((await companyNow()).signers.find((x) => x.name === KIT.name)).toMatchObject({ status: 'active' });
    }
  );

  it(
    'RED WHEN: a proposal to seat an address is raised under a salt the inviting seat chose, so its id commits to the address and rights and not to the person and role',
    { timeout: 120_000 },
    async () => {
      const ada = seatingDevice(ADA);
      const { proposal: _id, ...terms } = eve.offer.invited.terms;
      const salt = toHex(new Uint8Array(32).fill(0x5e)) as Hex;
      const { chainId } = await ada.builder.proposalIdentity!(seatByAddressChangeOf(terms.invite!), salt);
      const chosen = signSeatInvitation(
        { ...terms, invitation: invitationIdOf(toHex(new Uint8Array(32).fill(0x5f)) as Hex), proposal: chainId as Hex },
        ADA.signingSecret as Hex
      );
      /* RED WHEN: the salt leaves out the threshold, the rights or the address, so another invitation naming them differently makes the same proposal. */
      const signedBy = eve.offer.invited.signedBy;
      for (const invite of [
        { ...terms.invite!, threshold: '3' },
        { ...terms.invite!, scope: '5d'.repeat(32) as Hex },
        { ...terms.invite!, address: '5e'.repeat(32) as Hex }
      ]) {
        expect(invitationProposalSalt({ terms: { ...terms, invite }, signedBy })).not.toBe(
          invitationProposalSalt({ terms, signedBy })
        );
      }
      /* RED WHEN: the salt leaves out the key that signed the invitation, so any seat that may invite can make the same proposal. */
      expect(invitationProposalSalt({ terms, signedBy: '5f'.repeat(32) as Hex })).not.toBe(
        invitationProposalSalt({ terms, signedBy })
      );
      const before = events.length;
      await expect(
        raiseSeatInvitationOnDevice(
          ada,
          {
            viewingKey: KEY,
            invited: chosen,
            proposalSalt: salt,
            name: EVE.name,
            coinPublicKey: coinKeyAt(addressOf(EVE.fill))
          },
          inviteAddressOf
        )
      ).rejects.toThrow(/salt this proposal is raised under is not the one its invitation makes/u);
      /* RED WHEN: an invitation raised under its own salt is raised though it names another proposal than its change and that salt make. */
      const misnamed = signSeatInvitation(
        { ...eve.offer.invited.terms, proposal: 'ab'.repeat(32) as Hex },
        ADA.signingSecret as Hex
      );
      await expect(
        raiseSeatInvitationOnDevice(
          ada,
          {
            viewingKey: KEY,
            invited: misnamed,
            proposalSalt: eve.offer.byAddress!.proposalSalt,
            name: EVE.name,
            coinPublicKey: coinKeyAt(addressOf(EVE.fill))
          },
          inviteAddressOf
        )
      ).rejects.toThrow(/not the one its address, rights, threshold and salt make/u);
      expect(events.slice(before)).toEqual([]);
    }
  );

  it('a seat invitation signed again over the same terms is another valid signature', () => {
    const copy = signedAgain(eve.offer.invited, ADA.signingSecret as Hex);
    expect([seatInvitationRefusal(copy), copy.signature === eve.offer.invited.signature]).toEqual([null, false]);
  });

  it(
    "RED WHEN: a request the service names with a seated signer's id is filed as that signer at the joiner's seat, and every device then refuses the roster",
    { timeout: 120_000 },
    async () => {
      const pat = await invited(PAT);
      await approveSeatInvitationOnDevice(seatingDevice(BO), { viewingKey: KEY, shown: pat.shown }, inviteAddressOf);
      const own = await seatTaken(PAT, pat);
      const cys = ID[CY.person]!;
      /* The service answers the request under Cy's id, as only the service chooses the id a person waits under. */
      const named = async (from: string, to: string): Promise<void> => {
        const rec = (await keptNow.at(CO).read((r) => r.getAccount()))!;
        await keptNow.account({
          ...rec,
          pendingSigners: rec.pendingSigners.map((p) => (p.id === from ? { ...p, id: to } : p))
        });
      };
      await named(own, cys);
      const before = (await rosterHere(rosterDoorsOf(ADA))).version;
      const refused = await admitSignerHere(withCommitments(ADA), {
        signerId: cys,
        readOut: '',
        name: PAT.name
      }).catch((e: unknown) => e);
      expect(refused).toBeInstanceOf(WaitingIdTaken);
      /* RED WHEN: a roster is filed under an id another entry carries, so Cy's keys sit at Pat's seat and no device can read the roster again. */
      expect((await rosterHere(rosterDoorsOf(ADA))).version).toBe(before);
      expect(
        (await companyNow()).signers
          .filter((x) => x.id === cys && x.status === 'active')
          .map((x) => x.leafCommitment?.toLowerCase())
      ).toEqual([CY.seat.toLowerCase()]);
      /* Under the id the service first gave it, the same request is admitted. */
      await named(cys, own);
      await admitSignerHere(withCommitments(ADA), { signerId: own, readOut: '', name: PAT.name });
      expect((await companyNow()).signers.find((x) => x.name === PAT.name)?.status).toBe('active');
    }
  );

  /* Raises a proposal, approves it and seats a signer through the simulated chain, which hashes the signers' tree again on every call: about 7 s alone and more beside a parallel run, so it has the longest limit this folder uses. */
  it(
    'RED WHEN: a chain that could not be read for the seat an invitation by address took is told as another seat, and the person is refused for good',
    { timeout: 120_000 },
    async () => {
      const roy = await invited(ROY);
      await approveSeatInvitationOnDevice(seatingDevice(BO), { viewingKey: KEY, shown: roy.shown }, inviteAddressOf);
      const signerId = await seatTaken(ROY, roy);
      const read = await rosterHere(rosterDoorsOf(BO));
      const seating = seatingOf(read, rosterDoorsOf(BO).reads);
      const waitingWith = (
        invitedSeats: (proposals: readonly string[]) => Promise<Readonly<Record<string, string | null>>>
      ) =>
        waitingHere(read.sealed, read.account, KEY, signerId, '', { ...seating, invitedSeats }).catch(
          (e: unknown) => e
        );
      for (const unread of [
        async () => {
          throw new ReadRanOutOfTime('The network (invited-seats)');
        },
        async () => {
          throw new Error('the indexer refused the query');
        },
        /* What a device whose wallet names no indexer answers: nothing, for any proposal. */
        async () => ({})
      ]) {
        const e = await waitingWith(unread);
        expect(e).toBeInstanceOf(SeatNotReadOnTheChain);
        expect(e).not.toBeInstanceOf(SeatKeyNotFromTheInvitee);
      }
      /* RED WHEN: a chain that shows the proposal took another seat is told as a chain not read, and the person is asked to press again for a seat that is not theirs. */
      expect(
        await waitingWith(async (proposals) => Object.fromEntries(proposals.map((x) => [x, '5d'.repeat(32)])))
      ).toBeInstanceOf(SeatKeyNotFromTheInvitee);
      /* Read again, the same request is admitted. */
      await admitSignerHere(withCommitments(ADA), { signerId, readOut: '', name: ROY.name });
      expect((await companyNow()).signers.find((x) => x.name === ROY.name)?.status).toBe('active');
    }
  );
});
