/**
 * A run raised by the one code that raises runs is made again the same on an approving device, from the company's records
 * with the compiled circuits, or every honest approval would be refused; the raised run is a fixed record beside this file.
 */

import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { pureCircuits } from '../../../contracts/managed/contract/index.js';
import { fromHex, type Hex, newSigningKeypair, toHex } from '../../../src/core/crypto.js';
import { signedFoundingState } from '../../../src/core/founding-state.js';
import { vouchedFreshOf } from '../../../src/midnight/record-tree.js';
import { aCompanyAsWritten, aFixtureRead } from '../../../src/testing/a-company-as-written.js';
import { aOneSeatDirectory, ONE_SEAT, ONE_SEATS_COMMITTEE } from '../../../src/testing/a-companys-records-read-here.js';
import { registryWithTestPrivateForms } from '../../../src/testing/assets.js';
import { noOneOffsHere } from '../../../src/testing/no-one-offs.js';
import { everyRunAndProposalEntered, roundsOnATestChain } from '../../../src/testing/record-tree-double.js';
import { runsFiledBy } from '../../../src/testing/runs-a-seat-filed.js';
import { vaultDetails } from '../../../src/testing/vault-details.js';
import { type CompanyRecordsHere, runRebuiltHere } from './run-rebuilt-here.js';
import { refuseWhatThisDeviceDidNotMake } from './what-this-device-made.js';

/** What the service wrote when it drew and raised the run, kept as it was. */
const wrote = aCompanyAsWritten
  .extend({
    payKey: z.string(),
    proposal: z.object({ id: z.string(), chainId: z.string(), digest: z.string() })
  })
  .parse(aFixtureRead(new URL('./a-run-the-service-raised-is-made-again-the-same-here.fixture.json', import.meta.url)));

describe('A RUN THE SERVICE RAISED', () => {
  it('IS MADE AGAIN THE SAME ON THE APPROVING DEVICE, AND ITS APPROVAL IS BUILT', async () => {
    const registry = registryWithTestPrivateForms();
    const { account, viewingKey, proposal } = wrote;
    /* The company's first state, as its founding seat would have signed it. */
    const founder = newSigningKeypair();
    const state = signedFoundingState(account, { keyEpoch: 0, sealed: wrote.sealedState }, founder.secret);
    const records: CompanyRecordsHere = everyRunAndProposalEntered(
      {
        oneOffs: noOneOffsHere(),
        directory: () => aOneSeatDirectory(account, 'ada', founder.publicKey),
        people: async () => ({
          people: wrote.people.map((person) => ({ person, version: 1, handedOver: true })),
          notBelieved: [],
          notPayable: []
        }),
        state: async (id) => (id === '0' ? state : null),
        runs: async () => runsFiledBy(wrote.runs, account, founder.secret),
        proposals: async () => wrote.proposals,
        /* Where each proposal stands, as the person's own wallet reads this file's chain. */
        roundsOnChain: roundsOnATestChain(async () => wrote.openProposals),
        registry,
        roundIdentity: pureCircuits,
        /* The person's own wallet reads nobody paid, the commitment to the pay-record key the service holds, and the proposal open. */
        payments: {
          paidOnceOf: pureCircuits.paidOnceOf,
          paidMovementOf: pureCircuits.paidMovementOf,
          read: async () => ({
            payKeyCommitment: toHex(pureCircuits.payKeyCommitmentOf(fromHex(wrote.payKey))),
            held: [],
            openRounds: [proposal.chainId.toLowerCase()],
            entries: 0
          })
        },
        policy: async () => ({ limitsByRole: {} })
        /* Founded on the chain by the founding seat, its first anchor holding the first state. */
      },
      account,
      [founder.secret],
      { seat: ONE_SEAT, signingSecret: founder.secret, records: [state], committee: [ONE_SEATS_COMMITTEE] }
    );
    const { made } = await runRebuiltHere(records, account, proposal.id, viewingKey);
    const payKey = wrote.payKey;
    const chain = {
      openProposals: { member: (id: Uint8Array) => toHex(id) === proposal.chainId },
      movements: { member: () => false },
      /* The pay-record key the company committed to: the one the service holds. */
      signerRoles: {
        member: (k: Uint8Array) => toHex(k) === toHex(pureCircuits.payKeyCommitmentKey()),
        lookup: () => pureCircuits.payKeyCommitmentOf(fromHex(payKey))
      }
    };
    const deps = {
      runPayload: pureCircuits.runPayload,
      vaultDetails,
      payKeyCommitmentOf: pureCircuits.payKeyCommitmentOf,
      retrySaltOf: pureCircuits.retrySaltOf
    };
    /* The service's raise seals no fresh half in its proposal, so no device approves it: a device's salt is always retrySaltOf.
     * RED WHEN: a run whose record does not say how its salt was made is approved. */
    expect(() =>
      refuseWhatThisDeviceDidNotMake(deps, { chainId: proposal.chainId, digest: proposal.digest, made }, chain)
    ).toThrow(/does not say how its salt was made/);
    /* What the run pays is made the same: given a salt made as a device makes one, the payload is the service's. */
    const vouched = { head: '1a'.repeat(32) as Hex, r: 'f8'.repeat(32) as Hex, checkedHere: true };
    const salt = toHex(pureCircuits.retrySaltOf(new Uint8Array(32), fromHex(vouchedFreshOf(vouched.head, vouched.r))));
    /* RED WHEN: the device makes any leaf, the month, the order or the payload other than the service raised it. */
    expect(() =>
      refuseWhatThisDeviceDidNotMake(
        deps,
        { chainId: proposal.chainId, digest: proposal.digest, salt, vouched, made },
        chain
      )
    ).not.toThrow();
    expect(made.facts.map((f) => f.amount)).toEqual([10000n, 10001n, 10002n]);
  });
});
