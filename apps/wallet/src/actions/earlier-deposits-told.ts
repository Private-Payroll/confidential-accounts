/** What a person is told before another deposit into the same vault: how each earlier one kept on this device ended. */
import { NIGHT } from 'vaults-core/core/assets.js';
import { type EarlierDeposit, earlierDepositTold } from 'vaults-web-shared/private-deposit-settled.js';
import {
  type EarlierPublicDeposit,
  earlierPublicDepositsHere,
  publicDepositLandsBy,
  publicDepositsOver
} from 'vaults-web-shared/public-deposits-in-flight.js';
import { timeShown } from 'vaults-web-shared/vault-step-reads.js';

import { exactStars, nightFromStars } from '../chain/amount.js';
import type { CompanyReach } from './company-reach.js';
import type { StepContext, Words } from './definition.js';
import type { DepositAsked, DepositsKept } from './deposit-in-the-wallet.js';
import { ActionStopped } from './run.js';
import { vaultNameToConfirm } from './vault-named.js';

/** The private deposit kept on its way into the vault, as the action asking reaches it. */
export interface EarlierPrivately {
  /** How it ended, read only; null when there is none to tell. */
  readonly look: () => Promise<EarlierDeposit | null>;
  /** Writes one that arrived into the vault's record; absent in an action that files nothing there. */
  readonly record?: () => Promise<unknown>;
}

/** Words that name an amount: NIGHT in its own unit, any other token in its smallest. */
const money = (key: string, token: string, value: string): Words => {
  const said = `act.deposit.confirm.${key}`;
  return token === NIGHT
    ? { key: `${said}-night`, values: { night: nightFromStars(BigInt(value)), stars: exactStars(BigInt(value)) } }
    : { key: said, values: { amount: value, token } };
};

/** The lines that say how the earlier deposits ended, the question last; none when there is nothing to tell. */
const linesOf = (
  publicly: readonly EarlierPublicDeposit[],
  privately: EarlierDeposit | null,
  asked: DepositAsked,
  recorded: boolean
): { readonly lines: readonly Words[]; readonly ended: boolean } => {
  const ends = publicly.filter((d) => d.now === 'may-arrive').map((d) => publicDepositLandsBy(d.deposit));
  const untold = publicly.filter((d) => d.now === 'not-told').map(({ deposit }) => deposit);
  if (privately?.now === 'may-arrive') ends.push(privately.until);
  const over = publicly.flatMap(({ deposit, now }) =>
    now === 'may-arrive' || now === 'not-told' || now === 'over'
      ? []
      : [{ now, token: deposit.token, value: deposit.value }]
  );
  const mine = privately === null || privately.now === 'may-arrive' ? [] : [privately];
  const ended = [...over, ...mine];
  const arrived = ended.filter((d) => d.now !== 'never-arrived').length > 0;
  return {
    ended: ended.length > 0,
    lines: [
      ...ended.map((d) => money(d.now === 'never-arrived' ? 'never-arrived' : 'arrived', d.token, d.value)),
      ...(privately?.now === 'record-closed' ? [{ key: 'act.deposit.confirm.record-closed' }] : []),
      ...(privately?.now === 'owed-its-record'
        ? [{ key: `act.deposit.confirm.${recorded ? 'recorded-either-way' : 'recorded-later'}` }]
        : []),
      ...untold.map((d) => money('not-told', d.token, d.value)),
      ...(ends.length === 0
        ? []
        : [{ key: 'act.deposit.confirm.still-open', values: { until: timeShown(Math.max(...ends)) } }]),
      ...(ended.length === 0
        ? []
        : [money(arrived ? 'another' : 'again', asked.money.token, asked.money.value.toString())])
    ]
  };
};

/** Whether the person answered no to the question, rather than the action being stopped or running out of time. */
const saidNo = (ctx: Pick<StepContext, 'signal'>, e: unknown): boolean =>
  e instanceof ActionStopped && e.why === 'stopped' && !ctx.signal.aborted;

/**
 * Asks the person once, before anything is built or any payer asked: a vault their records call otherwise than the page,
 * and how each earlier deposit ended. One is over, and money that arrived recorded, once they answered, yes or no.
 *
 * @returns the transactions in this vault's list of public deposits as they were asked
 */
export async function askedBeforeADeposit(
  ctx: Pick<StepContext, 'confirm' | 'intent' | 'signal'>,
  r: CompanyReach,
  kept: DepositsKept,
  asked: DepositAsked,
  privately: EarlierPrivately
): Promise<ReadonlySet<string>> {
  const { account, builder } = r;
  const doors = { account, builder, indexer: async () => r.chain.indexer, publicInFlight: kept.publicInFlight };
  const named = await vaultNameToConfirm(r, asked.vault, ctx.intent);
  const publicly = await earlierPublicDepositsHere(doors, asked.vault);
  const mine = await privately.look();
  const { lines, ended } = linesOf(publicly, mine, asked, privately.record !== undefined);
  const shown = new Set(publicly.map((d) => d.deposit.transaction));
  if (named.length + lines.length === 0) return shown;
  const told = async (): Promise<void> => {
    const over = publicly
      .filter((d) => d.now === 'arrived' || d.now === 'never-arrived')
      .map((d) => d.deposit.transaction);
    await publicDepositsOver(kept.publicInFlight, asked.vault, new Set(over));
    if (mine !== null && mine.now !== 'may-arrive') await earlierDepositTold(kept, asked.vault, mine.claim);
  };
  try {
    await ctx.confirm([...named, ...lines], ended ? 'earlier' : undefined);
  } catch (e) {
    if (saidNo(ctx, e)) {
      await told();
      /* One that cannot be recorded now stays kept, and is recorded before the next private deposit is built. */
      if (mine !== null && mine.now !== 'may-arrive') await Promise.allSettled([privately.record?.()]);
    }
    throw e;
  }
  await told();
  return shown;
}
