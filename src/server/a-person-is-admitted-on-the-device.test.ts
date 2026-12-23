/**
 * A person is admitted, changed and made payable on a seat's own device, which checks everything on what it opened before it files.
 * The service files what a seat signed, for what the route is for, and opens nothing.
 */
import { describe, expect, it, vi } from 'vitest';

import { TEST_NETWORK_COLOUR } from '../testing/a-test-network.js';
vi.mock('midnight-identity/network', async (original) =>
  (await import('../testing/a-test-network.js')).aBuildForTheTestNetwork(original)
);
import { identityFromSecret } from 'midnight-identity';
import { addressFingerprint, payeeCodeFingerprint } from 'midnight-identity/profile/fingerprint';
import { type JoinCode, signJoinCode } from 'midnight-identity/profile/join-code';
import type { SealedAnswer } from 'vaults-core/core/answer-opened.js';
import { canonical } from 'vaults-core/core/crypto.js';
import { openPerson, sealPerson } from 'vaults-core/core/person-record.js';
import { companyRecordEntry } from 'vaults-core/midnight/record-manifest.js';
import { signCompanyFiling, toCompanyWire, verifiedCompanyFiler } from 'vaults-core/midnight/sealed-record-wire.js';
import { payeeFor, unshieldedPayeeFor } from 'vaults-core/testing/payees.js';
import { addPayeeFromCodeHere } from 'vaults-web-shared/invitation-by-code.js';
import { inviteHere, type InvitingCompany } from 'vaults-web-shared/invitation-on-device.js';
import { acceptAsPayeeHere, openInvitationHere } from 'vaults-web-shared/invitation-taken-on-device.js';
import {
  AdmissionNotRead,
  admitHere,
  makeMyselfPayableHere,
  type PeopleDevice,
  type PeopleHere,
  type PersonHere,
  PersonNotChanged,
  readPeopleHere,
  setStatusHere
} from 'vaults-web-shared/people-on-device.js';
import { signedClaimRefusal } from 'vaults-web-shared/signed-claim-refusal.js';
import { codeAsksOver, listsOver, writesOver } from 'vaults-web-shared/testing/writes-over-a-send.js';

import { theNetwork } from '../network-setting.js';
import { aPayeesCode } from '../testing/a-payee-code-as-its-fingerprint-reads-it.js';
import {
  ACME,
  ACME_INBOX,
  acmeDirectory,
  acmeDirectoryAttestedBy,
  aCompanyOfTwoSeats,
  ADA,
  aVersionNoSeatSigned,
  BO,
  CO,
  everyRowHeld,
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
/** The day a payee leaves when a test marks them a leaver: their first day, with no month raised yet to leave out. */
const LEFT = { leavingDate: '2026-10-01', pastDraft: async (): Promise<string[]> => [] };

aCompanyOfTwoSeats();

const NETWORK = theNetwork();
const adasDevice = (over: Partial<PeopleDevice> = {}): PeopleDevice => ({
  company: ACME as InvitingCompany,
  signingSecret: ADA.signingSecret,
  signedInAs: 'ada',
  view: listsOver(fromAda, ACME.id),
  writes: writesOver(fromAda),
  directory: acmeDirectory,
  network: NETWORK,
  claimRefusal: signedClaimRefusal,
  entered: ADA.entered,
  ...over
});
const pay = (n: number) => ({
  name: `Payee ${n}`,
  email: `payee${n}@acme.co`,
  title: 'Engineer',
  asset: TEST_NETWORK_COLOUR,
  baseAmount: 500000n,
  classification: 'full-time' as const,
  startDate: '2026-10-01'
});
const addressOf = (n: number) => payeeFor(n.toString(16).padStart(2, '0').repeat(32), NETWORK).bech32;
/** A payee's own wallet, numbered, signing their code for Acme. */
const codeOf = (wallet: number, address: string, label = LABEL): JoinCode =>
  signJoinCode(identityFromSecret(new Uint8Array(32).fill(wallet)), label, `usr_${wallet}`, {
    kind: 'payee',
    address,
    payslipKey: 'cd'.repeat(32)
  });
const hereOf = async (id: string): Promise<PersonHere> =>
  (await readPeopleHere(adasDevice())).people.find((p) => p.person.id === id)!;
/** A payee invited by link and accepted with their code, waiting to be admitted. */
const waiting = async (
  n: number,
  code: JoinCode,
  spec: Omit<ReturnType<typeof pay>, 'email'> & { email: string | null } = pay(n)
) => {
  const made = await inviteHere(ACME, ADA, 'employee', spec, ORIGIN, writesOver(fromAda));
  const accepted = await acceptAsPayeeHere(await openInvitationHere(made.link, sendAs(null)), code, sendAs(`usr_${n}`));
  return { id: made.person!, fingerprint: accepted.fingerprint, invitation: made.id, link: made.link };
};

describe('THE PEOPLE ARE READ AS THEIR SIGNED RECORDS, WITH NO KEY IN ANY REQUEST', () => {
  it('EACH PERSON IS OPENED ON THE DEVICE, AND A VERSION NO BELIEVED SEAT FILED IS NAMED, NOT SHOWN', async () => {
    const w = await waiting(1, codeOf(41, addressOf(41)));
    const read = await readPeopleHere(adasDevice());
    const dana = read.people.find((p) => p.person.id === w.id)!;
    expect(dana).toMatchObject({ version: 1, handedOver: true, person: { name: 'Payee 1', status: 'pending' } });
    /* The service writes a version no seat signed. */
    await aVersionNoSeatSigned(w.id, 'leaver');
    /* RED WHEN: a version no seat this device believes filed is opened as the person. */
    const again = await readPeopleHere(adasDevice());
    expect(again.people.some((p) => p.person.id === w.id)).toBe(false);
    expect(again.notBelieved).toContain(w.id);
    /* RED WHEN: somebody is made payable while the payroll holds a record no believed seat filed, which may be the same person already paid. */
    const next = await waiting(30, codeOf(30, addressOf(30)));
    await expect(admitHere(adasDevice(), await hereOf(next.id), next.fingerprint)).rejects.toThrow(
      new RegExp(`1 record\\(s\\) no seat this device believes filed \\(${w.id}\\)`)
    );
    expect((await newestPerson(next.id))!.facts!.status).toBe('pending');
    /* Ada files the next version of that person from her own device, and the payroll is one she believes again. */
    const refiled = signCompanyFiling(sealPerson({ ...dana.person, status: 'leaver' }, 3, 0, KEY), ADA.signingSecret);
    expect(
      (
        await fromAda(`/api/accounts/${CO}/people/${w.id}/status`, {
          method: 'POST',
          body: JSON.stringify({ person: toCompanyWire(refiled) })
        })
      ).status
    ).toBe(201);
    /* RED WHEN: a version filed and never entered in the company's records is believed - its newest may have been withheld. */
    expect((await readPeopleHere(adasDevice())).notBelieved).toEqual([w.id]);
    await ADA.entered.enter([companyRecordEntry(refiled)]);
    expect((await readPeopleHere(adasDevice())).notBelieved).toEqual([]);
    /* RED WHEN: the read is served to somebody who is not a member. */
    expect((await sendAs('eve')(`/api/accounts/${CO}/people`, { method: 'GET' })).status).toBe(404);
  });
});

describe('ADMITTING: THE DECISION THAT MAKES SOMEBODY PAYABLE, MADE ON THE ADMITTING DEVICE', () => {
  it('A PAYEE IS ADMITTED WITH THE ADDRESS AND PAYSLIP KEY THEIR WALLET SIGNED, AND WHAT WAITED IS EMPTIED', async () => {
    const address = addressOf(42);
    const w = await waiting(2, codeOf(42, address));
    const admitted = await admitHere(adasDevice(), await hereOf(w.id), w.fingerprint);
    expect(admitted).toMatchObject({
      status: 'active',
      wrappingPublicKey: 'cd'.repeat(32),
      admittedBy: 'ada',
      payslipKeyFrom: LABEL
    });
    expect(admitted.address!.bech32).toBe(address);
    /* The company's records hold the same person, payable, as the one record, and nothing waits for them. */
    const rec = (await newestPerson(w.id))!;
    /* RED WHEN: the payslip key is kept beside the seal, where the service reads it, rather than sealed with the person. */
    expect(rec.facts).toEqual({ status: 'active' });
    expect(openPerson(rec, KEY).wrappingPublicKey).toBe('cd'.repeat(32));
    expect((await readCompany((r) => r.handoversFor([w.id], 'employee')))[0]).toBeNull();
    expect(openPerson(rec, KEY).address!.bech32).toBe(address);
    /* RED WHEN: the version admitted is not the one Ada's seat signed. */
    expect(verifiedCompanyFiler(rec)).toBe(ADA.statement.signingKey);
    /* RED WHEN: the offer is kept after the person is admitted, a second standing copy of their pay. */
    expect((await readCompany((r) => r.listInvites())).find((i) => i.subjectId === w.id)!.offer).toBeNull();
    /* RED WHEN: the admitted address or salary reaches the service in the clear. */
    expect(await everyRowHeld()).not.toContain(address);
    expect(canonical(await (await recordsUnder()).versions('person', w.id))).not.toContain(address);
  });

  it('A READ THE ADMISSION RESTS ON THAT THE SERVICE REFUSES IS SAID AS THAT READ, AND FILES NOTHING', async () => {
    const w = await waiting(80, codeOf(80, addressOf(80)));
    const lists = listsOver(fromAda, ACME.id);
    const down = async (): Promise<never> => {
      throw Object.assign(new Error("the company's service answered 503"), { status: 503 });
    };
    const filedBefore = (await newestPerson(w.id))!.version;
    const handedOverUnread = admitHere(
      adasDevice({ view: { ...lists, handovers: down } }),
      await hereOf(w.id),
      w.fingerprint
    );
    /* RED WHEN: a hand-over the service did not give is said as anything but that read failing with nothing filed. */
    await expect(handedOverUnread).rejects.toThrow(
      /^what Payee 80 handed over could not be read, so nothing was filed \(the company's service answered 503\)$/u
    );
    await expect(handedOverUnread).rejects.toBeInstanceOf(AdmissionNotRead);
    const invitesUnread = admitHere(
      adasDevice({ view: { ...lists, list: async (kind) => (kind === 'invites' ? down() : lists.list(kind)) } }),
      await hereOf(w.id),
      w.fingerprint
    );
    /* RED WHEN: the company's invitations the service did not give are said as anything but that read failing with nothing filed. */
    await expect(invitesUnread).rejects.toThrow(
      /^the company's invitations could not be read, so nothing was filed \(the company's service answered 503\)$/u
    );
    await expect(invitesUnread).rejects.toBeInstanceOf(AdmissionNotRead);
    expect((await newestPerson(w.id))!.version).toBe(filedBefore);
  });

  it("REFUSES A FINGERPRINT THAT IS NOT THE ADDRESS'S, AND FILES NOTHING", async () => {
    const w = await waiting(3, codeOf(43, addressOf(43)));
    /* RED WHEN: the admitting device files a person whose fingerprint the payee did not read out. */
    await expect(admitHere(adasDevice(), await hereOf(w.id), addressFingerprint(addressOf(99)))).rejects.toThrow(
      /not the fingerprint of the code that arrived/
    );
    /* RED WHEN: a code swapped on the way for another wallet's, naming the payee's own address but another payslip key, is admitted on the payee's read-out. */
    const swapped = await waiting(33, codeOf(70, addressOf(43)));
    const payeesOwn = payeeCodeFingerprint(aPayeesCode(codeOf(43, addressOf(43))));
    await expect(admitHere(adasDevice(), await hereOf(swapped.id), payeesOwn)).rejects.toThrow(
      /not the fingerprint of the code that arrived/
    );
    expect((await newestPerson(swapped.id))!.version).toBe(1);
    expect((await newestPerson(w.id))!.version).toBe(1);
    /* RED WHEN: a refusal tells the admin to have the payee accept again, which strands them, not to mark a leaver and invite again. */
    await expect(admitHere(adasDevice(), await hereOf(w.id), addressFingerprint(addressOf(99)))).rejects.toThrow(
      /accepted once: mark this person a leaver and invite them again/
    );
    await expect(openInvitationHere(w.link, sendAs(null))).rejects.toMatchObject({ status: 410 });
  });

  it('REFUSES A SECOND PAYABLE RECORD FOR THE SAME WALLET, OR THE SAME EMAIL', async () => {
    const first = await waiting(4, codeOf(44, addressOf(44)));
    await admitHere(adasDevice(), await hereOf(first.id), first.fingerprint);
    /* The same wallet hands over again under another invitation. */
    const again = await waiting(5, codeOf(44, addressOf(45)));
    /* RED WHEN: one wallet is made payable twice: two records is two salaries. */
    await expect(admitHere(adasDevice(), await hereOf(again.id), again.fingerprint)).rejects.toThrow(
      /is already payable on this company\. One person gets one payable record/
    );
    /* Another wallet, the same email. */
    const sameEmail = await waiting(6, codeOf(46, addressOf(46)), { ...pay(6), email: 'PAYEE4@acme.co' });
    /* RED WHEN: one person, by email, is made payable twice. */
    await expect(admitHere(adasDevice(), await hereOf(sameEmail.id), sameEmail.fingerprint)).rejects.toThrow(
      /is already payable on this company\. One person gets one payable record/
    );
  });

  it('REFUSES A WITHDRAWN INVITATION, A CODE FOR ANOTHER COMPANY, AN UNREACHABLE ADDRESS, AND A SECOND ADMISSION', async () => {
    const withdrawn = await waiting(7, codeOf(47, addressOf(47)));
    const row = (await readCompany((r) => r.listInvites())).find((i) => i.subjectId === withdrawn.id)!;
    await keptNow.invite({ ...row, revokedAt: new Date().toISOString() });
    /* RED WHEN: a person whose invitation was taken back is admitted. */
    await expect(admitHere(adasDevice(), await hereOf(withdrawn.id), withdrawn.fingerprint)).rejects.toThrow(
      /taken back/
    );
    /* A code for another company, handed over by a page that did not check it. */
    const made = await inviteHere(ACME, ADA, 'employee', pay(8), ORIGIN, writesOver(fromAda));
    const other = codeOf(48, addressOf(48), OTHER_LABEL);
    const opened = await openInvitationHere(made.link, sendAs(null));
    const { payeeHandoverOf } = await import('vaults-web-shared/invitation-taken-on-device.js');
    const { acceptanceProofOf, tokenOfLink } = await import('vaults-core/core/invitation.js');
    await sendAs('usr_48')(`/api/invites/${made.id}/accept-payee`, {
      method: 'POST',
      body: JSON.stringify({
        acceptance: acceptanceProofOf(tokenOfLink(made.link)!),
        handover: payeeHandoverOf(other, opened.signed.offer.inboxPublicKey),
        kind: 'employee'
      })
    });
    /* A code changed after the payee's wallet signed it. */
    const tamperedFor = await inviteHere(ACME, ADA, 'employee', pay(13), ORIGIN, writesOver(fromAda));
    const signedCode = codeOf(53, addressOf(53));
    const tampered = { ...signedCode, parts: { ...signedCode.parts, payslipKey: '0f'.repeat(32) } } as JoinCode;
    await acceptAsPayeeHere(await openInvitationHere(tamperedFor.link, sendAs(null)), tampered, sendAs('usr_53'));
    /* RED WHEN: a code whose parts were changed after the wallet signed it makes somebody payable. */
    await expect(
      admitHere(adasDevice(), await hereOf(tamperedFor.person!), payeeCodeFingerprint(aPayeesCode(tampered)))
    ).rejects.toThrow(/not a payee's code signed by their own wallet/);
    /* RED WHEN: a code signed for another company makes somebody payable here. */
    await expect(
      admitHere(adasDevice(), await hereOf(made.person!), payeeCodeFingerprint(aPayeesCode(other)))
    ).rejects.toThrow(/not a payee's code signed by their own wallet for this company/);
    /* A public address for a token paid only privately. */
    const publicAddress = unshieldedPayeeFor('4a'.repeat(32), NETWORK).bech32;
    const unreachable = await waiting(9, codeOf(49, publicAddress));
    /* RED WHEN: an address the money cannot reach is admitted. */
    await expect(admitHere(adasDevice(), await hereOf(unreachable.id), unreachable.fingerprint)).rejects.toThrow(
      /^not admitted\./
    );
    expect((await newestPerson(unreachable.id))!.facts!.status).toBe('pending');
  });

  it('REFUSES, EACH BY ITS OWN SENTENCE: NOTHING HANDED OVER, A HAND-OVER SEALED TO ANOTHER COMPANY, AND A PERSON ALREADY ADMITTED', async () => {
    const { payeeHandoverOf } = await import('vaults-web-shared/invitation-taken-on-device.js');
    const { acceptanceProofOf, tokenOfLink } = await import('vaults-core/core/invitation.js');
    const { inboxPublicKey } = await import('vaults-core/core/sealed-records.js');
    const { newSymmetricKey } = await import('vaults-core/core/crypto.js');
    /* RED WHEN: a person who handed nothing over is admitted. */
    const nothing = await inviteHere(ACME, ADA, 'employee', pay(20), ORIGIN, writesOver(fromAda));
    await expect(
      admitHere(
        adasDevice(),
        await hereOf(nothing.person!),
        payeeCodeFingerprint(aPayeesCode(codeOf(60, addressOf(60))))
      )
    ).rejects.toThrow(/has not handed anything over yet/);
    /* RED WHEN: a hand-over sealed to another company's inbox is opened as this one's. */
    const elsewhere = await inviteHere(ACME, ADA, 'employee', pay(21), ORIGIN, writesOver(fromAda));
    const code = codeOf(61, addressOf(61));
    await sendAs('usr_61')(`/api/invites/${elsewhere.id}/accept-payee`, {
      method: 'POST',
      body: JSON.stringify({
        acceptance: acceptanceProofOf(tokenOfLink(elsewhere.link)!),
        handover: payeeHandoverOf(code, inboxPublicKey(newSymmetricKey(), CO)),
        kind: 'employee'
      })
    });
    await expect(
      admitHere(adasDevice(), await hereOf(elsewhere.person!), payeeCodeFingerprint(aPayeesCode(code)))
    ).rejects.toThrow(/sealed for somebody else/);
    /* RED WHEN: a person already admitted is admitted again. */
    const done = await waiting(22, codeOf(62, addressOf(62)));
    await admitHere(adasDevice(), await hereOf(done.id), done.fingerprint);
    await expect(admitHere(adasDevice(), await hereOf(done.id), done.fingerprint)).rejects.toThrow(
      /has already been admitted/
    );
    /* RED WHEN: a refusal is thrown as anything a screen cannot tell from a fault: every refusal here is the one kind that says nothing was filed. */
    await expect(admitHere(adasDevice(), await hereOf(done.id), done.fingerprint)).rejects.toBeInstanceOf(
      PersonNotChanged
    );
    /* RED WHEN: the accept route takes a payslip key in the clear, or a body carrying more than an acceptance and a hand-over. */
    const clear = await inviteHere(ACME, ADA, 'employee', pay(23), ORIGIN, writesOver(fromAda));
    const proof = acceptanceProofOf(tokenOfLink(clear.link)!);
    const sealedFor = payeeHandoverOf(codeOf(63, addressOf(63)), ACME_INBOX);
    const post = (body: unknown) =>
      sendAs('usr_63')(`/api/invites/${clear.id}/accept-payee`, { method: 'POST', body: JSON.stringify(body) });
    expect(
      (await post({ acceptance: proof, handover: sealedFor, kind: 'employee', wrappingPublicKey: 'cd'.repeat(32) }))
        .body
    ).toMatchObject({ refused: 'handover-in-the-clear' });
    expect((await post({ acceptance: proof, handover: sealedFor, kind: 'employee', note: 'hi' })).body).toMatchObject({
      refused: 'not-an-acceptance'
    });
    expect((await newestPerson(clear.person!))!.facts!.status).toBe('pending');
  });

  it('THE SERVICE FILES AN ADMISSION ONLY FROM A SEAT, ONLY AS ACTIVE, AND ONLY WHILE SOMETHING WAITS', async () => {
    const w = await waiting(10, codeOf(50, addressOf(50)));
    const here = await hereOf(w.id);
    const wire = (status: 'active' | 'pending', signer = ADA.signingSecret) =>
      toCompanyWire(signCompanyFiling(sealPerson({ ...here.person, status }, 2, 0, KEY), signer));
    const post = (who: string, body: unknown, company = CO) =>
      sendAs(who)(`/api/accounts/${company}/employees/${w.id}/admit`, {
        method: 'POST',
        body: JSON.stringify({ person: body })
      });
    /* RED WHEN: an admission that does not make the person active is filed. */
    expect((await post('ada', wire('pending'))).body).toMatchObject({ refused: 'not-this-change' });
    /* Which seats' roles may admit is every member's device's to judge, never the service's (`seat-directory.test.ts`, the server's half). */
    /* RED WHEN: somebody who is not a member of the company reaches the person at all, or reaches them from another company. */
    expect(await post('eve', wire('active'))).toMatchObject({ status: 404, body: { error: 'account not found' } });
    expect(await post('eve', wire('active'), OTHER)).toMatchObject({ status: 404, body: { error: 'not found' } });
    const admitted = signCompanyFiling(sealPerson({ ...here.person, status: 'active' }, 2, 0, KEY), ADA.signingSecret);
    expect((await post('ada', toCompanyWire(admitted))).status).toBe(201);
    /* Entered in the company's records once kept, as a seat's device enters what it files. */
    await ADA.entered.enter([companyRecordEntry(admitted)]);
    /* RED WHEN: a person is admitted again once nothing waits. */
    expect(
      (
        await post(
          'ada',
          toCompanyWire(
            signCompanyFiling(sealPerson({ ...here.person, status: 'active' }, 3, 0, KEY), ADA.signingSecret)
          )
        )
      ).body
    ).toMatchObject({ refused: 'nothing-handed-over' });
    /* RED WHEN: a person filed as active with nothing their own wallet signed for where they are paid is read as payable. */
    const read: PeopleHere = await readPeopleHere(adasDevice());
    expect(read.people.some((p) => p.person.id === w.id)).toBe(false);
    const refused = read.notPayable.find((x) => x.here.person.id === w.id)!;
    expect(refused.why).toMatch(/carries no code their own wallet signed/);
    /* RED WHEN: somebody is admitted while an active record that is not payable may be the same person, already on the payroll. */
    const next = await waiting(31, codeOf(31, addressOf(31)));
    await expect(admitHere(adasDevice(), await hereOf(next.id), next.fingerprint)).rejects.toThrow(
      /1 active record\(s\) whose address or payslip key is not what their own wallet signed/
    );
    /* The way out: a leaver, from a seat's device. */
    await setStatusHere(adasDevice(), refused.here, 'leaver', LEFT);
    expect((await readPeopleHere(adasDevice())).notPayable).toEqual([]);
  });

  it('A SEAT THAT FILES ANOTHER ADDRESS OR PAYSLIP KEY FOR AN ADMITTED PAYEE IS REFUSED BY EVERY READER, AND THE CODE IS CARRIED FORWARD', async () => {
    const w = await waiting(16, codeOf(56, addressOf(56)));
    await admitHere(adasDevice(), await hereOf(w.id), w.fingerprint);
    const here = await hereOf(w.id);
    /* RED WHEN: a status change drops the payee's code, so they stop being payable at the address they gave. */
    await setStatusHere(adasDevice(), here, 'leaver', LEFT);
    const left = (await readPeopleHere(adasDevice())).people.find((p) => p.person.id === w.id)!;
    expect(left.person.payeeCode).toEqual(here.person.payeeCode);
    const back = await setStatusHere(adasDevice(), left, 'active');
    expect(back.payeeCode).toEqual(here.person.payeeCode);
    const now = (await readPeopleHere(adasDevice())).people.find((p) => p.person.id === w.id)!;
    expect(now.person.status).toBe('active');
    const { payeeFor: aPayee } = await import('vaults-core/testing/payees.js');
    const theirs = aPayee('99'.repeat(32), NETWORK);
    for (const [what, swapped, why] of [
      [
        'another address',
        { ...now.person, address: theirs },
        /address their record pays is not the one their code names/
      ],
      [
        'another payslip key',
        { ...now.person, wrappingPublicKey: '0e'.repeat(32) },
        /payslip key their record seals to is not the one/
      ],
      ['no code', { ...now.person, payeeCode: null }, /carries no code/],
      [
        "another wallet's code",
        { ...now.person, payeeCode: codeOf(57, addressOf(56)) },
        /not signed by the wallet that handed it over/
      ]
    ] as const) {
      const version =
        (await readPeopleHere(adasDevice())).people.find((p) => p.person.id === w.id)?.version ??
        (await readPeopleHere(adasDevice())).notPayable.find((x) => x.here.person.id === w.id)!.here.version;
      /* A seat files a status version with the payee's details changed inside the seal, and enters it; the service checks only the status and the version. */
      const changed = signCompanyFiling(sealPerson(swapped, version + 1, 0, KEY), ADA.signingSecret);
      const filed = await sendAs('ada')(`/api/accounts/${CO}/people/${w.id}/status`, {
        method: 'POST',
        body: JSON.stringify({ person: toCompanyWire(changed) })
      });
      expect(filed.status, what).toBe(201);
      await ADA.entered.enter([companyRecordEntry(changed)]);
      /* RED WHEN: a version whose address, payslip key or code is not the payee's own is read as payable. */
      const read = await readPeopleHere(adasDevice());
      expect(
        read.people.some((p) => p.person.id === w.id),
        what
      ).toBe(false);
      expect(read.notPayable.find((x) => x.here.person.id === w.id)?.why, what).toMatch(why);
      /* Put back as it was, signed and entered, for the next case. */
      const asItWas = signCompanyFiling(sealPerson(now.person, version + 2, 0, KEY), ADA.signingSecret);
      await sendAs('ada')(`/api/accounts/${CO}/people/${w.id}/status`, {
        method: 'POST',
        body: JSON.stringify({ person: toCompanyWire(asItWas) })
      });
      await ADA.entered.enter([companyRecordEntry(asItWas)]);
    }
    await setStatusHere(adasDevice(), await hereOf(w.id), 'leaver', LEFT);
  });
});

describe('A RECORD WITH NO EMAIL IS RAISED AND REDEEMED BY ONE WALLET', () => {
  it("ANOTHER WALLET REDEEMING IT IS REFUSED; THE RAISING SEAT'S OWN WALLET IS ADMITTED, AS SELF-RAISED", async () => {
    const noEmail = { ...pay(14), email: null };
    const theirs = await waiting(14, codeOf(54, addressOf(54)), noEmail);
    /* RED WHEN: a record nothing addresses is redeemed by a wallet other than the one that raised it. */
    await expect(admitHere(adasDevice(), await hereOf(theirs.id), theirs.fingerprint)).rejects.toThrow(
      /two different wallets opened and accepted its invitation/
    );
    const adasOwn = signJoinCode(identityFromSecret(new Uint8Array(32).fill(ADA.n)), LABEL, 'ada', {
      kind: 'payee',
      address: addressOf(55),
      payslipKey: 'cd'.repeat(32)
    });
    const mine = await waiting(15, adasOwn, { ...pay(15), email: null });
    /* RED WHEN: whose wallet raised the invitation is read off a directory entry this device does not believe as a seat. */
    await expect(
      admitHere(adasDevice({ directory: acmeDirectoryAttestedBy([BO]) }), await hereOf(mine.id), mine.fingerprint)
    ).rejects.toThrow(/two different wallets opened and accepted its invitation/);
    const admitted = await admitHere(adasDevice(), await hereOf(mine.id), mine.fingerprint);
    /* RED WHEN: a record raised and redeemed by one wallet is not marked as raised by the person it pays. */
    expect(admitted.selfRaised).toBe(true);
    /* Ada leaves this record, so her wallet is not payable when she makes herself payable below. */
    await setStatusHere(adasDevice(), await hereOf(mine.id), 'leaver', LEFT);
  });
});

describe("A STATUS, CHANGED ON A SEAT'S DEVICE", () => {
  it('NOBODY WITH NO ADDRESS IS MADE ACTIVE; ANYBODY CAN BE MADE A LEAVER', async () => {
    const made = await inviteHere(ACME, ADA, 'employee', pay(11), ORIGIN, writesOver(fromAda));
    const here = await hereOf(made.person!);
    /* RED WHEN: a person with nowhere to be paid is made active from the roster. */
    await expect(setStatusHere(adasDevice(), here, 'active')).rejects.toThrow(/no address on file/);
    await setStatusHere(adasDevice(), here, 'leaver');
    expect((await newestPerson(made.person!))!.facts!.status).toBe('leaver');
    /* RED WHEN: the status route files a version that makes a person anything but active or a leaver. */
    const pendingAgain = toCompanyWire(
      signCompanyFiling(sealPerson({ ...here.person, status: 'pending' }, 3, 0, KEY), ADA.signingSecret)
    );
    expect(
      (
        await fromAda(`/api/accounts/${CO}/people/${made.person}/status`, {
          method: 'POST',
          body: JSON.stringify({ person: pendingAgain })
        })
      ).body
    ).toMatchObject({ refused: 'not-this-change' });
    /* RED WHEN: a member of another company changes this one's person through their own company's path. */
    expect(
      await sendAs('eve')(`/api/accounts/${OTHER}/people/${made.person}/status`, {
        method: 'POST',
        body: JSON.stringify({ person: pendingAgain })
      })
    ).toMatchObject({ status: 404, body: { error: 'not found' } });
  });
});

describe('A SIGNER MAKES THEMSELVES PAYABLE FROM THEIR OWN DEVICE', () => {
  it("WITH THE CODE THEIR OWN SEAT'S WALLET SIGNED, AND NOT WITH ANYBODY ELSE'S", async () => {
    const address = addressOf(61);
    const mine = signJoinCode(identityFromSecret(new Uint8Array(32).fill(ADA.n)), LABEL, 'ada', {
      kind: 'payee',
      address,
      payslipKey: 'ef'.repeat(32)
    });
    const self = {
      name: 'Ada',
      title: 'Founder',
      asset: TEST_NETWORK_COLOUR,
      baseAmount: 900000n,
      startDate: '2026-10-01'
    };
    /* RED WHEN: a signer is made payable at an address another wallet signed. */
    await expect(makeMyselfPayableHere(adasDevice(), codeOf(62, addressOf(62)), self)).rejects.toThrow(
      /not signed by the wallet your seat/
    );
    const payable = await makeMyselfPayableHere(adasDevice(), mine, self);
    expect((await newestPerson(payable.id))!.facts).toEqual({ status: 'active' });
    expect(openPerson((await newestPerson(payable.id))!, KEY).wrappingPublicKey).toBe('ef'.repeat(32));
    expect(payable).toMatchObject({ selfRaised: true, handedOverBy: ADA.committeeKey.value });
    /* RED WHEN: the same signer is made payable twice. */
    await expect(makeMyselfPayableHere(adasDevice(), mine, self)).rejects.toThrow(
      /is already payable on this company\. One person gets one payable record/
    );
    /* RED WHEN: the self-payee route files anybody but a new, active person. */
    expect(
      (
        await fromAda(`/api/accounts/${CO}/self-payee`, {
          method: 'POST',
          body: JSON.stringify({
            person: toCompanyWire(
              signCompanyFiling(sealPerson({ ...payable, status: 'active' }, 2, 0, KEY), ADA.signingSecret)
            )
          })
        })
      ).body
    ).toMatchObject({ refused: 'not-a-new-person' });
  });

  it('A PAYEE ADDED FROM A PASTED CODE IS ADMITTED THE SAME WAY, WITH THE FINGERPRINT THEY READ OUT', async () => {
    const code = codeOf(70, addressOf(70));
    const added = await addPayeeFromCodeHere(
      ACME,
      ADA,
      (await import('midnight-identity/profile/join-code')).writeJoinCode(code),
      pay(12),
      codeAsksOver(fromAda)
    );
    const admitted = await admitHere(adasDevice(), await hereOf(added.person), added.fingerprint);
    expect(admitted.status).toBe('active');
  });
});

describe("A PAYEE WHO HANDED OVER BEFORE THE COMPANY'S KEY CHANGED", () => {
  it('is admitted only when the change of key named what they handed over', async () => {
    const { newSymmetricKey } = await import('vaults-core/core/crypto.js');
    const { answerDigestOf } = await import('vaults-core/core/answer-opened.js');
    const KEY1 = newSymmetricKey();
    const keysNaming = (named: readonly SealedAnswer[]) => ({
      epoch: 1,
      key: KEY1,
      newest: 1,
      keyAt: (e: number) => (e === 0 ? KEY : KEY1),
      sealing: () => ({ key: KEY1, epoch: 1 }),
      answered: new Map([[0, new Set(named.map((x) => answerDigestOf(x)))]])
    });
    const w = await waiting(70, codeOf(70, addressOf(70)));
    const handedOver = (await readCompany((r) => r.handoversFor([w.id], 'employee')))[0]!;
    const after = (named: readonly SealedAnswer[]) =>
      adasDevice({ company: { ...ACME, viewingKey: keysNaming(named) } });
    /* RED WHEN: a hand-over sealed to the inbox before the change, which no change named, is admitted. */
    await expect(admitHere(after([]), await hereOf(w.id), w.fingerprint)).rejects.toThrow(/from before it changed/u);
    expect((await newestPerson(w.id))!.facts!.status).toBe('pending');
    /* RED WHEN: a hand-over the change named, sealed before it, can no longer be opened to admit the payee. */
    await expect(admitHere(after([handedOver]), await hereOf(w.id), 'not the fingerprint')).rejects.toThrow(
      /fingerprint this person read out/u
    );
  });
});
