/**
 * A month typed another way is the same month when a run is drawn on a device: kept, slipped and refused twice as the one
 * spelling the chain records; a period naming no month is refused. Over real HTTP; the chain's read is the test's.
 */
import { describe, expect, it, vi } from 'vitest';

import { TEST_NETWORK_COLOUR } from '../testing/a-test-network.js';
vi.mock('midnight-identity/network', async (original) =>
  (await import('../testing/a-test-network.js')).aBuildForTheTestNetwork(original)
);
import { identityFromSecret } from 'midnight-identity';
import { type JoinCode, signJoinCode } from 'midnight-identity/profile/join-code';
import { pureCircuits } from 'vaults-contracts/account';
import { type Hex, newWrappingKeypair, parseCanonical, unseal, unwrapKey } from 'vaults-core/core/crypto.js';
import { signRunFiling } from 'vaults-core/core/run-filing.js';
import { openSealedRun } from 'vaults-core/core/run-legs.js';
import { bodyField } from 'vaults-core/testing/answer-body.js';
import { payeeFor } from 'vaults-core/testing/payees.js';
import type { RoundOnChain } from 'vaults-web-shared/governed-call-builder.js';
import { inviteHere } from 'vaults-web-shared/invitation-on-device.js';
import { type InvitingCompany } from 'vaults-web-shared/invitation-refusals.js';
import { acceptAsPayeeHere, openInvitationHere } from 'vaults-web-shared/invitation-taken-on-device.js';
import { admitHere, type PeopleDevice, readPeopleHere } from 'vaults-web-shared/people-on-device.js';
import { drawRunHere, type RunDrawDoors, RunNotDrawnHere } from 'vaults-web-shared/run-drawn-here.js';
import { signedClaimRefusal } from 'vaults-web-shared/signed-claim-refusal.js';
import { listsOver, viewOver, writesOver } from 'vaults-web-shared/testing/writes-over-a-send.js';

import { theNetwork } from '../network-setting.js';
import { aServiceMethodOf } from '../testing/a-service-method.js';
import {
  ACME,
  acmeDirectory,
  aCompanyOfTwoSeats,
  ADA,
  ADDRESS,
  CO,
  fromAda,
  keptNow,
  KEY,
  LABEL,
  ORIGIN,
  readCompany,
  type Seat,
  sendAs,
  store
} from './a-company-of-two-seats.test-support.js';
import { runRoutes } from './run-routes.js';

aCompanyOfTwoSeats((app, deps) => {
  app.use(
    runRoutes({
      signedIn: deps.signedIn,
      member: deps.member,
      store: store(),
      wiring: () => 'simulated',
      directoryOf: deps.directoryOf
    })
  );
});

const NETWORK = theNetwork();
const addressOf = (n: number) => payeeFor(n.toString(16).padStart(2, '0').repeat(32), NETWORK).bech32;
const pay = (n: number) => ({
  name: `Payee ${n}`,
  email: `payee${n}@acme.co`,
  title: 'Engineer',
  asset: TEST_NETWORK_COLOUR,
  baseAmount: 500000n + BigInt(n),
  classification: 'full-time' as const,
  startDate: '2026-01-01'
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

const aPayee = async (n: number) => {
  const slip = newWrappingKeypair();
  const code: JoinCode = signJoinCode(identityFromSecret(new Uint8Array(32).fill(n)), LABEL, `usr_${n}`, {
    kind: 'payee',
    address: addressOf(n),
    payslipKey: slip.publicKey
  });
  const made = await inviteHere(ACME, ADA, 'employee', pay(n), ORIGIN, writesOver(fromAda));
  const accepted = await acceptAsPayeeHere(await openInvitationHere(made.link, sendAs(null)), code, sendAs(`usr_${n}`));
  const here = (await readPeopleHere(peopleOn(ADA))).people.find((p) => p.person.id === made.person)!;
  await admitHere(peopleOn(ADA), here, accepted.fingerprint);
  return { id: made.person!, slip };
};

const serviceOf =
  (s: Seat) =>
  async (path: string, init?: RequestInit): Promise<unknown> => {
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

const onChain = new Map<string, RoundOnChain>();
const drawingOn = (s: Seat): RunDrawDoors => ({
  view: viewOver(serviceOf(s), CO),
  accountId: CO,
  viewingKey: KEY,
  keyEpoch: 0,
  signingSecret: s.signingSecret as Hex,
  company: { account: ADDRESS, label: LABEL },
  records: {
    people: () => readPeopleHere(peopleOn(s)),
    runs: () => readCompany((r) => r.listRuns()),
    proposals: () => readCompany((r) => r.listProposals()),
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
const runsKept = async () => (await readCompany((r) => r.listRuns())).length;

const raisedAsARaiseLeavesIt = async (id: string): Promise<void> => {
  const refiled = signRunFiling(
    CO,
    { ...(await readCompany((r) => r.getRun(id)))!, status: 'proposed' },
    ADA.signingSecret as Hex
  );
  await keptNow.run(refiled);
  await ADA.entered.enter([{ store: 'run', run: refiled }]);
};

describe("A MONTH TYPED ANOTHER WAY, ON A SIGNER'S DEVICE", () => {
  it('is drawn and kept as the one month it names, and a second run for it is refused however it is typed once the first is raised', async () => {
    const one = await aPayee(81);
    const run = await drawRunHere(drawingOn(ADA), { period: ' 2027-3 ' });
    const kept = openSealedRun((await readCompany((r) => r.getRun(run.id)))!, KEY);
    /* RED WHEN: the run keeps the month as it was typed rather than as the month it names. */
    expect(kept.period).toBe('2027-03');
    const at = kept.employees.find((e) => e.id === one.id)!.slip!;
    const slip = (await readCompany((r) => r.getRun(run.id)))!.payslips[at]!;
    expect(parseCanonical<{ period: string }>(unseal(slip.slip, unwrapKey(slip.wrapped, one.slip.secret))).period).toBe(
      '2027-03'
    );

    await raisedAsARaiseLeavesIt(run.id);
    const before = await runsKept();
    for (const typed of ['2027-03', '2027-3', ' 2027-03']) {
      /* RED WHEN: a month typed another way is a way round the refusal of a second run for it. */
      await expect(drawRunHere(drawingOn(ADA), { period: typed })).rejects.toThrow(/a run for 2027-03 already exists/u);
    }
    expect(await runsKept()).toBe(before);
  });

  it('refuses a period that names no month, and keeps nothing', async () => {
    await aPayee(82);
    const before = await runsKept();
    for (const typed of ['2027-13', '2027-00', 'March 2027', '2027', '']) {
      /* RED WHEN: a run is drawn for a period the chain could not record as a month. */
      await expect(drawRunHere(drawingOn(ADA), { period: typed })).rejects.toBeInstanceOf(RunNotDrawnHere);
    }
    expect(await runsKept()).toBe(before);
  });
});
