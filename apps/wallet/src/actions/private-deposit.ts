/** A private deposit, made whole in the wallet: built, proved, paid, sent, and recorded once the chain shows it. */
import type { ActIntent } from 'midnight-identity/profile/request';
import { bare, fromHex, type Hex, HEX64 } from 'vaults-core/core/crypto.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import { recordsKeypairFrom } from 'vaults-core/midnight/company-nonce-secret.js';
import { DEPOSIT_STATE, DEPOSIT_STOP } from 'vaults-web-shared/deposit-ends.js';
import { DepositLineNotEnded } from 'vaults-web-shared/deposit-line-ended.js';
import { VaultSecretBeingChanged } from 'vaults-web-shared/deposit-on-device.js';
import {
  DepositLandedNotYetRecorded,
  DepositNotYetSeen,
  DepositRefusedOnChain,
  DepositStillInFlight
} from 'vaults-web-shared/private-deposit-in-flight.js';
import { earlierDepositHere, settleDepositInFlight } from 'vaults-web-shared/private-deposit-settled.js';
import { readsJoinedIn } from 'vaults-web-shared/sealed-store-reach.js';
import { deviceSignerFrom, readersIn } from 'vaults-web-shared/vault-page-doors.js';
import { type DepositDoors, depositIntoCompanyVault } from 'vaults-web-shared/vault-private-deposit.js';
import { deviceRecordsFor } from 'vaults-web-shared/vault-records-filed-here.js';
import { vaultServiceThrough } from 'vaults-web-shared/vault-service-through-the-view.js';
import { timeShown } from 'vaults-web-shared/vault-step-reads.js';

import { type CompanyReach, companyReachFor, keptReach } from './company-reach.js';
import {
  type ActionDefinition,
  type ActionStep,
  type ShownLine,
  type StepContext,
  StepRefused,
  type Words
} from './definition.js';
import {
  askedOf,
  couldNotMake,
  type DepositAsked,
  type DepositReach,
  depositsKeptFor,
  type DepositWallet,
  depositWalletFor,
  mayArriveUntil,
  ownFeeUnpaidIn,
  paidFromThisWallet,
  refusedWords,
  whyNotAsked
} from './deposit-in-the-wallet.js';
import { askedBeforeADeposit } from './earlier-deposits-told.js';
import { feesShownAs } from './hand-over-in-the-wallet.js';
import { stopsFor } from './leaving-read-in-the-wallet.js';
import { ActionStopped } from './run.js';
import { UPKEEP_CHECK, upkeepShown, upkeepSteps } from './upkeep.js';
import { vaultCalled } from './vault-named.js';

const why = (key: string, values?: Readonly<Record<string, string | number>>): Words => ({
  key: `act.private-deposit.why.${key}`,
  ...(values === undefined ? {} : { values })
});

/** What the shared deposit step is given in the wallet: its own chain reads, builder, records, storage, coins and send. */
export function depositDoorsFor(
  ctx: StepContext,
  r: CompanyReach,
  reach: DepositReach,
  asked: DepositAsked,
  wallet: DepositWallet,
  coinsBefore: ReadonlySet<string>
): DepositDoors {
  if (ctx.person === null) throw new StepRefused(why('no-person'));
  const me = deviceSignerFrom(r.leaf, r.companyKey, r.ownCopy);
  const kept = depositsKeptFor(r);
  const directory = r.judges.directoryHereFor(r.accountId, r.label, r.account, r.companyKeys, r.roster);
  const judge = r.judges.filingJudgeFor(r.accountId, r.label, r.account, r.companyKeys, r.roster);
  return {
    sleep: (ms) => reach.pause(ms, ctx.signal),
    clock: reach.now,
    service: vaultServiceThrough(r.stepView),
    company: r.label,
    account: r.account,
    builder: r.builder,
    onChain: async () => ({ holders: await r.holders() }),
    indexer: async () => r.chain.indexer,
    me,
    myRecordsKey: recordsKeypairFrom(fromHex(r.companyKey)).publicKey as Hex,
    signers: readersIn(directory).signers,
    records: deviceRecordsFor(r.seat.signingSecret, judge, readsJoinedIn(r.stepView, stopsFor(r))),
    inFlight: kept.inFlight,
    kept: kept.coins,
    coinsBefore,
    pay: paidFromThisWallet(ctx, r, wallet, { ...asked, kind: 'private' }, why),
    handOver: wallet.watched(r.handOver),
    leaving: mayArriveUntil(ctx.tell)
  };
}

/**
 * The refusal for a deposit that stopped and whose line in the deposit journal could not be marked as never sent: the
 * stop's own words first, then the words about the line.
 */
const lineNotEnded = (stop: Words, code: string | undefined): StepRefused =>
  new StepRefused(
    why('line-not-ended', { ...(stop.values ?? {}), stop: stop.key }),
    code ?? stop.key.slice(stop.key.lastIndexOf('.') + 1)
  );

/** The words for what stopped a deposit, with the short code the page may be told; the state it is in goes to `tell`. */
function saidOf(e: unknown, tell: StepContext['tell']): StepRefused {
  if (e instanceof DepositNotYetSeen) {
    mayArriveUntil(tell)(e.until);
    const until = timeShown(e.until);
    const unpaid = ownFeeUnpaidIn(e);
    return unpaid === null
      ? new StepRefused(why('not-yet-seen', { until }))
      : new StepRefused(why(`held.${unpaid.why}`, { until, says: messageOf(unpaid) }), unpaid.why);
  }
  if (e instanceof DepositLandedNotYetRecorded) {
    tell({ state: DEPOSIT_STATE.landedNotRecorded });
    return new StepRefused(why('landed-not-recorded'));
  }
  if (e instanceof DepositRefusedOnChain) {
    tell({ state: DEPOSIT_STATE.refused });
    return new StepRefused(refusedWords(e, why), e.after.vault);
  }
  /* Any other stop came before the deposit left this wallet, or is about a deposit that never left. */
  tell({ state: DEPOSIT_STATE.notSent });
  if (e instanceof VaultSecretBeingChanged) return new StepRefused(why('secret-being-changed'));
  if (e instanceof StepRefused) return e;
  return couldNotMake(e, why);
}

/** The deposit step's stop, as the person and the page read it; a stop of the action itself is thrown as it is. */
function depositStopped(ctx: StepContext, thrown: unknown): never {
  const notEnded = thrown instanceof DepositLineNotEnded ? thrown : null;
  const e = notEnded === null ? thrown : notEnded.stopped;
  if (e instanceof ActionStopped) throw e;
  const said = saidOf(e, ctx.tell);
  throw notEnded === null ? said : lineNotEnded(said.words, said.code);
}

const shownFor = (intent: ActIntent): readonly ShownLine[] => {
  const line = (key: string): ShownLine => ({ key: `act.private-deposit.shown.${key}`, from: 'action' });
  return [
    {
      key: 'act.private-deposit.shown.amount',
      values: { amount: intent.fields['amount'] ?? '', token: intent.fields['token'] ?? '' },
      from: 'page'
    },
    line('pays'),
    { key: feesShownAs('act.private-deposit.shown.own-fee'), from: 'action' },
    vaultCalled(intent, true),
    line('vault-check'),
    line('records'),
    line('journal'),
    line('pool'),
    line('earlier'),
    line('secret-again'),
    line('manifest'),
    ...upkeepShown({ ownEntry: true }),
    line('nothing-else')
  ];
};

/** The one private deposit an act asks for, run whole in the wallet. */
export function privateDepositAction(reach: DepositReach): ActionDefinition {
  return Object.freeze({
    headline: 'act.private-deposit.headline',
    shown: async (intent: ActIntent) => shownFor(intent),
    checks: [
      { key: 'act.private-deposit.check.seat' },
      { key: 'act.private-deposit.check.vault' },
      { key: 'act.vault.check.name' },
      { key: 'act.deposit.check.held-from-the-start' },
      { key: 'act.private-deposit.check.secret' },
      { key: 'act.private-deposit.check.built' },
      { key: 'act.private-deposit.check.one-on-its-way' },
      UPKEEP_CHECK
    ],
    check: async (intent, held) => {
      const not = whyNotAsked(intent, held.account);
      return not === null ? null : why(not);
    },
    steps: (intent) => {
      const read = keptReach(
        reach.reachFor ?? ((c: StepContext) => companyReachFor(c, reach.chain(), reach.builder(), (k) => why(k)))
      );
      /*
       * The vault's coins kept in this browser when the first step ran. If there is one more when the deposit is made,
       * another window's deposit has landed since.
       */
      let coinsBefore: ReadonlySet<string> = new Set();
      const seat: ActionStep = {
        title: { key: 'act.private-deposit.step.seat' },
        run: async (ctx) => {
          ctx.tell({ state: DEPOSIT_STATE.notSent });
          const r = await read.at(ctx);
          const asked = askedOf(intent, why);
          const wallet = depositWalletFor(reach.balance, ctx.held.identity, ctx.held.account);
          const kept = depositsKeptFor(r);
          coinsBefore = new Set((await kept.coins.coins(asked.vault)).coins.map((c) => c.nonce));
          const doors = depositDoorsFor(ctx, r, reach, asked, wallet, coinsBefore);
          await askedBeforeADeposit(ctx, r, kept, asked, {
            look: async () => {
              const earlier = await earlierDepositHere(doors, asked.vault);
              if (earlier?.now !== 'may-arrive') return earlier;
              /* One still on its way refuses this deposit whatever the person answers, so nothing is asked first. */
              ctx.tell({ vault: asked.vault });
              const held = new DepositStillInFlight(asked.vault, earlier.until, earlier.unread);
              throw new StepRefused(why('not-made', { says: messageOf(held) }), DEPOSIT_STOP.notMade);
            },
            record: () => settleDepositInFlight(doors, asked.vault)
          });
        }
      };
      const upkeep = upkeepSteps({ reach: read.at, renew: read.renew }, {}, { ownEntry: true });
      const deposit: ActionStep = {
        title: { key: 'act.private-deposit.step.deposit' },
        run: async (ctx) => {
          const r = await read.at(ctx);
          const asked = askedOf(intent, why);
          ctx.tell({ vault: asked.vault });
          const wallet = depositWalletFor(reach.balance, ctx.held.identity, ctx.held.account);
          try {
            const doors = depositDoorsFor(ctx, r, reach, asked, wallet, coinsBefore);
            const done = await depositIntoCompanyVault(doors, asked.vault, asked.money);
            const created = bare(done.note.createdIn ?? '');
            if (done.notYetSpendable !== undefined) ctx.show({ key: 'act.private-deposit.end.not-yet-spendable' });
            ctx.tell({
              state: done.notYetSpendable === undefined ? DEPOSIT_STATE.recorded : DEPOSIT_STATE.notYetSpendable,
              ...(HEX64.test(created) ? { created } : {})
            });
          } catch (thrown) {
            depositStopped(ctx, thrown);
          } finally {
            wallet.end();
          }
        }
      };
      return [seat, upkeep.first, deposit, upkeep.last];
    }
  } satisfies ActionDefinition);
}
