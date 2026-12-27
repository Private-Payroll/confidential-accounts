/**
 * A signer invited by address, followed from the inviting device to the chain, the roster and the directory.
 * Dee's own wallet takes the seat the proposal names and is admitted; every device then believes her entry at the invitation's role.
 */
import { x25519 } from '@noble/curves/ed25519.js';
import { addressFor, identityFromSecret } from 'midnight-identity';
import { committeeKeyFor } from 'midnight-identity/profile/committee-key';
import { signDirectoryEntry } from 'midnight-identity/profile/records-key';
import { seatKeysFor } from 'midnight-identity/profile/seat-keys';
import { checkShieldedAddress } from 'midnight-identity/wallet/address-shape';
import { type Hex, signingPublicKeyOf, toHex } from 'vaults-core/core/crypto.js';
import {
  acceptanceProofOf,
  type EmployeeOffer,
  invitationIdOf,
  invitationLink,
  invitationProposalSalt,
  newInvitationToken,
  type SignerOffer,
  signSeatInvitation,
  tokenOfLink,
  type VendorOffer
} from 'vaults-core/core/invitation.js';
import { addressesInvitedIn, GOVERNANCE_LIFE_SECONDS } from 'vaults-core/core/proposal-filing.js';
import { inboxPublicKey, sealToInbox } from 'vaults-core/core/sealed-records.js';
import { proveSeatKeys } from 'vaults-core/core/seat-invite-proof.js';
import { seatBlinding } from 'vaults-core/core/seat-opening.js';
import { scopeOfRole } from 'vaults-core/core/seat-rights.js';
import { storedSignerLeaf } from 'vaults-core/core/signer-leaf.js';
import type { PendingSignerPayload } from 'vaults-core/core/types.js';
import { MidnightCommitments } from 'vaults-core/midnight/commitments.js';
import { bodyField, bodyString } from 'vaults-core/testing/answer-body.js';
import { addressSeatedOrInvitedRefusal } from 'vaults-web-shared/address-seated-or-invited.js';
import { governOnDevice } from 'vaults-web-shared/company-change-on-device.js';
import { fileTheOwedDirectoryEntry } from 'vaults-web-shared/directory-filed-here.js';
import { firstAskRefusal } from 'vaults-web-shared/invitation-asked-again.js';
import { inviteHere } from 'vaults-web-shared/invitation-on-device.js';
import { InvitationNotMade, type InviteSpecs, type KeptSeatInvitation } from 'vaults-web-shared/invitation-refusals.js';
import { InvitationRaisedNotFiled } from 'vaults-web-shared/invitation-signer-filed.js';
import { openInvitationHere } from 'vaults-web-shared/invitation-taken-on-device.js';
import { type OwedDirectoryEntry } from 'vaults-web-shared/keyring-blob.js';
import { admitSignerHere } from 'vaults-web-shared/roster-filed-here.js';
import { rosterHere } from 'vaults-web-shared/roster-here.js';
import {
  raiseSeatInvitationOnDevice,
  type SeatInvitationToRaise,
  signerByAddressDoorsOf
} from 'vaults-web-shared/seat-invited-on-device.js';
import { SEAT_READ_STOP } from 'vaults-web-shared/seat-not-read-on-the-chain.js';
import { viewOver, writesOver } from 'vaults-web-shared/testing/writes-over-a-send.js';
import { describe, expect, it } from 'vitest';

import { theNetwork } from '../network-setting.js';
import { signerOfferOf } from '../testing/a-signer-offer-as-a-link-opens-it.js';
import {
  ACME,
  acmeReads,
  fromAda,
  keptNow,
  ORIGIN,
  seatsTakenByInvitation
} from './a-company-of-two-seats.test-support.js';
import {
  aCompanyWhoseSignersChange,
  ADA,
  ADDRESS,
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
  rosterDoorsOf,
  type Seat,
  seatsOnTheChain,
  sendAs,
  theInviteeTakesTheSeatHere
} from './a-company-whose-signers-change-on-the-chain.test-support.js';

aCompanyWhoseSignersChange();

const NETWORK = theNetwork();
const DEES_WALLET = identityFromSecret(new Uint8Array(32).fill(4));
const DEES_KEY = committeeKeyFor(DEES_WALLET, LABEL) as { tag: string; value: string };
const DEES_ADDRESS = addressFor(DEES_WALLET.moneyAt(0).zswap, NETWORK).bech32;
const DEES_COMPANY_KEY = new Uint8Array(32).fill(104);
const DEES_COIN_KEY = String(checkShieldedAddress(DEES_ADDRESS, NETWORK).coinPublicKey).toLowerCase() as Hex;
const addressOfWallet = (fill: number): string =>
  addressFor(identityFromSecret(new Uint8Array(32).fill(fill)).moneyAt(0).zswap, NETWORK).bech32;
const coinKeyAt = (address: string): Hex =>
  String(checkShieldedAddress(address, NETWORK).coinPublicKey).toLowerCase() as Hex;
const inviteAddressOf = (c: Hex, salt: Hex): Hex => MidnightCommitments.inviteAddressOf(c, salt);
const seatingDevice = (s: Seat) => ({ ...deviceOf(s), roster: rosterDoorsOf(s) });
const activeIn = async (s: Seat): Promise<string[]> =>
  (await rosterHere(rosterDoorsOf(s))).account.signers.filter((x) => x.status === 'active').map((x) => x.name);

/** Dee's wallet's own seat for the company: seat `n` of its seats, with the rights the invitation gives. */
const deesSeat = (n: number, scope: Hex) => {
  const keys = seatKeysFor(DEES_WALLET, LABEL, n);
  const signingSecret = toHex(keys.signingSecret) as Hex;
  const salt = toHex(keys.salt) as Hex;
  const walletKey = { tag: 'schnorr' as const, value: DEES_KEY.value.toLowerCase() };
  const blinding = seatBlinding(walletKey, salt) as Hex;
  const leaf = storedSignerLeaf({ signingSecret, blinding, scope }, MidnightCommitments).toLowerCase();
  return {
    signingSecret,
    leaf,
    wrappingPublicKey: toHex(x25519.getPublicKey(keys.wrappingSecret)) as Hex,
    signingPublicKey: signingPublicKeyOf(signingSecret).toLowerCase() as Hex,
    opening: {
      publicKey: MidnightCommitments.signerPublicKey(signingSecret).toLowerCase(),
      scope,
      blinding,
      walletKey,
      salt
    }
  };
};

describe('A SIGNER INVITED BY ADDRESS IS SEATED BY THEIR OWN WALLET, AND BELIEVED BY EVERY DEVICE', () => {
  it("Ada raises Dee's seat by her address before anybody accepts, Bo approves from the offer, Dee's wallet takes it, and every device believes her", async () => {
    const kept: KeptSeatInvitation[] = [];
    const keep = async (k: KeptSeatInvitation) => {
      expect(events).toEqual([]);
      kept.push(k);
    };
    const made = await inviteHere(
      ACME,
      ADA,
      'signer',
      { name: 'dee', role: 'approver', person: 'unused', address: DEES_ADDRESS },
      ORIGIN,
      writesOver(fromAda),
      signerByAddressDoorsOf(seatingDevice(ADA), KEY, NETWORK, MidnightCommitments, keep)
    );
    /* RED WHEN: the proposal waits for an acceptance, or is not the one the invitation names, under the salt the offer carries. */
    expect(events).toEqual(['chain propose']);
    /* RED WHEN: what the invitee's wallet takes the seat with exists only at the service: Ada's device keeps the token and
     * the offer it signed, with the address, the salts and the rights, before anything is raised. */
    expect(kept).toHaveLength(1);
    expect(kept[0]!.link).toBe(made.link);
    expect(kept[0]!.token).toBe(tokenOfLink(made.link));
    expect(kept[0]!.offer).toEqual((await openInvitationHere(made.link, sendAs(null))).signed);
    const opened = await openInvitationHere(made.link, sendAs(null));
    const offer = signerOfferOf(opened.signed.offer.for);
    const terms = offer.invited.terms;
    expect(offer.byAddress?.address).toBe(DEES_ADDRESS);
    expect(terms.leaf).toBeUndefined();
    const coinKey = String(checkShieldedAddress(DEES_ADDRESS, NETWORK).coinPublicKey).toLowerCase();
    expect(terms.invite!.address).toBe(
      MidnightCommitments.inviteAddressOf(coinKey as Hex, terms.invite!.salt).toLowerCase()
    );
    /* Bo's device approves it from the offer alone, which reaches the seat bar; nobody's device carries it out. */
    const bosRaise: SeatInvitationToRaise = {
      invited: offer.invited,
      proposalSalt: offer.byAddress!.proposalSalt,
      name: 'dee'
    };
    const bo = await raiseSeatInvitationOnDevice(seatingDevice(BO), { viewingKey: KEY, ...bosRaise });
    expect(bo.state).toBe('waiting-for-the-invitee');
    /* RED WHEN: a proposal is raised under another salt than the one its invitation makes. */
    await expect(
      raiseSeatInvitationOnDevice(seatingDevice(BO), {
        viewingKey: KEY,
        invited: offer.invited,
        proposalSalt: '00'.repeat(32),
        name: 'dee'
      })
    ).rejects.toThrow(/salt this proposal is raised under is not the one its invitation makes/u);

    /* Dee's wallet takes the seat: its own seat 0, which the account does not hold. The chain checks the address. */
    const dee = deesSeat(0, terms.invite!.scope as Hex);
    committeeKeyOfLeaf.set(dee.leaf, DEES_KEY);
    theInviteeTakesTheSeatHere(terms.proposal!, { coinPublicKey: coinKey, addressSalt: terms.invite!.salt }, dee.leaf);
    expect(seatsOnTheChain()).toContain(dee.leaf);
    expect(seatsTakenByInvitation.get(terms.proposal!.toLowerCase())).toBe(dee.leaf);

    /* Dee's wallet asks to be admitted with her seat's public halves: nothing is read out. */
    const token = tokenOfLink(made.link)!;
    const published = {
      signingPublicKey: dee.signingPublicKey,
      wrappingPublicKey: dee.wrappingPublicKey,
      leafCommitment: dee.leaf as Hex
    };
    const waiting = (leaf: Hex = dee.leaf as Hex): PendingSignerPayload => ({
      name: 'dee',
      role: 'approver',
      ...published,
      leafCommitment: leaf,
      opening: dee.opening,
      person: 'dee',
      invited: offer.invited,
      seatProof: proveSeatKeys(
        { accountId: CO, nonce: offer.seat.nonce, secret: offer.seat.secret },
        { ...published, leafCommitment: leaf },
        { person: 'dee', invitationId: offer.invited.terms.invitation }
      )
    });
    const asked = await sendAs('dee')(`/api/invites/${invitationIdOf(token)}/accept-signer`, {
      method: 'POST',
      body: JSON.stringify({
        acceptance: acceptanceProofOf(token),
        waiting: sealToInbox(waiting(), opened.signed.offer.inboxPublicKey)
      })
    });
    expect(asked.status).toBe(201);
    const signerId = bodyString(asked.body, 'id');
    /* RED WHEN: Dee's wallet asks again after a lost answer and is refused, is filed twice, or is given another's id. */
    const askAgain = (who: string) =>
      sendAs(who)(`/api/invites/${invitationIdOf(token)}/accept-signer`, {
        method: 'POST',
        body: JSON.stringify({
          acceptance: acceptanceProofOf(token),
          waiting: sealToInbox(waiting(), opened.signed.offer.inboxPublicKey)
        })
      });
    const waitingBefore = (await keptNow.at(CO).read((r) => r.getAccount()))!.pendingSigners.length;
    expect(await askAgain('dee')).toMatchObject({ status: 201, body: { id: signerId } });
    expect((await keptNow.at(CO).read((r) => r.getAccount()))!.pendingSigners.length).toBe(waitingBefore);
    expect((await askAgain('mallory')).body).not.toMatchObject({ id: signerId });
    const invitation = (await keptNow.at(CO).read((r) => r.invitationById(invitationIdOf(token))))!;
    await keptNow.invite({ ...invitation, expiresAt: new Date(Date.now() - 1000).toISOString() });
    try {
      expect(await askAgain('dee')).toMatchObject({ status: 201, body: { id: signerId } });
    } finally {
      await keptNow.invite(invitation);
    }
    /* RED WHEN: a device admits a request whose seat is not the one the history shows this invitation's proposal took. */
    const proposalId = terms.proposal!.toLowerCase();
    seatsTakenByInvitation.set(proposalId, '5a'.repeat(32));
    await expect(
      admitSignerHere({ ...rosterDoorsOf(BO), commitments: MidnightCommitments }, { signerId, readOut: '' })
    ).rejects.toThrow();
    seatsTakenByInvitation.set(proposalId, dee.leaf);
    await admitSignerHere({ ...rosterDoorsOf(BO), commitments: MidnightCommitments }, { signerId, readOut: '' });
    /* RED WHEN: the person seated by their own wallet is not admitted to the roster with the seat the chain shows. */
    expect((await companyNow()).signers.find((x) => x.name === 'dee')).toMatchObject({
      status: 'active',
      leafCommitment: dee.leaf
    });

    const statement = signDirectoryEntry(DEES_WALLET, LABEL, ADDRESS, DEES_COMPANY_KEY, dee.signingPublicKey, dee.leaf);

    /* Dee's own device files her entry with the invitation her wallet kept. */
    let owed: OwedDirectoryEntry | null = {
      person: 'dee',
      company: LABEL,
      signed: { committeeKey: DEES_KEY, entry: statement },
      opening: dee.opening,
      invited: offer.invited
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
    expect(filed).toBe('filed');
    for (const s of [ADA, BO]) {
      const here = await directoryOf(s)();
      /* RED WHEN: a seat taken by address is not believed at its invitation's role. */
      expect(
        here.dir.seats.find((x) => x.seat === dee.leaf),
        s.person
      ).toMatchObject({ person: 'dee', role: 'approver', retired: null });
    }
    expect(await activeIn(BO)).toContain('dee');
  }, 170_000);

  it('RED WHEN: a device believes a seat taken by address that the history does not show the invitation took, or cannot read', async () => {
    const before = new Map(seatsTakenByInvitation);
    try {
      /* The history shows the invitation's proposal took another seat. */
      for (const k of before.keys()) seatsTakenByInvitation.set(k, '5a'.repeat(32));
      expect((await directoryOf(ADA)()).dir.seats.some((x) => x.person === 'dee')).toBe(false);
      /* The history cannot be read. */
      seatsTakenByInvitation.clear();
      expect((await directoryOf(ADA)()).dir.seats.some((x) => x.person === 'dee')).toBe(false);
    } finally {
      for (const [k, v] of before) seatsTakenByInvitation.set(k, v);
    }
    /* With the history read, she is believed again. */
    expect((await directoryOf(ADA)()).dir.seats.some((x) => x.person === 'dee')).toBe(true);
  });

  it('RED WHEN: an invitation raised and not filed leaves its link only at the service: the raising device keeps it and hands it back', async () => {
    const kept: KeptSeatInvitation[] = [];
    const down: typeof fromAda = async (path, init) =>
      path.endsWith('/invites') && init?.method === 'POST'
        ? { status: 503, body: { error: 'the service is down' } }
        : fromAda(path, init);
    const another = addressFor(identityFromSecret(new Uint8Array(32).fill(47)).moneyAt(0).zswap, NETWORK).bech32;
    const refused = await inviteHere(
      ACME,
      ADA,
      'signer',
      { name: 'fay', role: 'approver', person: 'unused', address: another },
      ORIGIN,
      writesOver(down),
      signerByAddressDoorsOf(seatingDevice(ADA), KEY, NETWORK, MidnightCommitments, async (k) => {
        kept.push(k);
      })
    ).catch((e: unknown) => e);
    if (!(refused instanceof InvitationRaisedNotFiled)) throw new Error('the raise was not refused as not filed');
    expect(kept).toHaveLength(1);
    expect(refused.link).toBe(kept[0]!.link);
    expect(tokenOfLink(kept[0]!.link)).toBe(kept[0]!.token);
  });

  it('the proposal to seat an address carries the coin key of the wallet it invites, bound to the address it commits to', async () => {
    const invited = addressesInvitedIn(await keptNow.at(CO).read((r) => r.listProposals()), CO, KEY, inviteAddressOf);
    /* RED WHEN: a raise by address seals no coin key, so no device can tell a wallet invited twice from a new person. */
    expect(invited.map((x) => x.coinPublicKey)).toContain(DEES_COIN_KEY);
    /* RED WHEN: a coin key that does not make the commitment the invitation names is believed. */
    expect(
      addressesInvitedIn(await keptNow.at(CO).read((r) => r.listProposals()), CO, KEY, () => '00'.repeat(32) as Hex)
    ).toEqual([]);
  });

  it('RED WHEN: a wallet already seated on the company is invited to a second seat, and would approve twice', async () => {
    const kept: KeptSeatInvitation[] = [];
    const before = events.length;
    await expect(
      inviteHere(
        ACME,
        ADA,
        'signer',
        { name: 'dee again', role: 'approver', person: 'unused', address: DEES_ADDRESS },
        ORIGIN,
        writesOver(fromAda),
        signerByAddressDoorsOf(seatingDevice(ADA), KEY, NETWORK, MidnightCommitments, async (k) => {
          kept.push(k);
        })
      )
    ).rejects.toThrow(/that address already has a seat on this company/u);
    expect(kept).toEqual([]);
    expect(events.slice(before)).toEqual([]);
  });

  it('RED WHEN: the service leaves out the proposal that seated a wallet, and that wallet is invited to a second seat', async () => {
    const seatedBy = new Set(
      addressesInvitedIn(await keptNow.at(CO).read((r) => r.listProposals()), CO, KEY, inviteAddressOf)
        .filter((x) => x.coinPublicKey === DEES_COIN_KEY)
        .map((x) => x.chainId)
    );
    const device = seatingDevice(ADA);
    const hiding = {
      ...device,
      records: {
        ...device.records!,
        proposals: async () =>
          (await device.records!.proposals!()).filter((p) => !seatedBy.has(String(p.chainId).toLowerCase()))
      }
    };
    const kept: KeptSeatInvitation[] = [];
    const before = events.length;
    await expect(
      inviteHere(
        ACME,
        ADA,
        'signer',
        { name: 'dee again', role: 'approver', person: 'unused', address: DEES_ADDRESS },
        ORIGIN,
        writesOver(fromAda),
        signerByAddressDoorsOf(hiding, KEY, NETWORK, MidnightCommitments, async (k) => {
          kept.push(k);
        })
      )
    ).rejects.toThrow(/withhold|did not give it/u);
    expect(kept).toEqual([]);
    expect(events.slice(before)).toEqual([]);
  });

  it('RED WHEN: a wallet invited by a proposal still open is invited again, and taken up again it raises a second proposal', async () => {
    const gus = addressOfWallet(51);
    const token = newInvitationToken();
    const kept: KeptSeatInvitation[] = [];
    const down: typeof fromAda = async (path, init) =>
      path.endsWith('/invites') && init?.method === 'POST'
        ? { status: 503, body: { error: 'the service is down' } }
        : fromAda(path, init);
    const doors = () =>
      signerByAddressDoorsOf(seatingDevice(ADA), KEY, NETWORK, MidnightCommitments, async (k) => {
        kept.push(k);
      });
    const failed = await inviteHere(
      ACME,
      ADA,
      'signer',
      { name: 'gus', role: 'approver', person: 'unused', address: gus },
      ORIGIN,
      writesOver(down),
      doors(),
      { token }
    ).catch((e: unknown) => e);
    expect(failed).toBeInstanceOf(InvitationRaisedNotFiled);
    /* RED WHEN: the link is not the one the token given makes, so the page that made the token cannot make it again. */
    expect(kept[0]!.link).toBe(invitationLink(ORIGIN, token));
    const proposes = events.filter((e) => e === 'chain propose').length;
    await expect(
      inviteHere(
        ACME,
        ADA,
        'signer',
        { name: 'gus', role: 'approver', person: 'unused', address: gus },
        ORIGIN,
        writesOver(fromAda),
        doors()
      )
    ).rejects.toThrow(/another invitation for this address is still open on the network/u);
    expect(kept).toHaveLength(1);
    /* RED WHEN: an invitation kept past its expiry is raised again, for an offer nobody can open any more. */
    const stale = {
      ...kept[0]!,
      offer: { ...kept[0]!.offer, offer: { ...kept[0]!.offer.offer, expiresAt: Date.now() - 1 } }
    };
    await expect(
      inviteHere(
        ACME,
        ADA,
        'signer',
        { name: 'gus', role: 'approver', person: 'unused', address: gus },
        ORIGIN,
        writesOver(fromAda),
        doors(),
        { token, resume: stale }
      )
    ).rejects.toThrow(/has expired, so its proposal is not raised again/u);
    expect(events.filter((e) => e === 'chain propose').length).toBe(proposes);
    const made = await inviteHere(
      ACME,
      ADA,
      'signer',
      { name: 'gus', role: 'approver', person: 'unused', address: gus },
      ORIGIN,
      writesOver(fromAda),
      doors(),
      { token, resume: kept[0]! }
    );
    expect(made.link).toBe(kept[0]!.link);
    expect(events.filter((e) => e === 'chain propose').length).toBe(proposes);
    expect(kept).toHaveLength(1);
    expect((await openInvitationHere(made.link, sendAs(null))).signed).toEqual(kept[0]!.offer);
    /* RED WHEN: an invitation kept for another address is taken up again for this one. */
    await expect(
      inviteHere(
        ACME,
        ADA,
        'signer',
        { name: 'hal', role: 'approver', person: 'unused', address: addressOfWallet(52) },
        ORIGIN,
        writesOver(fromAda),
        doors(),
        { resume: kept[0]! }
      )
    ).rejects.toThrow(/not a seat offered at this address/u);
  });

  it("RED WHEN: a seat kept before the company key changed is taken up again and filed with the old key's inbox, which a removed seat may hold", async () => {
    const ned = addressOfWallet(56);
    const token = newInvitationToken();
    const kept: KeptSeatInvitation[] = [];
    const down: typeof fromAda = async (path, init) =>
      path.endsWith('/invites') && init?.method === 'POST'
        ? { status: 503, body: { error: 'the service is down' } }
        : fromAda(path, init);
    const doors = () =>
      signerByAddressDoorsOf(seatingDevice(ADA), KEY, NETWORK, MidnightCommitments, async (k) => {
        kept.push(k);
      });
    const asked = { name: 'ned', role: 'approver' as const, person: 'unused', address: ned };
    expect(
      await inviteHere(ACME, ADA, 'signer', asked, ORIGIN, writesOver(down), doors(), { token }).catch(
        (e: unknown) => e
      )
    ).toBeInstanceOf(InvitationRaisedNotFiled);
    const first = kept[0]!;
    expect(first.offer.offer.inboxPublicKey).toBe(inboxPublicKey(KEY, CO));
    /* The company's key has changed since: the key in force now is the second, and the first is still held. */
    const NEWER = '7e'.repeat(32) as Hex;
    const rotated = {
      epoch: 1,
      key: NEWER,
      newest: 1,
      keyAt: (e: number) => (e === 0 ? KEY : NEWER),
      sealing: () => ({ key: NEWER, epoch: 1 })
    };
    const filings: { keyEpoch: number }[] = [];
    const watching: typeof fromAda = async (path, init) => {
      if (path.endsWith('/invites') && init?.method === 'POST')
        filings.push({
          keyEpoch: Number(bodyField(bodyField(JSON.parse(String(init.body)), 'invitation'), 'keyEpoch'))
        });
      return fromAda(path, init);
    };
    const made = await inviteHere(
      { ...ACME, keyEpoch: 1, viewingKey: rotated },
      ADA,
      'signer',
      asked,
      ORIGIN,
      writesOver(watching),
      doors(),
      { token, resume: first }
    );
    /* RED WHEN: the invitation is filed with an offer that still names the old key's inbox, so a seat request is sealed to a key a removed seat may hold. */
    const filed = (await openInvitationHere(made.link, sendAs(null))).signed;
    expect(filed.offer.inboxPublicKey).toBe(inboxPublicKey(NEWER, CO));
    expect(filings).toEqual([expect.objectContaining({ keyEpoch: 1 })]);
    /* RED WHEN: the re-signed offer is not the one kept in place of the old one, so a press again refuses the filed one as not the kept one. */
    expect(kept).toHaveLength(2);
    expect(kept[1]!.offer).toEqual(filed);
    expect(kept[1]!.id).toBe(first.id);
    /* The terms, the proposal and the expiry are the kept ones; only the seat proof's secret is made from the new key. */
    const was = signerOfferOf(first.offer.offer.for);
    const now = signerOfferOf(kept[1]!.offer.offer.for);
    expect(now).toEqual({ ...was, seat: { nonce: was.seat.nonce, secret: now.seat.secret } });
    expect(now.seat.secret).not.toBe(was.seat.secret);
    expect(kept[1]!.offer.offer.expiresAt).toBe(first.offer.offer.expiresAt);
    expect(kept[1]!.offer.signature).not.toBe(first.offer.signature);
  });

  it('RED WHEN: a seat taken from an invitation resumed across a change of the company key cannot be admitted, because its seat proof is from the old key', async () => {
    const wallet = identityFromSecret(new Uint8Array(32).fill(61));
    const address = addressFor(wallet.moneyAt(0).zswap, NETWORK).bech32;
    const token = newInvitationToken();
    const kept: KeptSeatInvitation[] = [];
    const down: typeof fromAda = async (path, init) =>
      path.endsWith('/invites') && init?.method === 'POST'
        ? { status: 503, body: { error: 'the service is down' } }
        : fromAda(path, init);
    const doors = () =>
      signerByAddressDoorsOf(seatingDevice(ADA), KEY, NETWORK, MidnightCommitments, async (k) => {
        kept.push(k);
      });
    const asked = { name: 'una', role: 'approver' as const, person: 'unused', address };
    expect(
      await inviteHere(ACME, ADA, 'signer', asked, ORIGIN, writesOver(down), doors(), { token }).catch(
        (e: unknown) => e
      )
    ).toBeInstanceOf(InvitationRaisedNotFiled);
    const NEWER = '7f'.repeat(32) as Hex;
    const rotated = {
      epoch: 1,
      key: NEWER,
      newest: 1,
      keyAt: (e: number) => (e === 0 ? KEY : NEWER),
      sealing: () => ({ key: NEWER, epoch: 1 })
    };
    const made = await inviteHere(
      { ...ACME, keyEpoch: 1, viewingKey: rotated },
      ADA,
      'signer',
      asked,
      ORIGIN,
      writesOver(fromAda),
      doors(),
      { token, resume: kept[0]! }
    );
    const opened = await openInvitationHere(made.link, sendAs(null));
    const offer = signerOfferOf(opened.signed.offer.for);
    const terms = offer.invited.terms;
    expect(opened.signed.offer.inboxPublicKey).toBe(inboxPublicKey(NEWER, CO));
    /* RED WHEN: the seat proof the offer carries is still made from the old key, so no device holding the new key believes it. */
    expect(offer.seat.nonce).toBe(signerOfferOf(kept[0]!.offer.offer.for).seat.nonce);
    expect(offer.seat.secret).not.toBe(signerOfferOf(kept[0]!.offer.offer.for).seat.secret);
    expect(
      (
        await raiseSeatInvitationOnDevice(seatingDevice(BO), {
          viewingKey: KEY,
          invited: offer.invited,
          proposalSalt: offer.byAddress!.proposalSalt,
          name: 'una'
        })
      ).state
    ).toBe('waiting-for-the-invitee');
    /* Her wallet takes the seat on the chain and asks to be admitted, proving its keys with the offer's seat secret. */
    const keys = seatKeysFor(wallet, LABEL, 0);
    const signingSecret = toHex(keys.signingSecret) as Hex;
    const walletKey = {
      tag: 'schnorr' as const,
      value: String((committeeKeyFor(wallet, LABEL) as { value: string }).value).toLowerCase()
    };
    const salt = toHex(keys.salt) as Hex;
    const blinding = seatBlinding(walletKey, salt) as Hex;
    const scope = terms.invite!.scope as Hex;
    const leaf = storedSignerLeaf({ signingSecret, blinding, scope }, MidnightCommitments).toLowerCase();
    committeeKeyOfLeaf.set(leaf, committeeKeyFor(wallet, LABEL));
    theInviteeTakesTheSeatHere(
      terms.proposal!,
      { coinPublicKey: coinKeyAt(address), addressSalt: terms.invite!.salt },
      leaf
    );
    const published = {
      signingPublicKey: signingPublicKeyOf(signingSecret).toLowerCase() as Hex,
      wrappingPublicKey: toHex(x25519.getPublicKey(keys.wrappingSecret)) as Hex,
      leafCommitment: leaf as Hex
    };
    const waiting: PendingSignerPayload = {
      name: 'una',
      role: 'approver',
      ...published,
      opening: {
        publicKey: MidnightCommitments.signerPublicKey(signingSecret).toLowerCase(),
        scope,
        blinding,
        walletKey,
        salt
      },
      person: 'una',
      invited: offer.invited,
      seatProof: proveSeatKeys({ accountId: CO, nonce: offer.seat.nonce, secret: offer.seat.secret }, published, {
        person: 'una',
        invitationId: offer.invited.terms.invitation
      })
    };
    const asking = await sendAs('una')(`/api/invites/${invitationIdOf(token)}/accept-signer`, {
      method: 'POST',
      body: JSON.stringify({
        acceptance: acceptanceProofOf(token),
        waiting: sealToInbox(waiting, opened.signed.offer.inboxPublicKey)
      })
    });
    expect(asking.status).toBe(201);
    /* A device that holds both keys opens her request (sealed to the current key's inbox), checks the proof and admits her; it files the roster under the key the other devices of this test use. */
    const admitting = { ...rotated, sealing: () => ({ key: KEY, epoch: 0 }) };
    await admitSignerHere(
      { ...rosterDoorsOf(BO), viewingKey: admitting, commitments: MidnightCommitments },
      { signerId: bodyString(asking.body, 'id'), readOut: '' }
    );
    expect((await companyNow()).signers.find((x) => x.name === 'una')).toMatchObject({
      status: 'active',
      leafCommitment: leaf
    });
  }, 170_000);

  it('RED WHEN: a seat kept on the device is taken up again for another name, role or rights than it was kept with, and raised as the kept one', async () => {
    const ivy = addressOfWallet(54);
    const token = newInvitationToken();
    const kept: KeptSeatInvitation[] = [];
    const down: typeof fromAda = async (path, init) =>
      path.endsWith('/invites') && init?.method === 'POST'
        ? { status: 503, body: { error: 'the service is down' } }
        : fromAda(path, init);
    const doors = () =>
      signerByAddressDoorsOf(seatingDevice(ADA), KEY, NETWORK, MidnightCommitments, async (k) => {
        kept.push(k);
      });
    const asked = { name: 'ivy', role: 'approver' as const, person: 'unused', address: ivy };
    expect(
      await inviteHere(ACME, ADA, 'signer', asked, ORIGIN, writesOver(down), doors(), { token }).catch(
        (e: unknown) => e
      )
    ).toBeInstanceOf(InvitationRaisedNotFiled);
    const before = events.length;
    for (const other of [{ role: 'admin' as const }, { name: 'ivy two' }, { vaults: ['09'.repeat(32) as Hex] }]) {
      const refused = await inviteHere(
        ACME,
        ADA,
        'signer',
        { ...asked, ...other },
        ORIGIN,
        writesOver(fromAda),
        doors(),
        { token, resume: kept[0]! }
      ).catch((e: unknown) => e);
      if (!(refused instanceof InvitationNotMade)) throw new Error('the press was not refused as not made');
      expect(refused.message).toMatch(
        /press again with the same details as the first time, or start a new invitation/u
      );
    }
    /* Nothing reached the chain or the service for the presses that differed. */
    expect(events.slice(before)).toEqual([]);
    expect(kept).toHaveLength(1);
    /* The same details take it up again, at the rights it was kept with. */
    const made = await inviteHere(ACME, ADA, 'signer', { ...asked }, ORIGIN, writesOver(fromAda), doors(), {
      token,
      resume: kept[0]!
    });
    expect(made.link).toBe(kept[0]!.link);
  });

  it('RED WHEN: the chain cannot be read for the seats invitations took, and a wallet is invited anyway', async () => {
    const ada = seatingDevice(ADA);
    /* A device given no door to read them, and one whose read fails, are one read not made. */
    await expect(
      addressSeatedOrInvitedRefusal({ ...ada.records }, CO, KEY, inviteAddressOf, DEES_COIN_KEY)
    ).rejects.toMatchObject({ name: SEAT_READ_STOP.notRead });
    await expect(
      addressSeatedOrInvitedRefusal(
        {
          ...ada.records,
          invitedSeats: async () => {
            throw new Error('the indexer did not answer');
          }
        },
        CO,
        KEY,
        inviteAddressOf,
        DEES_COIN_KEY
      )
    ).rejects.toMatchObject({ name: SEAT_READ_STOP.notRead });
  });

  it('RED WHEN: a wallet whose invitation is written down and not yet on the chain is invited again while that raise may still land', async () => {
    const ivy = addressOfWallet(53);
    const ivysKey = coinKeyAt(ivy);
    await inviteHere(
      ACME,
      ADA,
      'signer',
      { name: 'ivy', role: 'approver', person: 'unused', address: ivy },
      ORIGIN,
      writesOver(fromAda),
      signerByAddressDoorsOf(seatingDevice(ADA), KEY, NETWORK, MidnightCommitments, async () => undefined)
    );
    const first = addressesInvitedIn(
      await keptNow.at(CO).read((r) => r.listProposals()),
      CO,
      KEY,
      inviteAddressOf
    ).find((x) => x.coinPublicKey === ivysKey)!;
    const raiseByMs = Number(first.raiseBy) * 1000;
    const ada = seatingDevice(ADA);
    /* The chain shows nothing of Ivy's proposal yet, as when its record is filed and its raise is still on its way. */
    const notYetOnTheChain = {
      ...ada.records!,
      roundsOnChain: async (ids: readonly string[]) =>
        Object.fromEntries(
          Object.entries(await ada.records!.roundsOnChain!(ids)).map(([id, r]) => [
            id,
            id === first.chainId ? { ...r, held: 'never' as const } : r
          ])
        )
    };
    let directoryReads = 0;
    const reads = (chainTime?: () => Promise<number>) => ({
      ...notYetOnTheChain,
      invitedSeats: acmeReads.invitedSeats,
      ...(chainTime === undefined ? {} : { chainTime }),
      directory: ((...a: Parameters<NonNullable<typeof notYetOnTheChain.directory>>) => {
        directoryReads += 1;
        return notYetOnTheChain.directory!(...a);
      }) as typeof notYetOnTheChain.directory
    });
    const at = (ms: number) => async () => ms;
    /* RED WHEN: a raise that may still land by the chain's time does not hold the address it invites. */
    await expect(
      addressSeatedOrInvitedRefusal(reads(at(raiseByMs - 1)), CO, KEY, inviteAddressOf, ivysKey)
    ).resolves.toMatch(/written down but is not on the network yet, and it may still reach the network until/u);
    /* RED WHEN: one refusal reads the company's directory, and the chain's holders with it, more than once. */
    expect(directoryReads).toBe(1);
    /* RED WHEN: the chain's time cannot be read and the address is let through anyway. */
    await expect(addressSeatedOrInvitedRefusal(reads(), CO, KEY, inviteAddressOf, ivysKey)).resolves.toMatch(
      /network's time could not be read/u
    );
    await expect(
      addressSeatedOrInvitedRefusal(
        reads(async () => {
          throw new Error('no indexer');
        }),
        CO,
        KEY,
        inviteAddressOf,
        ivysKey
      )
    ).resolves.toMatch(/network's time could not be read/u);
    /* RED WHEN: a raise past its deadline still holds the address, so a lost raise keeps the person from ever being invited again. */
    await expect(
      addressSeatedOrInvitedRefusal(reads(at(raiseByMs)), CO, KEY, inviteAddressOf, ivysKey)
    ).resolves.toBeNull();
    /* RED WHEN: a deadline further off than a governance proposal's life holds the address, so a filer's clock running
       ahead keeps that address from being invited for as long as it likes. */
    await expect(
      addressSeatedOrInvitedRefusal(
        reads(at(raiseByMs - GOVERNANCE_LIFE_SECONDS * 1000 - 1)),
        CO,
        KEY,
        inviteAddressOf,
        ivysKey
      )
    ).resolves.toBeNull();
    /* RED WHEN: a record filed a moment ago by a clock a few minutes ahead of the newest block holds nothing, so the address is invited twice. */
    await expect(
      addressSeatedOrInvitedRefusal(
        reads(at(raiseByMs - GOVERNANCE_LIFE_SECONDS * 1000)),
        CO,
        KEY,
        inviteAddressOf,
        ivysKey
      )
    ).resolves.toMatch(/written down but is not on the network yet, and it may still reach the network until/u);
    /* RED WHEN: a record filed by a seat that no longer sits holds the address, so a removed seat's refiling keeps it from ever being invited. */
    const allRetired = {
      ...reads(at(raiseByMs - 1)),
      directory: async (...a: Parameters<typeof notYetOnTheChain.directory>) => {
        const here = await notYetOnTheChain.directory(...a);
        return { ...here, dir: { ...here.dir, seats: here.dir.seats.map((x) => ({ ...x, retired: true as const })) } };
      }
    };
    await expect(addressSeatedOrInvitedRefusal(allRetired, CO, KEY, inviteAddressOf, ivysKey)).resolves.toBeNull();
    /* RED WHEN: the invite act's doors do not read the chain's time, so a filed raise never holds its address there. */
    const kept: KeptSeatInvitation[] = [];
    const device = { ...ada, records: notYetOnTheChain };
    await expect(
      inviteHere(
        ACME,
        ADA,
        'signer',
        { name: 'ivy again', role: 'approver', person: 'unused', address: ivy },
        ORIGIN,
        writesOver(fromAda),
        signerByAddressDoorsOf(
          device,
          KEY,
          NETWORK,
          MidnightCommitments,
          async (k) => {
            kept.push(k);
          },
          at(raiseByMs - 1)
        )
      )
    ).rejects.toThrow(/written down but is not on the network yet, and it may still reach the network until/u);
    expect(kept).toEqual([]);
  });

  it('RED WHEN: a proposal to seat an address is raised without its coin key, or with a coin key the address does not commit to', async () => {
    const ada = seatingDevice(ADA);
    const ivy = coinKeyAt(addressOfWallet(53));
    const salt = '7a'.repeat(32) as Hex;
    const scope = scopeOfRole('approver');
    const at = MidnightCommitments.inviteAddressOf(ivy, salt).toLowerCase() as Hex;
    const terms = {
      company: CO,
      invitation: '7c'.repeat(32) as Hex,
      person: 'adr_00000000000000000002',
      name: 'ivy',
      role: 'approver' as const,
      invite: { address: at, salt, scope }
    };
    const proposalSalt = invitationProposalSalt({ terms, signedBy: signingPublicKeyOf(ADA.signingSecret as Hex) });
    const { chainId } = await ada.builder.proposalIdentity!({ kind: 'add-signer', address: at, scope }, proposalSalt);
    const invited = signSeatInvitation(
      { ...terms, proposal: String(chainId).toLowerCase() as Hex },
      ADA.signingSecret as Hex
    );
    const before = events.length;
    await expect(
      raiseSeatInvitationOnDevice(ada, { viewingKey: KEY, invited, proposalSalt, name: 'ivy' }, inviteAddressOf)
    ).rejects.toThrow(/without the coin key/u);
    await expect(
      raiseSeatInvitationOnDevice(
        ada,
        { viewingKey: KEY, invited, proposalSalt, name: 'ivy', coinPublicKey: DEES_COIN_KEY },
        inviteAddressOf
      )
    ).rejects.toThrow(/not the one the invitation's address commits to/u);
    expect(events.slice(before)).toEqual([]);
  });

  it('RED WHEN: a device acts on a seat by address whose invitation names another proposal than the one it opens', async () => {
    const at = MidnightCommitments.inviteAddressOf('6c'.repeat(32) as Hex, '6d'.repeat(32) as Hex).toLowerCase() as Hex;
    const scope = scopeOfRole('approver');
    const forged = signSeatInvitation(
      {
        company: CO,
        invitation: '6e'.repeat(32) as Hex,
        person: 'adr_00000000000000000001',
        name: 'eve',
        role: 'approver',
        invite: { address: at, salt: '6d'.repeat(32) as Hex, scope },
        proposal: '00'.repeat(32) as Hex
      },
      ADA.signingSecret as Hex
    );
    const ada = seatingDevice(ADA);
    await expect(
      governOnDevice(
        { ...ada, leaves: ada.roster.reads.leaves },
        {
          viewingKey: KEY,
          change: { kind: 'add-signer', address: at, scope },
          summary: 'Add eve as a signer',
          body: { invite: { address: at, scope }, invited: forged }
        }
      )
    ).rejects.toThrow(/names another proposal than this one/u);
  });

  it('RED WHEN: a press again is matched to the first by fewer than every field the first carried, or by another kind', () => {
    const SECRET = '21'.repeat(32) as Hex;
    const id = invitationIdOf(newInvitationToken());
    const seat = (
      o: { name?: string; role?: 'approver' | 'admin'; vaults?: Hex[]; address?: string } = {}
    ): SignerOffer => {
      const name = o.name ?? 'ivy';
      const role = o.role ?? 'approver';
      return {
        kind: 'signer',
        name,
        role,
        seat: { nonce: '0d'.repeat(32) as Hex, secret: '0e'.repeat(32) as Hex },
        invited: signSeatInvitation(
          {
            company: CO,
            invitation: id,
            person: 'adr_00000000000000000000',
            name,
            role,
            ...(o.vaults === undefined ? {} : { vaults: o.vaults }),
            invite: {
              address: '0a'.repeat(32) as Hex,
              salt: '0b'.repeat(32) as Hex,
              scope: scopeOfRole(role, o.vaults)
            },
            proposal: '0c'.repeat(32) as Hex
          },
          SECRET
        ),
        byAddress: { address: o.address ?? DEES_ADDRESS, proposalSalt: '0f'.repeat(32) as Hex }
      };
    };
    const signer = { name: 'ivy', role: 'approver' as const, person: 'unused', address: DEES_ADDRESS };
    expect(firstAskRefusal(seat(), 'signer', signer)).toBeNull();
    expect(firstAskRefusal(seat(), 'signer', { ...signer, address: DEES_ADDRESS.toUpperCase() })).toBeNull();
    expect(firstAskRefusal(seat(), 'signer', { ...signer, role: 'admin' })).toMatch(/another role/u);
    expect(firstAskRefusal(seat(), 'signer', { ...signer, name: 'ivy two' })).toMatch(/another name/u);
    expect(firstAskRefusal(seat(), 'signer', { ...signer, vaults: ['09'.repeat(32) as Hex] })).toMatch(/other rights/u);
    expect(firstAskRefusal(seat({ vaults: ['09'.repeat(32) as Hex] }), 'signer', signer)).toMatch(/other rights/u);
    expect(firstAskRefusal(seat(), 'signer', { ...signer, address: addressOfWallet(55) })).toMatch(/another address/u);
    /* The name and role are judged both on the offer and on the invitation it signs, which is what the proposal raises. */
    expect(firstAskRefusal({ ...seat(), role: 'admin' }, 'signer', signer)).toMatch(/another role/u);
    expect(firstAskRefusal({ ...seat({ role: 'admin' }), role: 'approver' }, 'signer', signer)).toMatch(
      /another role/u
    );
    expect(firstAskRefusal({ ...seat(), name: 'ivy two' }, 'signer', signer)).toMatch(/another name/u);
    expect(firstAskRefusal({ ...seat({ name: 'ivy two' }), name: 'ivy' }, 'signer', signer)).toMatch(/another name/u);
    const { address: _a, ...byLink } = signer;
    expect(firstAskRefusal(seat(), 'signer', byLink)).toMatch(/another address/u);
    const employee: EmployeeOffer = {
      kind: 'employee',
      person: 'emp_00000000000000000000',
      name: 'ada',
      title: 'Engineer',
      email: null,
      asset: 'ab'.repeat(32),
      baseAmount: 5000n,
      startDate: '2026-11-01',
      classification: 'full-time'
    };
    const asEmployee: InviteSpecs['employee'] = {
      name: 'ada',
      title: 'Engineer',
      email: null,
      asset: 'ab'.repeat(32),
      baseAmount: 5000n,
      startDate: '2026-11-01',
      classification: 'full-time'
    };
    expect(firstAskRefusal(employee, 'employee', asEmployee)).toBeNull();
    for (const [k, v, said] of [
      ['baseAmount', 5001n, /another pay/u],
      ['asset', 'cd'.repeat(32), /another currency/u],
      ['email', 'a@b.c', /another email/u],
      ['startDate', '2026-12-01', /another start date/u],
      ['endDate', '2027-01-01', /another end date/u],
      ['classification', 'part-time', /another classification/u],
      ['address', DEES_ADDRESS, /another address/u],
      ['title', 'Boss', /another title/u],
      ['name', 'bo', /another name/u]
    ] as const) {
      expect(firstAskRefusal(employee, 'employee', { ...asEmployee, [k]: v }), k).toMatch(said);
    }
    const vendor: VendorOffer = {
      kind: 'vendor',
      person: 'ven_00000000000000000000',
      name: 'acme',
      email: null,
      startDate: '2026-11-01'
    };
    const asVendor: InviteSpecs['vendor'] = {
      name: 'acme',
      email: null,
      startDate: '2026-11-01',
      terms: { kind: 'one-off' },
      network: NETWORK
    };
    expect(firstAskRefusal(vendor, 'vendor', asVendor)).toBeNull();
    for (const [k, v, said] of [
      ['name', 'acme two', /another name/u],
      ['email', 'a@b.c', /another email/u],
      ['startDate', '2026-12-01', /another start date/u],
      ['endDate', '2027-01-01', /another end date/u],
      ['address', DEES_ADDRESS, /another address/u]
    ] as const) {
      expect(firstAskRefusal(vendor, 'vendor', { ...asVendor, [k]: v }), k).toMatch(said);
    }
    /* Another kind is never the same ask, whatever its fields. */
    expect(firstAskRefusal(seat(), 'employee', asEmployee)).toMatch(/a signer, not an employee/u);
    expect(firstAskRefusal(employee, 'vendor', asVendor)).toMatch(/an employee, not a vendor/u);
    expect(
      firstAskRefusal({ kind: 'reissue', name: 'ivy', role: 'approver', invited: seat().invited }, 'signer', signer)
    ).toMatch(/re-issued/u);
  });
});
