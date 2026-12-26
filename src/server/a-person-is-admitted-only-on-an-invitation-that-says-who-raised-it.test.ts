/**
 * A person is admitted only on an invitation that names the signer who raised it, since admitting sets where their pay goes;
 * otherwise they stay waiting until it does. Over real HTTP, with the person invited and accepted on devices.
 */
import { describe, expect, it, vi } from 'vitest';

import { TEST_NETWORK_COLOUR } from '../testing/a-test-network.js';
vi.mock('midnight-identity/network', async (original) =>
  (await import('../testing/a-test-network.js')).aBuildForTheTestNetwork(original)
);
import { identityFromSecret } from 'midnight-identity';
import { type JoinCode, signJoinCode } from 'midnight-identity/profile/join-code';
import { newWrappingKeypair } from 'vaults-core/core/crypto.js';
import { payeeFor } from 'vaults-core/testing/payees.js';
import { inviteHere } from 'vaults-web-shared/invitation-on-device.js';
import { type InvitingCompany } from 'vaults-web-shared/invitation-refusals.js';
import { acceptAsPayeeHere, openInvitationHere } from 'vaults-web-shared/invitation-taken-on-device.js';
import { admitHere, type PeopleDevice, PersonNotChanged, readPeopleHere } from 'vaults-web-shared/people-on-device.js';
import { signedClaimRefusal } from 'vaults-web-shared/signed-claim-refusal.js';
import { listsOver, writesOver } from 'vaults-web-shared/testing/writes-over-a-send.js';

import { theNetwork } from '../network-setting.js';
import {
  ACME,
  acmeDirectory,
  aCompanyOfTwoSeats,
  ADA,
  fromAda,
  keptNow,
  LABEL,
  ORIGIN,
  readCompany,
  type Seat,
  sendAs
} from './a-company-of-two-seats.test-support.js';

aCompanyOfTwoSeats();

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

const accepted = async (n: number) => {
  const slip = newWrappingKeypair();
  const code: JoinCode = signJoinCode(identityFromSecret(new Uint8Array(32).fill(n)), LABEL, `usr_${n}`, {
    kind: 'payee',
    address: addressOf(n),
    payslipKey: slip.publicKey
  });
  const made = await inviteHere(ACME, ADA, 'employee', pay(n), ORIGIN, writesOver(fromAda));
  const taken = await acceptAsPayeeHere(await openInvitationHere(made.link, sendAs(null)), code, sendAs(`usr_${n}`));
  return { id: made.person!, fingerprint: taken.fingerprint };
};

const waiting = async (id: string) => (await readPeopleHere(peopleOn(ADA))).people.find((p) => p.person.id === id)!;
const inviteOf = async (id: string) => (await readCompany((r) => r.listInvites())).find((i) => i.subjectId === id)!;

describe("A PERSON IS ADMITTED ON A SIGNER'S DEVICE", () => {
  it('only on an invitation that names the signer who raised it', async () => {
    const person = await accepted(84);
    const invite = await inviteOf(person.id);
    const { createdBy: _raisedBy, ...namingNobody } = invite;
    await keptNow.invite(namingNobody);
    /* RED WHEN: a person is admitted on an invitation that says nothing of who raised it. */
    await expect(admitHere(peopleOn(ADA), await waiting(person.id), person.fingerprint)).rejects.toBeInstanceOf(
      PersonNotChanged
    );
    expect((await waiting(person.id)).person.status).not.toBe('active');

    await keptNow.invite(invite);
    expect((await admitHere(peopleOn(ADA), await waiting(person.id), person.fingerprint)).status).toBe('active');
  });
});
