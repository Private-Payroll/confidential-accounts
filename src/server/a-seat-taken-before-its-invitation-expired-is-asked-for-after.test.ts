/**
 * A seat the chain holds is asked for after its invitation expires, and a wallet learns which of its seats the directory already names.
 * Both are invitation routes gated by the proof the link gives, over real HTTP beside the directory and the record routes.
 */
import { acceptanceProofOf, signWithdrawal, tokenOfLink } from 'vaults-core/core/invitation.js';
import { sealToInbox } from 'vaults-core/core/sealed-records.js';
import { bodyString } from 'vaults-core/testing/answer-body.js';
import { inviteHere } from 'vaults-web-shared/invitation-on-device.js';
import { writesOver } from 'vaults-web-shared/testing/writes-over-a-send.js';
import { afterEach, describe, expect, it } from 'vitest';

import {
  ACME,
  ACME_INBOX,
  aCompanyOfTwoSeats,
  ADA,
  BO,
  chains,
  CO,
  fromAda,
  keptNow,
  metered,
  ORIGIN,
  sendAs
} from './a-company-of-two-seats.test-support.js';

aCompanyOfTwoSeats();

const REAL = 'c1'.repeat(32);
const JUNK = 'c2'.repeat(32);
const NOBODY = 'c3'.repeat(32);

/* The chain holds the two founding seats and whichever other seats a test names. */
const chainHolding = (...more: string[]): void => {
  chains.set(CO, {
    seats: {
      committee: [ADA.committeeKey, BO.committeeKey],
      threshold: 1,
      seats: [ADA.seat, BO.seat, ...more]
    },
    approvals: 1,
    seatBar: 1
  });
};
afterEach(() => {
  chains.delete(CO);
});

const aSignerInvitation = async (name: string) => {
  const made = await inviteHere(
    ACME,
    ADA,
    'signer',
    { name, role: 'approver', person: name.toLowerCase() },
    ORIGIN,
    writesOver(fromAda)
  );
  return { id: made.id, acceptance: acceptanceProofOf(tokenOfLink(made.link)!) };
};
const expire = async (id: string): Promise<void> => {
  await keptNow.invite({
    ...(await keptNow.at(CO).read((r) => r.invitationById(id)))!,
    expiresAt: new Date(Date.now() - 1000).toISOString()
  });
};
const ask = (who: string, id: string, acceptance: string, leaf?: string) =>
  sendAs(who)(`/api/invites/${id}/accept-signer`, {
    method: 'POST',
    body: JSON.stringify({ acceptance, waiting: sealToInbox({}, ACME_INBOX), ...(leaf === undefined ? {} : { leaf }) })
  });

describe('a seat request is filed after the invitation expired only for a seat the chain holds and no directory entry names', () => {
  it('RED WHEN: a seat taken on the chain before the invitation expired cannot be asked for after it', async () => {
    const { id, acceptance } = await aSignerInvitation('Fay');
    await expire(id);
    chainHolding(REAL);
    const asked = await ask('fay', id, acceptance, REAL);
    expect(asked.status).toBe(201);
    expect(asked.body).toMatchObject({ id: expect.stringMatching(/^sgn_/u) });
    expect(
      (await keptNow.at(CO).read((r) => r.getAccount()))!.pendingSigners.some(
        (p) => p.id === bodyString(asked.body, 'id')
      )
    ).toBe(true);
  });

  it('RED WHEN: an expired invitation takes a request with no seat, for a seat the chain does not hold, or for one a directory entry names', async () => {
    const { id, acceptance } = await aSignerInvitation('Gus');
    await expire(id);
    chainHolding(REAL);
    expect((await ask('gus', id, acceptance)).body).toMatchObject({ refused: 'expired' });
    expect((await ask('gus', id, acceptance, NOBODY)).body).toMatchObject({ refused: 'expired' });
    expect((await ask('gus', id, acceptance, ADA.seat)).body).toMatchObject({ refused: 'expired' });
    expect((await ask('gus', id, '00'.repeat(32), REAL)).status).toBe(410);
  });

  it('RED WHEN: a withdrawn or used invitation takes a request for a seat the chain holds', async () => {
    chainHolding(REAL);
    const gone = await aSignerInvitation('Hal');
    await expire(gone.id);
    await keptNow.invite({
      ...(await keptNow.at(CO).read((r) => r.invitationById(gone.id)))!,
      revokedAt: new Date().toISOString()
    });
    expect((await ask('hal', gone.id, gone.acceptance, REAL)).body).toMatchObject({ refused: 'withdrawn' });
    const used = await aSignerInvitation('Ida');
    await keptNow.invite({
      ...(await keptNow.at(CO).read((r) => r.invitationById(used.id)))!,
      acceptedAt: new Date().toISOString(),
      subjectId: 'sgn_other'
    });
    await expire(used.id);
    expect((await ask('ida', used.id, used.acceptance, REAL)).status).toBe(410);
  });

  it('RED WHEN: a request for one held seat stops the real invitee asking for the same or another seat on the same invitation', async () => {
    const { id, acceptance } = await aSignerInvitation('Jo');
    await expire(id);
    chainHolding(JUNK, REAL);
    /* The link holder asks first, for the seat the real invitee took. */
    const junkFirst = await ask('junk', id, acceptance, REAL);
    expect(junkFirst.status).toBe(201);
    const real = await ask('jo', id, acceptance, REAL);
    expect(real.status).toBe(201);
    expect(bodyString(real.body, 'id')).not.toBe(bodyString(junkFirst.body, 'id'));
    /* Another seat asked for by somebody else is a request of its own. */
    const junkOther = await ask('junk2', id, acceptance, JUNK);
    expect(junkOther.status).toBe(201);
    expect(bodyString(junkOther.body, 'id')).not.toBe(bodyString(junkFirst.body, 'id'));
    /* The same person asking for the same seat again is told the id they were given, and no second request is kept. */
    expect((await ask('jo', id, acceptance, REAL)).body).toEqual(real.body);
    expect(
      (await keptNow.at(CO).read((r) => r.getAccount()))!.pendingSigners.filter((p) => p.userId === 'jo')
    ).toHaveLength(1);
  });

  it('RED WHEN: a person admitted after a late request asks again and a second request is kept under another id', async () => {
    const { id, acceptance } = await aSignerInvitation('Kay');
    await expire(id);
    chainHolding(REAL);
    const first = await ask('kay', id, acceptance, REAL);
    /* The seat is admitted: the request waiting for it is let go. */
    const rec = (await keptNow.at(CO).read((r) => r.getAccount()))!;
    await keptNow.account({
      ...rec,
      pendingSigners: rec.pendingSigners.filter((p) => p.id !== bodyString(first.body, 'id'))
    });
    expect((await ask('kay', id, acceptance, REAL)).body).toEqual(first.body);
    expect(
      (await keptNow.at(CO).read((r) => r.getAccount()))!.pendingSigners.filter((p) => p.userId === 'kay')
    ).toEqual([]);
  });

  it('RED WHEN: a late request cannot be withdrawn by its own id, or its withdrawal takes the invitation back from the person it was made for', async () => {
    const { id, acceptance } = await aSignerInvitation('Lou');
    await expire(id);
    chainHolding(JUNK, REAL);
    const junk = { id: bodyString((await ask('junk3', id, acceptance, JUNK)).body, 'id') };
    const real = { id: bodyString((await ask('lou', id, acceptance, REAL)).body, 'id') };
    const withdraw = (signerId: string, leaf: string) =>
      fromAda(`/api/accounts/${CO}/signers/${signerId}/withdraw`, {
        method: 'POST',
        body: JSON.stringify({
          withdrawal: signWithdrawal({ company: CO, signerId, invitation: id, leaf: leaf }, ADA.signingSecret)
        })
      });
    const gone = await withdraw(junk.id, JUNK);
    expect(gone.body).toEqual({ withdrawn: junk.id });
    expect((await keptNow.at(CO).read((r) => r.getAccount()))!.pendingSigners.some((p) => p.id === junk.id)).toBe(
      false
    );
    expect((await keptNow.at(CO).read((r) => r.getAccount()))!.pendingSigners.some((p) => p.id === real.id)).toBe(true);
    expect((await keptNow.at(CO).read((r) => r.invitationById(id)))!.revokedAt).toBeUndefined();
    /* The real request is asked again as before, and the junk one may be asked again once it is let go. */
    expect((await ask('lou', id, acceptance, REAL)).body).toEqual(real);
    expect((await ask('junk3', id, acceptance, JUNK)).status).toBe(201);
  });

  it('RED WHEN: a request is filed late under a company key newer than the one the invitation was made under', async () => {
    const { id, acceptance } = await aSignerInvitation('Max');
    await expire(id);
    chainHolding(REAL);
    const rec = (await keptNow.at(CO).read((r) => r.getAccount()))!;
    await keptNow.account({ ...rec, keyEpoch: 1 });
    try {
      const asked = await ask('max', id, acceptance, REAL);
      expect(asked.status).toBe(410);
      expect(JSON.stringify(asked.body)).toMatch(/new invitation/u);
    } finally {
      await keptNow.account(rec);
    }
  });
});

describe("a wallet asks which of its seats and keys the company's directory already names", () => {
  const named = (who: string, id: string, body: unknown) =>
    sendAs(who)(`/api/invites/${id}/seats-named`, { method: 'POST', body: JSON.stringify(body) });

  it('RED WHEN: it answers anything about a leaf or key that was not asked, or leaves out one that was asked and is named', async () => {
    const { id, acceptance } = await aSignerInvitation('Kit');
    const answer = await named('kit', id, {
      acceptance,
      leaves: [ADA.seat, NOBODY],
      keys: [ADA.statement.signingKey, 'd1'.repeat(32)]
    });
    expect(answer.status).toBe(200);
    expect(answer.body).toEqual({ leaves: [ADA.seat], keys: [ADA.statement.signingKey] });
    expect(JSON.stringify(answer.body)).not.toContain(BO.seat);
    expect((await named('kit', id, { acceptance, leaves: [], keys: [] })).body).toEqual({ leaves: [], keys: [] });
  });

  it('RED WHEN: the question is not metered like the offer a link opens', async () => {
    const { id, acceptance } = await aSignerInvitation('Nat');
    metered.length = 0;
    await named('nat', id, { acceptance, leaves: [], keys: [] });
    expect(metered).toEqual([id]);
  });

  it('RED WHEN: a wrong proof, a withdrawn invitation or an invitation of another kind is answered', async () => {
    const { id, acceptance } = await aSignerInvitation('Lee');
    expect((await named('lee', id, { acceptance: '00'.repeat(32), leaves: [ADA.seat], keys: [] })).body).toMatchObject({
      refused: 'not-accepted'
    });
    await keptNow.invite({
      ...(await keptNow.at(CO).read((r) => r.invitationById(id)))!,
      revokedAt: new Date().toISOString()
    });
    expect((await named('lee', id, { acceptance, leaves: [ADA.seat], keys: [] })).body).toMatchObject({
      refused: 'withdrawn'
    });
    expect((await named('lee', 'e0'.repeat(32), { acceptance, leaves: [], keys: [] })).status).toBe(404);
  });

  it('RED WHEN: it takes a list longer than the seat numbers a wallet tries, or something that is not a key', async () => {
    const { id, acceptance } = await aSignerInvitation('Moe');
    const hex = (n: number) => n.toString(16).padStart(64, '0');
    expect(
      (await named('moe', id, { acceptance, leaves: Array.from({ length: 129 }, (_, n) => hex(n)), keys: [] })).status
    ).toBe(400);
    expect(
      (await named('moe', id, { acceptance, leaves: [], keys: Array.from({ length: 65 }, (_, n) => hex(n)) })).status
    ).toBe(400);
    expect((await named('moe', id, { acceptance, leaves: ['not hex'], keys: [] })).status).toBe(400);
  });
});

describe('a seat request asked for again on an invitation already accepted', () => {
  it('RED WHEN: the person who accepted is not told the id they were given, or somebody else holding the link is', async () => {
    const { id, acceptance } = await aSignerInvitation('Ned');
    const first = await ask('ned', id, acceptance);
    expect(first.status).toBe(201);
    expect((await ask('ned', id, acceptance)).body).toEqual(first.body);
    expect((await ask('max', id, acceptance)).status).toBe(410);
    expect(
      (await keptNow.at(CO).read((r) => r.getAccount()))!.pendingSigners.filter((p) => p.userId === 'ned')
    ).toHaveLength(1);
  });
});
