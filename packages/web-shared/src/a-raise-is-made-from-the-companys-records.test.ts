/**
 * What a raise is built from is made on the signer's device from the company's records (legs, payments, the raise's
 * order), compared against fixed values the payroll service held for the same proposals, kept beside this file.
 */

import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { pureCircuits } from '../../../contracts/managed/contract/index.js';
import {
  canonical,
  type Hex,
  newSigningKeypair,
  newSymmetricKey,
  parseCanonical,
  seal,
  type Sealed,
  toHex,
  unseal
} from '../../../src/core/crypto.js';
import { paymentChecked, paymentsOnTheWire } from '../../../src/core/device-raise.js';
import { openStateRecord, signedFoundingState } from '../../../src/core/founding-state.js';
import { paysCommitmentOf } from '../../../src/core/proposal-filing.js';
import { legFieldsOf, openSealedRun, proposalListOf, runLegOf } from '../../../src/core/run-legs.js';
import { openRecord, sealRecord } from '../../../src/core/sealed-records.js';
import type { SealedProposal, SealedRun } from '../../../src/core/types.js';
import { aCompanyAsWritten, aFixtureRead, aPaymentAsWritten } from '../../../src/testing/a-company-as-written.js';
import { aOneSeatDirectory, ONE_SEAT, ONE_SEATS_COMMITTEE } from '../../../src/testing/a-companys-records-read-here.js';
import { OTHER_TEST_TOKEN, registryWithTestPrivateForms, TEST_TOKEN } from '../../../src/testing/assets.js';
import { noOneOffsHere } from '../../../src/testing/no-one-offs.js';
import { everyRunAndProposalEntered, roundsOnATestChain } from '../../../src/testing/record-tree-double.js';
import { runsFiledBy } from '../../../src/testing/runs-a-seat-filed.js';
import type { RoundOnChain } from './governed-call-builder.js';
import {
  carryOrderHere,
  legPaymentsHere,
  legsHere,
  NotMadeHere,
  raiseOrderHere,
  retryOrderHere,
  retryPaymentsHere
} from './material-made-here.js';
import type { CompanyRecordsHere } from './run-rebuilt-here.js';

const hex = z.string();
/** A run's leg written down to be raised, with its recorded payments, the order the service would send and its legs; and
 * a run of two tokens drawn and not raised, with each payment the service would raise the first token's leg over. */
const wrote = z
  .object({
    writtenDown: aCompanyAsWritten.extend({
      runId: z.string(),
      proposalId: z.string(),
      recorded: z.array(aPaymentAsWritten),
      legs: z.unknown(),
      raiseOrder: z.object({
        proposalId: z.string(),
        chainId: hex,
        half: z.looseObject({ proposalSalt: hex }),
        run: z.object({ root: hex, payees: z.bigint(), opensAt: z.bigint(), closesAt: z.bigint(), vault: hex })
      })
    }),
    notRaised: aCompanyAsWritten.extend({ runId: z.string(), roster: z.array(aPaymentAsWritten) })
  })
  .parse(aFixtureRead(new URL('./a-raise-is-made-from-the-companys-records.fixture.json', import.meta.url)));

const VAULT = toHex(new Uint8Array(32).fill(0xa1));

/** A company the service made, three payees (and a fourth in another token, for the run not raised), one run drawn, and its records as a device reads them. */
const aCompany = (o: { writtenDown: boolean }) => {
  const w = o.writtenDown ? wrote.writtenDown : wrote.notRaised;
  const { account, viewingKey, runId } = w;
  const registry = registryWithTestPrivateForms();
  /* The company's asset blinding, which every signer opens from its state and keys a run's commitment to what it pays with. */
  const assetBlinding = openStateRecord({ sealed: w.sealedState }, viewingKey).blinding.assetBlinding;
  const hired = w.people;
  const proposalId = o.writtenDown ? wrote.writtenDown.proposalId : undefined;
  const founder = newSigningKeypair();
  const state = signedFoundingState(account, { keyEpoch: 0, sealed: w.sealedState }, founder.secret);
  const records = (over: Partial<CompanyRecordsHere> = {}): CompanyRecordsHere =>
    everyRunAndProposalEntered(
      {
        oneOffs: noOneOffsHere(),
        directory: () => aOneSeatDirectory(account, 'ada', founder.publicKey),
        people: async () => ({
          people: hired.map((person) => ({ person, version: 1, handedOver: true })),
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
        /* Nothing made here reads what the wallet says of payments, or the company's ceilings. */
        payments: {
          payKeyCircuits: pureCircuits,
          paidOnceOf: () => {
            throw new Error('not read here');
          },
          paidMovementOf: () => {
            throw new Error('not read here');
          },
          read: async () => {
            throw new Error('not read here');
          }
        },
        policy: async () => {
          throw new Error('not read here');
        },
        ...over
        /* Founded on the chain by the founding seat, its first anchor holding the first state. */
      },
      account,
      [founder.secret],
      { seat: ONE_SEAT, signingSecret: founder.secret, records: [state], committee: [ONE_SEATS_COMMITTEE] }
    );
  return {
    runs: w.runs,
    proposals: w.proposals,
    account,
    viewingKey,
    assetBlinding,
    runId,
    proposalId,
    records,
    hired,
    founder
  };
};

describe("WHAT A RAISE IS BUILT FROM, MADE HERE FROM THE COMPANY'S RECORDS", () => {
  it("A WRITTEN-DOWN LEG'S PAYMENTS AND ORDER ARE WHAT THE SERVICE WROTE DOWN", async () => {
    const c = aCompany({ writtenDown: true });
    const leg = runLegOf(TEST_TOKEN, 'shielded');
    /* What the service wrote down: the leg's own recorded payments. */
    const recorded = wrote.writtenDown.recorded;
    const service = wrote.writtenDown.raiseOrder;
    const payments = await legPaymentsHere(c.records(), c.account, c.runId, c.viewingKey);
    /* RED WHEN: the payments a device checks against its vault are not the ones the service will send. */
    expect(payments).toEqual({ ...legFieldsOf(leg), payments: paymentsOnTheWire(recorded.map(paymentChecked)) });
    /* RED WHEN: an address, a seed or anything but a kind, a token and an amount is made for a check that needs only those. */
    expect(payments.payments.every((p) => Object.keys(p).sort().join() === 'amount,kind,token')).toBe(true);
    const order = await raiseOrderHere(c.records(), c.account, c.runId, c.viewingKey);
    /* RED WHEN: any part of the order - the run, the account's half, the identity or the digest - is made other than written down. */
    expect(order).toEqual({
      proposalId: service.proposalId,
      chainId: service.chainId,
      order: {
        circuit: 'propose',
        run: {
          root: service.run.root,
          payees: service.run.payees.toString(),
          opensAt: service.run.opensAt.toString(),
          closesAt: service.run.closesAt.toString(),
          vault: service.run.vault
        },
        half: service.half,
        proposal: service.chainId
      },
      pays: c.proposals.find((p) => p.id === service.proposalId)!.pays
    });
    /* RED WHEN: the order carries anything but the proposal's own commitment, over exactly the payments checked, from its vault, under its salt and the company's asset blinding. */
    expect(order.pays).toBe(
      paysCommitmentOf(
        { vault: VAULT, asset: payments.asset, payments: payments.payments },
        service.half.proposalSalt,
        c.assetBlinding
      )
    );
    /* RED WHEN: a written-down leg is checked against the people as they are now rather than what was written down. */
    const doubted = c.records({
      people: async () => ({ ...(await c.records().people()), notBelieved: [c.hired[1]!.id] })
    });
    expect((await legPaymentsHere(doubted, c.account, c.runId, c.viewingKey)).payments).toEqual(payments.payments);
  });

  it('A LEG NOT YET RAISED PAYS WHAT THE DEVICE WORKS OUT FROM THE PEOPLE IT BELIEVES, THE SAME AS THE SERVICE', async () => {
    const c = aCompany({ writtenDown: false });
    /* What the service would raise the leg over: each person's payment from its own reading of the roster. */
    const roster = wrote.notRaised.roster;
    /* RED WHEN: a leg not raised is checked against anything but each believed person's payment. */
    expect(
      (await legPaymentsHere(c.records(), c.account, c.runId, c.viewingKey, { asset: TEST_TOKEN })).payments
    ).toEqual(paymentsOnTheWire(roster.map(paymentChecked)));
    /* RED WHEN: the leg asked for is not the leg made - a device then checks one token's payments and raises another's. */
    const other = await legPaymentsHere(c.records(), c.account, c.runId, c.viewingKey, { asset: OTHER_TEST_TOKEN });
    expect([other.asset, other.payments]).toEqual([
      OTHER_TEST_TOKEN,
      [{ kind: 'shielded', token: OTHER_TEST_TOKEN, amount: '700' }]
    ]);
    /* RED WHEN: a run of two legs is made for without saying which. */
    await expect(legPaymentsHere(c.records(), c.account, c.runId, c.viewingKey)).rejects.toThrow();
    /* RED WHEN: a run paying somebody this device does not believe is checked as one it would raise. */
    const doubted = c.records({
      people: async () => ({ ...(await c.records().people()), notBelieved: [c.hired[1]!.id] })
    });
    await expect(legPaymentsHere(doubted, c.account, c.runId, c.viewingKey, { asset: TEST_TOKEN })).rejects.toThrow(
      /does not believe their record/u
    );
    /* RED WHEN: a leg with nothing written down is handed an order to build. */
    await expect(raiseOrderHere(c.records(), c.account, c.runId, c.viewingKey, { asset: TEST_TOKEN })).rejects.toThrow(
      NotMadeHere
    );
  });

  it("THE LEGS ARE THE SERVICE'S LEGS, AND A RUN OF ANOTHER COMPANY OR A KEY THAT DOES NOT OPEN IT IS REFUSED", async () => {
    const c = aCompany({ writtenDown: true });
    const legs = await legsHere(c.records(), c.account, c.runId, c.viewingKey);
    /* RED WHEN: a leg is named, totalled or tied to its proposal other than the service does. */
    expect(legs).toEqual(wrote.writtenDown.legs);
    await expect(legsHere(c.records(), 'acc_other', c.runId, c.viewingKey)).rejects.toThrow(
      /records hold no payroll run by that name/u
    );
    await expect(legsHere(c.records(), c.account, c.runId, newSymmetricKey() as Hex)).rejects.toThrow(
      /cannot open this payroll run/u
    );
  });

  it("A PROPOSAL ALREADY SENT, OR WITHDRAWN, HAS NO ORDER TO BUILD; AND A PAGE WITHOUT THE COMPANY'S PROPOSALS MAKES NONE", async () => {
    const c = aCompany({ writtenDown: true });
    const rec = c.proposals.find((p) => p.id === c.proposalId)!;
    /* Where the proposal stands, as the person's own wallet reads the chain: held open, or closed by the call that withdrew it. */
    const chainSays = (round: RoundOnChain) => async (ids: readonly string[]) =>
      Object.fromEntries(ids.map((id) => [id.toLowerCase(), round]));
    const WITHDRAWN: RoundOnChain = {
      held: 'closed',
      approvals: 0,
      raisedAt: 1_800_000_000_000,
      txRef: 'ab'.repeat(32),
      closedBy: ['cancel']
    };
    const HELD: RoundOnChain = { held: 'open', approvals: 0, raisedAt: 1_800_000_000_000, txRef: 'ab'.repeat(32) };
    /* RED WHEN: a proposal the chain shows withdrawn is handed over to be built and sent. */
    await expect(
      raiseOrderHere(c.records({ roundsOnChain: chainSays(WITHDRAWN) }), c.account, c.runId, c.viewingKey)
    ).rejects.toThrow(/waiting to be sent/u);
    /* RED WHEN: a proposal the chain holds is handed over to be sent again. */
    await expect(
      raiseOrderHere(c.records({ roundsOnChain: chainSays(HELD) }), c.account, c.runId, c.viewingKey)
    ).rejects.toThrow(/waiting to be sent/u);
    /* RED WHEN: the service's word that a proposal the chain never held was withdrawn, or was raised, is believed - its proof may still be sent. */
    const servedSo = c.records({
      proposals: async () => [{ ...rec, status: 'cancelled' as const, raisedAt: '2026-10-07T00:00:00.000Z' }]
    });
    await expect(raiseOrderHere(servedSo, c.account, c.runId, c.viewingKey)).resolves.toMatchObject({
      proposalId: c.proposalId
    });
    /* RED WHEN: a proposal written down with no commitment to what it pays is handed over to be sent, with nothing to hold the send to. */
    const silent = c.records({ proposals: async () => [{ ...rec, pays: undefined }] });
    await expect(raiseOrderHere(silent, c.account, c.runId, c.viewingKey)).rejects.toThrow(
      /does not say what it pays/u
    );
    /* RED WHEN: a withdrawn proposal's payments are taken as the leg's, so the device checks what will never be sent. */
    const doubting = { people: async () => ({ ...(await c.records().people()), notBelieved: [c.hired[1]!.id] }) };
    const cancelled = c.records({ ...doubting, roundsOnChain: chainSays(WITHDRAWN) });
    await expect(legPaymentsHere(cancelled, c.account, c.runId, c.viewingKey)).rejects.toThrow(
      /does not believe their record/u
    );
    expect((await legPaymentsHere(c.records(doubting), c.account, c.runId, c.viewingKey)).payments).toHaveLength(3);
    /* A leg the run no longer names a proposal for, raised once and whose round may still be on chain: raised again as itself. */
    const sealed = c.runs.find((x) => x.id === c.runId)!;
    const run = openSealedRun(sealed, c.viewingKey);
    const { employees, totals, payout, skips, repeats } = run;
    const unnamed = {
      ...sealed,
      proposalIds: [],
      sealed: sealRecord(
        'payroll',
        c.account,
        { employees, totals, proposalIds: {}, payout, skips, repeats },
        c.viewingKey
      )
    };
    const earlier = (round: RoundOnChain) =>
      c.records({
        ...doubting,
        runs: async () => runsFiledBy([unnamed as SealedRun], c.account, c.founder.secret),
        roundsOnChain: chainSays(round)
      });
    /* RED WHEN: a leg whose earlier round may be on chain is checked against the people now, so raising it again raises another round. */
    expect((await legPaymentsHere(earlier(HELD), c.account, c.runId, c.viewingKey)).payments).toHaveLength(3);
    /* The leg's own round, which the chain never held: its proof may still be sent while its window is open, and nothing can pay against it after. */
    const NEVER: RoundOnChain = { held: 'never', approvals: 0 };
    const unheld = c.records({ ...doubting, roundsOnChain: chainSays(NEVER) });
    /* RED WHEN: a round the chain never held is taken as withdrawn while its window is still open. */
    expect((await legPaymentsHere(unheld, c.account, c.runId, c.viewingKey)).payments).toHaveLength(3);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Number(run.payout![runLegOf(TEST_TOKEN, 'shielded')]!.closesAt) * 1000);
    try {
      /* RED WHEN: a round the chain never held still decides what the leg pays once its window has closed. */
      await expect(legPaymentsHere(unheld, c.account, c.runId, c.viewingKey)).rejects.toThrow(
        /does not believe their record/u
      );
    } finally {
      vi.useRealTimers();
    }
    /* RED WHEN: an earlier round the chain shows withdrawn still decides what the leg pays. */
    await expect(legPaymentsHere(earlier(WITHDRAWN), c.account, c.runId, c.viewingKey)).rejects.toThrow(
      /does not believe their record/u
    );
    await expect(raiseOrderHere(c.records({ proposals: undefined }), c.account, c.runId, c.viewingKey)).rejects.toThrow(
      /cannot read the company's proposals/u
    );
  });
});

describe('WHAT A RETRY IS BUILT FROM, MADE HERE FROM THE LEG IT RETRIES', () => {
  /** The written-down run with a retry of its second and third people on the leg, as a retry is written onto it. */
  const withARetry = () => {
    const c = aCompany({ writtenDown: true });
    const sealed = c.runs.find((r) => r.id === c.runId)!;
    const run = openSealedRun(sealed, c.viewingKey);
    const leg = Object.keys(run.payout!)[0]! as keyof NonNullable<typeof run.payout>;
    const payout = run.payout![leg]!;
    /* The retry's own proposal, written down under its own identity and its own salt, beside the leg's. */
    const legRec = c.proposals.find((p) => p.id === c.proposalId)!;
    const envelope = openRecord<{ sealedPayload: Sealed } & Record<string, unknown>>(
      'proposals',
      c.account,
      legRec.sealed,
      c.viewingKey
    );
    const payload = parseCanonical<{ __change: Record<string, unknown> } & Record<string, unknown>>(
      unseal(envelope.sealedPayload, c.viewingKey)
    );
    const RETRY_SALT = '5c'.repeat(32);
    const retryRec: SealedProposal = {
      ...legRec,
      id: 'prp_retry',
      chainId: 'cd'.repeat(32) as Hex,
      pays: paysCommitmentOf(
        {
          vault: payout.vault,
          asset: legFieldsOf(leg).asset,
          payments: [2, 1].map((i) => paymentChecked(payout.facts[i]!))
        },
        RETRY_SALT,
        c.assetBlinding
      ),
      sealed: sealRecord(
        'proposals',
        c.account,
        {
          ...envelope,
          sealedPayload: seal(
            canonical({ ...payload, __change: { ...payload.__change, salt: RETRY_SALT } }),
            c.viewingKey
          )
        },
        c.viewingKey
      )
    };
    const retryId = retryRec.id;
    const retried = {
      ...run,
      payout: {
        [leg]: {
          ...payout,
          retries: [
            {
              originalIndices: [2, 1],
              root: payout.root,
              payees: payout.payees,
              opensAt: 5n,
              closesAt: 6n,
              vault: payout.vault,
              payKeyEpoch: payout.payKeyEpoch,
              leaves: [2, 1].map((i) => payout.leaves[i]!),
              proposalId: retryId,
              proposedBy: 's',
              at: 'now'
            }
          ]
        }
      }
    };
    const { employees, totals, proposalIds, payout: p, skips, repeats } = retried;
    const resealed = {
      ...sealed,
      proposalIds: proposalListOf({ proposalIds, payout: p }),
      sealed: sealRecord(
        'payroll',
        c.account,
        { employees, totals, proposalIds, payout: p, skips, repeats },
        c.viewingKey
      )
    };
    return {
      ...c,
      retryId,
      RETRY_SALT,
      payout,
      records: (over: Partial<CompanyRecordsHere> = {}) =>
        c.records({
          runs: async () => runsFiledBy([resealed], c.account, c.founder.secret),
          proposals: async () => [legRec, retryRec],
          ...over
        })
    };
  };

  it("A RETRY PAYS THE LEG'S RECORDED PAYMENT OF EACH PERSON IT NAMES, IN ITS ORDER, AND ITS ORDER IS THE RETRY'S OWN", async () => {
    const c = withARetry();
    const retry = await retryPaymentsHere(c.records(), c.account, c.runId, c.viewingKey, [2, 1]);
    /* RED WHEN: a retry is checked with the leg's payments, or in another order. */
    expect(retry.payments.map((x) => x.amount)).toEqual(
      [c.payout.facts[2]!.amount, c.payout.facts[1]!.amount].map(String)
    );
    const order = await retryOrderHere(c.records(), c.account, c.runId, c.viewingKey, c.retryId);
    /* RED WHEN: the retry's window or people are taken from anything but the retry as the leg records it. */
    expect([order.order.run.opensAt, order.order.run.closesAt, order.indices]).toEqual(['5', '6', [2, 1]]);
    /* RED WHEN: the retry is built under the leg's own proposal - its identity or its salt - rather than its own. */
    expect([order.proposalId, order.chainId, order.order.proposal, order.order.half.proposalSalt]).toEqual([
      'prp_retry',
      'cd'.repeat(32),
      'cd'.repeat(32),
      c.RETRY_SALT
    ]);
    /* RED WHEN: the retry's order carries anything but its own proposal's commitment, over exactly the retry's payments. */
    expect(order.pays).toBe(
      paysCommitmentOf(
        { vault: c.payout.vault, asset: retry.asset, payments: retry.payments },
        c.RETRY_SALT,
        c.assetBlinding
      )
    );
    for (const [why, indices] of [
      ['nobody', []],
      ['a person twice', [1, 1]],
      ['a person not on the leg', [3]],
      ['a position that is not one', [-1]]
    ] as const) {
      /* RED WHEN: a retry naming nobody, somebody twice or somebody not on the leg is checked as a retry. */
      await expect(retryPaymentsHere(c.records(), c.account, c.runId, c.viewingKey, [...indices]), why).rejects.toThrow(
        NotMadeHere
      );
    }
    /* RED WHEN: a retry this leg does not record is handed an order to build. */
    await expect(retryOrderHere(c.records(), c.account, c.runId, c.viewingKey, 'prp_none')).rejects.toThrow(
      /waiting to be sent/u
    );
    /* RED WHEN: a proposal written down and waiting, but not as a retry of this leg - the leg's own - is built as the retry. */
    await expect(retryOrderHere(c.records(), c.account, c.runId, c.viewingKey, c.proposalId!)).rejects.toThrow(
      /waiting to be sent/u
    );
  });
});

describe('WHAT CARRIES OUT A THRESHOLD CHANGE', () => {
  it('IS MADE FROM THE PROPOSAL AS THIS DEVICE OPENED IT, AND NOTHING ELSE IS CARRIED OUT FROM HERE', () => {
    const opened = { chainId: 'c1'.repeat(32), digest: '', vault: '', salt: 'a1'.repeat(32), summary: '' };
    /* RED WHEN: the threshold, the identity or the salt carried out is not the opened proposal's. */
    expect(carryOrderHere({ ...opened, governance: { kind: 'threshold', threshold: '2' } })).toEqual({
      circuit: 'setThreshold',
      threshold: '2',
      proposal: opened.chainId,
      proposalSalt: opened.salt
    });
    /* RED WHEN: an invitation is carried out by a signer's device, and not left for the person invited to take the seat. */
    expect(() =>
      carryOrderHere({
        ...opened,
        governance: { kind: 'add-signer', address: 'ad'.repeat(32), scope: '5c'.repeat(32) }
      })
    ).toThrow(/takes their seat from their own wallet/u);
    /* RED WHEN: a run or a vault adoption is carried out as if it were a threshold change. */
    expect(() => carryOrderHere(opened)).toThrow(NotMadeHere);
    expect(() => carryOrderHere({ ...opened, governance: { kind: 'adopt-vault', vault: 'cd'.repeat(32) } })).toThrow(
      NotMadeHere
    );
  });
});
