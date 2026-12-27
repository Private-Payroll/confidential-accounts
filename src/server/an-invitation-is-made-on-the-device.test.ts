/** An invitation is made on the inviting signer's device, and the service keeps only what opens nothing. */
import { committeeKeyFor } from 'midnight-identity/profile/committee-key';
import { type Hex, HEX64 } from 'vaults-core/core/crypto.js';
import { seatBlinding, walletKeyProvedBy } from 'vaults-core/core/seat-opening.js';
import { storedSignerLeaf } from 'vaults-core/core/signer-leaf.js';
import { aJoinersWallet, aWalletSecret } from 'vaults-core/testing/a-joiners-wallet.js';
import { companyLabelFrom } from 'vaults-core/testing/branded-ids.js';
import type { PendingSeat } from 'vaults-web-shared/keyring.js';
import { enteredHere } from 'vaults-web-shared/testing/records-entered.js';
import { describe, expect, it, vi } from 'vitest';

import { aPayeesCode } from '../testing/a-payee-code-as-its-fingerprint-reads-it.js';
import { signerOfferOf } from '../testing/a-signer-offer-as-a-link-opens-it.js';
import { TEST_NETWORK_COLOUR } from '../testing/a-test-network.js';
vi.mock('midnight-identity/network', async (original) =>
  (await import('../testing/a-test-network.js')).aBuildForTheTestNetwork(original)
);
import { identityFromSecret } from 'midnight-identity';
import { payeeCodeFingerprint } from 'midnight-identity/profile/fingerprint';
import { type JoinCode, type SignerParts, signJoinCode } from 'midnight-identity/profile/join-code';
import { newSigningKeypair } from 'vaults-core/core/crypto.js';
import {
  acceptanceHashOf,
  acceptanceProofOf,
  type InvitationFiling,
  invitationIdOf,
  invitationLink,
  InvitationNotOpened,
  isUtcMoment,
  newInvitationToken,
  offerKeyOf,
  openOffer,
  sealOffer,
  seatInvitationRefusal,
  signInvitationFiling,
  signOffer,
  signSeatInvitation,
  thresholdTheInvitationSets,
  tokenOfLink,
  whyThisOfferCannotBeMade
} from 'vaults-core/core/invitation.js';
import { SimulatedCommitments } from 'vaults-core/core/ledger.js';
import { openPerson } from 'vaults-core/core/person-record.js';
import { openFromInbox, sealToInbox } from 'vaults-core/core/sealed-records.js';
import { refuseASeatKeyNotFromTheInvitee } from 'vaults-core/core/seat-invite-proof.js';
import { scopeOfRole } from 'vaults-core/core/seat-rights.js';
import type { PendingSignerPayload } from 'vaults-core/core/types.js';
import { payeeFor } from 'vaults-core/testing/payees.js';
import { newSeatKeys } from 'vaults-web-shared/accept-seat.js';
import { addSignerFromCodeHere } from 'vaults-web-shared/invitation-by-code.js';
import { inviteHere } from 'vaults-web-shared/invitation-on-device.js';
import {
  InvitationNotMade,
  InvitationRefused,
  type InvitationSend,
  type InviteSpecs,
  SeatMayNotInvite
} from 'vaults-web-shared/invitation-refusals.js';
import {
  acceptAsPayeeHere,
  acceptAsSignerHere,
  makeSignerCodeHere,
  openInvitationHere,
  payeeHandoverOf
} from 'vaults-web-shared/invitation-taken-on-device.js';
import { codeAsksOver, NOTHING_FILED, onlyReads, writesOver } from 'vaults-web-shared/testing/writes-over-a-send.js';

import { theNetwork } from '../network-setting.js';
import {
  CLEOS,
  CLEOS_KEY,
  INVITE_ADDRESS_OF,
  LEAVES,
  SIGNS
} from '../testing/an-invitation-is-made-on-the-device.test-support.js';
import {
  ACME,
  ACME_INBOX,
  aCompanyOfTwoSeats,
  ADA,
  ADDRESS,
  BO,
  chains,
  CO,
  DANA,
  danasCode,
  EVE,
  everyRowHeld,
  fileDatabaseOwner,
  fromAda,
  keptNow,
  KEY,
  LABEL,
  metered,
  ORIGIN,
  OTHER,
  OTHER_ADDRESS,
  OTHER_LABEL,
  personVersions,
  readCompany,
  refusals,
  type Seat,
  sendAs,
  store,
  wire
} from './a-company-of-two-seats.test-support.js';

aCompanyOfTwoSeats();

describe("A PAYEE IS INVITED FROM A SIGNER'S DEVICE", () => {
  it('THE PERSON AND THE INVITATION ARE FILED TOGETHER, AND THE SERVICE KEEPS ONLY WHAT OPENS NOTHING', async () => {
    wire.length = 0;
    const made = await inviteHere(ACME, ADA, 'employee', DANA, ORIGIN, writesOver(fromAda));
    const token = tokenOfLink(made.link)!;
    /* RED WHEN: a link's path and fragment do not come from one token. */
    expect(token).not.toBeNull();
    expect(made.link).toBe(`${ORIGIN}/join/${invitationIdOf(token)}#${token}`);
    /* The person is the person record filed, kept with the company's records. */
    expect((await personVersions(made.person!)).map((r) => [r.version, r.facts!.status])).toEqual([[1, 'pending']]);
    expect(openPerson((await personVersions(made.person!))[0]!, KEY).name).toBe('Dana Whitfield');
    const kept = (await readCompany((reads) => reads.invitationById(made.id)))!;
    expect(kept).toMatchObject({
      kind: 'employee',
      accountId: CO,
      subjectId: made.person,
      acceptanceHash: acceptanceHashOf(acceptanceProofOf(token))
    });
    /* RED WHEN: the token, the offer key, the acceptance proof or anything offered reaches the service, in a path or a body. */
    const sent = wire.join('\n');
    const held = await everyRowHeld();
    /* The salary by its field's name: its digits are hex, so a search for them could match ciphertext by chance. */
    for (const secret of [
      token,
      offerKeyOf(token),
      acceptanceProofOf(token),
      'Dana Whitfield',
      'dana@acme.co',
      'baseAmount',
      KEY
    ]) {
      expect(sent, secret).not.toContain(secret);
      expect(held, secret).not.toContain(secret);
    }
  });

  it("REFUSES AN UNSIGNED INVITATION, ONE SIGNED IN ANOTHER'S SESSION, AND A PERSON THAT IS NOT NEW; JUDGES NO ROLE", async () => {
    const filingFrom = async (
      seat: Seat,
      over: Partial<InvitationFiling> = {}
    ): Promise<{ person: unknown; invitation: InvitationFiling }> => {
      let caught: { person: unknown; invitation: InvitationFiling } | null = null;
      /* Only caught here, never filed, so it is not entered either. */
      await inviteHere(
        ACME,
        { ...seat, entered: enteredHere() },
        'employee',
        DANA,
        ORIGIN,
        writesOver(async (_p, init) => {
          caught = JSON.parse(init.body!);
          return { status: 201, body: {} };
        }, NOTHING_FILED)
      );
      return { person: caught!.person, invitation: { ...caught!.invitation, ...over } };
    };
    const post = (who: string, body: unknown, company = CO) =>
      sendAs(who)(`/api/accounts/${company}/invites`, { method: 'POST', body: JSON.stringify(body) });
    const good = await filingFrom(ADA);
    const { filedBy: _signed, ...unsigned } = good.invitation;
    /* RED WHEN: an invitation nobody signed is kept. */
    expect((await post('ada', { ...good, invitation: unsigned })).body).toMatchObject({ refused: 'not-signed' });
    /* RED WHEN: an invitation signed by one seat is kept in another person's session. */
    expect((await post('bo', good)).body).toMatchObject({ refused: 'no-entry' });
    /* RED WHEN: the service judges a role: Bo is an approver, and whether his seat may invite is every member's device's to judge. */
    expect((await post('bo', await filingFrom(BO))).status).toBe(201);
    /* RED WHEN: a member of another company invites somebody into this one. */
    expect((await post('eve', await filingFrom(EVE))).status).toBe(404);
    /* RED WHEN: a seat invites somebody while the chain no longer holds its seat - read against the chain now, as a device reads it. */
    const now = chains.get(CO)!;
    chains.set(CO, { ...now, seats: { ...now.seats, seats: now.seats.seats.filter((x) => x !== ADA.seat) } });
    try {
      const unseated = await filingFrom(ADA);
      expect((await post('ada', unseated)).body).toMatchObject({ refused: 'seat-not-seated' });
      expect(await readCompany((reads) => reads.invitationById(unseated.invitation.id))).toBeNull();
      /* A signer's invitation files no person beside it, so its own check is the only one. */
      const before = (await readCompany((reads) => reads.listInvites())).length;
      await expect(
        inviteHere(ACME, ADA, 'signer', { name: 'Zed', role: 'admin', person: 'zed' }, ORIGIN, writesOver(fromAda))
      ).rejects.toMatchObject({ refused: 'seat-not-seated', status: 403 });
      expect((await readCompany((reads) => reads.listInvites())).length).toBe(before);
    } finally {
      chains.set(CO, now);
    }
    /* RED WHEN: an invitation names one person and files another. */
    const other = await filingFrom(ADA);
    expect((await post('ada', { person: other.person, invitation: good.invitation })).body).toMatchObject({
      refused: 'not-a-new-person'
    });
    /* RED WHEN: a field the service does not read is kept beside an invitation. */
    expect((await post('ada', { ...good, invitation: { ...good.invitation, name: 'Dana' } })).body).toMatchObject({
      refused: 'not-an-invitation'
    });
    /* RED WHEN: a signer's invitation is filed as a payee's. */
    let signerFiling: InvitationFiling | null = null;
    await inviteHere(
      ACME,
      ADA,
      'signer',
      { name: 'Zed', role: 'admin', person: 'zed' },
      ORIGIN,
      writesOver(async (_p, init) => {
        signerFiling = JSON.parse(init.body!).invitation;
        return { status: 201, body: {} };
      }, NOTHING_FILED)
    );
    expect((await post('ada', { person: good.person, invitation: signerFiling })).body).toMatchObject({
      refused: 'not-an-invitation'
    });
    /* RED WHEN: an invitation is kept although the person filed with it was refused. */
    const tampered = { ...(typeof good.person === 'object' ? good.person : {}), digest: '0'.repeat(64) };
    expect((await post('ada', { person: tampered, invitation: good.invitation })).status).toBe(400);
    expect(await readCompany((reads) => reads.invitationById(good.invitation.id))).toBeNull();
    expect((await post('ada', good)).status).toBe(201);
    /* RED WHEN: a second invitation is filed under a lookup id already taken. */
    const fresh = await filingFrom(ADA);
    const { filedBy: _f2, ...unsignedFresh } = fresh.invitation;
    const again = {
      person: fresh.person,
      invitation: signInvitationFiling({ ...unsignedFresh, id: good.invitation.id }, ADA.signingSecret)
    };
    expect((await post('ada', again)).body).toMatchObject({ refused: 'invitation-taken' });
    /* RED WHEN: an invitation refused after its person was checked still files the person. */
    expect(await personVersions(String(fresh.invitation.person))).toEqual([]);
    /* RED WHEN: a lookup id another company's invitation holds is answered as anything but taken. */
    const elsewhere: InvitationFiling[] = [];
    await inviteHere(
      { ...ACME, id: OTHER, label: OTHER_LABEL, account: OTHER_ADDRESS },
      EVE,
      'signer',
      { name: 'Zed', role: 'admin', person: 'zed' },
      ORIGIN,
      writesOver(async (_p, init) => {
        elsewhere.push(JSON.parse(init.body!).invitation);
        return { status: 201, body: {} };
      }, NOTHING_FILED)
    );
    const { filedBy: _f3, ...unsignedElsewhere } = elsewhere[0]!;
    const takenElsewhere = signInvitationFiling({ ...unsignedElsewhere, id: good.invitation.id }, EVE.signingSecret);
    expect((await post('eve', { invitation: takenElsewhere }, OTHER)).body).toMatchObject({
      refused: 'invitation-taken'
    });
  });
});

describe('THE INVITEE OPENS THE OFFER WITH THE LINK, AND ACCEPTS WITH WHAT ONLY THE LINK GIVES', () => {
  it('A PERSON IS FILED ONLY WITH THEIR INVITATION: ONE REFUSED FILES NO PERSON, AND THE SAME FILING SENT AGAIN IS FILED', async () => {
    /* RED WHEN: the person's first version is written apart from the invitation, so a refused invitation strands the person. */
    let caught: { person: { id: string }; invitation: InvitationFiling } | null = null;
    await inviteHere(
      ACME,
      { ...ADA, entered: enteredHere() },
      'employee',
      DANA,
      ORIGIN,
      writesOver(async (_p, init) => {
        caught = JSON.parse(init.body!);
        return { status: 201, body: {} };
      }, NOTHING_FILED)
    );
    const filing = caught!;
    await keptNow.invite({ token: filing.invitation.id, accountId: CO, kind: 'employee', createdAt: '' });
    const post = () => fromAda(`/api/accounts/${CO}/invites`, { method: 'POST', body: JSON.stringify(filing) });
    expect((await post()).body).toMatchObject({ refused: 'invitation-taken' });
    expect(await personVersions(filing.person.id)).toEqual([]);
    await fileDatabaseOwner()`DELETE FROM invites WHERE company = ${CO} AND token = ${filing.invitation.id}`;
    expect((await post()).status).toBe(201);
    expect((await personVersions(filing.person.id)).map((r) => r.version)).toEqual([1]);
  });

  it("THE OFFER IS SERVED SEALED BY ITS LOOKUP ID AND OPENED ON THE INVITEE'S DEVICE, ITS INVITER'S SIGNATURE CHECKED", async () => {
    const made = await inviteHere(ACME, ADA, 'employee', DANA, ORIGIN, writesOver(fromAda));
    metered.length = 0;
    const opened = await openInvitationHere(made.link, sendAs(null));
    /* RED WHEN: the offer is looked up before the caller is counted. */
    expect(metered).toEqual([made.id]);
    expect(opened.signed.offer).toMatchObject({
      company: CO,
      companyName: 'Acme',
      label: LABEL,
      account: ADDRESS,
      for: { kind: 'employee', name: 'Dana Whitfield', baseAmount: 620000n }
    });
    /* RED WHEN: the service answers with anything it could read: the offer leaves sealed, and its lookup id alone names no company. */
    const raw = await sendAs(null)(`/api/invites/${made.id}/offer`, { method: 'GET' });
    expect(Object.keys(typeof raw.body === 'object' && raw.body !== null ? raw.body : {}).sort()).toEqual([
      'expiresAt',
      'kind',
      'offer'
    ]);
    expect(JSON.stringify(raw.body)).not.toContain('Dana');
    /* RED WHEN: a link whose path names another invitation than its fragment opens anything. */
    expect(tokenOfLink(made.link.replace(`/join/${made.id}`, `/join/${'0'.repeat(64)}`))).toBeNull();
    /* RED WHEN: the invitee's device believes the service about which kind of invitation it is. */
    const lying: InvitationSend = async (path, init) => {
      const r = await sendAs(null)(path, init);
      return { ...r, body: { ...(typeof r.body === 'object' ? r.body : {}), kind: 'signer' } };
    };
    await expect(openInvitationHere(made.link, lying)).rejects.toThrow(/not the kind of invitation/);
    /* RED WHEN: an invitation that does not exist answers as anything but not found. */
    refusals.length = 0;
    expect((await sendAs(null)(`/api/invites/${'0'.repeat(64)}/offer`, { method: 'GET' })).status).toBe(404);
    /* RED WHEN: a refusal here is not written down where the service's refusals are. */
    expect(refusals).toEqual([`404 GET /api/invites/${'0'.repeat(64)}/offer not-found`]);
  });

  it('AN OFFER ITS INVITER DID NOT SIGN, OR SIGNED FOR ANOTHER ACCOUNT, IS NOT OPENED', () => {
    const token = '5'.repeat(64);
    const offer = {
      company: CO,
      companyName: 'Acme',
      label: LABEL,
      account: ADDRESS,
      inboxPublicKey: ACME_INBOX,
      expiresAt: Date.now() + 3_600_000,
      for: {
        kind: 'employee' as const,
        person: 'emp_x',
        name: 'X',
        title: 'T',
        email: null,
        asset: 'TEST',
        baseAmount: 1n,
        startDate: '2026-10-01'
      },
      inviter: { committeeKey: ADA.committeeKey, statement: ADA.statement, opening: ADA.opening }
    };
    expect(openOffer(sealOffer(signOffer(offer, ADA.signingSecret), token), token).offer.for.name).toBe('X');
    /* RED WHEN: an offer changed after its inviter signed it is believed. */
    const signed = signOffer(offer, ADA.signingSecret);
    expect(() =>
      openOffer(sealOffer({ ...signed, offer: { ...offer, for: { ...offer.for, baseAmount: 2n } } }, token), token)
    ).toThrow(/did not sign this offer/);
    /* RED WHEN: an offer naming an account its inviter's entry was not signed for is believed. */
    expect(() =>
      openOffer(sealOffer(signOffer({ ...offer, account: OTHER_ADDRESS }, ADA.signingSecret), token), token)
    ).toThrow(/not on the account it names/);
    /* RED WHEN: an entry signed for another company's label vouches for this one's offer. */
    expect(() =>
      openOffer(sealOffer(signOffer({ ...offer, label: OTHER_LABEL }, ADA.signingSecret), token), token)
    ).toThrow(/did not sign its entry/);
    /* RED WHEN: an offer that does not carry its inviter's own seat's opening is opened, so the invitee's wallet could not judge the inviter. */
    const { opening: _none, ...noOpening } = offer.inviter;
    expect(() =>
      // @ts-expect-error an inviter without its own seat's opening is the invalid input
      openOffer(sealOffer(signOffer({ ...offer, inviter: noOpening }, ADA.signingSecret), token), token)
    ).toThrow(/did not hand over its own seat's opening/);
    /* RED WHEN: a device signs an offer with a filing key its entry does not name. */
    expect(() => signOffer(offer, BO.signingSecret)).toThrow(/not the one its directory entry names/);
    /* RED WHEN: another token's key opens the offer. */
    expect(() => openOffer(sealOffer(signed, token), '6'.repeat(64))).toThrow(InvitationNotOpened);
  });

  it('A SEAT OFFERED BY ADDRESS MAY NAME THE THRESHOLD IT SETS ONCE TAKEN, A WHOLE NUMBER THE ACCOUNT CAN STORE, AND NOTHING ELSE BESIDE ITS ADDRESS', () => {
    const terms = {
      company: CO,
      invitation: invitationIdOf(newInvitationToken()),
      person: 'adr_00000000000000000000',
      name: 'Kit',
      role: 'approver' as const,
      invite: { address: '0a'.repeat(32) as Hex, salt: '0b'.repeat(32) as Hex, scope: scopeOfRole('approver') },
      proposal: '0d'.repeat(32) as Hex
    };
    const at = (threshold: string) => ({ ...terms, invite: { ...terms.invite, threshold } });
    /* RED WHEN: an invitation by address cannot carry the threshold its seat sets, or carries it unsigned. */
    const signed = signSeatInvitation(at('18446744073709551615'), ADA.signingSecret as Hex);
    expect(signed.terms.invite!.threshold).toBe('18446744073709551615');
    expect(seatInvitationRefusal(signed)).toBeNull();
    expect(
      seatInvitationRefusal({
        ...signed,
        terms: { ...signed.terms, invite: { ...signed.terms.invite!, threshold: '2' } }
      })
    ).toMatch(/did not sign it/u);
    /* RED WHEN: an invitation that names none is read as setting one, rather than keeping the threshold in force. */
    expect(thresholdTheInvitationSets(signSeatInvitation(terms, ADA.signingSecret as Hex).terms.invite)).toBe('0');
    expect(thresholdTheInvitationSets(signed.terms.invite)).toBe('18446744073709551615');
    /* RED WHEN: a threshold no account could set is signed: zero (written only by leaving it out), a padded, negative or fractional number, or one above 64 bits. */
    for (const bad of ['0', '01', '-1', '1.5', '18446744073709551616', '']) {
      expect(() => signSeatInvitation(at(bad), ADA.signingSecret as Hex), bad).toThrow(
        /not a seat invitation this device can sign/u
      );
    }
    /* RED WHEN: anything else rides beside the address the seat is invited at. */
    expect(
      seatInvitationRefusal({ ...signed, terms: { ...signed.terms, invite: { ...signed.terms.invite!, extra: '1' } } })
    ).toMatch(/missing or not in the form a seat invitation needs/u);
  });

  it('A SEAT OFFERED IS FOR THE INVITATION ITS LINK NAMES, SIGNED BY THE SEAT THAT SIGNED THE OFFER', () => {
    const token = newInvitationToken();
    const invited = {
      company: CO,
      invitation: invitationIdOf(token),
      person: 'usr_kit',
      name: 'Kit',
      role: 'approver' as const
    };
    const offerFor = (signedInvitation: ReturnType<typeof signSeatInvitation>) => ({
      company: CO,
      companyName: 'Acme',
      label: LABEL,
      account: ADDRESS,
      inboxPublicKey: ACME_INBOX,
      expiresAt: Date.now() + 3_600_000,
      for: {
        kind: 'signer' as const,
        name: 'Kit',
        role: 'approver' as const,
        seat: { nonce: '01'.repeat(32), secret: '02'.repeat(32) },
        invited: signedInvitation
      },
      inviter: { committeeKey: ADA.committeeKey, statement: ADA.statement, opening: ADA.opening }
    });
    const opens = (signedInvitation: ReturnType<typeof signSeatInvitation>) => () =>
      openOffer(sealOffer(signOffer(offerFor(signedInvitation), ADA.signingSecret), token), token);
    expect(opens(signSeatInvitation(invited, ADA.signingSecret as Hex))().offer.for).toMatchObject({
      invited: { terms: invited }
    });
    /* RED WHEN: a link opens a seat signed for another invitation, so one invitation's seat could be carried under another's link. */
    expect(
      opens(
        signSeatInvitation({ ...invited, invitation: invitationIdOf(newInvitationToken()) }, ADA.signingSecret as Hex)
      )
    ).toThrow(/signed for another invitation than this link/);
    /* RED WHEN: a link's seat names a leaf before the joiner's device has made one. */
    expect(opens(signSeatInvitation({ ...invited, leaf: '7c'.repeat(32) as Hex }, ADA.signingSecret as Hex))).toThrow(
      /signed for another invitation than this link/
    );
    /* RED WHEN: who the seat is for is signed by another seat than the one that signed the offer. */
    expect(opens(signSeatInvitation(invited, BO.signingSecret as Hex))).toThrow(/not signed by the seat that invited/);
    /* RED WHEN: the role signed for the seat is not the role offered. */
    expect(opens(signSeatInvitation({ ...invited, role: 'admin' }, ADA.signingSecret as Hex))).toThrow(
      /not signed by the seat that invited/
    );
    /* RED WHEN: an offer of a seat that says nothing of who it is for is opened. */
    // @ts-expect-error an offer that names nobody the seat is for is the invalid input
    expect(opens(undefined)).toThrow(/does not say who the seat is for/);
  });

  it('A PAYEE ACCEPTS ONLY WITH THE PROOF THE LINK GIVES, ONCE, AND WHAT THEY HAND OVER WAITS ON THE INVITATION UNOPENED', async () => {
    const made = await inviteHere(ACME, ADA, 'employee', DANA, ORIGIN, writesOver(fromAda));
    const opened = await openInvitationHere(made.link, sendAs(null));
    const code = danasCode();
    const handover = payeeHandoverOf(code, opened.signed.offer.inboxPublicKey);
    const accept = (body: unknown) =>
      sendAs('dana')(`/api/invites/${made.id}/accept-payee`, { method: 'POST', body: JSON.stringify(body) });
    /* RED WHEN: an acceptance that is not the link's proof is taken. */
    expect(
      (await accept({ acceptance: acceptanceProofOf('7'.repeat(64)), handover, kind: 'employee' })).body
    ).toMatchObject({ refused: 'not-accepted' });
    /* RED WHEN: the lookup id, which is in the path for anybody to see, accepts the invitation. */
    expect((await accept({ acceptance: made.id, handover, kind: 'employee' })).body).toMatchObject({
      refused: 'not-accepted'
    });
    /* RED WHEN: an address sent in the clear is ignored rather than refused by name. */
    expect(
      (await accept({ acceptance: acceptanceProofOf(opened.token), handover, kind: 'employee', address: 'x' })).body
    ).toMatchObject({ refused: 'handover-in-the-clear' });
    /* RED WHEN: a code made for another company is handed over on this one's invitation. */
    await expect(acceptAsPayeeHere(opened, danasCode(OTHER_LABEL), sendAs('dana'))).rejects.toThrow(
      /not a payee's code for the company/
    );
    const accepted = await acceptAsPayeeHere(opened, code, sendAs('dana'));
    /* RED WHEN: the payee is shown a fingerprint of anything but the address they are paid at. */
    expect(accepted.fingerprint).toBe(payeeCodeFingerprint(aPayeesCode(danasCode())));
    /* What was handed over waits on the invitation, for an admitting device to open: the code her wallet signed. */
    expect(
      openFromInbox<JoinCode>(
        (await readCompany((reads) => reads.handoversFor([made.person!], 'employee')))[0]!,
        CO,
        KEY
      )
    ).toEqual(code);
    /* RED WHEN: an invitation is accepted twice. */
    await expect(acceptAsPayeeHere(opened, code, sendAs('mallory'))).rejects.toMatchObject({ refused: 'used' });
    /* RED WHEN: an accepted invitation's offer is still served. */
    expect((await sendAs(null)(`/api/invites/${made.id}/offer`, { method: 'GET' })).status).toBe(410);
  });

  it('A WITHDRAWN OR EXPIRED INVITATION CAN NEITHER BE OPENED NOR ACCEPTED', async () => {
    for (const close of ['withdrawn', 'expired'] as const) {
      const made = await inviteHere(ACME, ADA, 'employee', DANA, ORIGIN, writesOver(fromAda));
      const opened = await openInvitationHere(made.link, sendAs(null));
      const row = (await readCompany((reads) => reads.invitationById(made.id)))!;
      await keptNow.invite(
        close === 'withdrawn'
          ? { ...row, revokedAt: new Date().toISOString() }
          : { ...row, expiresAt: new Date(Date.now() - 1000).toISOString() }
      );
      /* RED WHEN: a closed invitation's offer is still served. */
      await expect(openInvitationHere(made.link, sendAs(null)), close).rejects.toMatchObject({ refused: close });
      /* RED WHEN: a closed invitation is still accepted. */
      await expect(acceptAsPayeeHere(opened, danasCode(), sendAs('dana')), close).rejects.toMatchObject({
        refused: close
      });
      expect((await readCompany((reads) => reads.handoversFor([made.person!], 'employee')))[0]).toBeNull();
    }
  });
});

describe('A SIGNER IS INVITED AND ACCEPTS THROUGH THE ONE SEAT PATH', () => {
  it('TWO ACCEPTS OF ONE INVITATION AT ONCE SEAT ONE SIGNER: ONE REQUEST IS FILED, AND THE OTHER IS REFUSED', async () => {
    const made = await inviteHere(
      ACME,
      ADA,
      'signer',
      { name: 'Finn', role: 'approver', person: 'finn' },
      ORIGIN,
      writesOver(fromAda)
    );
    const opened = await openInvitationHere(made.link, sendAs(null));
    const before = (await readCompany((reads) => reads.getAccount()))!.pendingSigners.length;
    /* The person invited, accepting from two devices at once, each with a wallet of its own. */
    const accept = (who: string, n: number) => {
      const wallet = aJoinersWallet(aWalletSecret(), n, SimulatedCommitments);
      return acceptAsSignerHere(
        opened,
        SimulatedCommitments,
        {
          newKeys: newSeatKeys,
          seal: async () => undefined,
          promote: async () => undefined
        },
        sendAs(who),
        who,
        async () => wallet.walletKey,
        wallet.seatAddress
      );
    };
    const both = await Promise.allSettled([accept('finn', 61), accept('finn', 62)]);
    /* RED WHEN: two acceptances read the invitation open at once and each files a seat request, so one invitation seats two signers. */
    expect((await readCompany((reads) => reads.getAccount()))!.pendingSigners).toHaveLength(before + 1);
    const won = both.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
    expect(won).toHaveLength(1);
    expect((await readCompany((reads) => reads.invitationById(made.id)))!.subjectId).toBe(won[0]!.signerId);
  });

  it("THE SEAT REQUEST IS SEALED ON THE INVITEE'S DEVICE WITH THE NAME AND ROLE THE OFFER GAVE, AND ITS KEYS ARE PROVED", async () => {
    wire.length = 0;
    const made = await inviteHere(
      ACME,
      ADA,
      'signer',
      { name: 'Cleo', role: 'approver', person: 'cleo' },
      ORIGIN,
      writesOver(fromAda)
    );
    const opened = await openInvitationHere(made.link, sendAs(null));
    expect(opened.signed.offer.for).toMatchObject({ kind: 'signer', name: 'Cleo', role: 'approver' });
    /* The service names the company a seat request through it is filed to, to the proof the link gives and to nothing less. */
    const filedTo = (acceptance: string) =>
      sendAs(null)(`/api/invites/${made.id}/filed-to`, { method: 'POST', body: JSON.stringify({ acceptance }) });
    expect((await filedTo(acceptanceProofOf(opened.token))).body).toEqual({
      company: { id: CO, label: LABEL, account: ADDRESS }
    });
    expect((await filedTo(acceptanceProofOf(newSigningKeypair().secret as Hex))).status).toBe(403);
    /*
     * RED WHEN: the invitee's device makes a seat, or asks its wallet, for an offer naming another account or label, or
     * another company, than the one its seat request is filed to: the leaf would commit to a key for that other company.
     */
    const acme = (await readCompany((reads) => reads.getAccount()))!;
    for (const [what, elsewhere] of [
      /* An invitation's row is its company's, so the service is made to answer it as another company's. */
      [
        'another company',
        async () => {
          const open = store().openInvitation.bind(store());
          vi.spyOn(store(), 'openInvitation').mockImplementation(async (token) => {
            const o = await open(token);
            return o === null ? null : { ...o, invite: { ...o.invite, accountId: OTHER } };
          });
        }
      ],
      ['another account', () => keptNow.account({ ...acme, contractAddress: 'ff'.repeat(32) })],
      /* A label no company holds: a label is one company's alone. */
      ['another label', () => keptNow.account({ ...acme, companyLabel: companyLabelFrom(`co_${'a9'.repeat(32)}`) })]
    ] as const) {
      await elsewhere();
      const madeHere: PendingSeat[] = [];
      const asked: unknown[] = [];
      try {
        await expect(
          acceptAsSignerHere(
            opened,
            SimulatedCommitments,
            {
              newKeys: newSeatKeys,
              seal: async (s) => {
                madeHere.push(s as PendingSeat);
              },
              promote: async () => undefined
            },
            sendAs('cleo'),
            'cleo',
            async (company) => {
              asked.push(company);
              return CLEOS_KEY;
            },
            CLEOS.seatAddress
          ),
          what
        ).rejects.toThrow(/names another company account or label than the company its seat request would be filed to/);
        expect([madeHere, asked], what).toEqual([[], []]);
      } finally {
        vi.restoreAllMocks();
        await keptNow.account(acme);
      }
    }
    expect((await readCompany((reads) => reads.invitationById(made.id)))!.acceptedAt).toBeUndefined();
    const kept: PendingSeat[] = [];
    const askedFor: unknown[] = [];
    const seat = await acceptAsSignerHere(
      opened,
      SimulatedCommitments,
      {
        newKeys: newSeatKeys,
        seal: async (s) => {
          kept.push(s as PendingSeat);
        },
        promote: async () => undefined
      },
      sendAs('cleo'),
      'cleo',
      async (company) => {
        askedFor.push(company);
        return CLEOS_KEY;
      },
      CLEOS.seatAddress
    );
    /* RED WHEN: the invitee's wallet is asked for its key for any company but the one the offer names. */
    expect(askedFor).toEqual([{ accountId: CO, label: LABEL, account: ADDRESS }]);
    /* RED WHEN: an invitee's leaf is made with a blinding that does not commit to the wallet key their wallet gave for the company. */
    const opening = kept[0]!.opening!;
    expect(kept[0]!.blinding).toBe(seatBlinding(CLEOS_KEY, opening.salt));
    /* RED WHEN: the inviter's seat - its wallet key, signed entry and opening - is not kept with the seat for the invitee's first records-key ask. */
    expect(kept[0]!.invitedBy).toEqual({
      committeeKey: ADA.committeeKey,
      statement: ADA.statement,
      opening: ADA.opening
    });
    /* RED WHEN: who the seat is for is not kept with the seat, so the person's own directory entry could not carry it. */
    expect(kept[0]!.invited).toEqual(signerOfferOf(opened.signed.offer.for).invited);
    expect(
      walletKeyProvedBy(opening, storedSignerLeaf(kept[0]!, SimulatedCommitments), (o) =>
        SimulatedCommitments.signerLeaf(o.publicKey as Hex, o.blinding as Hex, o.scope as Hex)
      )
    ).toEqual(CLEOS_KEY);
    const pending = (await readCompany((reads) => reads.getAccount()))!.pendingSigners.find(
      (p) => p.id === seat.signerId
    )!;
    expect(pending.userId).toBe('cleo');
    /* The company's devices open it, and the proof of the keys holds for the name and role the offer gave. */
    const waiting = openFromInbox<PendingSignerPayload>(pending.sealed, CO, KEY);
    /* RED WHEN: the request is not sealed for the sign-in that accepted it, which every seating device holds it to. */
    expect(waiting).toMatchObject({ name: 'Cleo', role: 'approver', person: 'cleo' });
    expect(() => refuseASeatKeyNotFromTheInvitee(KEY, CO, waiting)).not.toThrow();
    /* RED WHEN: a seat request names another role than the one the invitation was proved for. */
    expect(() => refuseASeatKeyNotFromTheInvitee(KEY, CO, { ...waiting, role: 'admin' })).toThrow();
    /* RED WHEN: the keys are made somewhere other than the invitee's device, or the seat secret leaves it. */
    expect(kept).toHaveLength(1);
    const sent = wire.join('\n');
    for (const secret of [opened.token, signerOfferOf(opened.signed.offer.for).seat.secret, 'Cleo'])
      expect(sent).not.toContain(secret);
    expect(await readCompany((reads) => reads.invitationById(made.id))).toMatchObject({
      acceptedAt: expect.any(String),
      subjectId: seat.signerId
    });
    /* RED WHEN: a signer invitation is accepted by somebody already on the company. */
    const again = await inviteHere(
      ACME,
      ADA,
      'signer',
      { name: 'Ada again', role: 'admin', person: 'ada' },
      ORIGIN,
      writesOver(fromAda)
    );
    await expect(
      acceptAsSignerHere(
        await openInvitationHere(again.link, sendAs(null)),
        SimulatedCommitments,
        {
          newKeys: newSeatKeys,
          seal: async () => undefined,
          promote: async () => undefined
        },
        sendAs('ada'),
        'ada',
        async () => CLEOS_KEY,
        CLEOS.seatAddress
      )
    ).rejects.toMatchObject({ refused: 'already-on-this-account' });
    /* RED WHEN: a payee's invitation is accepted as a seat. */
    const payee = await inviteHere(ACME, ADA, 'employee', DANA, ORIGIN, writesOver(fromAda));
    await expect(
      acceptAsSignerHere(
        await openInvitationHere(payee.link, sendAs(null)),
        SimulatedCommitments,
        {
          newKeys: newSeatKeys,
          seal: async () => undefined,
          promote: async () => undefined
        },
        sendAs('zed'),
        'zed',
        async () => CLEOS_KEY,
        CLEOS.seatAddress
      )
    ).rejects.toThrow(/offers pay, not a seat/);
    /* RED WHEN: the service accepts a seat request against a payee's invitation. */
    expect(
      (
        await sendAs('zed')(`/api/invites/${payee.id}/accept-signer`, {
          method: 'POST',
          body: JSON.stringify({
            acceptance: acceptanceProofOf(tokenOfLink(payee.link)!),
            waiting: sealToInbox({}, ACME_INBOX)
          })
        })
      ).status
    ).toBe(404);
  });

  it('A LINK OPENED UNDER ANOTHER SIGN-IN THAN THE PERSON INVITED MAKES NO SEAT AND SENDS NOTHING', async () => {
    const made = await inviteHere(
      ACME,
      ADA,
      'signer',
      { name: 'Lou', role: 'approver', person: 'lou' },
      ORIGIN,
      writesOver(fromAda)
    );
    const madeHere: PendingSeat[] = [];
    const asked: unknown[] = [];
    /* RED WHEN: somebody holding Lou's link makes a seat, or asks their wallet for a key, under their own sign-in. */
    await expect(
      acceptAsSignerHere(
        await openInvitationHere(made.link, sendAs(null)),
        SimulatedCommitments,
        {
          newKeys: newSeatKeys,
          seal: async (x) => {
            madeHere.push(x as PendingSeat);
          },
          promote: async () => undefined
        },
        sendAs('mallory'),
        'mallory',
        async (company) => {
          asked.push(company);
          return CLEOS_KEY;
        },
        CLEOS.seatAddress
      )
    ).rejects.toThrow(/for somebody else/);
    expect([madeHere, asked]).toEqual([[], []]);
    expect((await readCompany((reads) => reads.invitationById(made.id)))!.acceptedAt).toBeUndefined();
  });

  it("A SIGNER'S INVITATION IS KEPT FOR THE INVITING PERSON'S OWN SEAT, WHATEVER ITS ROLE, AND A REFUSAL IS SAID IN THE SERVICE'S WORDS", async () => {
    /* RED WHEN: the service judges a role: an approver's seat's signer invitation is refused there. */
    expect(
      (
        await inviteHere(
          ACME,
          BO,
          'signer',
          { name: 'Zed', role: 'admin', person: 'zed' },
          ORIGIN,
          writesOver(sendAs('bo'))
        )
      ).id
    ).toMatch(HEX64);
    /* RED WHEN: an invitation signed by one seat is kept in another person's session. */
    const refused = inviteHere(
      ACME,
      BO,
      'signer',
      { name: 'Zed', role: 'admin', person: 'zed' },
      ORIGIN,
      writesOver(sendAs('ada'))
    );
    await expect(refused).rejects.toMatchObject({ refused: 'no-entry', status: 403 });
    /* A screen tells a refusal the service gave apart from any other failure, and says the service's words. */
    await expect(refused).rejects.toBeInstanceOf(InvitationRefused);
    /* RED WHEN: a signer invitation is kept with no seat's signature. */
    let caught: { invitation: InvitationFiling } | null = null;
    await inviteHere(
      ACME,
      ADA,
      'signer',
      { name: 'Zed', role: 'admin', person: 'zed' },
      ORIGIN,
      writesOver(async (_p, init) => {
        caught = JSON.parse(init.body!);
        return { status: 201, body: {} };
      }, NOTHING_FILED)
    );
    const { filedBy: _f, ...unsigned } = caught!.invitation;
    expect(
      (await fromAda(`/api/accounts/${CO}/invites`, { method: 'POST', body: JSON.stringify({ invitation: unsigned }) }))
        .body
    ).toMatchObject({ refused: 'not-signed' });
  });
});

describe('AN INVITING SEAT OFFERS ONLY VAULTS WITHIN ITS OWN, ON EVERY PATH THAT SIGNS A SIGNER INVITATION', () => {
  const [V1, V2] = ['a1'.repeat(32) as Hex, 'a2'.repeat(32) as Hex];
  /** Ada's seat as a seat held on vault one alone would be: an admin's rights there, and nowhere else. */
  const onVaultOne: Seat = {
    ...ADA,
    held: { role: 'admin', retired: false, rights: { mayApprove: true, everyVault: false, onVaults: [V1] } }
  };
  const keyOf = (n: number) =>
    committeeKeyFor(identityFromSecret(new Uint8Array(32).fill(n)), LABEL) as { tag: string; value: string };

  it('BY A LINK: REFUSED FOR ANOTHER VAULT OR EVERY VAULT, MADE FOR ITS OWN, AND NOTHING SIGNED OR SENT WHEN REFUSED', async () => {
    let sent = 0;
    const counting: InvitationSend = async (path, init) => {
      sent += 1;
      return fromAda(path, init);
    };
    /* RED WHEN: a seat on one vault signs an invitation to another vault, or to every vault. */
    await expect(
      inviteHere(
        ACME,
        onVaultOne,
        'signer',
        { name: 'Vi', role: 'approver', person: 'vi', vaults: [V2] },
        ORIGIN,
        writesOver(counting)
      )
    ).rejects.toBeInstanceOf(SeatMayNotInvite);
    await expect(
      inviteHere(
        ACME,
        onVaultOne,
        'signer',
        { name: 'Vi', role: 'approver', person: 'vi' },
        ORIGIN,
        writesOver(counting)
      )
    ).rejects.toThrow(/beyond the ones the inviting seat holds/u);
    expect(sent).toBe(0);
    expect(
      (
        await inviteHere(
          ACME,
          onVaultOne,
          'signer',
          { name: 'Vi', role: 'approver', person: 'vi', vaults: [V1] },
          ORIGIN,
          writesOver(counting)
        )
      ).id
    ).toMatch(HEX64);
  });

  it('BY A CODE: A SEAT NOT AT EVERY VAULT ADDS NOBODY FROM A CODE, AND IS SENT TO INVITE BY ADDRESS', async () => {
    const made = await makeSignerCodeHere(
      CO,
      SimulatedCommitments,
      { newKeys: () => newSeatKeys(keyOf(61)), seal: async () => undefined },
      async (parts: SignerParts) => signJoinCode(identityFromSecret(new Uint8Array(32).fill(61)), LABEL, 'wyn', parts),
      keyOf(61),
      SIGNS(61)
    );
    /* RED WHEN: a seat on one vault adds a seat made for every vault from a code. */
    await expect(
      addSignerFromCodeHere(
        ACME,
        onVaultOne,
        made.code,
        { name: 'Wyn', role: 'admin' },
        codeAsksOver(fromAda),
        LEAVES,
        INVITE_ADDRESS_OF
      )
    ).rejects.toThrow(/by their address/u);
  });
});

describe('ONE INVITATION SYSTEM FOR FOUR KINDS: AN EMPLOYEE, A VENDOR, A SIGNER AND A SUPER ADMIN', () => {
  const VERAS_ADDRESS = payeeFor('5a'.repeat(32), theNetwork()).bech32;
  /* What a vendor's offer says; the invitation is made with their payment terms and network besides, which stay out of it. */
  const VERA = {
    name: 'Vera Vendorson',
    email: 'vera@vendors.co',
    startDate: '2025-03-04',
    endDate: '2025-09-30',
    address: VERAS_ADDRESS
  };
  const VERA_ADDED = {
    ...VERA,
    terms: { kind: 'monthly' as const, asset: TEST_NETWORK_COLOUR, amount: 70000n },
    network: theNetwork()
  };
  /* A company whose vendors hold no address yet: Vera is added at one address several times to read each offer, never paid. */
  const NO_VENDOR_HELD = { vendors: async () => ({ vendors: [], notPayable: [] }) };
  const SPECS: InviteSpecs = {
    employee: {
      ...DANA,
      name: 'Emil Termson',
      email: 'emil@acme.co',
      classification: 'part-time' as const,
      startDate: '2025-03-04',
      endDate: '2025-09-30',
      address: 'mn_shield-addr_test1emilsaddress'
    },
    vendor: VERA_ADDED,
    signer: { name: 'Sid Signerson', role: 'approver' as const, person: 'sid' },
    'super-admin': { name: 'Sue Committeeson', address: 'mn_shield-addr_test1suesaddress' }
  };
  const filedPaths: string[] = [];
  const recordingFromAda: InvitationSend = async (path, init) => {
    if (!onlyReads(`${init.method} ${path}`)) filedPaths.push(`${init.method} ${path}`);
    return fromAda(path, init);
  };

  it('an employee, a vendor and a signer are filed on the one route, kept as their kind, and open as that kind with the moment it was made', async () => {
    filedPaths.length = 0;
    for (const kind of ['employee', 'vendor', 'signer'] as const) {
      const before = Date.now();
      const made = await inviteHere(
        ACME,
        ADA,
        kind,
        SPECS[kind],
        ORIGIN,
        writesOver(recordingFromAda),
        kind === 'vendor' ? NO_VENDOR_HELD : undefined
      );
      /* RED WHEN: a kind is kept as another kind, or not kept. */
      expect(await readCompany((reads) => reads.invitationById(made.id)), kind).toMatchObject({ kind, accountId: CO });
      const opened = await openInvitationHere(made.link, sendAs(null));
      /* RED WHEN: the invitee's device is not told which kind it opened. */
      expect(opened.kind, kind).toBe(kind);
      /* RED WHEN: an offer does not carry, signed inside it, the moment it was made, so a timeline would rest on the service's clock. */
      expect(isUtcMoment(opened.signed.offer.madeAt), kind).toBe(true);
      expect(Date.parse(opened.signed.offer.madeAt!)).toBeGreaterThanOrEqual(Math.floor(before / 1000) * 1000);
      if (kind === 'vendor') {
        /* RED WHEN: a vendor entry's id is not drawn like an employee's, or the service is not told which entry it is for. */
        expect(made.person).toMatch(/^ven_[0-9a-f]{20}$/u);
        expect((await readCompany((reads) => reads.invitationById(made.id)))!.subjectId).toBe(made.person);
        expect(opened.signed.offer.for).toMatchObject({ kind: 'vendor', person: made.person, ...VERA });
        /* RED WHEN: a vendor's payment terms travel in the offer the vendor opens, beside what they are invited as. */
        expect(Object.keys(opened.signed.offer.for)).not.toContain('terms');
      }
      if (kind === 'employee')
        expect(opened.signed.offer.for).toMatchObject({
          classification: 'part-time',
          endDate: '2025-09-30',
          address: SPECS.employee.address
        });
    }
    /* RED WHEN: a kind is filed on a route of its own instead of the one invitation route. */
    expect(filedPaths).toEqual(Array(3).fill(`POST /api/accounts/${CO}/invites`));
  });

  it("a super admin's invitation is defined but made by no seat: refused on the inviting device and at the route", async () => {
    filedPaths.length = 0;
    /* RED WHEN: a signer's seat makes a super admin's invitation, so the super admins' system would read the signers. */
    await expect(
      inviteHere(ACME, ADA, 'super-admin', SPECS['super-admin'], ORIGIN, writesOver(recordingFromAda))
    ).rejects.toThrow(/invited by the company's super admins under the committee's own rules/u);
    expect(filedPaths).toEqual([]);
    /* RED WHEN: the service keeps a super admin's invitation a seat signed. */
    let caught: { invitation: InvitationFiling } | null = null;
    await inviteHere(
      ACME,
      ADA,
      'signer',
      SPECS.signer,
      ORIGIN,
      writesOver(async (_p, init) => {
        caught = JSON.parse(init.body!);
        return { status: 201, body: {} };
      }, NOTHING_FILED)
    );
    const { filedBy: _f, ...unsigned } = caught!.invitation;
    const asSuperAdmin = signInvitationFiling({ ...unsigned, kind: 'super-admin' }, ADA.signingSecret);
    expect(
      (
        await fromAda(`/api/accounts/${CO}/invites`, {
          method: 'POST',
          body: JSON.stringify({ invitation: asSuperAdmin })
        })
      ).body
    ).toMatchObject({
      refused: 'super-admin-by-the-committee',
      error: expect.stringMatching(/under the committee's own rules/u)
    });
    expect(await readCompany((reads) => reads.invitationById(asSuperAdmin.id))).toBeNull();
  });

  it('a seat whose role may not invite invites nobody of any kind, refused on its device before anything is signed or sent', async () => {
    let sent = 0;
    const counting: InvitationSend = async (path, init) => {
      sent += 1;
      return sendAs('bo')(path, init);
    };
    const viewer = { ...BO, held: { role: 'limited' as const, retired: false, rights: { every: true as const } } };
    /* RED WHEN: a limited seat's device makes a vendor's or an employee's invitation. */
    await expect(
      inviteHere(ACME, viewer, 'vendor', VERA_ADDED, ORIGIN, writesOver(counting), NO_VENDOR_HELD)
    ).rejects.toThrow(SeatMayNotInvite);
    await expect(inviteHere(ACME, viewer, 'employee', DANA, ORIGIN, writesOver(counting))).rejects.toThrow(
      SeatMayNotInvite
    );
    expect(sent).toBe(0);
  });

  it('employees and vendors are kept apart by kind: each files its own kind of id, and hands over only as its own kind', async () => {
    /* RED WHEN: an employee's invitation is filed under a vendor's id, so the two lists could share a person. */
    let caught: { person: unknown; invitation: InvitationFiling } | null = null;
    await inviteHere(
      ACME,
      { ...ADA, entered: enteredHere() },
      'employee',
      DANA,
      ORIGIN,
      writesOver(async (_p, init) => {
        caught = JSON.parse(init.body!);
        return { status: 201, body: {} };
      }, NOTHING_FILED)
    );
    const { filedBy: _f, ...unsigned } = caught!.invitation;
    const asVendorsId = signInvitationFiling({ ...unsigned, person: 'ven_' + '0b'.repeat(10) }, ADA.signingSecret);
    expect(
      (
        await fromAda(`/api/accounts/${CO}/invites`, {
          method: 'POST',
          body: JSON.stringify({ person: caught!.person, invitation: asVendorsId })
        })
      ).body
    ).toMatchObject({ refused: 'not-an-invitation', error: expect.stringMatching(/names an employee's id/u) });
    /* RED WHEN: a device makes an employee's offer under a vendor's id. */
    const offer = {
      company: CO,
      companyName: 'Acme',
      label: LABEL,
      account: ADDRESS,
      inboxPublicKey: ACME_INBOX,
      expiresAt: Date.now() + 3_600_000,
      madeAt: '2026-06-20T15:00:00Z',
      inviter: { committeeKey: ADA.committeeKey, statement: ADA.statement, opening: ADA.opening },
      for: {
        kind: 'employee' as const,
        person: 'ven_' + '0c'.repeat(10),
        name: 'E',
        title: 'T',
        email: null,
        asset: 'TEST',
        baseAmount: 1n,
        startDate: '2026-10-01',
        classification: 'full-time' as const
      }
    };
    expect(whyThisOfferCannotBeMade(offer)).toMatch(/names an employee's id/u);
    expect(whyThisOfferCannotBeMade({ ...offer, for: { ...offer.for, person: 'emp_' + '0c'.repeat(10) } })).toBeNull();
    /* RED WHEN: a vendor accepts as an employee. */
    const vendor = await inviteHere(
      ACME,
      ADA,
      'vendor',
      { ...VERA_ADDED, email: 'v3@vendors.co' },
      ORIGIN,
      writesOver(fromAda),
      NO_VENDOR_HELD
    );
    const opened = await openInvitationHere(vendor.link, sendAs(null));
    const asEmployee = await sendAs('dana')(`/api/invites/${vendor.id}/accept-payee`, {
      method: 'POST',
      body: JSON.stringify({
        acceptance: acceptanceProofOf(opened.token),
        handover: payeeHandoverOf(danasCode(), opened.signed.offer.inboxPublicKey),
        kind: 'employee'
      })
    });
    expect(asEmployee).toMatchObject({ status: 404, body: { refused: 'not-found' } });
    await acceptAsPayeeHere(opened, danasCode(), sendAs('dana'));
    /* RED WHEN: a vendor's hand-over is read as an employee's. */
    expect((await readCompany((reads) => reads.handoversFor([vendor.person!], 'vendor')))[0]).not.toBeNull();
    expect((await readCompany((reads) => reads.handoversFor([vendor.person!], 'employee')))[0]).toBeNull();
  });

  it('the service is told the kind and nothing of the person: no name, date, address or classification crosses in the clear', async () => {
    wire.length = 0;
    for (const kind of ['employee', 'vendor', 'signer'] as const)
      await inviteHere(
        ACME,
        ADA,
        kind,
        SPECS[kind],
        ORIGIN,
        writesOver(fromAda),
        kind === 'vendor' ? NO_VENDOR_HELD : undefined
      );
    const sent = wire.join('\n');
    const held = await everyRowHeld();
    /* RED WHEN: anything the person was offered reaches the service in a request body or what it keeps. */
    for (const said of [
      'Emil Termson',
      'Vera Vendorson',
      'Sid Signerson',
      'vera@vendors.co',
      'emil@acme.co',
      '2025-03-04',
      '2025-09-30',
      VERAS_ADDRESS.slice(-24),
      'test1emilsaddress',
      'part-time',
      'classification',
      'endDate',
      'madeAt',
      'terms',
      'monthly'
    ]) {
      expect(sent, said).not.toContain(said);
      expect(held, said).not.toContain(said);
    }
  });

  it('an old employee offer without a classification, an end date, an address or the moment it was made still opens', async () => {
    const token = newInvitationToken();
    const old = {
      company: CO,
      companyName: 'Acme',
      label: LABEL,
      account: ADDRESS,
      inboxPublicKey: ACME_INBOX,
      expiresAt: Date.now() + 3_600_000,
      for: {
        kind: 'employee' as const,
        person: 'emp_old',
        name: 'Olga',
        title: 'T',
        email: null,
        asset: 'TEST',
        baseAmount: 1n,
        startDate: '2026-10-01'
      },
      inviter: { committeeKey: ADA.committeeKey, statement: ADA.statement, opening: ADA.opening }
    };
    const served: InvitationSend = async () => ({
      status: 200,
      body: {
        kind: 'employee',
        offer: sealOffer(signOffer(old, ADA.signingSecret), token),
        expiresAt: new Date(Date.now() + 86_400_000).toISOString()
      }
    });
    /* RED WHEN: an offer made before the classification, the end date, the address or the moment it was made existed is refused. */
    await expect(openInvitationHere(invitationLink(ORIGIN, token), served)).resolves.toMatchObject({
      kind: 'employee',
      signed: { offer: { for: { name: 'Olga' } } }
    });
    /* RED WHEN: a moment that is not one UTC moment is believed. */
    expect(() =>
      openOffer(sealOffer(signOffer({ ...old, madeAt: '2026-06-20 15:00' }, ADA.signingSecret), token), token)
    ).toThrow(/not one UTC moment/u);
    /* RED WHEN: an offer of a kind no device knows is opened. */
    expect(() =>
      openOffer(
        // @ts-expect-error an offer of a kind no device knows is the invalid input
        sealOffer(signOffer({ ...old, for: { kind: 'contractor', name: 'C' } }, ADA.signingSecret), token),
        token
      )
    ).toThrow(/none of the four kinds of invitation/u);
  });

  it("what no invitation may offer is refused on the inviting device before anything is sent, and on the invitee's device when opened", async () => {
    let sent = 0;
    const counting: InvitationSend = async (path, init) => {
      sent += 1;
      return fromAda(path, init);
    };
    const vendorNotMade = (spec: InviteSpecs['vendor']) =>
      inviteHere(ACME, ADA, 'vendor', spec, ORIGIN, writesOver(counting), NO_VENDOR_HELD);
    const employeeNotMade = (spec: InviteSpecs['employee']) =>
      inviteHere(ACME, ADA, 'employee', spec, ORIGIN, writesOver(counting));
    /* RED WHEN: a vendor's invitation carries a salary. */
    // @ts-expect-error a salary is no field of a vendor's invitation: the invalid input
    await expect(vendorNotMade({ ...VERA_ADDED, baseAmount: 5n })).rejects.toThrow(InvitationNotMade);
    // @ts-expect-error a salary is no field of a vendor's invitation: the invalid input
    await expect(vendorNotMade({ ...VERA_ADDED, baseAmount: 5n })).rejects.toThrow(/carries no salary/u);
    /* RED WHEN: a vendor's invitation carries a full-time or part-time classification. */
    // @ts-expect-error a classification is no field of a vendor's invitation: the invalid input
    await expect(vendorNotMade({ ...VERA_ADDED, classification: 'full-time' })).rejects.toThrow(
      /no full-time or part-time classification/u
    );
    /* RED WHEN: a contractor is invited as an employee. */
    // @ts-expect-error a contractor is no classification of an employee: the invalid input
    await expect(employeeNotMade({ ...SPECS.employee, classification: 'contractor' })).rejects.toThrow(
      /a contractor is added as a vendor/u
    );
    /* RED WHEN: a new employee is invited as neither full-time nor part-time. */
    const { classification: _c, ...unclassified } = SPECS.employee;
    // @ts-expect-error an employee with no classification is the invalid input
    await expect(employeeNotMade(unclassified)).rejects.toThrow(/full-time or part-time: choose one/u);
    /* RED WHEN: an end date before the start date is taken, for an employee or a vendor. */
    await expect(employeeNotMade({ ...SPECS.employee, endDate: '2025-03-03' })).rejects.toThrow(
      /end date is before its start date/u
    );
    await expect(vendorNotMade({ ...VERA_ADDED, endDate: '2025-03-03' })).rejects.toThrow(
      /end date is before its start date/u
    );
    /* RED WHEN: a date that is not a calendar date is taken. */
    await expect(vendorNotMade({ ...VERA_ADDED, startDate: '2026-13-01' })).rejects.toThrow(
      /start date is not a calendar date/u
    );
    await expect(employeeNotMade({ ...SPECS.employee, endDate: '28/02/2027' })).rejects.toThrow(
      /end date is not a calendar date/u
    );
    expect(sent).toBe(0);
    /* RED WHEN: the invitee's device opens a vendor's offer with a salary that a device other than this one signed. */
    const token = newInvitationToken();
    const base = {
      company: CO,
      companyName: 'Acme',
      label: LABEL,
      account: ADDRESS,
      inboxPublicKey: ACME_INBOX,
      expiresAt: Date.now() + 3_600_000,
      madeAt: '2026-06-20T15:00:00Z',
      inviter: { committeeKey: ADA.committeeKey, statement: ADA.statement, opening: ADA.opening }
    };
    const opening = (forWhom: object) => () =>
      // @ts-expect-error what an offer is for is any object here: the invalid inputs the opening refuses
      openOffer(sealOffer(signOffer({ ...base, for: forWhom }, ADA.signingSecret), token), token);
    const vendor = {
      kind: 'vendor',
      person: 'ven_' + '0a'.repeat(10),
      name: 'V',
      email: null,
      startDate: '2026-11-05'
    };
    expect(opening(vendor)().offer.madeAt).toBe('2026-06-20T15:00:00Z');
    expect(opening({ ...vendor, baseAmount: 5n })).toThrow(/carries no salary/u);
    expect(opening({ ...vendor, classification: 'part-time' })).toThrow(/no full-time or part-time classification/u);
    expect(opening({ ...vendor, endDate: '2026-11-01' })).toThrow(/end date is before its start date/u);
    /* RED WHEN: the service keeps an invitation of a kind that is none of the four. */
    let caught: { invitation: InvitationFiling } | null = null;
    await inviteHere(
      ACME,
      { ...ADA, entered: enteredHere() },
      'vendor',
      VERA_ADDED,
      ORIGIN,
      writesOver(async (_p, init) => {
        caught = JSON.parse(init.body!);
        return { status: 201, body: {} };
      }, NOTHING_FILED),
      NO_VENDOR_HELD
    );
    const { filedBy: _f, ...unsigned } = caught!.invitation;
    // @ts-expect-error a kind of invitation no device knows is the invalid input
    const odd = signInvitationFiling({ ...unsigned, kind: 'contractor' }, ADA.signingSecret);
    expect(
      (await fromAda(`/api/accounts/${CO}/invites`, { method: 'POST', body: JSON.stringify({ invitation: odd }) })).body
    ).toMatchObject({
      refused: 'not-an-invitation',
      error: expect.stringMatching(/none of the four kinds of invitation/u)
    });
    /* RED WHEN: a vendor's invitation is kept without the first version of their vendor entry beside it. */
    expect(
      (
        await fromAda(`/api/accounts/${CO}/invites`, {
          method: 'POST',
          body: JSON.stringify({ invitation: caught!.invitation })
        })
      ).body
    ).toMatchObject({
      refused: 'not-a-new-person',
      error: expect.stringMatching(/first version of the person or vendor entry it is for/u)
    });
  });

  it("a vendor accepts on the payee path with their own hand-over, and a super admin's invitation is opened but never accepted here", async () => {
    const vendor = await inviteHere(
      ACME,
      ADA,
      'vendor',
      { ...VERA_ADDED, email: 'v2@vendors.co' },
      ORIGIN,
      writesOver(fromAda),
      NO_VENDOR_HELD
    );
    /* RED WHEN: a vendor cannot accept on the route an employee accepts on. */
    await expect(
      acceptAsPayeeHere(await openInvitationHere(vendor.link, sendAs(null)), danasCode(), sendAs('dana'))
    ).resolves.toMatchObject({ fingerprint: expect.any(String) });
    expect(await readCompany((reads) => reads.invitationById(vendor.id))).toMatchObject({
      kind: 'vendor',
      subjectId: vendor.person,
      acceptedAt: expect.any(String)
    });
    /* A super admin's offer, as a device that made one would sign it; no seat makes one, so it is served here. */
    const token = newInvitationToken();
    const offer = {
      company: CO,
      companyName: 'Acme',
      label: LABEL,
      account: ADDRESS,
      inboxPublicKey: ACME_INBOX,
      expiresAt: Date.now() + 3_600_000,
      madeAt: '2026-06-20T15:00:00Z',
      for: { kind: 'super-admin' as const, name: 'Sue Committeeson' },
      inviter: { committeeKey: ADA.committeeKey, statement: ADA.statement, opening: ADA.opening }
    };
    const served: InvitationSend = async () => ({
      status: 200,
      body: {
        kind: 'super-admin',
        offer: sealOffer(signOffer(offer, ADA.signingSecret), token),
        expiresAt: new Date(Date.now() + 86_400_000).toISOString()
      }
    });
    const opened = await openInvitationHere(invitationLink(ORIGIN, token), served);
    /* RED WHEN: the invitee's device does not open a super admin's offer as one. */
    expect(opened.kind).toBe('super-admin');
    let sent = 0;
    const counting: InvitationSend = async () => {
      sent += 1;
      return { status: 201, body: { id: 'sgn_x' } };
    };
    /* RED WHEN: a super admin's invitation is accepted as pay or as a seat, instead of joining under the committee's own rules. */
    await expect(acceptAsPayeeHere(opened, danasCode(), counting)).rejects.toThrow(
      /joins under the committee's own rules/u
    );
    await expect(
      acceptAsSignerHere(
        opened,
        SimulatedCommitments,
        {
          newKeys: (): never => {
            throw new Error('the wallet was asked');
          },
          seal: async () => {
            throw new Error('the wallet was asked');
          },
          promote: async () => {
            throw new Error('the wallet was asked');
          }
        },
        counting,
        'sue',
        async () => {
          throw new Error('the wallet was asked');
        },
        async () => {
          throw new Error('the wallet was asked');
        }
      )
    ).rejects.toThrow(/joins under the committee's own rules/u);
    expect(sent).toBe(0);
  });
});
