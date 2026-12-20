/**
 * An approved leg is paid from what the signer's device makes from the company's records: two companies as the payroll
 * service wrote them, kept beside this file, one's leg raised again here. Stand-ins are named where used.
 */

import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { pureCircuits } from '../../../contracts/managed/contract/index.js';
import {
  canonical,
  type Hex,
  newSigningKeypair,
  parseCanonical,
  seal,
  type Sealed,
  unseal
} from '../../../src/core/crypto.js';
import { signedFoundingState } from '../../../src/core/founding-state.js';
import { openSealedRun, sealedRunOf } from '../../../src/core/run-legs.js';
import { openRecord, sealRecord } from '../../../src/core/sealed-records.js';
import { payKeyCommitmentOf } from '../../../src/midnight/pay-key-commitment.js';
import { aCompanyAsWritten, aFixtureRead } from '../../../src/testing/a-company-as-written.js';
import { aOneSeatDirectory, ONE_SEAT, ONE_SEATS_COMMITTEE } from '../../../src/testing/a-companys-records-read-here.js';
import { aRunRaisedAgainHere } from '../../../src/testing/a-run-raised-again-here.js';
import { registryWithTestPrivateForms } from '../../../src/testing/assets.js';
import { noOneOffsHere } from '../../../src/testing/no-one-offs.js';
import { payingStateOf } from '../../../src/testing/payslips-of-a-run-drawn-here.js';
import {
  everyRunAndProposalEntered,
  heldServing,
  roundsOnATestChain
} from '../../../src/testing/record-tree-double.js';
import { runsFiledBy } from '../../../src/testing/runs-a-seat-filed.js';
import { vaultDetails } from '../../../src/testing/vault-details.js';
import { NotMadeHere } from './material-made-here.js';
import { type PaymentsHereDeps, paymentViewHere, privatePaymentsHere } from './payments-made-here.js';
import type { CompanyRecordsHere } from './run-rebuilt-here.js';

/** Two companies as the service wrote them: one whose proposal was sent, with what the ledger read of who is paid among its
 * leaves, its first leaf and the leg once that leaf reads paid; one never sent. */
const wrote = z
  .object({
    sent: aCompanyAsWritten.extend({
      runId: z.string(),
      paidAmong: z.object({ known: z.boolean(), paid: z.array(z.string()) }),
      firstLeaf: z.string(),
      view: z.unknown()
    }),
    unsent: aCompanyAsWritten.extend({ runId: z.string() })
  })
  .parse(aFixtureRead(new URL('./a-leg-is-paid-from-what-the-device-made.fixture.json', import.meta.url)));

/** The company as written, or with `again` its leg raised again here as a device raises one now. */
const aRaisedRun = async (o: { sent?: boolean; again?: boolean } = {}) => {
  const written = o.sent === false ? wrote.unsent : wrote.sent;
  const again = o.again === true ? aRunRaisedAgainHere(written, written.runId) : undefined;
  const w = { ...written, ...(again === undefined ? {} : again) };
  const { account, viewingKey } = w;
  const registry = registryWithTestPrivateForms();
  const founder = newSigningKeypair();
  const state = signedFoundingState(account, { keyEpoch: 0, sealed: w.sealedState }, founder.secret);
  const records: CompanyRecordsHere = {
    oneOffs: noOneOffsHere(),
    directory: async () => ({
      ...(await aOneSeatDirectory(account, 'ada', founder.publicKey)),
      records: await heldServing(account, {}, [])
    }),
    people: async () => ({
      people: w.people.map((person) => ({ person, version: 1, handedOver: true })),
      notBelieved: [],
      notPayable: []
    }),
    state: async (id) => (id === '0' ? state : null),
    runs: async () => runsFiledBy(w.runs, account, founder.secret),
    proposals: async () => w.proposals,
    /* Where each proposal stands, as the person's own wallet reads this file's chain. */
    roundsOnChain: roundsOnATestChain(async () => w.openProposals),
    registry,
    roundIdentity: pureCircuits,
    /* Paying reads the chain's pay key epochs and who is paid through the wallet, and not the company's ceilings. */
    payments: {
      payKeyCircuits: pureCircuits,
      paidOnceOf: pureCircuits.paidOnceOf,
      paidMovementOf: pureCircuits.paidMovementOf,
      read: async () => ({
        payKeyCommitments: [payKeyCommitmentOf(payingStateOf(w.sealedState, viewingKey as Hex).payKey)],
        payKeyLinks: ['00'.repeat(32)],
        payKeyWraps: [],
        held: [],
        heldBefore: [],
        openRounds: [],
        entries: 0
      })
    },
    policy: async () => {
      throw new Error('not read here');
    }
  };
  const deps: PaymentsHereDeps = {
    detailsOf: vaultDetails,
    runPayload: pureCircuits.runPayload,
    proposalIdOf: pureCircuits.proposalIdOf,
    /* Who is paid among the leg's leaves, as the ledger read it when the service handed the leg over. */
    paidAmong: async () => wrote.sent.paidAmong
  };
  /* Founded on the chain by the founding seat, its first anchor holding the first state. */
  const founded = { seat: ONE_SEAT, signingSecret: founder.secret, records: [state], committee: [ONE_SEATS_COMMITTEE] };
  return {
    runs: w.runs,
    proposals: w.proposals,
    account,
    viewingKey,
    runId: w.runId,
    records: everyRunAndProposalEntered(records, account, [founder.secret], founded),
    deps,
    founder: founder.secret,
    founded,
    again
  };
};

/** The company's records with the run's own record of its leg saying it was raised needing `required` approvals, filed again by its seat. */
const recordedNeeding = (c: Awaited<ReturnType<typeof aRaisedRun>>, required: bigint): CompanyRecordsHere => {
  const kept = c.runs.find((r) => r.id === c.runId)!;
  const opened = openSealedRun(kept, c.viewingKey);
  const leg = Object.keys(opened.payout!)[0] as keyof NonNullable<typeof opened.payout>;
  const barred = { ...opened, payout: { ...opened.payout, [leg]: { ...opened.payout![leg]!, required } } };
  const resealed = { ...kept, ...sealedRunOf(barred, c.viewingKey, kept.keyEpoch) };
  return everyRunAndProposalEntered(
    { ...c.records, runs: async () => runsFiledBy([resealed], c.account, c.founder) },
    c.account,
    [c.founder],
    c.founded
  );
};

describe('AN APPROVED LEG, PAID FROM WHAT THIS DEVICE MADE', () => {
  it("EVERY PAYEE'S PAYMENT IS WHAT THE RAISING DEVICE MADE FOR THE SAME LEG", async () => {
    const c = await aRaisedRun({ again: true });
    const made = await privatePaymentsHere(c.records, c.account, c.runId, c.viewingKey, c.deps);
    const { built, proposal } = c.again!;
    /* RED WHEN: any payee's leaf, nonce, blinding or amount, or the proposal they are paid against, is made otherwise. */
    expect([made.proposal, made.root]).toEqual([proposal.chainId, built.tree.root]);
    expect(made.payments.map((p) => [p.leaf, p.nonce, p.blinding, String(p.amount)])).toEqual(
      built.secrets.map((x, i) => [built.tree.leaves[i], x.nonce, x.blinding, String(built.facts[i]!.amount)])
    );
    expect(made.payments).toHaveLength(3);
  });

  it('A LEG WHOSE LEAVES DO NOT REBUILD THE PROPOSAL ITS SIGNERS APPROVED IS NOT OFFERED TO PAY', async () => {
    const c = await aRaisedRun({ again: true });
    /* RED WHEN: the identity the leaves rebuild is not compared with the one the chain opened the proposal under. */
    const otherSalt = {
      ...c.deps,
      proposalIdOf: (p: Uint8Array, v: Uint8Array) => pureCircuits.proposalIdOf(p, v, new Uint8Array(32).fill(7))
    };
    await expect(privatePaymentsHere(c.records, c.account, c.runId, c.viewingKey, otherSalt)).rejects.toThrow(
      /not the ones its signers approved/u
    );
    /* RED WHEN: the approvals a round's identity binds are not read from the run's own record, so a round raised with a bar is rebuilt as one without. */
    await expect(privatePaymentsHere(recordedNeeding(c, 2n), c.account, c.runId, c.viewingKey, c.deps)).rejects.toThrow(
      /not the ones its signers approved/u
    );
    /* RED WHEN: the paying device reads the approvals from the proposal's sealed payload rather than the run's record: a payload
     * saying otherwise changes nothing. */
    const rec = c.proposals[0]!;
    const envelope = openRecord<{ sealedPayload: Sealed } & Record<string, unknown>>(
      'proposals',
      c.account,
      rec.sealed,
      c.viewingKey
    );
    const payload = parseCanonical<Record<string, unknown>>(unseal(envelope.sealedPayload, c.viewingKey));
    const saysTwo = {
      ...rec,
      sealed: sealRecord(
        'proposals',
        c.account,
        { ...envelope, sealedPayload: seal(canonical({ ...payload, __required: 2n }), c.viewingKey) },
        c.viewingKey
      )
    };
    await expect(
      privatePaymentsHere({ ...c.records, proposals: async () => [saysTwo] }, c.account, c.runId, c.viewingKey, c.deps)
    ).resolves.toMatchObject({ proposal: rec.chainId });
    /* RED WHEN: a leg's payments are offered for a retry the leg does not record. */
    await expect(
      privatePaymentsHere(c.records, c.account, c.runId, c.viewingKey, c.deps, undefined, 'prp_none')
    ).rejects.toThrow(NotMadeHere);
  });

  it('A LEG NOT YET ON THE CHAIN HAS NOTHING TO PAY', async () => {
    /* Written down and never sent: no chain was seen to hold its round. */
    const c = await aRaisedRun({ sent: false });
    /* RED WHEN: a round no chain was seen to hold is handed to a vault to pay. */
    await expect(privatePaymentsHere(c.records, c.account, c.runId, c.viewingKey, c.deps)).rejects.toThrow(
      /no round on the chain a vault can pay yet/u
    );
    /* The service writes that the chain holds it, plain on its record and sealed inside it, as a record written before kept it. */
    const said = async () =>
      (await c.records.proposals!()).map((p) => ({
        ...p,
        raisedAt: '2026-10-09T00:00:00.000Z',
        sealed: sealRecord(
          'proposals',
          p.accountId,
          {
            ...openRecord<object>('proposals', p.accountId, p.sealed, c.viewingKey as Hex),
            raisedAt: '2026-10-09T00:00:00.000Z'
          },
          c.viewingKey as Hex
        )
      }));
    /* RED WHEN: when the chain first held a round is taken from anything the service wrote rather than from the chain. */
    await expect(
      privatePaymentsHere({ ...c.records, proposals: said }, c.account, c.runId, c.viewingKey, c.deps)
    ).rejects.toThrow(/no round on the chain a vault can pay yet/u);
  });

  it('WHO THE LEG HAS PAID IS READ OVER ITS OWN LEAVES, VERIFIED AGAINST THE PROPOSAL, AS THE SERVICE READ IT', async () => {
    const c = await aRaisedRun();
    /* A read of the chain that knows who is paid, and records the first payee paid. */
    const known = { known: true, paid: [wrote.sent.firstLeaf] };
    const view = await paymentViewHere(c.records, c.account, c.runId, c.viewingKey, {
      ...c.deps,
      paidAmong: async () => known
    });
    /* RED WHEN: the view is built over other leaves or another window, or without the proof its leaves are the proposal's. */
    expect(view).toEqual(wrote.sent.view);
    expect(view.answered && view.status.verified).toBe(true);
    /* RED WHEN: a view over leaves that do not rebuild the proposal is reported on at all. */
    const otherSalt = {
      ...c.deps,
      paidAmong: async () => known,
      proposalIdOf: (p: Uint8Array, v: Uint8Array) => pureCircuits.proposalIdOf(p, v, new Uint8Array(32).fill(7))
    };
    await expect(paymentViewHere(c.records, c.account, c.runId, c.viewingKey, otherSalt)).rejects.toThrow(
      /these are not that run's payees/u
    );
    /* RED WHEN: the view's proof is made at other approvals than the run's own record says its leg was raised needing. */
    await expect(
      paymentViewHere(recordedNeeding(c, 2n), c.account, c.runId, c.viewingKey, {
        ...c.deps,
        paidAmong: async () => known
      })
    ).rejects.toThrow(/these are not that run's payees/u);
  });
});
