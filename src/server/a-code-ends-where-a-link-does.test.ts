/** A code ends where a link does: the same package and the same seat request, over the invitation routes. */
import { committeeKeyFor } from 'midnight-identity/profile/committee-key';
import { type Hex, HEX64 } from 'vaults-core/core/crypto.js';
import { describe, expect, it, vi } from 'vitest';
vi.mock('midnight-identity/network', async (original) =>
  (await import('../testing/a-test-network.js')).aBuildForTheTestNetwork(original)
);
import { identityFromSecret } from 'midnight-identity';
import type { CompanyLabel } from 'midnight-identity/profile/company-label';
import {
  type JoinCode,
  readJoinCode,
  type SignerParts,
  signJoinCode,
  writeJoinCode
} from 'midnight-identity/profile/join-code';
import { acceptanceProofOf, tokenOfLink } from 'vaults-core/core/invitation.js';
import { SimulatedCommitments } from 'vaults-core/core/ledger.js';
import { openFromInbox, sealToInbox } from 'vaults-core/core/sealed-records.js';
import { refuseASeatKeyNotFromTheInvitee } from 'vaults-core/core/seat-invite-proof.js';
import type { PendingSignerPayload } from 'vaults-core/core/types.js';
import { MidnightCommitments } from 'vaults-core/midnight/commitments.js';
import { type NewSeatKeys, newSeatKeys } from 'vaults-web-shared/accept-seat.js';
import { addPayeeFromCodeHere, addSignerFromCodeHere, CodeNotTaken } from 'vaults-web-shared/invitation-by-code.js';
import { inviteHere } from 'vaults-web-shared/invitation-on-device.js';
import {
  acceptAsPayeeHere,
  acceptAsSignerHere,
  makeSignerCodeHere,
  openInvitationHere
} from 'vaults-web-shared/invitation-taken-on-device.js';
import {
  FingerprintsDiffer,
  refuseASeatWhoseFingerprintIsNotTheJoiners,
  seatRequestFingerprint
} from 'vaults-web-shared/seat-request-fingerprint.js';
import { codeAsksOver, writesOver } from 'vaults-web-shared/testing/writes-over-a-send.js';

import {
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
  BO,
  chains,
  CO,
  DANA,
  danasCode,
  fromAda,
  keptNow,
  KEY,
  LABEL,
  newestPerson,
  ORIGIN,
  OTHER,
  OTHER_LABEL,
  readCompany,
  recordsUnder,
  sendAs
} from './a-company-of-two-seats.test-support.js';

aCompanyOfTwoSeats();

describe('A CODE ENDS WHERE A LINK DOES: THE SAME PACKAGE, THE SAME SEAT REQUEST', () => {
  /* The keys one joiner's device makes, used for both ways in so the two seat requests can be compared. */
  const keysOf = (): NewSeatKeys => newSeatKeys(CLEOS_KEY);
  /** The key a joiner's wallet gives for a company. */
  const keyOf = (n: number, label: CompanyLabel = LABEL) =>
    committeeKeyFor(identityFromSecret(new Uint8Array(32).fill(n)), label) as { tag: string; value: string };
  /** A joiner's wallet, signing the code it is asked for as the wallet's screen does at the press. */
  const walletOf =
    (n: number, person: string, label: CompanyLabel = LABEL) =>
    async (parts: SignerParts): Promise<JoinCode> =>
      signJoinCode(identityFromSecret(new Uint8Array(32).fill(n)), label, person, parts);
  const opened = (pending: { sealed: { ephemeral: string; iv: string; tag: string; body: string } }) =>
    openFromInbox<PendingSignerPayload>(pending.sealed, CO, KEY);
  const pendingOf = async (id: string) =>
    (await readCompany((r) => r.getAccount()))!.pendingSigners.find((p) => p.id === id)!;

  it("A SIGNER'S CODE AND A SIGNER'S LINK END IN THE SAME SEAT REQUEST, EACH WITH ITS OWN SPENT INVITATION", async () => {
    /* One wallet's keys, used both ways in at the one role a code can be added at, so the leaf's opening is the same in both requests. */
    const keys = newSeatKeys(keyOf(31));
    /* By link: Dee's device accepts and files the seat request. */
    const viaLink = await inviteHere(
      ACME,
      ADA,
      'signer',
      { name: 'Dee', role: 'admin', person: 'dee' },
      ORIGIN,
      writesOver(fromAda)
    );
    const linked = await acceptAsSignerHere(
      await openInvitationHere(viaLink.link, sendAs(null)),
      SimulatedCommitments,
      {
        newKeys: () => keys,
        seal: async () => undefined,
        promote: async () => undefined
      },
      sendAs('dee'),
      'dee',
      async () => keyOf(31),
      SIGNS(31)
    );
    /* By code: Fen's device makes the same keys into a code her wallet signs; Ada pastes it. */
    const sealedForCode: unknown[] = [];
    const made = await makeSignerCodeHere(
      CO,
      SimulatedCommitments,
      {
        newKeys: () => keys,
        seal: async (x) => {
          sealedForCode.push(x);
        }
      },
      walletOf(31, 'fen'),
      keyOf(31),
      SIGNS(31)
    );
    /* RED WHEN: the keys of a code are not made and kept on the joiner's own device. */
    expect(sealedForCode).toHaveLength(1);
    const listedBefore = (await readCompany((r) => r.listInvites())).length;
    const added = await addSignerFromCodeHere(
      ACME,
      ADA,
      made.code,
      { name: 'Dee', role: 'admin' },
      codeAsksOver(fromAda),
      LEAVES,
      INVITE_ADDRESS_OF
    );
    const a = opened(await pendingOf(linked.signerId!));
    const b = opened(await pendingOf(added.id));
    /* RED WHEN: a code and a link end in seat requests that differ in anything but the invitation each was proved and signed under and the sign-in it was sealed for. */
    const { seatProof: proofA, person: personA, invited: invitedA, seatAddress: addressA, ...restA } = a;
    const { seatProof: proofB, person: personB, invited: invitedB, seatAddress: addressB, ...restB } = b;
    /* RED WHEN: a code or a link carries another address than the one the joiner's wallet signed for the seat. */
    expect([addressA?.address, addressA?.salt]).toEqual([addressB?.address, addressB?.salt]);
    expect(addressB?.address).toMatch(HEX64);
    /* RED WHEN: a code's invitation does not name the leaf the code carries and the person its wallet signed for, so another leaf could be seated under it. */
    expect(invitedB!.terms).toMatchObject({
      company: CO,
      person: 'fen',
      name: 'Dee',
      role: 'admin',
      leaf: b.leafCommitment.toLowerCase()
    });
    /* RED WHEN: a link's invitation names a leaf, or another person than the one it was made for. */
    expect(invitedA!.terms.leaf).toBeUndefined();
    expect(invitedA!.terms.person).toBe('dee');
    expect(restB).toEqual(restA);
    /* RED WHEN: either request is not sealed for the sign-in its seat request is filed under, so no device would seat it. */
    expect([personA, personB]).toEqual([
      (await pendingOf(linked.signerId!)).userId,
      (await pendingOf(added.id)).userId
    ]);
    expect(Object.keys(proofB!).sort()).toEqual(Object.keys(proofA!).sort());
    /* Both pass the check every seating device makes before it seats anybody. */
    expect(() => refuseASeatKeyNotFromTheInvitee(KEY, CO, a)).not.toThrow();
    expect(() => refuseASeatKeyNotFromTheInvitee(KEY, CO, b)).not.toThrow();
    /* RED WHEN: a code's seat request is filed under anybody but the sign-in its code names. */
    expect((await pendingOf(added.id)).userId).toBe('fen');
    /* RED WHEN: a code's seat has no invitation behind it, or one still open after the seat request spent it. */
    expect((await readCompany((r) => r.listInvites())).length).toBe(listedBefore + 1);
    expect((await readCompany((r) => r.listInvites())).find((i) => i.subjectId === added.id)).toMatchObject({
      kind: 'signer',
      acceptedAt: expect.any(String),
      createdBy: 'ada'
    });
    /* Each way in shows its joiner the fingerprint the seating devices work out from the seat request. */
    expect(linked.fingerprint).toBe(seatRequestFingerprint(a));
    expect(made.fingerprint).toBe(seatRequestFingerprint(b));
    expect(added.fingerprint).toBe(made.fingerprint);
  });

  it('A CODE SWAPPED ON THE WAY IS CAUGHT BY THE FINGERPRINT THE JOINER READS OUT', async () => {
    /* Gus makes his code; somebody else makes theirs, and theirs is what reaches Ada. */
    const gus = await makeSignerCodeHere(
      CO,
      SimulatedCommitments,
      { newKeys: newSeatKeys, seal: async () => undefined },
      walletOf(41, 'gus'),
      keyOf(41),
      SIGNS(41)
    );
    const theirs = await makeSignerCodeHere(
      CO,
      SimulatedCommitments,
      { newKeys: newSeatKeys, seal: async () => undefined },
      walletOf(42, 'gus'),
      keyOf(42),
      SIGNS(42)
    );
    const added = await addSignerFromCodeHere(
      ACME,
      ADA,
      theirs.code,
      { name: 'Gus', role: 'admin' },
      codeAsksOver(fromAda),
      LEAVES,
      INVITE_ADDRESS_OF
    );
    const waiting = opened(await pendingOf(added.id));
    /* A swapped code verifies: it is a real signature, by somebody else's wallet. */
    expect(() => refuseASeatKeyNotFromTheInvitee(KEY, CO, waiting)).not.toThrow();
    /* RED WHEN: the fingerprint Gus reads out is not compared with the keys about to be seated. */
    expect(() => refuseASeatWhoseFingerprintIsNotTheJoiners(waiting, gus.fingerprint)).toThrow(FingerprintsDiffer);
    /* And the honest comparison passes however it is typed. */
    expect(() =>
      refuseASeatWhoseFingerprintIsNotTheJoiners(waiting, theirs.fingerprint.toLowerCase().replace(/-/gu, ' '))
    ).not.toThrow();
  });

  it('A CODE WITH A PART CHANGED, FOR ANOTHER COMPANY, OR OF THE WRONG KIND IS NOT TAKEN, AND NOTHING IS FILED', async () => {
    const k = keysOf();
    const code = await walletOf(
      51,
      'hal'
    )({
      kind: 'signer',
      signingPublicKey: k.signingPublicKey,
      wrappingPublicKey: k.wrappingPublicKey,
      leafCommitment: '7c'.repeat(32)
    });
    if (code.parts.kind !== 'signer') throw new Error('the wallet signed a code for another kind');
    const before = (await readCompany((r) => r.listInvites())).length;
    /* RED WHEN: a code whose keys were changed after the wallet signed it is taken. */
    await expect(
      addSignerFromCodeHere(
        ACME,
        ADA,
        writeJoinCode({ ...code, parts: { ...code.parts, signingPublicKey: '99'.repeat(32) } }),
        { name: 'Hal', role: 'admin' },
        codeAsksOver(fromAda),
        LEAVES,
        INVITE_ADDRESS_OF
      )
    ).rejects.toThrow(/not signed by the wallet it names/);
    /* RED WHEN: a code made for another company is taken. */
    const other = await makeSignerCodeHere(
      OTHER,
      SimulatedCommitments,
      { newKeys: keysOf, seal: async () => undefined },
      walletOf(52, 'hal', OTHER_LABEL),
      keyOf(52, OTHER_LABEL),
      SIGNS(52, OTHER_LABEL)
    );
    await expect(
      addSignerFromCodeHere(
        ACME,
        ADA,
        other.code,
        { name: 'Hal', role: 'admin' },
        codeAsksOver(fromAda),
        LEAVES,
        INVITE_ADDRESS_OF
      )
    ).rejects.toThrow(/another company/);
    /* RED WHEN: a payee's code is taken as a signer's. */
    await expect(
      addSignerFromCodeHere(
        ACME,
        ADA,
        writeJoinCode(danasCode()),
        { name: 'Hal', role: 'admin' },
        codeAsksOver(fromAda),
        LEAVES,
        INVITE_ADDRESS_OF
      )
    ).rejects.toBeInstanceOf(CodeNotTaken);
    /* RED WHEN: a refused code still files an invitation. */
    expect((await readCompany((r) => r.listInvites())).length).toBe(before);
  });

  it('A CODE IS TAKEN ONLY WITH THE OPENING THAT MAKES ITS LEAF FOR THE WALLET THAT SIGNED IT', async () => {
    const mo = await makeSignerCodeHere(
      CO,
      SimulatedCommitments,
      { newKeys: newSeatKeys, seal: async () => undefined },
      walletOf(61, 'mo'),
      keyOf(61),
      SIGNS(61)
    );
    const nan = await makeSignerCodeHere(
      CO,
      SimulatedCommitments,
      { newKeys: newSeatKeys, seal: async () => undefined },
      walletOf(62, 'nan'),
      keyOf(62),
      SIGNS(62)
    );
    const code = (text: string): JoinCode => {
      const read = readJoinCode(text, LABEL);
      if (typeof read === 'string') throw new Error(`the code is refused: ${read}`);
      return read;
    };
    const before = (await readCompany((r) => r.listInvites())).length;
    const { opening: _none, seatAddress: _noAddress, ...bare } = code(mo.code);
    /* RED WHEN: a code with no opening is taken, so no approving device could see whose wallet its leaf is made for. */
    await expect(
      addSignerFromCodeHere(
        ACME,
        ADA,
        writeJoinCode(bare as JoinCode),
        { name: 'Mo', role: 'admin' },
        codeAsksOver(fromAda),
        LEAVES,
        INVITE_ADDRESS_OF
      )
    ).rejects.toThrow(/does not show that its seat is made for the wallet that signed it/);
    /* RED WHEN: a signer's code with no address its wallet signed for the seat is taken: the proposal's address could be anybody's. */
    const { seatAddress: _unsigned, ...noAddress } = code(mo.code);
    await expect(
      addSignerFromCodeHere(
        ACME,
        ADA,
        writeJoinCode(noAddress as JoinCode),
        { name: 'Mo', role: 'admin' },
        codeAsksOver(fromAda),
        LEAVES,
        INVITE_ADDRESS_OF
      )
    ).rejects.toThrow(
      /does not carry an address its wallet signed for the seat, made from that wallet.s coin key.*No wallet adds that address to a code yet.*Invite this person by their private address instead/u
    );
    /* RED WHEN: a code is taken without its address worked out again from its coin key by the account's own function: here another one's. */
    await expect(
      addSignerFromCodeHere(
        ACME,
        ADA,
        mo.code,
        { name: 'Mo', role: 'admin' },
        codeAsksOver(fromAda),
        LEAVES,
        (c, salt) => MidnightCommitments.inviteAddressOf(c, salt)
      )
    ).rejects.toThrow(/does not carry an address its wallet signed for the seat, made from that wallet.s coin key/u);
    /* RED WHEN: a code whose address another wallet signed is taken. */
    await expect(
      addSignerFromCodeHere(
        ACME,
        ADA,
        writeJoinCode({ ...code(mo.code), seatAddress: code(nan.code).seatAddress }),
        { name: 'Mo', role: 'admin' },
        codeAsksOver(fromAda),
        LEAVES,
        INVITE_ADDRESS_OF
      )
    ).rejects.toThrow(/does not carry an address its wallet signed for the seat/u);
    /* RED WHEN: a code is taken on an opening of another wallet's leaf. */
    await expect(
      addSignerFromCodeHere(
        ACME,
        ADA,
        writeJoinCode({ ...code(mo.code), opening: code(nan.code).opening }),
        { name: 'Mo', role: 'admin' },
        codeAsksOver(fromAda),
        LEAVES,
        INVITE_ADDRESS_OF
      )
    ).rejects.toBeInstanceOf(CodeNotTaken);
    /* RED WHEN: a code is taken on an opening that makes its leaf for another wallet than the one that signed it. */
    const forNan = makeSignerCodeHere(
      CO,
      SimulatedCommitments,
      { newKeys: newSeatKeys, seal: async () => undefined },
      walletOf(61, 'mo'),
      keyOf(62),
      SIGNS(62)
    );
    await expect(
      addSignerFromCodeHere(
        ACME,
        ADA,
        (await forNan).code,
        { name: 'Mo', role: 'admin' },
        codeAsksOver(fromAda),
        LEAVES,
        INVITE_ADDRESS_OF
      )
    ).rejects.toThrow(/does not show that its seat is made for the wallet that signed it/);
    /* RED WHEN: a refused code still files an invitation. */
    expect((await readCompany((r) => r.listInvites())).length).toBe(before);
    /* RED WHEN: a payee's code carrying an opening is read as a code at all. */
    expect(readJoinCode(writeJoinCode({ ...danasCode(), opening: code(mo.code).opening }), LABEL)).toBe('not-a-code');
  });

  it('ONLY THE SEAT THAT MADE THE INVITATION FILES A SEAT REQUEST FOR SOMEBODY ELSE', async () => {
    const made = await inviteHere(
      ACME,
      ADA,
      'signer',
      { name: 'Ivy', role: 'approver', person: 'ivy' },
      ORIGIN,
      writesOver(fromAda)
    );
    const token = tokenOfLink(made.link)!;
    const body = (forWhom: string) =>
      JSON.stringify({ acceptance: acceptanceProofOf(token), waiting: sealToInbox({}, ACME_INBOX), for: forWhom });
    /* RED WHEN: somebody who holds a link files a seat request under another person's sign-in. */
    expect(
      (await sendAs('ivy')(`/api/invites/${made.id}/accept-signer`, { method: 'POST', body: body('victim') })).body
    ).toMatchObject({ refused: 'not-yours-to-accept-for' });
    /* RED WHEN: a seat that did not make the invitation files a seat request for somebody else on it. */
    expect(
      (await sendAs('bo')(`/api/invites/${made.id}/accept-signer`, { method: 'POST', body: body('victim') })).body
    ).toMatchObject({ refused: 'not-yours-to-accept-for' });
    /* RED WHEN: a seat request is filed for somebody already on the company. */
    expect(
      (await fromAda(`/api/invites/${made.id}/accept-signer`, { method: 'POST', body: body('bo') })).body
    ).toMatchObject({ refused: 'already-on-this-account' });
    expect((await readCompany((r) => r.invitationById(made.id)))!.acceptedAt).toBeUndefined();
    /* RED WHEN: a seat that may invite files a seat request for somebody else on an invitation another seat made. */
    await keptNow.invite({ ...(await readCompany((r) => r.invitationById(made.id)))!, createdBy: 'bo' });
    expect(
      (await fromAda(`/api/invites/${made.id}/accept-signer`, { method: 'POST', body: body('jo') })).body
    ).toMatchObject({ refused: 'not-yours-to-accept-for' });
    /* RED WHEN: the seat that made it files for somebody else while the chain no longer holds its seat, read against the chain now. */
    await keptNow.invite({ ...(await readCompany((r) => r.invitationById(made.id)))!, createdBy: 'ada' });
    const now = chains.get(CO)!;
    chains.set(CO, { ...now, seats: { ...now.seats, seats: now.seats.seats.filter((x) => x !== ADA.seat) } });
    try {
      expect(
        (await fromAda(`/api/invites/${made.id}/accept-signer`, { method: 'POST', body: body('jo') })).body
      ).toMatchObject({ refused: 'not-yours-to-accept-for' });
    } finally {
      chains.set(CO, now);
    }
    /* RED WHEN: the seat that made it is found by its person alone, not by the filing key it made the invitation under. */
    await keptNow.invite({
      ...(await readCompany((r) => r.invitationById(made.id)))!,
      createdByKey: 'ab'.repeat(32) as Hex
    });
    expect(
      (await fromAda(`/api/invites/${made.id}/accept-signer`, { method: 'POST', body: body('jo') })).body
    ).toMatchObject({ refused: 'not-yours-to-accept-for' });
    expect((await readCompany((r) => r.invitationById(made.id)))!.acceptedAt).toBeUndefined();
  });

  it('A SIGNER TAKEN OFF THE CHAIN IS SEATED AGAIN, AND ONE STILL ON IT IS NOT', async () => {
    const made = await inviteHere(
      ACME,
      ADA,
      'signer',
      { name: 'Bo', role: 'approver', person: 'bo' },
      ORIGIN,
      writesOver(fromAda)
    );
    const accept = () =>
      sendAs('bo')(`/api/invites/${made.id}/accept-signer`, {
        method: 'POST',
        body: JSON.stringify({
          acceptance: acceptanceProofOf(tokenOfLink(made.link)!),
          waiting: sealToInbox({}, ACME_INBOX)
        })
      });
    /* RED WHEN: somebody whose seat the chain holds is given a second one. */
    expect((await accept()).body).toMatchObject({ refused: 'already-on-this-account' });
    const now = chains.get(CO)!;
    chains.set(CO, { ...now, seats: { ...now.seats, seats: now.seats.seats.filter((x) => x !== BO.seat) } });
    try {
      const again = await accept();
      /* RED WHEN: a signer once removed can never be seated again, so no change of role can be finished. */
      expect(again).toMatchObject({ status: 201, body: { id: expect.stringMatching(/^sgn_/u) } });
    } finally {
      chains.set(CO, now);
    }
  });

  it("A PAYEE'S CODE AND A PAYEE'S LINK HAND OVER THE SAME PACKAGE", async () => {
    const code = danasCode(LABEL, 'dana');
    /* By code: Ada pastes Dana's code. */
    const added = await addPayeeFromCodeHere(ACME, ADA, writeJoinCode(code), DANA, codeAsksOver(fromAda));
    /* By link: Dana's device accepts with the same code. */
    const made = await inviteHere(ACME, ADA, 'employee', DANA, ORIGIN, writesOver(fromAda));
    const linked = await acceptAsPayeeHere(await openInvitationHere(made.link, sendAs(null)), code, sendAs('dana'));
    /* RED WHEN: the two ways hand over different packages. */
    const byCode = openFromInbox<JoinCode>(
      (await readCompany((r) => r.handoversFor([added.person], 'employee')))[0]!,
      CO,
      KEY
    );
    const byLink = openFromInbox<JoinCode>(
      (await readCompany((r) => r.handoversFor([made.person!], 'employee')))[0]!,
      CO,
      KEY
    );
    expect(byCode).toEqual(code);
    expect(byLink).toEqual(code);
    expect(added.fingerprint).toBe(linked.fingerprint);
    /* RED WHEN: a payee added from a code is not on the payroll as a person record, waiting to be admitted. */
    expect((await (await recordsUnder()).peopleOf()).map((r) => r.id)).toContain(added.person);
    expect((await newestPerson(added.person))!.facts!.status).toBe('pending');
  });
});
