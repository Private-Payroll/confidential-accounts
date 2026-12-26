import type { CopyHandedIn } from 'midnight-identity/profile/request';
import { type AssetId, type AssetRegistry, assets } from 'vaults-core/core/assets.js';
import { fromHex, type Hex } from 'vaults-core/core/crypto.js';
import { recordsKeypairFrom } from 'vaults-core/midnight/company-nonce-secret.js';
import { type PrivateAmount, privateAmount, type PublicAmount, publicAmount } from 'vaults-ui';
import {
  checkTheDepositsFiled,
  type DepositCheckDoors,
  type DepositsChecked,
  type JournalledDeposit,
  sayWhatTheCheckFound
} from 'vaults-web-shared/check-what-this-browser-sent.js';
import {
  AFTER_REFUSAL,
  type AfterRefusal,
  DEPOSIT_STATE,
  DEPOSIT_STOP,
  type DepositStop
} from 'vaults-web-shared/deposit-ends.js';
import type { DeviceSigner } from 'vaults-web-shared/deposit-on-device.js';
import { depositMoneyOf } from 'vaults-web-shared/deposit-source.js';
import { companyKeyReleasedFor, companyKeysForVaults, depositInTheWallet } from 'vaults-web-shared/keyring.js';
import type { VaultService } from 'vaults-web-shared/vault-service.js';
import { vaultServiceThrough } from 'vaults-web-shared/vault-service-through-the-view.js';
import type { ActOutcome } from 'vaults-web-shared/wallet-sign-in.js';

import { readVaultName } from './company-vaults-read.js';
import { onTheChainIn, type PageView, walletIndexerIn } from './filing-judge.js';
import { keyringFor } from './keyring-person.js';
import { ACT_REFUSAL, type ActRefusal, refusalOf } from './refusals.js';
import { ACCOUNT_ORIGIN } from './session.js';
import { type SeatAndRecordsHere, seatAndRecordsHere } from './vault-private-money.js';

export { AFTER_REFUSAL, DEPOSIT_STOP, type DepositStop };

/* Putting money into a vault from a screen. One deposit per vault is started from a press and kept in the tab; the
 * person's wallet makes it whole, and a private pick never becomes a public one. */

/** How money goes in: privately, as a private token, or publicly, as a public one. Decided by the row the person picked, and by nothing else. */
export const DEPOSIT_KIND = { private: 'private', public: 'public' } as const;
type DepositKind = (typeof DEPOSIT_KIND)[keyof typeof DEPOSIT_KIND];

/** The ways money can be put in, in the order a screen lists them. Another way is another entry, with the kinds it can bring. */
export const DEPOSIT_METHODS = [
  { id: 'from-your-wallet', kinds: [DEPOSIT_KIND.private, DEPOSIT_KIND.public] }
] as const;
export type DepositMethod = (typeof DEPOSIT_METHODS)[number]['id'];

/** The steps of a deposit a screen shows, one phrase each, in the order they run: the wallet's window, then what it makes. */
export const DEPOSIT_STEP = {
  payingInYourWallet: 'paying-in-your-wallet',
  makingTheDeposit: 'making-the-deposit'
} as const;
export type DepositStep = (typeof DEPOSIT_STEP)[keyof typeof DEPOSIT_STEP];

const STEPS: readonly DepositStep[] = [DEPOSIT_STEP.payingInYourWallet, DEPOSIT_STEP.makingTheDeposit];

/** Whether this tab holds the company key the person's wallet released for `companyId`: without it, checking the last deposit first opens the company's records in the wallet. */
export const companyKeyHeldHere = (companyId: string): boolean => companyKeyReleasedFor(companyId) !== null;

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
  alreadyRunning: 'already-running'
} as const;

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

/** A deposit into one vault from this tab, as a screen shows it: running, done with the chain's own transaction, or failed. */
export type DepositNow =
  | {
      readonly of: typeof DEPOSITED.running;
      readonly kind: DepositKind;
      readonly amount: PrivateAmount | PublicAmount;
      readonly steps: readonly DepositStep[];
      readonly step: DepositStep;
      readonly n: number;
      readonly since: number;
    }
  | {
      readonly of: typeof DEPOSITED.done;
      readonly kind: DepositKind;
      readonly amount: PrivateAmount | PublicAmount;
      readonly chainTransaction: string | null;
      readonly notYetSpendable: boolean;
    }
  | {
      readonly of: typeof DEPOSITED.failed;
      readonly kind: DepositKind;
      readonly amount: PrivateAmount | PublicAmount;
      readonly mayHaveBeenSent: boolean;
      readonly refusal: ActRefusal;
      readonly reasons: readonly string[];
      /** Which stop of the wallet's it was, where this page has words of its own for it. */
      readonly stopped?: DepositStop;
      /** For one that may have been sent: the time until which it can still arrive, epoch ms, as the wallet said it. */
      readonly until?: number;
      /** The chain refused the deposit, so nothing went into the vault: what the vault does now, as the wallet read it after. */
      readonly chainRefused?: AfterRefusal;
    };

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
  return DEPOSITS.get(keyOf(vault)) ?? null;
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

/** An error's own message and those of what caused it, for support. */
function reasonsOf(e: unknown): string[] {
  const out: string[] = [];
  for (let at: unknown = e, depth = 0; at instanceof Error && depth < 4; at = at.cause, depth += 1)
    out.push(at.message);
  return out;
}

/** The named stop the wallet ended with, or null for one this page has no words of its own for. */
const stoppedOf = (ended: ActOutcome): DepositStop | null =>
  ended.of === 'stopped' ? (Object.values(DEPOSIT_STOP).find((stop) => stop === ended.code) ?? null) : null;

/** What a vault that refused the deposit does now, as the wallet's stop names it; not known for any other name. */
const afterRefusalOf = (ended: ActOutcome): AfterRefusal =>
  (ended.of === 'stopped' ? Object.values(AFTER_REFUSAL).find((after) => after === ended.code) : undefined) ??
  AFTER_REFUSAL.notKnown;

type Ended = Extract<DepositNow, { of: 'done' | 'failed' }>;

/** How the wallet's deposit ended, for this page: done, or failed and whether the deposit may have been sent. */
function endOfTheWalletsDeposit(ended: ActOutcome, kind: DepositKind, amount: PrivateAmount | PublicAmount): Ended {
  const {
    state,
    created,
    landed,
    untilMinute: minute
  }: Readonly<Partial<Record<'state' | 'created' | 'landed' | 'untilMinute', unknown>>> = ended.outcome ?? {};
  /* A deposit the wallet recorded is done, even when the action stopped in what it does after: pressing again would put the money in twice. */
  if (
    ended.of === 'done' ||
    state === DEPOSIT_STATE.recorded ||
    state === DEPOSIT_STATE.notYetSpendable ||
    state === DEPOSIT_STATE.landed
  ) {
    const hash = kind === DEPOSIT_KIND.private ? created : landed;
    return {
      of: DEPOSITED.done,
      kind,
      amount,
      chainTransaction: typeof hash === 'string' ? hash : null,
      notYetSpendable: state === DEPOSIT_STATE.notYetSpendable
    };
  }
  /* Only the wallet says that nothing left: by its state, or, where it told none, by having handed nothing over. */
  const unsaid = state !== DEPOSIT_STATE.notSent && state !== DEPOSIT_STATE.refused;
  const mayHaveBeenSent = state === undefined ? ended.unconfirmed > 0 : unsaid;
  const stopped = stoppedOf(ended);
  return {
    of: DEPOSITED.failed,
    kind,
    amount,
    mayHaveBeenSent,
    refusal: ACT_REFUSAL.didNotFinish,
    reasons: [],
    ...(stopped === null ? {} : { stopped }),
    ...(typeof minute === 'number' ? { until: minute * 60_000 } : {}),
    ...(state === DEPOSIT_STATE.refused ? { chainRefused: afterRefusalOf(ended) } : {})
  };
}

/** What a press asks of the wallet: the vault, the picked token and how it goes in, and the amount as checked. */
interface Asked {
  readonly personId: string;
  readonly opening: PageView;
  readonly vault: string;
  readonly pick: DepositPick;
  readonly units: bigint;
  readonly amount: PrivateAmount | PublicAmount;
  readonly registry: AssetRegistry;
}

/** A deposit asked of the person's wallet by intent and made there whole: its window is the first step, what it makes the second. */
async function inTheWallet(
  { personId, opening, vault, pick, units, amount, registry }: Asked,
  step: (to: DepositStep) => void
): Promise<Ended> {
  /* Where the company is on the chain, as the screen's view read it at the press: the wallet reads the rest itself. */
  const at = onTheChainIn(opening);
  at.catch(() => {
    /* said when the deposit reads it */
  });
  const failed = (refusal: ActRefusal): Ended => ({
    of: DEPOSITED.failed,
    kind: pick.kind,
    amount,
    mayHaveBeenSent: false,
    refusal,
    reasons: []
  });
  if (!(await keyringFor(personId))) return failed(ACT_REFUSAL.notSignedIn);
  const where = await at;
  if (where === null) return failed(ACT_REFUSAL.didNotFinish);
  const money = depositMoneyOf(pick.kind, { code: pick.code, value: units }, registry);
  const ended = await depositInTheWallet(
    {
      kind: pick.kind,
      record: opening.company,
      company: where.company,
      account: where.account,
      vault: vault.toLowerCase(),
      called: await readVaultName(personId, opening, vault),
      token: money.token.toLowerCase(),
      units: money.value
    },
    ACCOUNT_ORIGIN,
    {
      onStep: (reached) => step(reached.step >= 2 ? DEPOSIT_STEP.makingTheDeposit : DEPOSIT_STEP.payingInYourWallet)
    }
  );
  return endOfTheWalletsDeposit(ended, pick.kind, amount);
}

/** Whether the wallet had said it was making the deposit into `vault` when its ask failed. */
const wasBeingMade = (vault: string): boolean => {
  const now = DEPOSITS.get(keyOf(vault));
  return now?.of === DEPOSITED.running && now.step === DEPOSIT_STEP.makingTheDeposit;
};

/** What a press of Put money in came to: started (with the deposit's end), refused before anything for the amount, since only the wallet says whether the vault takes money, or one already running for this vault, so nothing was sent. */
export type PutMoneyIn =
  | { readonly of: typeof PUT_IN.started; readonly ended: Promise<DepositNow> }
  | { readonly of: typeof PUT_IN.refused; readonly why: AmountRefusal }
  | { readonly of: typeof PUT_IN.alreadyRunning };

/**
 * Puts `entry` of the picked token into `vault` of the company of `opening`, the way the picked row names; no press
 * sends while one runs here, and the deposit is held from the press to its end (`depositNow`).
 */
export function putMoneyIn(
  personId: string,
  opening: PageView,
  vault: string,
  pick: DepositPick,
  entry: string | typeof MAX,
  held: bigint | null,
  registry: AssetRegistry = assets
): PutMoneyIn {
  if (DEPOSITS.get(keyOf(vault))?.of === DEPOSITED.running) return { of: PUT_IN.alreadyRunning };
  const checked = amountToPutIn(entry, pick, held, registry);
  if (checked.of === PUT_IN.refused) return checked;
  const { units, amount } = checked;
  const { kind } = pick;
  const step = (to: DepositStep): void => {
    const now = DEPOSITS.get(keyOf(vault));
    if (now?.of === DEPOSITED.running && now.step === to) return;
    const n = STEPS.indexOf(to) + 1;
    setNow(vault, { of: DEPOSITED.running, kind, amount, steps: STEPS, step: to, n, since: Date.now() });
  };
  /* The deposit before it is put away, so this press starts at its first step. */
  DEPOSITS.delete(keyOf(vault));
  step(DEPOSIT_STEP.payingInYourWallet);
  const ended = inTheWallet({ personId, opening, vault, pick, units, amount, registry }, step)
    /* The wallet sends the deposit and says how it ended: an ask cut off while it was made cannot say nothing was sent. */
    .catch((e: unknown): Ended => ({
      of: DEPOSITED.failed,
      kind,
      amount,
      mayHaveBeenSent: wasBeingMade(vault),
      refusal: refusalOf(e),
      reasons: reasonsOf(e)
    }))
    .then((end) => {
      setNow(vault, end);
      return end as DepositNow;
    });
  return { of: PUT_IN.started, ended };
}

/* ------------------------------------------------------------------ check my last deposit */

const sleep = (ms: number): Promise<void> =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

/** Who holds the company and the indexer its wallet reads through, as `view` asked the person's wallet once for them. */
const holdersIn = (view: PageView) => ({
  onChain: async () => ({ holders: await view.holders() }),
  indexer: () => walletIndexerIn(view)
});

/** The vault routes a check reaches through `view`. */
const vaultServiceIn = (view: PageView): VaultService => vaultServiceThrough({ current: () => view });

/** What checking the private deposits filed for a vault is given, from this signer's seat here: records that file nothing. */
function checkDoorsOf(here: SeatAndRecordsHere, me: DeviceSigner): DepositCheckDoors {
  const holders = holdersIn(here.view);
  return {
    sleep,
    progress: () => undefined,
    service: vaultServiceIn(here.view),
    account: here.account,
    onChain: holders.onChain,
    indexer: holders.indexer,
    builder: here.builder,
    me,
    myRecordsKey: recordsKeypairFrom(fromHex(here.companyKey)).publicKey as Hex,
    signers: here.readers.signers,
    records: here.records
  };
}

/** The wallet window that releases the company key, for a tab that holds none. */
const releaseTheCompanyKey = (companyId: string) => (copies: readonly CopyHandedIn[]) =>
  companyKeysForVaults(companyId, ACCOUNT_ORIGIN, undefined, undefined, copies);

/** What a check of the deposits filed came to, compared by a screen. */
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
      readonly deposit: DepositsChecked['deposit']['state'];
      readonly until: number | null;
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
    const found = await checkTheDepositsFiled(checkDoorsOf(here, here.mine), vault as Hex);
    const d = found.deposit;
    const judged = found.checked ?? null;
    const deposited = judged === null ? null : privateAmountOf(judged.token, judged.value, registry);
    const earlier = found.alsoJournalled.map((e) => {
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
      until: d.state === 'journalled-not-seen' ? d.until : null,
      earlier,
      unnamed: found.unnamed,
      toName: found.toName,
      forSupport: sayWhatTheCheckFound(found),
      deposited,
      unshown: judged !== null && deposited === null ? AMOUNT_UNSHOWN.tokenNotListed : null
    };
  } catch (e) {
    return { of: CHECKED.refused, why: refusalOf(e), reasons: reasonsOf(e) };
  }
}
