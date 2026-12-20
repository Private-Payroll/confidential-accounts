/**
 * A run raised as a device raises one is made again the same on an approving device, from the company's records with the
 * compiled circuits, or every honest approval would be refused; the company is a fixed record beside this file.
 */

import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { pureCircuits } from '../../../contracts/managed/contract/index.js';
import { fromHex, type Hex, newSigningKeypair, toHex } from '../../../src/core/crypto.js';
import { signedFoundingState } from '../../../src/core/founding-state.js';
import { vouchedFreshOf } from '../../../src/midnight/record-tree.js';
import { aCompanyAsWritten, aFixtureRead } from '../../../src/testing/a-company-as-written.js';
import { aOneSeatDirectory, ONE_SEAT, ONE_SEATS_COMMITTEE } from '../../../src/testing/a-companys-records-read-here.js';
import { aRunRaisedAgainHere } from '../../../src/testing/a-run-raised-again-here.js';
import {
  anAccountLedger,
  payKeyEpochsOf
} from '../../../src/testing/an-account-ledger-answering-only-what-a-test-hands-it.js';
import { registryWithTestPrivateForms } from '../../../src/testing/assets.js';
import { noOneOffsHere } from '../../../src/testing/no-one-offs.js';
import { everyRunAndProposalEntered, roundsOnATestChain } from '../../../src/testing/record-tree-double.js';
import { runsFiledBy } from '../../../src/testing/runs-a-seat-filed.js';
import { vaultDetails } from '../../../src/testing/vault-details.js';
import { type CompanyRecordsHere, runRebuiltHere } from './run-rebuilt-here.js';
import { refuseWhatThisDeviceDidNotMake } from './what-this-device-made.js';

/** What the service wrote when it drew and raised the run, kept as it was; its leg is raised again here. */
const wrote = aCompanyAsWritten
  .extend({ proposal: z.object({ id: z.string() }) })
  .parse(aFixtureRead(new URL('./a-run-the-service-raised-is-made-again-the-same-here.fixture.json', import.meta.url)));

describe('A RUN RAISED AS A DEVICE RAISES ONE', () => {
  it('IS MADE AGAIN THE SAME ON THE APPROVING DEVICE, AND ITS APPROVAL IS BUILT', async () => {
    const registry = registryWithTestPrivateForms();
    const { account, viewingKey } = wrote;
    const again = aRunRaisedAgainHere(wrote, wrote.runs.find((r) => r.proposalIds?.includes(wrote.proposal.id))!.id);
    const { proposal } = again;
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
        runs: async () => runsFiledBy(again.runs, account, founder.secret),
        proposals: async () => again.proposals,
        /* Where each proposal stands, as the person's own wallet reads this file's chain. */
        roundsOnChain: roundsOnATestChain(async () => again.openProposals),
        registry,
        roundIdentity: pureCircuits,
        /* The person's own wallet reads nobody paid, the chain's one pay key epoch, and the proposal open. */
        payments: {
          payKeyCircuits: pureCircuits,
          paidOnceOf: pureCircuits.paidOnceOf,
          paidMovementOf: pureCircuits.paidMovementOf,
          read: async () => ({
            payKeyCommitments: [toHex(pureCircuits.payKeyCommitmentOf(fromHex(again.payKey)))],
            payKeyLinks: ['00'.repeat(32)],
            payKeyWraps: [],
            held: [],
            heldBefore: [],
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
    const chain = anAccountLedger({
      proposals: { member: (id: Uint8Array) => toHex(id) === proposal.chainId },
      movements: { member: () => false },
      payKeyEpochs: payKeyEpochsOf([toHex(pureCircuits.payKeyCommitmentOf(fromHex(again.payKey)))])
    });
    const deps = {
      runPayload: pureCircuits.runPayload,
      vaultDetails,
      payKeyCommitmentOf: pureCircuits.payKeyCommitmentOf,
      retrySaltOf: pureCircuits.retrySaltOf
    };
    /* RED WHEN: a run whose record does not say how its salt was made is approved. */
    expect(() =>
      refuseWhatThisDeviceDidNotMake(deps, { chainId: proposal.chainId, digest: proposal.digest, made }, chain)
    ).toThrow(/does not say how its salt was made/);
    /* What the run pays is made the same: given a salt made as a device makes one, the payload is the raise's. */
    const vouched = { head: '1a'.repeat(32) as Hex, r: 'f8'.repeat(32) as Hex, checkedHere: true };
    const salt = toHex(pureCircuits.retrySaltOf(new Uint8Array(32), fromHex(vouchedFreshOf(vouched.head, vouched.r))));
    /* RED WHEN: the approving device makes any leaf, the month, the order or the payload other than the raise made it. */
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
