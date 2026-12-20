import type { CopyHandedIn } from 'midnight-identity/profile/request';
import { type PrivateAmount, privateAmount, type PublicAmount, publicAmount } from 'vaults-ui';
import {
  checkWhatThisBrowserDeposited,
  type JournalledDeposit,
  sayWhatTheCheckFound,
  type WhatThisBrowserDeposited
} from 'vaults-web-shared/check-what-this-browser-sent.js';
import type { DeviceSigner } from 'vaults-web-shared/deposit-on-device.js';
import { privateTokenFromTheWallet, publicTokenFromTheWallet } from 'vaults-web-shared/deposit-source.js';
import { browserDepositsInFlight, browserInFlightRecords } from 'vaults-web-shared/in-flight-in-this-browser.js';
import { companyKeyReleasedFor, companyKeysForVaults, privateDepositInTheWallet } from 'vaults-web-shared/keyring.js';
import { coinsKeptOnThisDevice } from 'vaults-web-shared/vault-coins-kept-here.js';
import { type VaultStage } from 'vaults-web-shared/vault-doors.js';
import {
  type DepositDoors,
  DepositLandedNotYetRecorded,
  DepositMayOutliveItsWindow,
  DepositNotSent,
  DepositNotYetSeen,
  DepositStartedElsewhere,
  DepositStillInFlight,
  type settleDepositInFlight
} from 'vaults-web-shared/vault-private-deposit.js';
import {
  depositPubliclyIntoCompanyVault,
  publicDepositCannotLandAfter,
  type PublicDepositDoors,
  PublicDepositNeverLanded,
  PublicDepositNotYetSeen,
  PublicDepositRefused,
  PublicDepositSignedNotSent
} from 'vaults-web-shared/vault-public-deposit.js';
import type { VaultService } from 'vaults-web-shared/vault-service.js';
import { vaultServiceThrough } from 'vaults-web-shared/vault-service-through-the-view.js';
import { VAULT as VAULT_STANDS, type VaultStanding, vaultStandingIsFunded } from 'vaults-web-shared/vault-standing.js';
import type { ProofInProgress } from 'vaults-web-shared/vault-worker-ask.js';
import { payIntoAVaultFromTheWallet } from 'vaults-web-shared/wallet-asks.js';
import type { ActOutcome } from 'vaults-web-shared/wallet-sign-in.js';

import { type AssetId, type AssetRegistry, assets } from '../../../../src/core/assets.js';
import { fromHex, type Hex } from '../../../../src/core/crypto.js';
import { recordsKeypairFrom } from '../../../../src/midnight/company-nonce-secret.js';
import { FAULT, Fault } from '../faults.js';
import { onTheChainIn, type PageView, readThroughAViewOf, walletIndexerIn } from './filing-judge.js';
import { keyringFor } from './keyring-person.js';
import { proofsRunning } from './proofs-running.js';
import { ACT_REFUSAL, type ActRefusal, refusalOf } from './refusals.js';
import { ACCOUNT_ORIGIN } from './session.js';
import { DEPOSIT_USUAL_SECONDS } from './usual-times.js';
import { theVaultBuilder } from './vault-builder.js';
import { type SeatAndRecordsHere, seatAndRecordsHere } from './vault-private-money.js';

/*
 * PUTTING MONEY INTO A VAULT FROM A SCREEN: THE ONE WAY. One deposit per vault is started from a press and kept in the
 * tab; a private deposit is made whole in the person's wallet, a public one built here, and a private pick never becomes a public one.
 */

/** How money goes in: privately, as a private token, or publicly, as a public one. Decided by the row the person picked, and by nothing else. */
export const DEPOSIT_KIND = { private: 'private', public: 'public' } as const;
export type DepositKind = (typeof DEPOSIT_KIND)[keyof typeof DEPOSIT_KIND];

/** The ways money can be put in, in the order a screen lists them. Another way is another entry, with the kinds it can bring. */
export const DEPOSIT_METHODS = [
  { id: 'from-your-wallet', kinds: [DEPOSIT_KIND.private, DEPOSIT_KIND.public] }
] as const;
export type DepositMethod = (typeof DEPOSIT_METHODS)[number]['id'];

/** The steps of a deposit a screen shows, one phrase each. */
export const DEPOSIT_STEP = {
  checkingTheVault: 'checking-the-vault',
  provingTheDeposit: 'proving-the-deposit',
  payingInYourWallet: 'paying-in-your-wallet',
  sending: 'sending',
  waitingForTheChain: 'waiting-for-the-chain'
} as const;
export type DepositStep = (typeof DEPOSIT_STEP)[keyof typeof DEPOSIT_STEP];

/**
 * THE STEPS OF EACH KIND OF DEPOSIT, IN THE ORDER THEY RUN: one per stage the shared deposit reports, and for a
 * private deposit the wallet's window and the deposit it then makes.
 */
const STEPS = {
  [DEPOSIT_KIND.private]: [DEPOSIT_STEP.payingInYourWallet, DEPOSIT_STEP.provingTheDeposit],
  [DEPOSIT_KIND.public]: [
    DEPOSIT_STEP.checkingTheVault,
    DEPOSIT_STEP.provingTheDeposit,
    DEPOSIT_STEP.payingInYourWallet,
    DEPOSIT_STEP.sending,
    DEPOSIT_STEP.waitingForTheChain
  ]
} as const satisfies Readonly<Record<DepositKind, readonly DepositStep[]>>;

/** The shared public deposit's own words for its stages, each to the step a screen shows. */
const STEP_OF_STAGE: Partial<Record<VaultStage, DepositStep>> = {
  'checking the vault': DEPOSIT_STEP.checkingTheVault,
  'building the deposit': DEPOSIT_STEP.provingTheDeposit,
  'asking your wallet': DEPOSIT_STEP.payingInYourWallet,
  'sending the deposit': DEPOSIT_STEP.sending,
  'waiting for the chain': DEPOSIT_STEP.waitingForTheChain
};

/* Every step of each kind has its usual time, or null, in the usual times. */
DEPOSIT_USUAL_SECONDS satisfies {
  readonly [K in DepositKind]: Readonly<Record<(typeof STEPS)[K][number], number | null>>;
};

/** Whether this tab holds the company key the person's wallet released for `companyId`: without it, checking the last deposit first opens the company's records in the wallet. */
export const companyKeyHeldHere = (companyId: string): boolean => companyKeyReleasedFor(companyId) !== null;

/**
 * The steps a deposit of `kind` runs through, in order. Whether this tab holds the company key (`_keyHeld`) changes
 * none: a private deposit's wallet opens the company's records itself, in its one window.
 */
export function depositSteps(kind: DepositKind, _keyHeld: boolean): readonly DepositStep[] {
  return STEPS[kind];
}

/** How long `step` of a deposit of `kind` usually takes, in seconds, or null where it was not measured or waits on the person. */
export function usualSecondsOf(kind: DepositKind, step: DepositStep): number | null {
  return (DEPOSIT_USUAL_SECONDS[kind] as Readonly<Partial<Record<DepositStep, number | null>>>)[step] ?? null;
}

/* ------------------------------------------------------------------ the amount */

/** Why a typed amount is not put in, each a phrase a screen says with its next step. */
export const AMOUNT_REFUSAL = {
  empty: 'empty',
  notANumber: 'not-a-number',
  negative: 'negative',
  zero: 'zero',
  tooManyDecimals: 'too-many-decimals',
  groupSeparator: 'group-separator',
  aboveHeld: 'above-held',
  heldNotKnown: 'held-not-known',
  tokenNotKnown: 'token-not-known',
  noPrivateForm: 'no-private-form',
  noPublicForm: 'no-public-form'
} as const;
export type AmountRefusal = (typeof AMOUNT_REFUSAL)[keyof typeof AMOUNT_REFUSAL];

/** All of what the wallet said is held, exactly: what a screen passes for its Max. */
export const MAX: unique symbol = Symbol();

/** The row a person picked: the token, and the way it goes in. */
export interface DepositPick {
  readonly code: AssetId;
  readonly kind: DepositKind;
}

/** A typed amount as a deposit takes it, in the token's smallest units, with the amount a screen shows; or why not. */
export type AmountToPutIn =
  | { readonly of: typeof PUT_IN.amount; readonly units: bigint; readonly amount: PrivateAmount | PublicAmount }
  | { readonly of: typeof PUT_IN.refused; readonly why: AmountRefusal };

/** What an answer of this adapter is, compared by a screen. */
export const PUT_IN = {
  amount: 'amount',
  refused: 'refused',
  started: 'started',
  alreadyRunning: 'already-running',
  vaultRefused: 'vault-refused'
} as const;

/** Whether the service's answer about a vault already says it will refuse money for it: a standing is present, is not unknown, and is not one the service funds. The answer can only stop a deposit: an absent or unreadable one is false and leaves the deposit to the checks that follow. */
export const serviceRefusesVault = (standing: VaultStanding | undefined): boolean =>
  standing !== undefined && standing !== VAULT_STANDS.unknown && !vaultStandingIsFunded(standing);

const refusedAmount = (why: AmountRefusal): AmountToPutIn => ({ of: PUT_IN.refused, why });
/** A plain decimal: digits, at most one point, digits. */
const PLAIN_DECIMAL = /^(\d*)(?:\.(\d*))?$/u;
/** Digits grouped by a comma, a space, an apostrophe, an underscore, or points used to group. */
const GROUPED = /\d[\s,'_\u00a0\u202f]\d|\d\.\d*\./u;
const NEGATIVE = /^[-−]/u;
const A_DIGIT = /\d/u;
const TRAILING_ZEROS = /0+$/u;

/**
 * THE AMOUNT `entry` (typed, or `MAX`) OF THE PICKED TOKEN, IN ITS SMALLEST UNITS, checked against `held`; refused when
 * the token, the balance or the entry is not one a deposit can take, or exceeds what is held. `MAX` is the held amount.
 */
export function amountToPutIn(
  entry: string | typeof MAX,
  pick: DepositPick,
  held: bigint | null,
  registry: AssetRegistry = assets
): AmountToPutIn {
  const asset = registry.find(pick.code);
  if (asset === null) return refusedAmount(AMOUNT_REFUSAL.tokenNotKnown);
  const isPrivate = pick.kind === DEPOSIT_KIND.private;
  if (!isPrivate && pick.kind !== DEPOSIT_KIND.public) return refusedAmount(AMOUNT_REFUSAL.tokenNotKnown);
  if (typeof (isPrivate ? asset.ledger.shielded : asset.ledger.unshielded) !== 'string') {
    return refusedAmount(isPrivate ? AMOUNT_REFUSAL.noPrivateForm : AMOUNT_REFUSAL.noPublicForm);
  }
  if (typeof held !== 'bigint') return refusedAmount(AMOUNT_REFUSAL.heldNotKnown);
  let units: bigint;
  if (entry === MAX) {
    units = held;
  } else {
    const typed = typeof entry === 'string' ? entry.trim() : '';
    if (typed === '') return refusedAmount(AMOUNT_REFUSAL.empty);
    if (NEGATIVE.test(typed))
      return refusedAmount(A_DIGIT.test(typed) ? AMOUNT_REFUSAL.negative : AMOUNT_REFUSAL.notANumber);
    if (GROUPED.test(typed)) return refusedAmount(AMOUNT_REFUSAL.groupSeparator);
    const parts = PLAIN_DECIMAL.exec(typed);
    const whole = parts?.[1] ?? '';
    const fraction = (parts?.[2] ?? '').replace(TRAILING_ZEROS, '');
    if (parts === null || !A_DIGIT.test(typed)) return refusedAmount(AMOUNT_REFUSAL.notANumber);
    if (fraction.length > asset.decimals) return refusedAmount(AMOUNT_REFUSAL.tooManyDecimals);
    const scale = 10n ** BigInt(asset.decimals);
    units =
      BigInt(whole === '' ? 0 : whole) * scale + BigInt(fraction === '' ? 0 : fraction.padEnd(asset.decimals, '0'));
  }
  if (units <= 0n) return refusedAmount(AMOUNT_REFUSAL.zero);
  if (units > held) return refusedAmount(AMOUNT_REFUSAL.aboveHeld);
  return {
    of: PUT_IN.amount,
    units,
    amount: isPrivate
      ? privateAmount(units, asset.decimals, asset.symbol)
      : publicAmount(units, asset.decimals, asset.symbol)
  };
}

/* ------------------------------------------------------------------ the running deposit */

/** Where a deposit in this tab stands, compared by a screen. */
export const DEPOSITED = { running: 'running', done: 'done', failed: 'failed' } as const;

/** What the earlier deposit this browser kept on its way came to, when this deposit settled it first. */
type EarlierSettled = Awaited<ReturnType<typeof settleDepositInFlight>>['state'];

/**
 * A DEPOSIT INTO ONE VAULT FROM THIS TAB, as a screen shows it: running at step `n` of `of`, done with the chain's own
 * transaction (none yet when `notYetSpendable`), or failed, saying whether anything `mayHaveBeenSent`.
 */
export type DepositNow =
  | {
      readonly of: typeof DEPOSITED.running;
      readonly kind: DepositKind;
      readonly amount: PrivateAmount | PublicAmount;
      readonly steps: readonly DepositStep[];
      readonly step: DepositStep;
      readonly n: number;
      readonly since: number;
      readonly proofs: readonly ProofInProgress[];
    }
  | {
      readonly of: typeof DEPOSITED.done;
      readonly kind: DepositKind;
      readonly amount: PrivateAmount | PublicAmount;
      readonly chainTransaction: string | null;
      readonly notYetSpendable: boolean;
      readonly earlier: EarlierSettled | null;
    }
  | {
      readonly of: typeof DEPOSITED.failed;
      readonly kind: DepositKind;
      readonly amount: PrivateAmount | PublicAmount;
      readonly mayHaveBeenSent: boolean;
      readonly refusal: ActRefusal;
      readonly reasons: readonly string[];
      /** A private deposit the wallet sent nothing for, and which stop it was: the screen words each. */
      readonly stopped?: Stopped;
      /** A public deposit that may have been sent: the time until which it can still arrive and the same money must not be put in again (`publicDepositCannotLandAfter`). A public deposit that never landed: the time it stopped being valid. */
      readonly until?: number;
      /** A public deposit the chain answered for: it took it and refused it, or it never landed and now never will. Nothing went into the vault either way. */
      readonly chainSaid?: (typeof CHAIN_SAID)[keyof typeof CHAIN_SAID];
      /** A public deposit the wallet signed and this page did not send: whoever holds the signed transaction can still send it until `until`. */
      readonly signedNotSent?: true;
    };

/** What the chain answered for a public deposit that was sent and put nothing into the vault. */
export const CHAIN_SAID = { refused: 1, neverLanded: 2 } as const;

/** The deposit in this tab for each vault, by the vault's address in lower case, and who is watching each. */
const DEPOSITS = new Map<string, DepositNow>();
const WATCHERS = new Map<string, Set<() => void>>();
const keyOf = (vault: string): string => vault.toLowerCase();

/** Tells each watcher of `vault` that its deposit changed; a watcher that throws never stops the deposit or the others. */
const tellWatchers = (vault: string): void => {
  for (const watcher of [...(WATCHERS.get(keyOf(vault)) ?? [])]) {
    try {
      watcher();
    } catch {
      /* a screen's own failure stays the screen's */
    }
  }
};

const setNow = (vault: string, now: DepositNow): void => {
  DEPOSITS.set(keyOf(vault), now);
  tellWatchers(vault);
};

/** The deposit this tab holds for `vault`, running or ended and not yet put away, or null. The same object until it changes. */
export function depositNow(vault: string): DepositNow | null {
  const now = DEPOSITS.get(keyOf(vault)) ?? null;
  return now?.of === DEPOSITED.running ? { ...now, proofs: proofsRunning() } : now;
}

/** Calls `watcher` whenever the deposit for `vault` changes; the answer stops it. */
export function watchDeposit(vault: string, watcher: () => void): () => void {
  const key = keyOf(vault);
  const set = WATCHERS.get(key) ?? new Set<() => void>();
  set.add(watcher);
  WATCHERS.set(key, set);
  return () => {
    set.delete(watcher);
  };
}

/** Puts away an ended deposit once its result was read; a running one is never put away. */
export function putAwayEndedDeposit(vault: string): void {
  const now = DEPOSITS.get(keyOf(vault));
  if (now === undefined || now.of === DEPOSITED.running) return;
  DEPOSITS.delete(keyOf(vault));
  tellWatchers(vault);
}

/** The errors after which money may have moved, or may still move: the person checks before trying again. */
const MAY_HAVE_BEEN_SENT = [
  DepositNotYetSeen,
  DepositLandedNotYetRecorded,
  PublicDepositNotYetSeen,
  PublicDepositSignedNotSent
] as const;
/** The errors that say nothing was sent, or that what was sent put nothing into the vault and never will. */
const NOTHING_SENT = [
  DepositNotSent,
  DepositMayOutliveItsWindow,
  DepositStillInFlight,
  DepositStartedElsewhere,
  PublicDepositRefused,
  PublicDepositNeverLanded
] as const;

/** An error's own message and those of what caused it, for support. */
function reasonsOf(e: unknown): string[] {
  const out: string[] = [];
  for (let at: unknown = e, depth = 0; at instanceof Error && depth < 4; at = at.cause, depth += 1)
    out.push(at.message);
  return out;
}

/** How a deposit that threw ended: anything may have been sent once its send began, unless the error says nothing was or that the chain put nothing in; a public one that may have been sent also says until when it can still arrive, from the transaction the wallet signed and the margin for clocks, and says no time when none was read; a public one the wallet signed and this page did not send says so (`signedNotSent`). */
function failedWith(
  e: unknown,
  began: { readonly sending: boolean },
  kind: DepositKind
): Pick<
  Extract<DepositNow, { of: 'failed' }>,
  'mayHaveBeenSent' | 'refusal' | 'reasons' | 'until' | 'chainSaid' | 'signedNotSent'
> {
  const maybe =
    MAY_HAVE_BEEN_SENT.some((c) => e instanceof c) || (began.sending && !NOTHING_SENT.some((c) => e instanceof c));
  const until =
    e instanceof PublicDepositNeverLanded
      ? e.until
      : maybe &&
          kind === DEPOSIT_KIND.public &&
          (e instanceof PublicDepositNotYetSeen || e instanceof PublicDepositSignedNotSent)
        ? publicDepositCannotLandAfter(e.until)
        : null;
  const chainSaid =
    e instanceof PublicDepositRefused
      ? CHAIN_SAID.refused
      : e instanceof PublicDepositNeverLanded
        ? CHAIN_SAID.neverLanded
        : null;
  return {
    mayHaveBeenSent: maybe,
    refusal: refusalOf(e),
    reasons: reasonsOf(e),
    ...(until === null ? {} : { until }),
    ...(chainSaid === null ? {} : { chainSaid }),
    ...(until !== null && e instanceof PublicDepositSignedNotSent ? { signedNotSent: true as const } : {})
  };
}

const sleep = (ms: number): Promise<void> =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

/**
 * WHO HOLDS THE COMPANY AND THE INDEXER ITS WALLET READS THROUGH, as `view` asked the person's wallet once for them:
 * the reads of the vault and the indexer a deposit, or the check of one, makes.
 */
const holdersIn = (view: PageView) => ({
  onChain: async () => ({ holders: await view.holders() }),
  indexer: () => walletIndexerIn(view)
});

/**
 * THE VAULT ROUTES A DEPOSIT, OR THE CHECK OF ONE, REACHES THROUGH `view`: each send is a write of the view, so a
 * deposit into a vault the company no longer adopts is refused before it is sent.
 */
const vaultServiceIn = (view: PageView): VaultService => vaultServiceThrough({ current: () => view });

/**
 * What checking this browser's last private deposit is given, from this signer's seat here: records that file
 * nothing, the coins and the deposit kept in this browser, and no way to pay.
 */
function checkDoorsOf(here: SeatAndRecordsHere, me: DeviceSigner): DepositDoors {
  const holders = holdersIn(here.view);
  const opener = { signerId: me.signerId, wrappingSecret: me.wrappingSecret };
  return {
    sleep,
    progress: () => undefined,
    service: vaultServiceIn(here.view),
    company: here.company,
    account: here.account,
    onChain: holders.onChain,
    indexer: holders.indexer,
    builder: here.builder,
    me,
    myRecordsKey: recordsKeypairFrom(fromHex(here.companyKey)).publicKey as Hex,
    signers: here.readers.signers,
    records: here.records,
    kept: coinsKeptOnThisDevice(browserInFlightRecords(), opener),
    inFlight: browserDepositsInFlight(opener),
    pay: async () => {
      throw new Fault(FAULT.depositCheckPays);
    }
  };
}

/** The wallet window that releases the company key, for a tab that holds none. */
const releaseTheCompanyKey = (companyId: string) => (copies: readonly CopyHandedIn[]) =>
  companyKeysForVaults(companyId, ACCOUNT_ORIGIN, undefined, undefined, copies);

/**
 * What the wallet's private deposit tells this page when it ends, as its entry names it: the key of the transaction
 * that created the deposit, and the states it says the deposit got to. Compared, never shown.
 */
const PRIVATE_DEPOSIT = {
  created: 'created',
  recorded: 'recorded',
  notYetSpendable: 'not-yet-spendable',
  notYetSeen: 'not-yet-seen',
  landedNotRecorded: 'landed-not-recorded'
} as const;

/** How the wallet stopped a private deposit it sent nothing for: the build step refused, or this vault held shut after its fee or the network said no. */
export const STOPPED = {
  notMade: 'not-made',
  declined: 'declined',
  tooLittleDust: 'too-little-dust',
  notPaid: 'not-paid',
  networkRefused: 'network-refused'
} as const;
export type Stopped = (typeof STOPPED)[keyof typeof STOPPED];

const STOPPED_KEY =
  /^act\.private-deposit\.why\.(?:(not-made)|held\.(declined|too-little-dust|not-paid|network-refused))$/u;

/** The kind of stop the wallet's refusal key names, or null for a key this page has no words of its own for. */
function stoppedOf(ended: ActOutcome): Stopped | null {
  if (ended.of !== 'stopped' || ended.refused === undefined) return null;
  const kind = STOPPED_KEY.exec(ended.refused);
  const named = kind?.[1] ?? kind?.[2];
  return Object.values(STOPPED).find((one) => one === named) ?? null;
}

const stoppedAs = (ended: ActOutcome): { readonly stopped?: Stopped } => {
  const kind = stoppedOf(ended);
  return kind === null ? {} : { stopped: kind };
};

/** How the wallet's private deposit ended, for this page: done, or failed and whether the deposit may have been sent. */
function endOfTheWalletsDeposit(ended: ActOutcome, amount: PrivateAmount | PublicAmount): Ended {
  const told = ended.outcome ?? {};
  /* A deposit the wallet recorded is done, even when the action stopped after it, in the upkeep it ends with: pressing again would put the money in twice. */
  const recorded = told['state'] === PRIVATE_DEPOSIT.recorded || told['state'] === PRIVATE_DEPOSIT.notYetSpendable;
  if (ended.of === 'done' || recorded) {
    const created = told[PRIVATE_DEPOSIT.created];
    return {
      of: DEPOSITED.done,
      kind: DEPOSIT_KIND.private,
      amount,
      chainTransaction: typeof created === 'string' ? created : null,
      notYetSpendable: told['state'] === PRIVATE_DEPOSIT.notYetSpendable,
      earlier: null
    };
  }
  /*
   * It may have been sent when the wallet saw it, or it was handed over unconfirmed once the deposit's own step began,
   * or a stop that told nothing followed a hand-over; a send an earlier step made is no deposit.
   */
  const seen = told['state'] === PRIVATE_DEPOSIT.notYetSeen || told['state'] === PRIVATE_DEPOSIT.landedNotRecorded;
  const began = typeof told['vault'] === 'string';
  return {
    of: DEPOSITED.failed,
    kind: DEPOSIT_KIND.private,
    amount,
    mayHaveBeenSent: seen || ((began || ended.outcome === undefined) && (ended.relayed > 0 || ended.unconfirmed > 0)),
    refusal: ACT_REFUSAL.didNotFinish,
    reasons: [],
    ...stoppedAs(ended)
  };
}

type Ended = Extract<DepositNow, { of: 'done' | 'failed' }>;
type Run = (step: (to: DepositStep) => void, progress: (stage: VaultStage) => void) => Promise<Ended>;

/**
 * A private deposit of `units` of `code`, asked of the person's wallet by intent and made there whole: the wallet's
 * window is the first step, the deposit it makes, sends and records the second.
 */
function privately(
  personId: string,
  opening: PageView,
  vault: string,
  code: AssetId,
  units: bigint,
  amount: PrivateAmount | PublicAmount,
  registry: AssetRegistry
): Run {
  const companyId = opening.company;
  /* Where the company is on the chain, as the screen's view read it at the press: the wallet reads the rest itself. */
  const at = onTheChainIn(opening);
  at.catch(() => {
    /* said when the deposit reads it */
  });
  return async (step) => {
    const failed = (refusal: ActRefusal): Ended => ({
      of: DEPOSITED.failed,
      kind: DEPOSIT_KIND.private,
      amount,
      mayHaveBeenSent: false,
      refusal,
      reasons: []
    });
    if (!(await keyringFor(personId))) return failed(ACT_REFUSAL.notSignedIn);
    const where = await at;
    if (where === null) return failed(ACT_REFUSAL.didNotFinish);
    const { company, account } = where;
    const money = privateTokenFromTheWallet(async () => {
      throw new Fault(FAULT.privateDepositPaidHere);
    }, registry).money({ code, value: units });
    const ended = await privateDepositInTheWallet(
      {
        record: companyId,
        company,
        account,
        vault: vault.toLowerCase(),
        token: money.token.toLowerCase(),
        units: money.value
      },
      ACCOUNT_ORIGIN,
      {
        onStep: (reached) => step(reached.step >= 2 ? DEPOSIT_STEP.provingTheDeposit : DEPOSIT_STEP.payingInYourWallet)
      }
    );
    return endOfTheWalletsDeposit(ended, amount);
  };
}

/** A public deposit of `units` of `code`: the vault's public deposit, given only what a public deposit needs. */
function publicly(
  personId: string,
  companyId: string,
  vault: string,
  code: AssetId,
  units: bigint,
  amount: PrivateAmount | PublicAmount,
  registry: AssetRegistry
): Run {
  return (_step, progress) =>
    readThroughAViewOf(companyId, async (view) => {
      const failed = (refusal: ActRefusal): Ended => ({
        of: DEPOSITED.failed,
        kind: DEPOSIT_KIND.public,
        amount,
        mayHaveBeenSent: false,
        refusal,
        reasons: []
      });
      if (!(await keyringFor(personId))) return failed(ACT_REFUSAL.notSignedIn);
      const where = await onTheChainIn(view);
      if (where === null) return failed(ACT_REFUSAL.didNotFinish);
      const { company, account } = where;
      const holders = holdersIn(view);
      /*
       * The indexer is kept once read (the vault is read through it before anything is built): the send ends the view, and
       * the chain is still watched through this indexer after it. A read that failed is asked again when next needed.
       */
      let named: Awaited<ReturnType<typeof holders.indexer>> | undefined;
      const indexer = async () => (named ??= await holders.indexer());
      const pay: PublicDepositDoors['pay'] = (ask) => payIntoAVaultFromTheWallet(ACCOUNT_ORIGIN, ask);
      const doors: PublicDepositDoors = {
        sleep,
        progress,
        service: vaultServiceIn(view),
        builder: await theVaultBuilder(),
        company,
        account,
        onChain: holders.onChain,
        indexer,
        pay
      };
      const money = publicTokenFromTheWallet(pay, registry).money({ code, value: units });
      const done = await depositPubliclyIntoCompanyVault(doors, vault as Hex, money);
      return {
        of: DEPOSITED.done,
        kind: DEPOSIT_KIND.public,
        amount,
        chainTransaction: done.transactionHash,
        notYetSpendable: false,
        earlier: null
      };
    });
}

/** What a press of Put money in came to: started (with the deposit's end), refused before anything (the amount's reason, or the service's own answer that it refuses the vault), or one already running for this vault, so nothing was sent. */
export type PutMoneyIn =
  | { readonly of: typeof PUT_IN.started; readonly ended: Promise<DepositNow> }
  | { readonly of: typeof PUT_IN.refused; readonly why: AmountRefusal }
  | { readonly of: typeof PUT_IN.vaultRefused; readonly standing: VaultStanding }
  | { readonly of: typeof PUT_IN.alreadyRunning };

/**
 * PUTS `entry` OF THE PICKED TOKEN INTO THE VAULT `vault` of the company of `opening`, for `personId`, the way the
 * picked row names; no press sends while one runs here, and the deposit is held from the press to its end (`depositNow`).
 */
export function putMoneyIn(
  personId: string,
  opening: PageView,
  vault: string,
  pick: DepositPick,
  entry: string | typeof MAX,
  held: bigint | null,
  registry: AssetRegistry = assets,
  standing?: VaultStanding
): PutMoneyIn {
  if (DEPOSITS.get(keyOf(vault))?.of === DEPOSITED.running) return { of: PUT_IN.alreadyRunning };
  if (standing !== undefined && serviceRefusesVault(standing)) return { of: PUT_IN.vaultRefused, standing };
  const checked = amountToPutIn(entry, pick, held, registry);
  if (checked.of === PUT_IN.refused) return checked;
  const companyId = opening.company;
  const { units, amount } = checked;
  const kind = pick.kind;
  const steps = depositSteps(kind, kind === DEPOSIT_KIND.public || companyKeyHeldHere(companyId));
  const began = { sending: false };
  const step = (to: DepositStep): void => {
    const n = steps.indexOf(to) + 1;
    if (n === 0) return;
    setNow(vault, { of: DEPOSITED.running, kind, amount, steps, step: to, n, since: Date.now(), proofs: [] });
  };
  const progress = (stage: VaultStage): void => {
    if (stage === 'sending the deposit') began.sending = true;
    const to = STEP_OF_STAGE[stage];
    const current = DEPOSITS.get(keyOf(vault));
    if (to !== undefined && (current?.of === DEPOSITED.running ? current.step : undefined) !== to) step(to);
  };
  step(steps[0]!);
  const run =
    kind === DEPOSIT_KIND.private
      ? privately(personId, opening, vault, pick.code, units, amount, registry)
      : publicly(personId, companyId, vault, pick.code, units, amount, registry);
  const ended = run(step, progress)
    .catch((e: unknown): Ended => ({ of: DEPOSITED.failed, kind, amount, ...failedWith(e, began, kind) }))
    .then((end) => {
      setNow(vault, end);
      return end as DepositNow;
    });
  return { of: PUT_IN.started, ended };
}

/* ------------------------------------------------------------------ check my last deposit */

/** What a check of this browser's last deposit came to, compared by a screen. */
export const CHECKED = { checked: 'checked', refused: 'refused' } as const;

/** Why a check that judged a deposit shows no amount for it: its token is one the asset registry does not list. */
export const AMOUNT_UNSHOWN = { tokenNotListed: 'token-not-listed' } as const;
type AmountUnshown = (typeof AMOUNT_UNSHOWN)[keyof typeof AMOUNT_UNSHOWN];

/** The private amount of `value` of the private token `token`, as the registry names it, or null when it lists no such token. */
function privateAmountOf(token: string, value: bigint, registry: AssetRegistry): PrivateAmount | null {
  const asset = registry
    .all()
    .find((a) => typeof a.ledger.shielded === 'string' && a.ledger.shielded.toLowerCase() === token.toLowerCase());
  return asset === undefined ? null : privateAmount(value, asset.decimals, asset.symbol);
}

/**
 * WHAT CHECKING THE LAST PRIVATE DEPOSIT INTO A VAULT FOUND: where it stands, until when it can arrive, what it was or
 * why no amount is shown, and `earlier` deposits that can still land; `forSupport` is the shared code's sentence.
 */
export type LastDepositChecked =
  | {
      readonly of: typeof CHECKED.checked;
      readonly deposit: WhatThisBrowserDeposited['deposit']['state'];
      readonly until: number | null;
      readonly notYetSpendable: boolean;
      readonly named: number;
      readonly unnamed: number;
      /** Amounts the chain can name and that this check, which files nothing, left for a signer's wallet to name. */
      readonly toName: number;
      readonly forSupport: string;
      readonly deposited: PrivateAmount | null;
      readonly unshown: AmountUnshown | null;
      /** One more deposit the vault's deposit journal names, each as the check found it. */
      readonly earlier: readonly {
        readonly deposit: JournalledDeposit['state'];
        readonly until: number;
        readonly deposited: PrivateAmount | null;
        readonly unshown: AmountUnshown | null;
      }[];
    }
  | { readonly of: typeof CHECKED.refused; readonly why: ActRefusal; readonly reasons: readonly string[] };

/**
 * CHECKS THE LAST PRIVATE DEPOSIT INTO `vault`, for `personId`, against the chain and the vault's record; it files and
 * signs nothing, builds and sends nothing, and a tab without the company's key first asks the wallet to release it.
 */
export async function checkMyLastDeposit(
  personId: string,
  view: PageView,
  vault: string,
  registry: AssetRegistry = assets
): Promise<LastDepositChecked> {
  try {
    const here = await seatAndRecordsHere(personId, view, releaseTheCompanyKey(view.company));
    if (typeof here === 'string') return { of: CHECKED.refused, why: here, reasons: [] };
    /* A vault whose copy could not be gathered is said as unread, never checked as though it held nothing. */
    if (here.unread.has(vault.toLowerCase())) {
      const unread = here.unread.get(vault.toLowerCase());
      return { of: CHECKED.refused, why: refusalOf(unread), reasons: reasonsOf(unread) };
    }
    const found = await checkWhatThisBrowserDeposited(checkDoorsOf(here, here.mine), vault as Hex, { files: false });
    const d = found.deposit;
    const judged = found.checked ?? null;
    const deposited = judged === null ? null : privateAmountOf(judged.token, judged.value, registry);
    const earlier = (found.alsoJournalled ?? []).map((e) => {
      const amount = e.checked === undefined ? null : privateAmountOf(e.checked.token, e.checked.value, registry);
      return {
        deposit: e.state,
        until: e.until,
        deposited: amount,
        unshown: e.checked !== undefined && amount === null ? AMOUNT_UNSHOWN.tokenNotListed : null
      };
    });
    return {
      of: CHECKED.checked,
      deposit: d.state,
      until: d.state === 'still-on-its-way' || d.state === 'journalled-not-seen' ? d.until : null,
      earlier,
      notYetSpendable: d.state === 'recorded' && d.notYetSpendable !== undefined,
      named: found.named,
      unnamed: found.unnamed,
      toName: found.toName ?? 0,
      forSupport: sayWhatTheCheckFound(found),
      deposited,
      unshown: judged !== null && deposited === null ? AMOUNT_UNSHOWN.tokenNotListed : null
    };
  } catch (e) {
    return { of: CHECKED.refused, why: refusalOf(e), reasons: reasonsOf(e) };
  }
}
