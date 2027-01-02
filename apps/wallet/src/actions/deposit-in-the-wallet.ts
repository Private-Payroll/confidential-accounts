/** What a private and a public deposit made in the wallet share: the money asked for, who pays it, and what is kept. */
import type { Identity } from 'midnight-identity/keys/derivation';
import type { VaultAddress } from 'midnight-identity/profile/company-label';
import { readVaultAddress } from 'midnight-identity/profile/company-label';
import type { ActIntent } from 'midnight-identity/profile/request';
import { bare, type Hex, HEX64 } from 'vaults-core/core/crypto.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import { causesOf } from 'vaults-core/midnight/wallet-sdk-failure.js';
import { DEPOSIT_STATE, DEPOSIT_STOP, type DepositStop } from 'vaults-web-shared/deposit-ends.js';
import { type CallKept, type HandOver, proofWasRefused, saysNothingWasSent } from 'vaults-web-shared/hand-over.js';
import { openerFrom } from 'vaults-web-shared/in-flight-on-this-device.js';
import {
  type DepositRefusedOnChain,
  type DepositsInFlight,
  depositsInFlight
} from 'vaults-web-shared/private-deposit-in-flight.js';
import { type PublicDepositsInFlight, publicDepositsInFlight } from 'vaults-web-shared/public-deposits-in-flight.js';
import { type CoinsKeptHere, coinsKeptOnThisDevice } from 'vaults-web-shared/vault-coins-kept-here.js';
import type { DepositDoors } from 'vaults-web-shared/vault-private-deposit.js';
import type { VaultBuilderClient } from 'vaults-web-shared/vault-worker-client.js';

import { NoOneCoinCovers, shortOf } from '../chain/balance-refused.js';
import { readTheDeposit } from '../chain/deposit-read.js';
import { OwnFeeNotPaid } from '../chain/fee-refused.js';
import { fieldOf } from '../chain/fields-read-off-unknown-values.js';
import type { DepositPayer, PaidDeposit } from '../chain/own-wallet-here.js';
import type { CompanyChain, CompanyReach } from './company-reach.js';
import { type StepContext, StepRefused, type Words } from './definition.js';

/** What a deposit reaches beyond the action: the chain and the builder the wallet reads and proves with, and how it pays. */
export interface DepositReach {
  readonly chain: () => CompanyChain;
  readonly builder: () => VaultBuilderClient;
  readonly now: () => number;
  readonly pause: (ms: number, signal: AbortSignal) => Promise<void>;
  /** What pays the deposit from the coins of the person's account `account`. */
  readonly balance: (identity: Identity, account: number) => DepositPayer;
  /** The company and this seat as the wallet reads them; `companyReachFor` unless a test stands it in. */
  readonly reachFor?: (ctx: StepContext) => Promise<CompanyReach>;
}

/** This person's deposits on their way into a vault from this wallet, private and public, and the coins it made. */
export interface DepositsKept {
  readonly inFlight: DepositsInFlight;
  readonly publicInFlight: PublicDepositsInFlight;
  readonly coins: CoinsKeptHere;
}

/** Where an act keeps them for the person, under their own key for the company. */
export const depositsKeptFor = (r: Pick<CompanyReach, 'companyKey' | 'onDevice'>): DepositsKept => {
  const me = openerFrom(r.companyKey);
  return {
    inFlight: depositsInFlight(r.onDevice, me),
    publicInFlight: publicDepositsInFlight(r.onDevice, me),
    coins: coinsKeptOnThisDevice(r.onDevice, me)
  };
};

/** The token and the amount a deposit's ask names, or null when they are none. */
export const moneyOf = (intent: ActIntent): { readonly token: Hex; readonly value: bigint } | null => {
  const { token, amount } = intent.fields;
  if (token === undefined || !HEX64.test(token) || amount === undefined || !/^[1-9][0-9]*$/u.test(amount)) return null;
  return { token: token as Hex, value: BigInt(amount) };
};

/** What a deposit's ask names, checked before anything is read. */
export interface DepositAsked {
  readonly vault: VaultAddress;
  readonly money: { readonly token: Hex; readonly value: bigint };
}

/** Why a deposit's ask cannot be run, before anything is read; null when it can. */
export const whyNotAsked = (intent: ActIntent, account: number | undefined): string | null => {
  if (intent.fields['record'] === undefined) return 'not-a-company';
  if (readVaultAddress(intent.fields['vault']) === null) return 'not-a-vault';
  if (moneyOf(intent) === null) return 'nothing';
  return account === undefined ? 'no-account' : null;
};

/** The vault and the money a step puts in. @throws StepRefused when the ask names none */
export const askedOf = (intent: ActIntent, why: (key: string) => Words): DepositAsked => {
  const vault = readVaultAddress(intent.fields['vault']);
  const money = moneyOf(intent);
  if (vault === null) throw new StepRefused(why('not-a-vault'));
  if (money === null) throw new StepRefused(why('nothing'));
  return { vault, money };
};

/** The paying account's wallet for one deposit step, and whether the deposit it paid left it. */
export interface DepositWallet {
  readonly payer: () => DepositPayer;
  /** The step's way out, watched for whether the finished deposit was handed to anyone. */
  readonly watched: (over: HandOver) => HandOver;
  /** Keeps what is to be said of a paid deposit's coins at the step's end. */
  readonly paid: (deposit: PaidDeposit) => void;
  /** The step's end: the coins of a deposit that nobody was handed are given back. */
  readonly end: () => void;
}

/** Whether a failure says that the call never left this wallet, where no fee payer was asked. */
const neverLeft = (e: unknown): boolean => saysNothingWasSent(e) || fieldOf(e, 'thisSendNotSent') === true;

export function depositWalletFor(
  balance: DepositReach['balance'],
  identity: Identity,
  account: number | undefined
): DepositWallet {
  let isHandedOver = false;
  let deposit: PaidDeposit | null = null;
  return {
    payer: () => balance(identity, account ?? 0),
    paid: (made) => {
      deposit = made;
    },
    watched: (over) => {
      const { toChain } = over;
      if (toChain === undefined) return over;
      return {
        ...over,
        toChain: async (tx, call, kept, shown) => {
          const before = isHandedOver;
          isHandedOver = true;
          let isPayerAsked = false;
          const feeAdded: CallKept['feeAdded'] = async (until) => {
            isPayerAsked = true;
            await kept?.feeAdded(until);
          };
          try {
            await toChain(tx, call, kept === undefined ? undefined : { ...kept, feeAdded }, shown);
          } catch (e) {
            isHandedOver = before || (!proofWasRefused(e) && (isPayerAsked || !neverLeft(e)));
            throw e;
          }
        }
      };
    },
    end: () => deposit?.end(isHandedOver)
  };
}

/**
 * Pays a deposit from this wallet's coins, only when it is exactly the kind, token and amount the window showed, into the
 * vault and company it showed.
 */
export const paidFromThisWallet =
  (
    ctx: Pick<StepContext, 'signal' | 'held'>,
    r: Pick<CompanyReach, 'label' | 'account'>,
    wallet: DepositWallet,
    asked: DepositAsked & { readonly kind: 'private' | 'public' },
    why: (key: string) => Words
  ): DepositDoors['pay'] =>
  async (ask) => {
    if (ask.company !== r.label || ask.account !== r.account || ask.vault.toLowerCase() !== asked.vault)
      throw new StepRefused(why('not-as-built'));
    if (ctx.held.account === undefined) throw new StepRefused(why('no-account'));
    const payer = wallet.payer();
    const deposit = { transaction: ask.transaction, vault: asked.vault, company: r.account };
    const { takes } = readTheDeposit(await payer.ledger(), ask.transaction, {
      vault: asked.vault,
      account: r.account
    });
    if (
      takes.kind !== asked.kind ||
      bare(takes.token) !== bare(asked.money.token) ||
      takes.amount !== asked.money.value
    )
      throw new StepRefused(why('not-as-built'));
    const paid = await payer.pay(deposit, () => !ctx.signal.aborted);
    wallet.paid(paid);
    return paid.finished;
  };

/** Tells that the deposit may now arrive, until the time given. */
export const mayArriveUntil =
  (tell: StepContext['tell']) =>
  (until: number): void =>
    tell({ state: DEPOSIT_STATE.notYetSeen, untilMinute: Math.ceil(until / 60_000) });

/** Why the person's own DUST did not pay a deposit's fee after a fee payer was asked, read off what stopped the send. */
export const ownFeeUnpaidIn = (e: unknown): OwnFeeNotPaid | null =>
  causesOf(e).find((c): c is OwnFeeNotPaid => c instanceof OwnFeeNotPaid) ?? null;

/** A deposit's stop with its words and the name of it the page reads. */
const stopped = (
  why: (key: string, values?: Words['values']) => Words,
  stop: DepositStop,
  values: NonNullable<Words['values']>,
  cause: unknown
): StepRefused => new StepRefused(why(stop, values), stop, { cause });

/** The stop of a deposit that could not be made: no one coin covers it, the token was short, or what `e` says. */
export const couldNotMake = (e: unknown, why: (key: string, values?: Words['values']) => Words): StepRefused => {
  if (e instanceof NoOneCoinCovers)
    return stopped(why, DEPOSIT_STOP.noOneCoin, { amount: e.amount.toString(), token: e.token }, e);
  const short = shortOf(e);
  return short === null
    ? stopped(why, DEPOSIT_STOP.notMade, { says: messageOf(e) }, e)
    : stopped(why, DEPOSIT_STOP.notEnough, short, e);
};

/** A deposit the chain refused, in words that invite another only where the vault, read again, takes one. */
export const refusedWords = (e: DepositRefusedOnChain, why: (key: string, values?: Words['values']) => Words): Words =>
  e.after.says === null ? why('refused-on-chain') : why('refused-on-chain-then', { says: e.after.says });
