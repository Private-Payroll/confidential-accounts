/** How a one-off payment's steps charge, pay and raise from this wallet's own reads. */
import { NETWORK } from 'midnight-identity/network';
import type { ActIntent } from 'midnight-identity/profile/request';
import { fromHex, type Hex } from 'vaults-core/core/crypto.js';
import { newProposalId } from 'vaults-core/core/proposal-filing.js';
import { recordsKeypairFrom } from 'vaults-core/midnight/company-nonce-secret.js';
import { companyProverHere } from 'vaults-web-shared/company-prover-here.js';
import { deviceVaultHoldings } from 'vaults-web-shared/device-vault-holdings.js';
import { type GovernedCallDoors } from 'vaults-web-shared/governed-call-on-device.js';
import { governedCallServiceThrough } from 'vaults-web-shared/governed-call-through-the-view.js';
import { HttpCompanyRecordStore } from 'vaults-web-shared/http-company-record-store.js';
import { openerFrom } from 'vaults-web-shared/in-flight-on-this-device.js';
import { type OneOffRaiseDoors } from 'vaults-web-shared/one-off-raised-here.js';
import { oneOffsRaised } from 'vaults-web-shared/one-off-under-way.js';
import { type PaymentsProving, paymentsProving } from 'vaults-web-shared/payment-proved-where-chosen.js';
import { signerMaterialOf } from 'vaults-web-shared/private-state.js';
import { wasSentNothing } from 'vaults-web-shared/proof-server-failed.js';
import { type ChargeDoors, chargesInFlight } from 'vaults-web-shared/run-charged-here.js';
import type { CompanyRecordsHere } from 'vaults-web-shared/run-rebuilt-here.js';
import { readsJoinedIn } from 'vaults-web-shared/sealed-store-reach.js';
import { coinsKeptOnThisDevice } from 'vaults-web-shared/vault-coins-kept-here.js';
import { seatHereIn, vaultNotesHere } from 'vaults-web-shared/vault-notes-here.js';
import { deviceSignerFrom, readersIn } from 'vaults-web-shared/vault-page-doors.js';
import { paymentsInFlight, type PayoutDoors, wireOf } from 'vaults-web-shared/vault-payment-in-flight.js';
import { settlePaymentInFlight } from 'vaults-web-shared/vault-payment-settled.js';
import { poolOf } from 'vaults-web-shared/vault-record-opened.js';
import { deviceRecordsFor } from 'vaults-web-shared/vault-records-filed-here.js';
import { vaultServiceThrough } from 'vaults-web-shared/vault-service-through-the-view.js';

import { provingKeysMissing } from '../chain/proving-keys-served.js';
import { chainTimeOf } from './chain-time.js';
import { enteredFor } from './company-doors-of-the-step.js';
import { type CompanyReach } from './company-reach.js';
import { type CompanyRecordsInTheWallet, type PureCircuits } from './company-records-in-the-wallet.js';
import { type ShownLine, type StepContext, StepRefused } from './definition.js';
import { type Handed, handOverMarked } from './hand-over-in-the-wallet.js';
import { stopsFor } from './leaving-read-in-the-wallet.js';
import type { OneOffPaymentReach } from './one-off-payment.js';
import { rebuildDoorsIn } from './upkeep.js';
import { anchorDoorsIn, anchoredAtTheEnd } from './upkeep-anchor-doors.js';
import { vaultSecretsKeptFor } from './vault-secret-kept.js';

/* The doors a one-off payment's steps charge, pay and raise through, built from this wallet's own reads. */

/** Where an act keeps the person's payments and charges on their way, the one-offs they raised and the coins believed. */
const keptFor = (r: CompanyReach) => {
  const me = openerFrom(r.companyKey);
  return {
    payments: paymentsInFlight(r.onDevice, me),
    charges: chargesInFlight(r.onDevice, me),
    oneOffs: oneOffsRaised(r.onDevice, me),
    coins: coinsKeptOnThisDevice(r.onDevice, me)
  };
};

/** The field a page's box sets for one press: its payments are proved on this device, whatever the company chose. */
const saidThisDevice = (intent: ActIntent): boolean => intent.fields['provedOn'] === 'device';

/** The line saying the person ticked the page's box, else what a service is given if the company chose one: which is read only once the wallet is open. */
export const provedOnShown = (intent: ActIntent): readonly ShownLine[] =>
  saidThisDevice(intent)
    ? [{ key: 'act.prove-here.shown', from: 'page' }]
    : [{ key: 'act.prove-here.shown-company', from: 'action' }];

/** Where this step's payments are proved: on this device when the person said so, else where the company chose. */
const provingFor = (ctx: StepContext, r: CompanyReach, reach: OneOffPaymentReach): PaymentsProving =>
  paymentsProving({
    onThisDevice: saidThisDevice(ctx.intent),
    chosen: async () => (await companyProverHere(r)).inForce?.choice ?? null,
    network: reach.network ?? NETWORK,
    ...(reach.proverAnswers === undefined ? {} : { answers: reach.proverAnswers }),
    ask: async ({ service, why }) =>
      (await ctx.proveHereInstead?.([
        { key: `act.prove-here.${why}`, values: { service } },
        ...(wasSentNothing(why)
          ? []
          : [{ key: 'act.prove-here.nothing-sent-here' }, { key: 'act.prove-here.may-still-send' }]),
        { key: 'act.prove-here.yes' }
      ])) ?? false,
    heldByAService: (notSentHere) => {
      ctx.heldByAService?.(notSentHere);
      ctx.tell({ heldByAService: notSentHere === null ? 0 : 1 });
    },
    working: (service) => ctx.doing?.(service === null ? null : { provingAt: service }),
    signal: ctx.signal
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
): PayoutDoors & ChargeDoors {
  const person =
    ctx.person ??
    (() => {
      throw new StepRefused({ key: 'act.one-off-payment.why.no-person' });
    })();
  const me = deviceSignerFrom(r.leaf, r.companyKey, r.ownCopy);
  const kept = keptFor(r);
  const directory = r.judges.directoryHereFor(r.accountId, r.label, r.account, r.companyKeys, r.roster);
  const judge = r.judges.filingJudgeFor(r.accountId, r.label, r.account, r.companyKeys, r.roster);
  return {
    sleep: (ms) => reach.pause(ms, ctx.signal),
    service: vaultServiceThrough(r.stepView),
    account: r.account,
    onChain: async () => ({ holders: await r.holders() }),
    builder: r.builder,
    indexer: async () => r.chain.indexer,
    me,
    myRecordsKey: recordsKeypairFrom(fromHex(r.companyKey)).publicKey as Hex,
    signers: readersIn(directory).signers,
    records: deviceRecordsFor(r.seat.signingSecret, judge, readsJoinedIn(r.stepView, stopsFor(r))),
    kept: kept.coins,
    secretKeptHere: vaultSecretsKeptFor(r.onDevice, person),
    inFlight: kept.payments,
    seatHere: () => seatHereIn(directory, r.seat.signingSecret),
    now: () => new Date(reach.now()),
    chargesInFlight: kept.charges,
    provingKeysMissing,
    proving: provingFor(ctx, r, reach),
    handOver: handOverMarked(r.handOver, handed)
  };
}

/** Settles a payment out of `vault` this wallet still keeps, by what the chain shows, where a press finds its payment made
 * already: a window that closed as the payment landed left it kept, and nothing else is sent. */
export async function keptPaymentSettled(
  ctx: StepContext,
  r: CompanyReach,
  reach: OneOffPaymentReach,
  vault: Hex
): Promise<void> {
  await settlePaymentInFlight(payDoorsFor(ctx, r, reach), vault).catch(() => {
    /* It stays kept: the vault's next payment or its retire settles it, and this press still says the payment was made. */
  });
}

/**
 * The governed-call doors of this seat: the service's calls, this wallet's builder, the chain read at one block by this
 * wallet, and where each finished call goes (`handOverFor`), marking `handed` once it hands one over.
 */
export const governedDoorsFor = (
  ctx: StepContext,
  r: CompanyReach,
  reach: OneOffPaymentReach,
  records: CompanyRecordsHere,
  handed: Handed = { over: false }
): GovernedCallDoors => {
  return {
    service: governedCallServiceThrough(r.stepView),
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
  const kept = keptFor(r);
  const judge = r.judges.filingJudgeFor(r.accountId, r.label, r.account, r.companyKeys, r.roster);
  const filing = new HttpCompanyRecordStore(
    r.accountId,
    readsJoinedIn(r.stepView, stopsFor(r)),
    r.seat.signingSecret as Hex,
    judge
  );
  const pool = poolOf(pay);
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
        const rebuilt = await vaultNotesHere(rebuildDoorsIn(ctx, r), v);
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
    now: () => new Date(reach.now()),
    chainTime: chainTimeOf(r),
    raised: kept.oneOffs
  };
}
