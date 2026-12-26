/**
 * A signer invited by address with a new threshold: the signed invitation names it, the proposal's payload binds it, and every device checks it.
 * The company: three seats at a threshold of one and a seat bar of two, every seat holding every right, and no vault but company-wide runs.
 */
import { addressFor, identityFromSecret } from 'midnight-identity';
import { checkShieldedAddress } from 'midnight-identity/wallet/address-shape';
import type { Hex } from 'vaults-core/core/crypto.js';
import { signSeatInvitation } from 'vaults-core/core/invitation.js';
import { MidnightCommitments } from 'vaults-core/midnight/commitments.js';
import { InvitationNotBound } from 'vaults-web-shared/company-change-on-device.js';
import { identityOfAChange } from 'vaults-web-shared/governed-call-builder.js';
import { inviteHere } from 'vaults-web-shared/invitation-on-device.js';
import { type KeptSeatInvitation } from 'vaults-web-shared/invitation-refusals.js';
import { openInvitationHere } from 'vaults-web-shared/invitation-taken-on-device.js';
import {
  approveSeatInvitationOnDevice,
  raiseSeatInvitationOnDevice,
  type SeatInvitationShown,
  signerByAddressDoorsOf
} from 'vaults-web-shared/seat-invited-on-device.js';
import { seatSignerOnDevice } from 'vaults-web-shared/signer-by-link.js';
import { removeSignerOnDevice } from 'vaults-web-shared/signer-removed-on-device.js';
import { writesOver } from 'vaults-web-shared/testing/writes-over-a-send.js';
import { describe, expect, it } from 'vitest';

import { theNetwork } from '../network-setting.js';
import { signerOfferOf } from '../testing/a-signer-offer-as-a-link-opens-it.js';
import { ACME, fromAda, keptNow, ORIGIN } from './a-company-of-two-seats.test-support.js';
import {
  aCompanyWhoseSignersChange,
  ADA,
  BO,
  CO,
  CY,
  deviceOf,
  events,
  KEY,
  rosterDoorsOf,
  type Seat,
  sendAs
} from './a-company-whose-signers-change-on-the-chain.test-support.js';

const { pureCircuits } = await import('vaults-contracts/account');

aCompanyWhoseSignersChange();

const NETWORK = theNetwork();
const ALL = MidnightCommitments.allVaults().toLowerCase();
const addressOf = (fill: number): string =>
  addressFor(identityFromSecret(new Uint8Array(32).fill(fill)).moneyAt(0).zswap, NETWORK).bech32;
const coinKeyAt = (address: string): Hex =>
  String(checkShieldedAddress(address, NETWORK).coinPublicKey).toLowerCase() as Hex;
const inviteAddressOf = (c: Hex, salt: Hex): Hex => MidnightCommitments.inviteAddressOf(c, salt);
const seatingDevice = (s: Seat) => ({ ...deviceOf(s), roster: rosterDoorsOf(s) });

/** Ada's device invites the wallet at `fill`'s address at `role` with `threshold`; what it kept, and the offer the link opens. */
const invitedAt = async (fill: number, threshold: string, role: 'approver' | 'initiator' = 'approver') => {
  const kept: KeptSeatInvitation[] = [];
  const made = await inviteHere(
    ACME,
    ADA,
    'signer',
    {
      name: `w${fill}`,
      role,
      person: 'unused',
      address: addressOf(fill),
      threshold
    },
    ORIGIN,
    writesOver(fromAda),
    signerByAddressDoorsOf(seatingDevice(ADA), KEY, NETWORK, MidnightCommitments, async (k) => {
      kept.push(k);
    })
  );
  const offer = signerOfferOf((await openInvitationHere(made.link, sendAs(null))).signed.offer.for);
  const proposal = (await keptNow.at(CO).read((r) => r.listProposals())).find(
    (p) => String(p.chainId).toLowerCase() === offer.invited.terms.proposal!.toLowerCase()
  )!;
  const shown: SeatInvitationShown = {
    proposal: proposal.id,
    name: `w${fill}`,
    role,
    address: offer.invited.terms.invite!.address,
    scope: offer.invited.terms.invite!.scope,
    coinPublicKey: coinKeyAt(addressOf(fill)),
    threshold
  };
  return { kept, offer, shown };
};

describe('A SIGNER INVITED BY ADDRESS SETS THE THRESHOLD THE SIGNERS APPROVED, ONCE THE SEAT IS TAKEN', () => {
  it(
    'the invitation names the threshold, and the proposal raised is the one its address, rights, threshold and salt make',
    { timeout: 120_000 },
    async () => {
      const before = events.length;
      const w = await invitedAt(81, '4');
      const terms = w.offer.invited.terms;
      /* RED WHEN: the threshold asked is not in the signed invitation the signers approve and the invitee takes the seat with. */
      expect(terms.invite!.threshold).toBe('4');
      /* RED WHEN: the proposal's payload leaves the threshold out, so the chain would seat at a number nobody approved. */
      const salt = w.offer.byAddress!.proposalSalt;
      const bound = identityOfAChange(
        { accountPure: pureCircuits },
        { kind: 'add-signer', address: terms.invite!.address, scope: terms.invite!.scope, threshold: '4' },
        salt
      );
      const unbound = identityOfAChange(
        { accountPure: pureCircuits },
        { kind: 'add-signer', address: terms.invite!.address, scope: terms.invite!.scope },
        salt
      );
      expect(terms.proposal).toBe(String(bound.chainId).toLowerCase());
      expect(String(unbound.chainId).toLowerCase()).not.toBe(terms.proposal);
      expect(events.slice(before)).toEqual(['chain propose']);
    }
  );

  it('RED WHEN: a threshold above the seats held once the seat is taken is raised, which the chain refuses only when the seat is taken', async () => {
    const before = events.length;
    const proposals = (await keptNow.at(CO).read((r) => r.listProposals())).length;
    await expect(invitedAt(82, '5')).rejects.toThrow(
      /Once this seat is taken the company has 4 signers, so it cannot need 5 approvals/u
    );
    expect(events.slice(before)).toEqual([]);
    expect((await keptNow.at(CO).read((r) => r.listProposals())).length).toBe(proposals);
  });

  it('RED WHEN: an initiator, which approves no run, is counted as an approver, and a threshold that leaves company-wide runs short is raised', async () => {
    const before = events.length;
    await expect(invitedAt(83, '4', 'initiator')).rejects.toThrow(
      /unable to pay: company-wide runs \(its runs need 4 approvals and 3 signers could give them\)\./u
    );
    expect(events.slice(before)).toEqual([]);
    /* The same seat at a threshold the three seats on every vault can meet is raised. */
    await invitedAt(84, '3', 'initiator');
    expect(events.slice(before)).toEqual(['chain propose']);
  });

  it(
    'another seat approves it only at the threshold its window showed, and checks it again before its approval is sent',
    { timeout: 120_000 },
    async () => {
      const w = await invitedAt(85, '2');
      const bo = seatingDevice(BO);
      const before = events.length;
      for (const changed of [
        { ...w.shown, threshold: '3' },
        { ...w.shown, threshold: undefined },
        { ...w.shown, threshold: '0' }
      ]) {
        /* RED WHEN: a proposal that sets another threshold than the window showed (or one where the window showed none) is approved. */
        await expect(
          approveSeatInvitationOnDevice(bo, { viewingKey: KEY, shown: changed }, inviteAddressOf),
          String(changed.threshold)
        ).rejects.toThrow(InvitationNotBound);
      }
      expect(events.slice(before)).toEqual([]);
      const done = await approveSeatInvitationOnDevice(bo, { viewingKey: KEY, shown: w.shown }, inviteAddressOf);
      expect(done.state).toBe('waiting-for-the-invitee');
      expect(events.slice(before)).toEqual(['chain approve']);
    }
  );

  it('RED WHEN: a raise taken up from another device carries the invitation without its threshold, and is raised as another proposal', async () => {
    const w = await invitedAt(86, '2');
    const { threshold: _t, ...without } = w.offer.invited.terms.invite!;
    /* Signed again by the seat that invited, so only the threshold is missing. */
    const stripped = signSeatInvitation({ ...w.offer.invited.terms, invite: without }, ADA.signingSecret as Hex);
    const before = events.length;
    await expect(
      raiseSeatInvitationOnDevice(
        seatingDevice(BO),
        {
          viewingKey: KEY,
          invited: stripped,
          proposalSalt: w.offer.byAddress!.proposalSalt,
          name: 'w86'
        },
        undefined
      )
    ).rejects.toThrow(/salt this proposal is raised under is not the one its invitation makes/u);
    expect(events.slice(before)).toEqual([]);
  });

  it('RED WHEN: an approval that meets the bar of a seat raising the threshold is sent while a directory version is filed and not yet anchored', async () => {
    const w = await invitedAt(87, '2');
    const bo = seatingDevice(BO);
    const read = bo.records!.directory;
    /* Bo's device reads one directory version filed past the newest anchored, which anchoring from here does not reach. */
    const behind = {
      ...bo,
      records: {
        ...bo.records!,
        directory: async (asked?: Parameters<typeof read>[0]) => {
          const d = await read(asked);
          return { ...d, dir: { ...d.dir, version: d.dir.version + 1 } };
        }
      }
    };
    const before = events.length;
    await expect(
      approveSeatInvitationOnDevice(behind, { viewingKey: KEY, shown: w.shown }, inviteAddressOf)
    ).rejects.toThrow(/is not raised while version \d+ of the company's directory is filed and not yet anchored/u);
    /* The device anchors what it can first; nothing reaches the chain's proposals. */
    expect(events.slice(before).filter((e) => e.startsWith('chain'))).toEqual([]);
  });

  it('RED WHEN: a removal is raised while a seat whose invitation raises the threshold above the bar it is approved at is open, and is stranded once that seat is taken', async () => {
    const before = events.length;
    const proposals = (await keptNow.at(CO).read((r) => r.listProposals())).length;
    await expect(removeSignerOnDevice(deviceOf(ADA), { viewingKey: KEY, leaf: CY.seat, name: 'cy' })).rejects.toThrow(
      /adds a signer whose seat sets the approvals the company needs to \d+ once it is taken, above the 2 this removal is approved at.*Let the person take that seat first, or withdraw that invitation/u
    );
    expect(events.slice(before)).toEqual([]);
    expect((await keptNow.at(CO).read((r) => r.listProposals())).length).toBe(proposals);
  });

  it('RED WHEN: a seat entered under the leaf its person sent drops the threshold its invitation names, and is raised keeping the one in force', async () => {
    await expect(
      seatSignerOnDevice(seatingDevice(ADA), {
        companyKeys: KEY,
        signerId: 'sgn_none',
        readOut: '',
        // @ts-expect-error a threshold has no place in this seating's input: the invalid input the seating refuses
        invite: { scope: ALL, threshold: '2' }
      })
    ).rejects.toThrow(/a seat entered under the leaf its person sent keeps the threshold in force/u);
  });
});
