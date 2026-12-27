/** A public deposit, made whole in the wallet: built, proved, paid from one coin, kept, sent, and watched until it lands. */
import type { ActIntent } from 'midnight-identity/profile/request';
import { NIGHT } from 'vaults-core/core/assets.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import { DEPOSIT_STATE } from 'vaults-web-shared/deposit-ends.js';
import { DepositNotYetSeen, DepositRefusedOnChain } from 'vaults-web-shared/private-deposit-in-flight.js';
import { earlierDepositHere } from 'vaults-web-shared/private-deposit-settled.js';
import { deviceSignerFrom } from 'vaults-web-shared/vault-page-doors.js';
import { depositPubliclyIntoCompanyVault, type PublicDepositDoors } from 'vaults-web-shared/vault-public-deposit.js';
import { timeShown } from 'vaults-web-shared/vault-step-reads.js';

import { exactStars, nightFromStars } from '../chain/amount.js';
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
  type DepositsKept,
  type DepositWallet,
  depositWalletFor,
  keptInTheWallet,
  mayArriveUntil,
  moneyOf,
  ownFeeUnpaidIn,
  paidFromThisWallet,
  refusedWords,
  whyNotAsked
} from './deposit-in-the-wallet.js';
import { askedBeforeADeposit } from './earlier-deposits-told.js';
import { feesShownAs } from './hand-over-in-the-wallet.js';
import { depositDoorsFor } from './private-deposit.js';
import { ActionStopped } from './run.js';
import { vaultCalled } from './vault-named.js';

const why = (key: string, values?: Readonly<Record<string, string | number>>): Words => ({
  key: `act.public-deposit.why.${key}`,
  ...(values === undefined ? {} : { values })
});

/** What the shared public deposit step is given in the wallet: its own chain reads, builder, storage, coins and send. */
const doorsFor = (
  ctx: StepContext,
  r: CompanyReach,
  reach: DepositReach,
  kept: DepositsKept,
  asked: DepositAsked,
  wallet: DepositWallet
): PublicDepositDoors => ({
  sleep: (ms) => reach.pause(ms, ctx.signal),
  company: r.label,
  account: r.account,
  builder: r.builder,
  onChain: async () => ({ holders: await r.holders() }),
  indexer: async () => r.chain.indexer,
  publicInFlight: kept.publicInFlight,
  pay: paidFromThisWallet(ctx, r, wallet, { ...asked, kind: 'public' }, why),
  handOver: r.handOver,
  leaving: mayArriveUntil(ctx.tell),
  addressOf: async () => (await import('@midnightntwrk/ledger-v9')).addressFromKey
});

/** The deposit step's stop, as the person and the page read it; a stop of the action itself is thrown as it is. */
function depositStopped(ctx: StepContext, e: unknown): never {
  if (e instanceof ActionStopped) throw e;
  if (e instanceof DepositNotYetSeen) {
    mayArriveUntil(ctx.tell)(e.until);
    const until = timeShown(e.until);
    const unpaid = ownFeeUnpaidIn(e);
    if (unpaid === null) throw new StepRefused(why('not-yet-seen', { until }));
    throw new StepRefused(why(`held.${unpaid.why}`, { until, says: messageOf(unpaid) }), unpaid.why);
  }
  if (e instanceof DepositRefusedOnChain) {
    ctx.tell({ state: DEPOSIT_STATE.refused });
    throw new StepRefused(refusedWords(e, why), e.after.vault);
  }
  /* Every other stop is one before the deposit left, or of one that never did. */
  ctx.tell({ state: DEPOSIT_STATE.notSent });
  if (e instanceof StepRefused) throw e;
  throw couldNotMake(e, why);
}

const shownFor = (intent: ActIntent): readonly ShownLine[] => {
  const line = (key: string): ShownLine => ({ key: `act.public-deposit.shown.${key}`, from: 'action' });
  const money = moneyOf(intent);
  const night = money !== null && money.token === NIGHT;
  return [
    night
      ? {
          key: 'act.public-deposit.shown.amount-night',
          values: { night: nightFromStars(money.value), stars: exactStars(money.value) },
          from: 'page'
        }
      : {
          key: 'act.public-deposit.shown.amount',
          values: { amount: intent.fields['amount'] ?? '', token: intent.fields['token'] ?? '' },
          from: 'page'
        },
    vaultCalled(intent, true),
    line('public'),
    ...(night ? [line('night-stops-dust')] : []),
    line('pays'),
    line('one-coin'),
    { key: feesShownAs('act.public-deposit.shown.own-fee'), from: 'action' },
    line('vault-check'),
    line('kept')
  ];
};

/** The one public deposit an act asks for, run whole in the wallet. */
export function publicDepositAction(reach: DepositReach): ActionDefinition {
  return Object.freeze({
    headline: 'act.public-deposit.headline',
    sendsOnce: true,
    shown: async (intent: ActIntent) => shownFor(intent),
    checks: [
      { key: 'act.public-deposit.check.seat' },
      { key: 'act.public-deposit.check.vault' },
      { key: 'act.vault.check.name' },
      { key: 'act.deposit.check.held-from-the-start' },
      { key: 'act.public-deposit.check.built' },
      { key: 'act.public-deposit.check.earlier' }
    ],
    check: async (intent, held) => {
      const not = whyNotAsked(intent, held.account);
      return not === null ? null : why(not);
    },
    steps: (intent) => {
      const read = keptReach(
        reach.reachFor ?? ((c: StepContext) => companyReachFor(c, reach.chain(), reach.builder(), (k) => why(k)))
      );
      const keptFor = (r: CompanyReach): DepositsKept => {
        const { signerId, wrappingSecret } = deviceSignerFrom(r.leaf, r.companyKey, r.ownCopy);
        return (reach.kept ?? keptInTheWallet)({ signerId, wrappingSecret });
      };
      const seat: ActionStep = {
        title: { key: 'act.public-deposit.step.seat' },
        run: async (ctx) => {
          ctx.tell({ state: DEPOSIT_STATE.notSent });
          const r = await read.at(ctx);
          const asked = askedOf(intent, why);
          const kept = keptFor(r);
          const wallet = depositWalletFor(reach.balance, ctx.held.identity, ctx.held.account);
          /* This action files nothing in the company's records, so a private one that arrived is told, not recorded. */
          await askedBeforeADeposit(ctx, r, kept, asked, {
            look: async () => earlierDepositHere(depositDoorsFor(ctx, r, reach, asked, wallet), asked.vault)
          });
        }
      };
      const deposit: ActionStep = {
        title: { key: 'act.public-deposit.step.deposit' },
        run: async (ctx) => {
          const r = await read.at(ctx);
          const asked = askedOf(intent, why);
          ctx.tell({ vault: asked.vault });
          const wallet = depositWalletFor(reach.balance, ctx.held.identity, ctx.held.account);
          try {
            const doors = doorsFor(ctx, r, reach, keptFor(r), asked, wallet);
            const { transactionHash } = await depositPubliclyIntoCompanyVault(doors, asked.vault, asked.money);
            ctx.tell({ state: DEPOSIT_STATE.landed, landed: transactionHash.toLowerCase() });
          } catch (thrown) {
            depositStopped(ctx, thrown);
          } finally {
            await wallet.stop();
          }
        }
      };
      return [seat, deposit];
    }
  } satisfies ActionDefinition);
}
