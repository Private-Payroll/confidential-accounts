/**
 * A payroll run is drawn on a signer's device over the people it believes, sealed to each person's payslip key, and kept as it was signed.
 * Over real HTTP with the people invited, accepted and admitted on devices; the chain's read is the test's.
 */
import { RecordWithheld } from 'vaults-web-shared/sealed-store-refusals.js';
import { describe, expect, it, vi } from 'vitest';

import { TEST_NETWORK_COLOUR } from '../testing/a-test-network.js';
vi.mock('midnight-identity/network', async (original) =>
  (await import('../testing/a-test-network.js')).aBuildForTheTestNetwork(original)
);
import { identityFromSecret } from 'midnight-identity';
import { type JoinCode, signJoinCode } from 'midnight-identity/profile/join-code';
import type { AccountHoldersRead } from 'midnight-identity/profile/records-key';
import { pureCircuits } from 'vaults-contracts/account';
import { canonical, type Hex, newWrappingKeypair, parseCanonical, unseal, unwrapKey } from 'vaults-core/core/crypto.js';
import { sealPerson } from 'vaults-core/core/person-record.js';
import { batchDigestOf, newProposalId, sealPayrollProposal } from 'vaults-core/core/proposal-filing.js';
import { type SignedRunFiling, signRunFiling } from 'vaults-core/core/run-filing.js';
import { openSealedRun, sealedRunOf } from 'vaults-core/core/run-legs.js';
import type { SealedProposal } from 'vaults-core/core/types.js';
import { runEntry, signedWithItsEntry, signManifestEntry } from 'vaults-core/midnight/record-manifest.js';
import { toCompanyWire } from 'vaults-core/midnight/sealed-record-wire.js';
import { bodyField, bodyList } from 'vaults-core/testing/answer-body.js';
import { payeeFor } from 'vaults-core/testing/payees.js';
import { companyViewFor, viewHeldOver } from 'vaults-web-shared/company-view.js';
import { CompanyChangedMeanwhile } from 'vaults-web-shared/company-view-probe.js';
import type { RoundOnChain } from 'vaults-web-shared/governed-call-builder.js';
import { inviteHere } from 'vaults-web-shared/invitation-on-device.js';
import { type InvitingCompany } from 'vaults-web-shared/invitation-refusals.js';
import { acceptAsPayeeHere, openInvitationHere } from 'vaults-web-shared/invitation-taken-on-device.js';
import { admitHere, changePersonHere, type PeopleDevice, readPeopleHere } from 'vaults-web-shared/people-on-device.js';
import { serviceSource } from 'vaults-web-shared/records-source.js';
import {
  drawnFromIn,
  drawRunHere,
  fileRunDrawnHere,
  type RunDrawDoors,
  runDrawnHere,
  RunNotDrawnHere,
  samePeopleAsDrawn
} from 'vaults-web-shared/run-drawn-here.js';
import { signedClaimRefusal } from 'vaults-web-shared/signed-claim-refusal.js';
import { enteredHere } from 'vaults-web-shared/testing/records-entered.js';
import { readRoutesOver } from 'vaults-web-shared/testing/service-routes-in-memory.js';
import { listsOver, viewOver, writesOver } from 'vaults-web-shared/testing/writes-over-a-send.js';
import { treeKeptInMemory } from 'vaults-web-shared/tree-kept-here.js';

import { theNetwork } from '../network-setting.js';
import { aServiceMethodOf } from '../testing/a-service-method.js';
import {
  ACME,
  acmeChain,
  acmeDirectory,
  acmeReads,
  aCompanyOfTwoSeats,
  ADA,
  ADDRESS,
  aVersionNoSeatSigned,
  CO,
  fromAda,
  keptNow,
  KEY,
  LABEL,
  newestPerson,
  ORIGIN,
  OTHER,
  personFiledBy,
  personVersions,
  type Seat,
  sendAs,
  store
} from './a-company-of-two-seats.test-support.js';
import { runRoutes } from './run-routes.js';
import { DirectoryChainUnread } from './seat-directory-route.js';

/** While set, the company's directory cannot be read: the chain under it did not answer. */
let directoryDown = false;
aCompanyOfTwoSeats((app, deps) => {
  app.use(
    runRoutes({
      signedIn: deps.signedIn,
      member: deps.member,
      store: store(),
      wiring: () => 'simulated',
      directoryOf: (scope) =>
        directoryDown
          ? Promise.reject(new DirectoryChainUnread(new Error('the indexer did not answer')))
          : deps.directoryOf(scope)
    })
  );
});

const NETWORK = theNetwork();
const MONTH = '2026-11';
const addressOf = (n: number) => payeeFor(n.toString(16).padStart(2, '0').repeat(32), NETWORK).bech32;
const pay = (n: number) => ({
  name: `Payee ${n}`,
  email: `payee${n}@acme.co`,
  title: 'Engineer',
  asset: TEST_NETWORK_COLOUR,
  baseAmount: 500000n + BigInt(n),
  classification: 'full-time' as const,
  startDate: '2026-10-01'
});
const peopleOn = (s: Seat): PeopleDevice => ({
  company: ACME as InvitingCompany,
  signingSecret: s.signingSecret,
  signedInAs: s.person,
  view: listsOver(sendAs(s.person), ACME.id),
  writes: writesOver(sendAs(s.person)),
  directory: acmeDirectory,
  network: NETWORK,
  claimRefusal: signedClaimRefusal,
  entered: s.entered
});
/** A payee invited, accepted with the code their own wallet signed (their payslip key one this test holds the secret of), and maybe admitted. */
const aPayee = async (n: number, admit = true) => {
  const slip = newWrappingKeypair();
  const code: JoinCode = signJoinCode(identityFromSecret(new Uint8Array(32).fill(n)), LABEL, `usr_${n}`, {
    kind: 'payee',
    address: addressOf(n),
    payslipKey: slip.publicKey
  });
  const made = await inviteHere(ACME, ADA, 'employee', pay(n), ORIGIN, writesOver(fromAda));
  const accepted = await acceptAsPayeeHere(await openInvitationHere(made.link, sendAs(null)), code, sendAs(`usr_${n}`));
  if (admit) {
    const here = (await readPeopleHere(peopleOn(ADA))).people.find((p) => p.person.id === made.person)!;
    await admitHere(peopleOn(ADA), here, accepted.fingerprint);
  }
  return { id: made.person!, slip, address: addressOf(n), fingerprint: accepted.fingerprint };
};
/** This file's chain, as the person's own wallet reads it: where each proposal stands, by its identity on chain; never held unless set. */
const onChain = new Map<string, RoundOnChain>();
/** One seat's device, drawing a run. */
/** One seat's calls to the service, each that is not a read (a GET, or a POST that only reads) logged in `written` when given. */
const serviceOf =
  (s: Seat, written?: string[]) =>
  async (path: string, init?: RequestInit): Promise<unknown> => {
    if (written !== undefined && (init?.method ?? 'GET') !== 'GET' && Reflect.get(init ?? {}, 'read') !== true)
      written.push(path);
    const r = await sendAs(s.person)(path, {
      method: aServiceMethodOf(init),
      ...(init?.body === undefined ? {} : { body: String(init.body) })
    });
    if (r.status >= 300)
      throw Object.assign(new Error(String(bodyField(r.body, 'error') ?? r.status)), {
        status: r.status,
        body: r.body
      });
    return r.body;
  };
/** A step's own view of Acme for `s`'s device, checked before every write as a wallet step's is. */
const viewOfAStep = (s: Seat) =>
  viewHeldOver(() =>
    companyViewFor(
      serviceSource(serviceOf(s), CO),
      {
        holders: acmeReads.holders as () => Promise<AccountHoldersRead>,
        onChain: acmeChain.onChain,
        builder: {
          anchorHeads: async () => {
            throw new Error('this test reads no heads');
          }
        },
        kept: () => treeKeptInMemory()
      },
      async () => {
        throw new Error('this test reads nothing held');
      }
    )
  );
const drawingOn = (s: Seat, written?: string[]): RunDrawDoors => ({
  view: viewOver(serviceOf(s, written), CO),
  accountId: CO,
  viewingKey: KEY,
  keyEpoch: 0,
  signingSecret: s.signingSecret as Hex,
  company: { account: ADDRESS, label: LABEL },
  records: {
    people: () => readPeopleHere(peopleOn(s)),
    runs: async () => await keptNow.at(CO).read((r) => r.listRuns()),
    proposals: async () => await keptNow.at(CO).read((r) => r.listProposals()),
    directory: acmeDirectory,
    roundIdentity: pureCircuits,
    roundsOnChain: async (ids) =>
      Object.fromEntries(
        ids.map((id) => [id.toLowerCase(), onChain.get(id.toLowerCase()) ?? { held: 'never', approvals: 0 }])
      )
  },
  by: s.person,
  entered: s.entered
});
const runsKept = async () => (await keptNow.at(CO).read((r) => r.listRuns())).length;
/** A run raised, as a raise leaves it: filed again as proposed by Ada's seat and entered in the company's records. */
const raisedAsARaiseLeavesIt = async (id: string): Promise<void> => {
  const refiled = signRunFiling(
    CO,
    { ...(await keptNow.at(CO).read((r) => r.getRun(id)))!, status: 'proposed' },
    ADA.signingSecret as Hex
  );
  await keptNow.run(refiled);
  await ADA.entered.enter([{ store: 'run', run: refiled }]);
};

describe("A RUN IS DRAWN ON A SIGNER'S DEVICE", () => {
  it("OVER THE PEOPLE IT BELIEVES, EACH PAYSLIP SEALED TO THE KEY THEIR WALLET SIGNED, KEPT AS ADA'S SEAT SIGNED IT, AND NOTHING MINTED", async () => {
    const one = await aPayee(51);
    const two = await aPayee(52);
    const before = await runsKept();
    const run = await drawRunHere(drawingOn(ADA), { period: '2026-11' });
    const kept = (await keptNow.at(CO).read((r) => r.getRun(run.id)))!;
    /* RED WHEN: the run is kept without the signature of the seat that drew it, or under another key than Ada's. */
    expect(kept.filedBy?.publicKey).toBe(ADA.statement.signingKey);
    expect(await runsKept()).toBe(before + 1);
    /* RED WHEN: the run opened is not the run drawn: the people, their amounts, the month. */
    const opened = openSealedRun(kept, KEY);
    expect(opened.period).toBe(MONTH);
    expect(opened.employees.map((e) => [e.id, e.amount]).sort()).toEqual(
      [
        [one.id, 500051n],
        [two.id, 500052n]
      ].sort()
    );
    /* RED WHEN: what the service keeps of the run names a person, the payslip key a slip is sealed to, or the company label a slip names, in the clear. */
    for (const value of [one.id, two.id, one.slip.publicKey, two.slip.publicKey, LABEL])
      expect(canonical(kept).toLowerCase()).not.toContain(value.toLowerCase());
    expect(kept.payslips.map((p) => Object.keys(p).sort())).toEqual([
      ['receipt', 'slip', 'wrapped'],
      ['receipt', 'slip', 'wrapped']
    ]);
    /* RED WHEN: a payslip is sealed to any key but the one the payee's own wallet signed, or names another address. */
    const at = opened.employees.find((e) => e.id === one.id)!.slip!;
    const slip = kept.payslips[at]!;
    const body = parseCanonical<{ paidTo: string; period: string; employeeId: string }>(
      unseal(slip.slip, unwrapKey(slip.wrapped, one.slip.secret))
    );
    expect([body.paidTo, body.period, body.employeeId]).toEqual([one.address, MONTH, one.id]);
    /* RED WHEN: what the service keeps carries anybody's address or salary in the clear. */
    expect(canonical(kept)).not.toContain(one.address);
    expect(canonical(kept)).not.toContain('500051');
  });

  it('REFUSES, BY NAME, AN ACTIVE PERSON WHOSE RECORD PAYS AN ADDRESS THEIR OWN WALLET DID NOT SIGN, AND FILES NOTHING', async () => {
    const three = await aPayee(53);
    const here = (await readPeopleHere(peopleOn(ADA))).people.find((p) => p.person.id === three.id)!;
    /* Ada's seat files a version of the person that pays another address. */
    const moved = { ...here.person, address: payeeFor('ee'.repeat(32), NETWORK) };
    const filed = signedWithItsEntry(sealPerson(moved, here.version + 1, 0, KEY), ADA.signingSecret);
    expect((await personFiledBy(ADA, `/api/accounts/${CO}/people/${three.id}/status`, filed)).status).toBe(201);
    const before = await runsKept();
    /* RED WHEN: a run is drawn over somebody at an address their own wallet did not sign. */
    await expect(drawRunHere(drawingOn(ADA), { period: '2026-12' })).rejects.toThrow(
      /Payee 53 cannot be paid: the address their record pays is not the one their code names/u
    );
    expect(await runsKept()).toBe(before);
    /* Leaving them out of the run does not need them to be payable. */
    const others = (await readPeopleHere(peopleOn(ADA))).people
      .filter((p) => p.person.status === 'active')
      .map((p) => p.person.id);
    const run = await drawRunHere(drawingOn(ADA), {
      period: '2026-12',
      employeeIds: others,
      skipPending: { employeeIds: [], reason: 'n/a' }
    }).catch((e: unknown) => e);
    if (!(run instanceof RunNotDrawnHere)) throw new Error('the draw was not refused');
    /* RED WHEN: a person left out is not named in the confirmation, and the draw goes ahead anyway. */
    expect(run.message).toMatch(/would also leave out/u);
    const named = await drawRunHere(drawingOn(ADA), {
      period: '2026-12',
      employeeIds: others,
      skipPending: { employeeIds: [three.id], reason: 'their address is being checked' }
    });
    expect(named.employees.some((e) => e.id === three.id)).toBe(false);
    expect(named.skips?.people.map((p) => p.employeeId)).toEqual([three.id]);
    expect(named.skips?.decisions).toBeDefined();
    /* Ada's seat marks them a leaver, so the runs after this one are drawn over the others. */
    const leaver = signedWithItsEntry(
      sealPerson({ ...moved, status: 'leaver' }, here.version + 2, 0, KEY),
      ADA.signingSecret
    );
    expect((await personFiledBy(ADA, `/api/accounts/${CO}/people/${three.id}/status`, leaver)).status).toBe(201);
  });

  it('REFUSES A DRAW OVER A PERSON WHOSE RECORD NO SEAT IT BELIEVES FILED, AND FILES NOTHING', async () => {
    const six = await aPayee(56);
    /* The service writes a version of the person no seat signed. */
    await aVersionNoSeatSigned(six.id, 'leaver');
    const before = await runsKept();
    try {
      /* RED WHEN: a run is drawn while somebody's record cannot be believed, so whether they should be paid is not known. */
      await expect(drawRunHere(drawingOn(ADA), { period: '2026-12' })).rejects.toThrow(
        /1 of the company's people has a record filed by a seat this device does not believe/u
      );
      expect(await runsKept()).toBe(before);
    } finally {
      const here = (await readPeopleHere({ ...peopleOn(ADA) })).notBelieved.includes(six.id);
      expect(here).toBe(true);
      const opened = (await import('vaults-core/core/person-record.js')).openPerson(
        (await personVersions(six.id)).at(-2)!,
        KEY
      );
      const refiled = signedWithItsEntry(
        sealPerson(opened, (await newestPerson(six.id))!.version + 1, 0, KEY),
        ADA.signingSecret
      );
      expect((await personFiledBy(ADA, `/api/accounts/${CO}/people/${six.id}/status`, refiled)).status).toBe(201);
    }
  });

  it('LEAVES A PERSON WAITING OUT ONLY WHEN THEY ARE NAMED, AND RECORDS WHO DECIDED', async () => {
    const waiting = await aPayee(54, false);
    const four = await aPayee(55);
    const active = (await readPeopleHere(peopleOn(ADA))).people
      .filter((p) => p.person.status === 'active' && p.person.id !== four.id)
      .map((p) => p.person.id);
    /* RED WHEN: a run leaves somebody waiting out without their name in a confirmation. */
    await expect(
      drawRunHere(drawingOn(ADA), { period: '2027-01', employeeIds: [...active, four.id, waiting.id] })
    ).rejects.toThrow(
      /payroll cannot run without leaving somebody out: Payee 54 is waiting to be admitted by an admin/u
    );
    const run = await drawRunHere(drawingOn(ADA), {
      period: '2027-01',
      employeeIds: [...active, four.id, waiting.id],
      skipPending: { employeeIds: [waiting.id], reason: 'not admitted yet' }
    });
    /* The only other person left out is Payee 53, a leaver this file made with no leaving date, set aside as outside their dates.
     * RED WHEN: the run leaves out anybody besides the person named and the leaver, or either is set aside under another reason. */
    expect([...run.skips!.people].sort((x, y) => x.name.localeCompare(y.name))).toEqual([
      { employeeId: expect.stringMatching(/^emp_/u), name: 'Payee 53', waiting: 'outside their dates' },
      { employeeId: waiting.id, name: 'Payee 54', waiting: 'us' }
    ]);
    /* They are admitted, so the runs after this one leave nobody out. */
    const here = (await readPeopleHere(peopleOn(ADA))).people.find((p) => p.person.id === waiting.id)!;
    await admitHere(peopleOn(ADA), here, waiting.fingerprint);
  });

  it('REFUSES A SECOND RUN FOR A MONTH ALREADY RAISED, UNLESS IT NAMES WHAT IT REPEATS', async () => {
    const first = await drawRunHere(drawingOn(ADA), { period: '2027-02' });
    /* The month's first run is raised: kept as proposed, as a raise leaves it. */
    await raisedAsARaiseLeavesIt(first.id);
    const before = await runsKept();
    /* RED WHEN: a second run is drawn for a month whose run has been raised. */
    await expect(drawRunHere(drawingOn(ADA), { period: '2027-02' })).rejects.toThrow(
      /a run for 2027-02 already exists/u
    );
    /* RED WHEN: a repeat that does not name every raised run of the month is taken. */
    await expect(
      drawRunHere(drawingOn(ADA), { period: '2027-02', repeats: { runIds: [], reason: 'back pay' } })
    ).rejects.toThrow(/leaves out/u);
    expect(await runsKept()).toBe(before);
    const again = await drawRunHere(drawingOn(ADA), {
      period: '2027-02',
      repeats: { runIds: [first.id], reason: 'back pay' }
    });
    expect(again.repeats).toMatchObject({ of: [first.id], reason: 'back pay', by: 'ada' });
  });

  it('A RUN DRAWN FOR A PERSON TO CONFIRM SENDS NOTHING UNTIL IT IS FILED, AND IS NOT FILED OVER A RUN FOR ITS MONTH RAISED MEANWHILE', async () => {
    const written: string[] = [];
    const watched = drawingOn(ADA, written);
    const before = await runsKept();
    const shown = await runDrawnHere(watched, { period: '2027-07' });
    /* RED WHEN: drawing a run to show a person sends, files or enters anything before they confirm it. */
    expect(written).toEqual([]);
    expect(await runsKept()).toBe(before);
    expect(shown.employees.length).toBeGreaterThan(0);
    const meanwhile = await fileRunDrawnHere(watched, await runDrawnHere(watched, { period: '2027-07' }), []);
    expect(written).toEqual([`/api/accounts/${CO}/runs`]);
    await raisedAsARaiseLeavesIt(meanwhile.id);
    /* RED WHEN: a run confirmed after another run for its month was raised is filed beside it. */
    await expect(fileRunDrawnHere(watched, shown, [])).rejects.toThrow(/a run for 2027-07 already exists/u);
    await expect(fileRunDrawnHere(watched, shown, [])).rejects.toBeInstanceOf(RunNotDrawnHere);
    expect(await keptNow.at(CO).read((r) => r.getRun(shown.id))).toBeFalsy();
    expect(written).toHaveLength(1);
  });

  it('A RUN CONFIRMED IS NOT FILED WHEN A PERSON IT WAS DRAWN FROM CHANGED SINCE, AND IS FILED WHEN NOBODY DID', async () => {
    const p = await aPayee(58);
    const name = { store: 'company' as const, kind: 'person' as const, id: p.id };
    /* The step that draws reads the person through its view; the step that files has a view of its own. */
    const drawing = viewOfAStep(ADA).current();
    const drawn = await runDrawnHere(drawingOn(ADA), { period: '2028-01' });
    const [version] = await drawing.newest([name]);
    const drawnFrom = drawnFromIn(drawing, 'employees');
    expect(drawnFrom).toContainEqual({ name, version });
    const here = (await readPeopleHere(peopleOn(ADA))).people.find((x) => x.person.id === p.id)!;
    await changePersonHere(peopleOn(ADA), here, { pay: { amount: 700000n, from: '2028-03-01' } }, async () => []);
    /* The filing step's own view has read the person as they are now, after the change. */
    const filing = viewOfAStep(ADA);
    await filing.current().newest([name]);
    /* RED WHEN: a person changed between the draw and the filing, the run drawn over their old record is filed all the same. */
    await expect(fileRunDrawnHere({ ...drawingOn(ADA), view: filing }, drawn, drawnFrom)).rejects.toBeInstanceOf(
      CompanyChangedMeanwhile
    );
    expect(await keptNow.at(CO).read((r) => r.getRun(drawn.id))).toBeFalsy();
    const again = await runDrawnHere(drawingOn(ADA), { period: '2028-01' });
    const readNow = viewOfAStep(ADA).current();
    await readNow.newest([name]);
    const filed = await fileRunDrawnHere(
      { ...drawingOn(ADA), view: viewOfAStep(ADA) },
      again,
      drawnFromIn(readNow, 'employees')
    );
    expect(await keptNow.at(CO).read((r) => r.getRun(filed.id))).toBeTruthy();
  });

  it('A RUN FILED AND OPENED AGAIN PAYS THE SAME PEOPLE AS THE RUN DRAWN, AND ONE WITH A PERSON SWAPPED DOES NOT', async () => {
    const drawn = await runDrawnHere(drawingOn(ADA), { period: '2027-08' });
    await fileRunDrawnHere(drawingOn(ADA), drawn, []);
    const kept = openSealedRun((await keptNow.at(CO).read((r) => r.getRun(drawn.id)))!, KEY);
    /* RED WHEN: the run as the company's records hold it, sealed and opened again, is not taken for the run confirmed. */
    expect(samePeopleAsDrawn(kept, drawn)).toBe(true);
    const [first, ...rest] = kept.employees;
    /* RED WHEN: a run paying another person at the same pay, or the same people at other pay, is taken for the run confirmed. */
    expect(samePeopleAsDrawn({ ...kept, employees: [{ ...first!, id: 'emp_someoneelse' }, ...rest] }, drawn)).toBe(
      false
    );
    expect(samePeopleAsDrawn({ ...kept, employees: [{ ...first!, amount: first!.amount + 1n }, ...rest] }, drawn)).toBe(
      false
    );
    expect(samePeopleAsDrawn({ ...kept, employees: [...rest, first!] }, drawn)).toBe(rest.length === 0);
  });
});

/** A payroll round written down for `runId`'s private leg, as a raise writes one: open, and seen on the chain or not. */
const aRoundFor = (runId: string, raisedAt?: string): SealedProposal => {
  const salt = '5d'.repeat(32) as Hex;
  return {
    id: newProposalId(),
    accountId: CO,
    status: 'open',
    createdAt: '2026-10-08T00:00:00.000Z',
    digest: 'd1'.repeat(32) as Hex,
    chainId: 'c1'.repeat(32) as Hex,
    approvalCount: 0,
    keyEpoch: 0,
    ...(raisedAt === undefined ? {} : { raisedAt }),
    sealed: sealPayrollProposal({
      accountId: CO,
      viewingKey: KEY as Hex,
      vault: 'c5'.repeat(32) as Hex,
      summary: 'Payroll',
      proposedBy: ADA.seat,
      /* A window its identity on chain (a test's, not made from it) does not hold it to: it stays live until the chain says. */
      payload: {
        runId,
        form: 'shielded',
        entries: [],
        window: { root: '0b'.repeat(32) as Hex, payees: '1', opensAt: '0', closesAt: '1' }
      },
      change: {
        asset: TEST_NETWORK_COLOUR,
        amount: 0n,
        batchDigest: batchDigestOf([]),
        salt,
        vouched: { head: '1a'.repeat(32) as Hex, r: '5e'.repeat(32) as Hex }
      }
    })
  } as SealedProposal;
};

describe('A RUN IS NOT DRAWN OVER ONE THAT MAY BE ON THE CHAIN, AND A REPEAT OR AN EXTRA IS DRAWN ONLY AS CONFIRMED', () => {
  it('A DRAFT WHOSE ROUND MAY BE LIVE REFUSES A SECOND RUN FOR ITS MONTH, AND A REPEAT MUST NAME IT', async () => {
    const draft = await drawRunHere(drawingOn(ADA), { period: '2027-04' });
    const round = aRoundFor(draft.id);
    await keptNow.proposal(round);
    const before = await runsKept();
    /* RED WHEN: a second run is drawn for a month whose draft has a round that may be on the chain. */
    await expect(drawRunHere(drawingOn(ADA), { period: '2027-04' })).rejects.toThrow(
      /a round has been raised for it: .*has not been seen to hold it/u
    );
    /* RED WHEN: the service's word that a round the chain never held was withdrawn, or raised, is believed - its proof may still be sent. */
    await keptNow.proposal({ ...round, status: 'cancelled', raisedAt: '2026-10-08T00:00:01.000Z' });
    await expect(drawRunHere(drawingOn(ADA), { period: '2027-04' })).rejects.toThrow(
      /a round has been raised for it: .*has not been seen to hold it/u
    );
    await keptNow.proposal(round);
    /* The chain holds it, as the person's own wallet reads it. */
    onChain.set(round.chainId.toLowerCase(), {
      held: 'open',
      approvals: 0,
      raisedAt: 1_791_417_601_000,
      txRef: 'ab'.repeat(32)
    });
    await expect(drawRunHere(drawingOn(ADA), { period: '2027-04' })).rejects.toThrow(
      /The chain has been seen to hold that round/u
    );
    /* RED WHEN: a repeat that leaves out a draft whose round is live is taken as confirmed. */
    await expect(
      drawRunHere(drawingOn(ADA), { period: '2027-04', repeats: { runIds: [], reason: 'back pay' } })
    ).rejects.toThrow(/this confirmation leaves out the draft run for 2027-04 \(\d+ (person|people)\)/u);
    expect(await runsKept()).toBe(before);
    /* Withdrawn on the chain, the proposal leaves the draft as only a draft, and the month is drawn again. */
    onChain.set(round.chainId.toLowerCase(), {
      held: 'closed',
      approvals: 0,
      raisedAt: 1_791_417_601_000,
      closedBy: ['cancel']
    });
    expect((await drawRunHere(drawingOn(ADA), { period: '2027-04' })).period).toBe('2027-04');
    onChain.clear();
  });

  it('A REPEAT CONFIRMED OVER A RUN IT DOES NOT REPEAT, WITH A BLANK REASON, OR BY NOBODY IS REFUSED, AND NOTHING IS KEPT', async () => {
    const first = await drawRunHere(drawingOn(ADA), { period: '2027-05' });
    await raisedAsARaiseLeavesIt(first.id);
    const before = await runsKept();
    for (const [why, doors, repeats, says] of [
      [
        'a run named that it does not repeat',
        drawingOn(ADA),
        { runIds: [first.id, 'run_notthisone1'], reason: 'back pay' },
        /run_notthisone1 was confirmed as repeated and this run does not repeat it/u
      ],
      ['a blank reason', drawingOn(ADA), { runIds: [first.id], reason: '   ' }, /a blank reason is not a record/u],
      [
        'confirmed by nobody',
        { ...drawingOn(ADA), by: '  ' },
        { runIds: [first.id], reason: 'back pay' },
        /has to be attributable to somebody/u
      ]
    ] as const) {
      /* RED WHEN: a repeat is drawn on that confirmation. */
      await expect(drawRunHere(doors, { period: '2027-05', repeats }), why).rejects.toThrow(says);
      await expect(drawRunHere(doors, { period: '2027-05', repeats }), why).rejects.toBeInstanceOf(RunNotDrawnHere);
    }
    expect(await runsKept()).toBe(before);
  });

  it('A NUMBERED EXTRA IS DRAWN ONLY AS PART OF A CONFIRMED REPEAT, ONLY FOR SOMEBODY ON THE RUN, AND AS THE NEXT OCCURRENCE', async () => {
    const somebody = (await readPeopleHere(peopleOn(ADA))).people.find((p) => p.person.status === 'active')!.person;
    const before = await runsKept();
    /* RED WHEN: an extra is drawn for a month with no run it repeats - it would be a second payment nobody confirmed. */
    await expect(
      drawRunHere(drawingOn(ADA), {
        period: '2027-06',
        repeats: { runIds: [], reason: 'back pay', extra: [somebody.id] }
      })
    ).rejects.toThrow(/a numbered extra is a second payment for 2027-06, and this run repeats no run for that month/u);
    const first = await drawRunHere(drawingOn(ADA), { period: '2027-06' });
    await raisedAsARaiseLeavesIt(first.id);
    /* RED WHEN: an extra is drawn for somebody this run does not pay. */
    await expect(
      drawRunHere(drawingOn(ADA), {
        period: '2027-06',
        repeats: { runIds: [first.id], reason: 'back pay', extra: ['per_nobodyhere'] }
      })
    ).rejects.toThrow(/per_nobodyhere is named for a numbered extra and not on this run/u);
    expect(await runsKept()).toBe(before + 1);
    /* RED WHEN: an extra is not the next occurrence for the month: the account would refuse it as the payment already made. */
    const extra = await drawRunHere(drawingOn(ADA), {
      period: '2027-06',
      repeats: { runIds: [first.id], reason: 'back pay', extra: [somebody.id] }
    });
    expect(extra.repeats?.extra).toEqual({ [somebody.id]: 1 });
    await raisedAsARaiseLeavesIt(extra.id);
    const another = await drawRunHere(drawingOn(ADA), {
      period: '2027-06',
      repeats: { runIds: [first.id, extra.id], reason: 'more back pay', extra: [somebody.id] }
    });
    expect(another.repeats?.extra).toEqual({ [somebody.id]: 2 });
  });
});

describe('A PERSON FILED WITH THEIR PAYSLIP KEY BESIDE THE SEAL IS REFUSED ALONE, NEVER THE WHOLE PAYROLL', () => {
  it('EVERYBODY ELSE IS READ AND A RUN IS DRAWN OVER THEM, AND THAT PERSON IS NAMED AS NOT BELIEVED, WITH WHY', async () => {
    const one = await aPayee(81);
    const here = (await readPeopleHere(peopleOn(ADA))).people.find((p) => p.person.id === one.id)!;
    /* A version filed the way it was before the key moved inside the seal, signed by Ada's seat. */
    const old = signedWithItsEntry(
      {
        ...sealPerson({ ...here.person, id: `emp_${'ab'.repeat(10)}` }, 1, 0, KEY),
        // @ts-expect-error the key beside the seal is the old shape of a person's facts: the invalid input
        facts: { status: 'active', wrappingPublicKey: one.slip.publicKey }
      },
      ADA.signingSecret
    );
    const servedWithOld = (s: Seat): PeopleDevice => ({
      ...peopleOn(s),
      view: listsOver(async (path, init) => {
        const r = await sendAs(s.person)(path, init);
        if (init?.method !== 'GET' || !path.endsWith('/people')) return r;
        const people = bodyList(r.body, 'people');
        return {
          ...r,
          body: {
            ...(typeof r.body === 'object' ? r.body : {}),
            people: [...people, { filed: toCompanyWire(old), handedOver: false }]
          }
        };
      }, ACME.id)
    });
    const read = await readPeopleHere(servedWithOld(ADA));
    /* RED WHEN: one person filed the old way stops the reading of everybody, so nobody is paid. */
    expect(read.people.map((p) => p.person.id)).toContain(one.id);
    /* RED WHEN: that person is believed, or left out unseen, or named without why. */
    expect(read.people.map((p) => p.person.id)).not.toContain(old.id);
    expect(read.notBelieved).toContain(old.id);
    expect(read.refused).toEqual([
      { id: old.id, why: expect.stringMatching(/where the person stands and nothing else beside its seal/u) }
    ]);
    const doors = drawingOn(ADA);
    const withTheOld = { ...doors, records: { ...doors.records, people: () => readPeopleHere(servedWithOld(ADA)) } };
    /* A person not read is never left off a run unseen: the draw names them until it is drawn over the others by choice. */
    await expect(drawRunHere(withTheOld, { period: '2028-02' })).rejects.toThrow(RunNotDrawnHere);
    const run = await drawRunHere(withTheOld, {
      period: '2028-02',
      employeeIds: read.people.filter((p) => p.person.status === 'active').map((p) => p.person.id)
    });
    expect(run.employees.map((e) => e.id)).toContain(one.id);
    expect(run.employees.map((e) => e.id)).not.toContain(old.id);
  });
});

describe("THE SERVICE KEEPS A RUN ONLY AS THE SIGNED-IN PERSON'S OWN SEAT SIGNED IT, WHOLE", () => {
  const aDrawnRun = async () => {
    /* Drawn and sealed here, kept nowhere: so nothing of it is entered either. */
    const run = await drawRunHere(
      {
        ...drawingOn(ADA),
        view: viewOver(
          readRoutesOver(async () => ({}), { directory: 'empty', newest: 'none-entered' }),
          CO
        ),
        entered: enteredHere()
      },
      { period: '2027-03' }
    );
    return sealedRunOf(run, KEY, 0);
  };
  const withItsEntry = (run: SignedRunFiling) => ({
    run,
    entries: [signManifestEntry(CO, runEntry(CO, run, 1), ADA.signingSecret as Hex)]
  });
  const keep = (person: string, body: unknown) =>
    sendAs(person)(`/api/accounts/${CO}/runs`, { method: 'POST', body: JSON.stringify(body) });

  it('REFUSES EVERY RUN THAT IS NOT THAT, AND KEEPS NOTHING', async () => {
    const sealed = await aDrawnRun();
    const before = await runsKept();
    const cases: [string, string, unknown, number, string][] = [
      /* RED WHEN: the old body - the month and the viewing key, for the service to draw the run itself - is taken. */
      ['the service asked to draw it', 'ada', { period: '2027-03', viewingKey: KEY }, 400, ''],
      /* RED WHEN: a run nobody signed is kept. */
      ['unsigned', 'ada', { run: sealed }, 422, 'not-a-run'],
      /* RED WHEN: a payslip changed after the run was signed is kept. */
      [
        'a payslip changed after signing',
        'ada',
        { run: { ...signRunFiling(CO, sealed, ADA.signingSecret as Hex), payslips: [] } },
        422,
        'not-a-run'
      ],
      /* RED WHEN: a signed run whose payslips name a person, the key they are sealed to or a label beside the seal is kept, as a page from before the change files them. */
      [
        'payslips naming a person, a key and a label',
        'ada',
        {
          run: signRunFiling(
            CO,
            {
              ...sealed,
              payslips: sealed.payslips.map((p) => ({
                ...p,
                employeeId: 'emp_aaaaaaaaaaaaaaaaaaaa',
                sealedTo: 'ab'.repeat(32),
                issuedBy: LABEL
              }))
            },
            ADA.signingSecret as Hex
          )
        },
        422,
        'not-a-run'
      ],
      [
        'a payslip with any field beside its ciphertext',
        'ada',
        {
          run: signRunFiling(
            CO,
            { ...sealed, payslips: sealed.payslips.map((p) => ({ ...p, note: 'x' })) },
            ADA.signingSecret as Hex
          )
        },
        422,
        'not-a-run'
      ],
      [
        'a receipt with any field beside its ciphertext',
        'ada',
        {
          run: signRunFiling(
            CO,
            {
              ...sealed,
              payslips: sealed.payslips.map((p) => ({ ...p, receipt: { ...p.receipt!, sealedTo: 'ab'.repeat(32) } }))
            },
            ADA.signingSecret as Hex
          )
        },
        422,
        'not-a-run'
      ],
      /* RED WHEN: a signed run carrying its people, or any field a run is not filed with, beside the seal is kept. */
      [
        'the people beside the seal',
        'ada',
        {
          run: signRunFiling(
            CO,
            // @ts-expect-error the people beside the seal are the invalid input
            { ...sealed, employees: [{ id: 'emp_aaaaaaaaaaaaaaaaaaaa', amount: '500051' }] },
            ADA.signingSecret as Hex
          )
        },
        422,
        'not-a-run'
      ],
      /* RED WHEN: a run signed for one company is kept as another's. */
      [
        'signed for another company',
        'ada',
        { run: signRunFiling(OTHER, { ...sealed, accountId: OTHER }, ADA.signingSecret as Hex) },
        422,
        'not-a-run'
      ],
      /* RED WHEN: a run that names another company is kept here because it was signed for this one. */
      [
        "another company's run, signed for this one",
        'ada',
        { run: signRunFiling(CO, { ...sealed, accountId: OTHER }, ADA.signingSecret as Hex) },
        422,
        'not-a-run'
      ],
      /* Whether a seat's role may file a run is every member's device's to judge, never the service's: `seat-directory.test.ts`. */
      /* RED WHEN: a run signed with Ada's key is kept for somebody else signed in. */
      ["Ada's run, sent by Bo", 'bo', { run: signRunFiling(CO, sealed, ADA.signingSecret as Hex) }, 403, 'no-entry'],
      /* RED WHEN: a month typed another way is kept, so two runs for one month would not be seen as one. */
      [
        'a month not written as a month',
        'ada',
        { run: signRunFiling(CO, { ...sealed, period: '2027-3' }, ADA.signingSecret as Hex) },
        422,
        'not-a-run'
      ],
      /* RED WHEN: a run is kept already raised, with proposals nothing here wrote down. */
      [
        'already raised',
        'ada',
        {
          run: signRunFiling(
            CO,
            { ...sealed, status: 'proposed', proposalIds: ['prp_aaaaaaaaaaaa'] },
            ADA.signingSecret as Hex
          )
        },
        422,
        'not-a-drawn-run'
      ],
      /* RED WHEN: a run is kept as anything but drawn: raised with no proposal named, settled, a draft naming a proposal, or a draft already paid. */
      [
        'raised, naming no proposal',
        'ada',
        { run: signRunFiling(CO, { ...sealed, status: 'proposed' }, ADA.signingSecret as Hex) },
        422,
        'not-a-drawn-run'
      ],
      [
        'settled',
        'ada',
        { run: signRunFiling(CO, { ...sealed, status: 'settled' }, ADA.signingSecret as Hex) },
        422,
        'not-a-drawn-run'
      ],
      [
        'a draft naming a proposal',
        'ada',
        { run: signRunFiling(CO, { ...sealed, proposalIds: ['prp_aaaaaaaaaaaa'] }, ADA.signingSecret as Hex) },
        422,
        'not-a-drawn-run'
      ],
      [
        'a draft already paid',
        'ada',
        { run: signRunFiling(CO, { ...sealed, settledAt: '2027-03-31T00:00:00.000Z' }, ADA.signingSecret as Hex) },
        422,
        'not-a-drawn-run'
      ],
      /* RED WHEN: a run is kept that the company's records do not name, for a second request to enter or never to. */
      ['sent without its entry', 'ada', { run: signRunFiling(CO, sealed, ADA.signingSecret as Hex) }, 422, 'no-entry']
    ];
    for (const [what, person, body, status, refused] of cases) {
      const r = await keep(person, body);
      expect(r.status, what).toBe(status);
      if (refused !== '') expect(bodyField(r.body, 'refused'), what).toBe(refused);
    }
    expect(await runsKept()).toBe(before);
    /* The service judges no change of the company's key.
     * RED WHEN: the service refuses a run sealed at a key epoch it does not hold for the company. */
    const atAnotherEpoch = signRunFiling(CO, { ...(await aDrawnRun()), keyEpoch: 7 }, ADA.signingSecret as Hex);
    expect((await keep('ada', withItsEntry(atAnotherEpoch))).status).toBe(201);
    expect(await runsKept()).toBe(before + 1);
    /* The run as Ada's seat signed it is kept once, and not twice. */
    const signed = signRunFiling(CO, sealed, ADA.signingSecret as Hex);
    expect((await keep('ada', withItsEntry(signed))).status).toBe(201);
    /* RED WHEN: a second run under a kept run's name replaces it, or is refused as anything but already kept. */
    const renamed = signRunFiling(CO, { ...(await aDrawnRun()), id: sealed.id }, ADA.signingSecret as Hex);
    const second = await keep('ada', withItsEntry(renamed));
    expect([second.status, bodyField(second.body, 'refused')]).toEqual([409, 'already-kept']);
    /* The same run sent again is answered as kept, as every write retried on the version it read is. */
    expect((await keep('ada', withItsEntry(signed))).status).toBe(201);
    expect(await runsKept()).toBe(before + 2);
    /* RED WHEN: somebody who is not a member of the company has a run kept. */
    expect((await keep('eve', withItsEntry(signed))).status).toBe(404);
    /* RED WHEN: a run is kept, or refused as anything but unread, while the company's directory cannot be read. */
    const another = signRunFiling(CO, await aDrawnRun(), ADA.signingSecret as Hex);
    directoryDown = true;
    const down = await keep('ada', withItsEntry(another));
    directoryDown = false;
    expect([down.status, String(bodyField(down.body, 'error'))]).toEqual([
      503,
      expect.stringMatching(/the indexer did not answer/u)
    ]);
    expect(await runsKept()).toBe(before + 2);
  });

  it("A RUN THE COMPANY'S RECORDS NAME AND THE SERVICE LEAVES OUT OF ITS LIST STOPS A NEW RUN BEING DRAWN, AND NOTHING IS KEPT", async () => {
    const before = await runsKept();
    const d = drawingOn(ADA);
    /* RED WHEN: a month already raised is drawn again because the service left its run out of the list. */
    await expect(
      drawRunHere({ ...d, records: { ...d.records, runs: async () => [] } }, { period: '2027-02' })
    ).rejects.toBeInstanceOf(RecordWithheld);
    expect(await runsKept()).toBe(before);
  });
});
