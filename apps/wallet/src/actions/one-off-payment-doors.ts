import { deviceVaultHoldings } from '../../../../packages/web-shared/src/device-vault-holdings.js';
import { type GovernedCallDoors } from '../../../../packages/web-shared/src/governed-call-on-device.js';
import { governedCallServiceThrough } from '../../../../packages/web-shared/src/governed-call-through-the-view.js';
import { HttpCompanyRecordStore, readsJoinedIn } from '../../../../packages/web-shared/src/http-sealed-pool-store.js';
import {
  browserChargesInFlight,
  browserInFlightRecords,
  browserPaymentsInFlight
} from '../../../../packages/web-shared/src/in-flight-in-this-browser.js';
import type { InFlightOpener } from '../../../../packages/web-shared/src/in-flight-on-this-device.js';
import { type OneOffRaiseDoors } from '../../../../packages/web-shared/src/one-off-raised-here.js';
import { signerMaterialOf } from '../../../../packages/web-shared/src/private-state.js';
import { type ChargeDoors } from '../../../../packages/web-shared/src/run-charged-here.js';
import type { CompanyRecordsHere } from '../../../../packages/web-shared/src/run-rebuilt-here.js';
import { coinsKeptOnThisDevice } from '../../../../packages/web-shared/src/vault-coins-kept-here.js';
import { seatHereIn, vaultNotesHere } from '../../../../packages/web-shared/src/vault-notes-here.js';
import { deviceRecordsFor, deviceSignerFrom, readersIn } from '../../../../packages/web-shared/src/vault-page-doors.js';
import { type PayoutDoors, wireOf } from '../../../../packages/web-shared/src/vault-payment-in-flight.js';
import { vaultServiceThrough } from '../../../../packages/web-shared/src/vault-service-through-the-view.js';
import { fromHex, type Hex, signingPublicKeyOf } from '../../../../src/core/crypto.js';
import { newProposalId } from '../../../../src/core/proposal-filing.js';
import { recordsKeypairFrom } from '../../../../src/midnight/company-nonce-secret.js';
import { SealedNotePool } from '../../../../src/midnight/vault-pool.js';
import { type CompanyReach, enteredFor } from './company-reach.js';
import { type CompanyRecordsInTheWallet, type PureCircuits } from './company-records-in-the-wallet.js';
import { type StepContext, StepRefused } from './definition.js';
import { handOverMarked } from './hand-over-in-the-wallet.js';
import { stopsFor } from './leaving-read-in-the-wallet.js';
import type { OneOffPaymentReach } from './one-off-payment.js';
import { rebuildDoorsIn } from './upkeep.js';
import { anchorDoorsIn, anchoredAtTheEnd } from './upkeep-anchor-doors.js';

/* The doors a one-off payment's steps charge, pay and raise through, built from this wallet's own reads. */

export const keptInTheWallet = (opener: InFlightOpener) => ({
  payments: browserPaymentsInFlight(opener),
  charges: browserChargesInFlight(opener),
  coins: coinsKeptOnThisDevice(browserInFlightRecords(), opener)
});

/**
 * Everything charging and paying out of the vault needs, from this wallet's own reads, with the calls that send the
 * charge, payment and merge (`handOverFor`), each marking `handed` once it hands a transaction over.
 */
export function payDoorsFor(
  ctx: StepContext,
  r: CompanyReach,
  reach: OneOffPaymentReach,
  handed: Handed = { over: false }
): PayoutDoors & ChargeDoors & { readonly paidYet: () => Promise<boolean | null> } {
  const person =
    ctx.person ??
    (() => {
      throw new StepRefused({ key: 'act.one-off-payment.why.no-person' });
    })();
  const me = deviceSignerFrom(r.leaf, r.companyKey, r.ownCopy);
  const opener = { signerId: me.signerId, wrappingSecret: me.wrappingSecret };
  const kept = (reach.kept ?? keptInTheWallet)(opener);
  const directory = r.judges.directoryHereFor(r.accountId, r.label, r.account, r.companyKeys, r.roster);
  const judge = r.judges.filingJudgeFor(r.accountId, r.label, r.account, r.companyKeys, r.roster);
  const base = vaultServiceThrough(r.stepView);
  return {
    sleep: (ms) => reach.pause(ms, ctx.signal),
    service: {
      ...base,
      payout: (vault, tx) => {
        handed.over = true;
        return base.payout(vault, tx);
      },
      payoutPublicly: (vault, tx) => {
        handed.over = true;
        return base.payoutPublicly(vault, tx);
      },
      merge: (vault, tx) => {
        handed.over = true;
        return base.merge(vault, tx);
      }
    },
    account: r.account,
    onChain: async () => ({ holders: await r.holders() }),
    builder: r.builder,
    indexer: async () => r.chain.indexer,
    me,
    myRecordsKey: recordsKeypairFrom(fromHex(r.companyKey)).publicKey as Hex,
    signers: readersIn(directory).signers,
    records: deviceRecordsFor(r.seat.signingSecret, judge, readsJoinedIn(r.stepView, stopsFor(r))),
    ...(kept.coins === undefined ? {} : { kept: kept.coins }),
    secretKeptHere: reach.secrets(person),
    inFlight: kept.payments,
    seatHere: () => seatHereIn(directory, r.seat.signingSecret),
    now: () => new Date(reach.now()),
    charge: (id, body) => {
      handed.over = true;
      return governedCallServiceThrough(r.stepView).charge!(id, body);
    },
    filer: signingPublicKeyOf(r.seat.signingSecret).toLowerCase() as Hex,
    chargesInFlight: kept.charges,
    paidYet: async () => null,
    handOver: handOverMarked(r.handOver, handed)
  };
}

/** Whether a step has handed a transaction to the page to send: a stop after that is never told as nothing sent. */
export interface Handed {
  over: boolean;
}

/**
 * The governed-call doors of this seat: the service's calls (each that hands a transaction over marks `handed`), this
 * wallet's builder, the chain read at one block by this wallet, and where each finished call goes (`handOverFor`).
 */
export const governedDoorsFor = (
  ctx: StepContext,
  r: CompanyReach,
  reach: OneOffPaymentReach,
  records: CompanyRecordsHere,
  handed: Handed = { over: false }
): GovernedCallDoors => {
  const service = governedCallServiceThrough(r.stepView);
  return {
    service: {
      ...service,
      file: (accountId, body) => {
        if (body.tx !== undefined) handed.over = true;
        return service.file!(accountId, body);
      },
      approve: (id, body) => {
        handed.over = true;
        return service.approve(id, body);
      },
      send: (id, body) => {
        handed.over = true;
        return service.send(id, body);
      }
    },
    builder: r.builder,
    material: signerMaterialOf(r.seat),
    accountId: r.accountId,
    records,
    leaves: r.judges.leavesFor(r.account),
    handOver: handOverMarked(r.handOver, handed),
    sleep: (ms) => reach.pause(ms, ctx.signal),
    ...(reach.waitMs === undefined ? {} : { waitMs: reach.waitMs }),
    ...(reach.everyMs === undefined ? {} : { everyMs: reach.everyMs })
  };
};

/**
 * The raise's doors: governed-call, the vault's holdings from this device's pool and the chain, the one-off's record
 * filed signed by this seat, and the anchor. A stale pool is filed again before the payment is fitted (`vaultNotesHere`).
 */
export function raiseDoorsFor(
  ctx: StepContext,
  r: CompanyReach,
  reach: OneOffPaymentReach,
  records: CompanyRecordsInTheWallet,
  pure: PureCircuits,
  handed: Handed = { over: false }
): OneOffRaiseDoors {
  const pay = payDoorsFor(ctx, r, reach);
  const judge = r.judges.filingJudgeFor(r.accountId, r.label, r.account, r.companyKeys, r.roster);
  const filing = new HttpCompanyRecordStore(r.accountId, readsJoinedIn(r.stepView), r.seat.signingSecret as Hex, judge);
  const pool = new SealedNotePool(
    pay.records('pool'),
    { signerId: pay.me.signerId, wrappingSecret: pay.me.wrappingSecret },
    pay.signers
  );
  return {
    ...governedDoorsFor(ctx, r, reach, records, handed),
    records,
    holdings: deviceVaultHoldings({
      chain: async (v) => r.builder.vaultOnChain({ vault: v, indexer: r.chain.indexer }),
      pool: async (v) => ((await pay.records('pool').get(v)) === null ? null : (await pool.load(v)).notes),
      heldCommitmentOf: async (v, note) => (await r.builder.commitments({ vault: v, coin: wireOf(note) })).held,
      paymentsFit: (notes, payments) =>
        r.builder.paymentsFit({
          notes: notes.map(wireOf),
          payments: payments.map((p) => ({ token: p.token, amount: p.amount.toString() }))
        }),
      fileAgain: async (v) => {
        const rebuilt = await vaultNotesHere(rebuildDoorsIn(ctx, r, { coins: () => pay.kept }), v);
        const cured = rebuilt.of === 'as-filed' || rebuilt.of === 'filed';
        return {
          answer: 'the-newest',
          said: cured ? [] : [...(rebuilt.leaver ?? []), ...rebuilt.said],
          ...(rebuilt.of === 'not-read' ? {} : { notes: rebuilt.notes })
        };
      }
    }),
    assets: records.registry!,
    oneOffFiling: { put: (rec) => filing.put(rec), served: async () => null },
    filing: { seat: r.leaf, keyEpoch: r.companyKeys.epoch, newId: () => newProposalId() },
    runs: {
      runPayload: pure.account.runPayload,
      proposalIdOf: pure.account.proposalIdOf,
      retrySaltOf: pure.account.retrySaltOf,
      noVault: pure.account.noVault
    },
    recorded: { entered: enteredFor(r), anchor: async () => anchoredAtTheEnd(await anchorDoorsIn(r)) },
    now: () => new Date(reach.now())
  };
}
