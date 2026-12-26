/**
 * A payee's code naming an address on another network is not admitted: the person stays waiting, since an address means
 * something on one network only. Over real HTTP, with the person invited and accepted on devices.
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
import { admitHere, type PeopleDevice, readPeopleHere } from 'vaults-web-shared/people-on-device.js';
import { signedClaimRefusal } from 'vaults-web-shared/signed-claim-refusal.js';
import { listsOver, writesOver } from 'vaults-web-shared/testing/writes-over-a-send.js';

import { theNetwork } from '../network-setting.js';
import {
  ACME,
  acmeDirectory,
  aCompanyOfTwoSeats,
  ADA,
  fromAda,
  LABEL,
  ORIGIN,
  type Seat,
  sendAs
} from './a-company-of-two-seats.test-support.js';

aCompanyOfTwoSeats();

const NETWORK = theNetwork();
const ELSEWHERE = NETWORK === 'preprod' ? 'preview' : 'preprod';
const addressOf = (n: number, network = NETWORK) =>
  payeeFor(n.toString(16).padStart(2, '0').repeat(32), network).bech32;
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

const accepted = async (n: number, network = NETWORK) => {
  const slip = newWrappingKeypair();
  const code: JoinCode = signJoinCode(identityFromSecret(new Uint8Array(32).fill(n)), LABEL, `usr_${n}`, {
    kind: 'payee',
    address: addressOf(n, network),
    payslipKey: slip.publicKey
  });
  const made = await inviteHere(ACME, ADA, 'employee', pay(n), ORIGIN, writesOver(fromAda));
  const taken = await acceptAsPayeeHere(await openInvitationHere(made.link, sendAs(null)), code, sendAs(`usr_${n}`));
  return { id: made.person!, fingerprint: taken.fingerprint };
};

const waiting = async (id: string) => (await readPeopleHere(peopleOn(ADA))).people.find((p) => p.person.id === id)!;

describe("A PAYEE'S CODE ON A SIGNER'S DEVICE", () => {
  it('is not admitted when its address is for another network, and is when it is for this one', async () => {
    const elsewhere = await accepted(85, ELSEWHERE);
    /* RED WHEN: a person is admitted at an address on another network than the company's. */
    await expect(admitHere(peopleOn(ADA), await waiting(elsewhere.id), elsewhere.fingerprint)).rejects.toThrow(
      /not one money can be sent to on this network/u
    );
    expect((await waiting(elsewhere.id)).person.status).not.toBe('active');

    const here = await accepted(86);
    expect((await admitHere(peopleOn(ADA), await waiting(here.id), here.fingerprint)).status).toBe('active');
  });
});
