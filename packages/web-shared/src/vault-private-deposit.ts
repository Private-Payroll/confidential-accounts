/**
 * A private deposit into a company's vault from a signer's own device, and the settling of one kept on its way; the
 * pool records the new note only once the chain holds it, with the transaction that made it.
 */
import type { AccountAddress, CompanyLabel, VaultAddress } from 'midnight-identity/profile/company-label';
import { readVaultAddress } from 'midnight-identity/profile/company-label';

import { bare, type Hex } from '../../../src/core/crypto.js';
import { messageOf } from '../../../src/core/what-was-thrown.js';
import type { DepositMoney } from '../../../src/midnight/deposits-on-the-chain.js';
import { afterDeposit } from '../../../src/midnight/vault-note-deposit.js';
import { isALostPoolRace, openPool, SealedNotePool } from '../../../src/midnight/vault-pool.js';
import { whyNotTheDepositBuilt } from './deposit-as-built.js';
import { endedIfItThrows, letGo, neverHandedOver } from './deposit-line-ended.js';
import { VaultSecretBeingChanged } from './deposit-on-device.js';
import { refusedBeforeSending } from './hand-over.js';
import type { Kept, KeptOnThisDevice } from './in-flight-on-this-device.js';
import { removalsOnTheChainHere } from './removals-on-the-chain.js';
import type { TransactionRead } from './vault-builder.js';
import { chainForADeposit, theCoinChosenHere } from './vault-deposit-chain.js';
import { type ChainHereDoors, type PoolDoors, until as untilSeen, type VaultChainView } from './vault-doors.js';
import { takesDepositsOrThrow } from './vault-fundable-here.js';
import { sentNothing } from './vault-start-stops.js';
import { creatingTransactionOfOutput, notesAsThisDeviceReadsThem, timeShown } from './vault-step-reads.js';
import type { VaultBuilderClient } from './vault-worker-client.js';

export { chainParametersForADeposit, LEDGER_PARAMETERS_HEADER } from './vault-deposit-chain.js';

export interface DepositDoors extends PoolDoors {
  /** The company's label, and the account that carries it: the wallet reads one off the other before it pays. */
  readonly company: CompanyLabel;
  readonly account: AccountAddress;
  readonly builder: VaultBuilderClient;
  readonly pay: (ask: {
    company: CompanyLabel;
    account: AccountAddress;
    vault: VaultAddress;
    transaction: string;
  }) => Promise<{ transaction: string; leaves: readonly unknown[] }>;
  readonly indexer: ChainHereDoors['indexer'];
  /** Where this device keeps a deposit it has sent until the chain holds it or it can no longer land. */
  readonly inFlight: DepositsInFlight;
  /** The time now, in milliseconds. */
  readonly clock?: () => number;
}

/** A deposit this device handed over and has not yet seen land: it names the coin, so it is kept only here, sealed. */
export interface DepositInFlight {
  readonly coin: { readonly nonce: Hex; readonly token: Hex; readonly value: string };
  /** When this was written, in milliseconds: after the build, so the transaction's time to live ends before `depositLandsBy` of it. */
  readonly recordedAt: number;
  /** The service's reference for the send, once it has one. */
  readonly txRef: string;
  /** The transaction's hash, once the service has named it. */
  readonly transactionHash: string | null;
}

/** One deposit in flight per vault on this device, changed or forgotten only under the claim it was kept with. */
export type DepositsInFlight = KeptOnThisDevice<DepositInFlight>;

/**
 * The longest a deposit can take to land: the hour its call lives (`ttlOneHour`) plus a quarter for the time from its
 * journal line to its build. Past this, a deposit the chain does not hold never will.
 */
export const DEPOSIT_TIME_TO_LIVE_MS = 75 * 60_000;

/** How far apart two devices' clocks may be when one judges a deposit another filed in the vault's deposit journal. */
export const DEPOSIT_CLOCKS_MAY_DIFFER_MS = 5 * 60_000;

/** When a deposit can no longer land, counted from this device's own time for it (when it was kept on its way). */
const depositLandsBy = (from: number): number => from + DEPOSIT_TIME_TO_LIVE_MS;

/**
 * The one window after which both judges of a private deposit say it never landed: the window plus the clock margin,
 * counted from a time no earlier than its journal line.
 */
const depositCannotLandAfter = (from: number): number => depositLandsBy(from) + DEPOSIT_CLOCKS_MAY_DIFFER_MS;

/** When a deposit the journal names can no longer land, from its line's time; a line with no readable time is past it. */
export const journalledDepositLandsBy = (attemptedAt: unknown): number => {
  const at = typeof attemptedAt === 'string' ? Date.parse(attemptedAt) : Number.NaN;
  return Number.isFinite(at) ? depositCannotLandAfter(at) : Number.NEGATIVE_INFINITY;
};

/** **THE DEPOSIT MAY HAVE BEEN SENT AND THE VAULT DOES NOT HOLD IT YET.** The money may have moved. */
export class DepositNotYetSeen extends Error {
  constructor(
    readonly vault: Hex,
    readonly txRef: string
  ) {
    super(
      `${txRef === '' ? 'the deposit may have been sent' : `the deposit was sent (${txRef})`} and has not reached ` +
        'the vault yet. It may still arrive; if it does not, no money moved. Do not put the same money in again to ' +
        'replace it: if both arrive, the vault holds both. In a minute or two, press "Check my last deposit" in this ' +
        "browser to add it to the vault's record once it arrives."
    );
    this.name = 'DepositNotYetSeen';
  }
}

/** The deposit is in the vault and not yet in its record; nothing is recorded until it can be, and the next check asks again. */
export class DepositLandedNotYetRecorded extends Error {
  constructor(
    readonly vault: Hex,
    readonly txRef: string
  ) {
    super(
      `the deposit${txRef === '' ? '' : ` (${txRef})`} is in the vault. This page could not yet read the transfer ` +
        "that brought it in, so it is not in the vault's record and cannot be used for a payment yet. In a minute or " +
        'two, press "Check my last deposit" in this browser to add it. Do not put the same money in again.'
    );
    this.name = 'DepositLandedNotYetRecorded';
  }
}

/** An earlier deposit from this browser can still arrive, so no coin is chosen: it could be the same one, refused after its fee. */
export class DepositStillInFlight extends Error {
  constructor(
    readonly vault: Hex,
    readonly txRef: string,
    readonly until: number
  ) {
    const at = timeShown(until);
    super(
      `an earlier deposit into this vault from this browser${txRef === '' ? '' : ` (${txRef})`} has not reached the ` +
        `vault yet, and can still arrive until ${at}. Nothing new was prepared or sent. Try again after ${at}: if the ` +
        'earlier deposit has arrived by then, it is recorded first; if it has not, it never will, and your new deposit ' +
        'goes ahead.'
    );
    this.name = 'DepositStillInFlight';
  }
}

/** Another tab of this browser started a deposit into this vault; only one is kept on its way per vault. */
export class DepositStartedElsewhere extends Error {
  readonly nothingWasSent = true as const;
  constructor(readonly vault: Hex) {
    super(
      'another deposit into this vault started in another tab or window of this browser a moment ago, so this one ' +
        'stopped before your wallet was asked. Nothing was sent and no money moved. Wait a minute and try again: this ' +
        'page then tells you if that deposit is still on its way.'
    );
    this.name = 'DepositStartedElsewhere';
  }
}

/** A deposit refused before anything is read or chosen: what it names is not a vault's address. */
export class NotAVaultAddress extends Error {
  readonly nothingWasSent = true;
  constructor(readonly named: string) {
    super("this is not a vault's address, so no money goes in.");
    this.name = 'NotAVaultAddress';
  }
}

/** The deposit was not sent after the wallet finished it; only the wallet lets go of the coins it set aside. */
export class DepositNotSent extends Error {
  constructor(
    readonly vault: Hex,
    why: string
  ) {
    super(
      `the deposit was not sent, so no money moved (${why}). You can put money in again now. Your wallet may show ` +
        'part of its balance as held for this deposit until the transaction it finished can no longer be sent; only ' +
        'your wallet can release that hold.'
    );
    this.name = 'DepositNotSent';
  }
}

/** The built deposit could land after every check says it never will, or its time to live cannot be read, so it was not sent. */
export class DepositMayOutliveItsWindow extends Error {
  constructor(readonly vault: Hex) {
    super(
      'the deposit was not sent and no money moved: the transaction built for it could still have arrived after ' +
        'this page would say it never will. Your wallet was not asked to pay. You can put money in again now.'
    );
    this.name = 'DepositMayOutliveItsWindow';
  }
}

/** The wallet handed back another private deposit than the one this device built, so it was not sent and no money moved. */
export class DepositNotAsBuilt extends DepositNotSent {
  constructor(vault: Hex, why: string) {
    super(vault, `your wallet handed back a deposit other than the one this device built: ${why}`);
    this.name = 'DepositNotAsBuilt';
  }
}

const inFlightCoin = (d: DepositInFlight) => ({
  nonce: d.coin.nonce,
  token: d.coin.token,
  value: BigInt(d.coin.value)
});

/** What a deposit left in the vault's record, once the chain holds it. */
interface DepositRecorded {
  readonly note: { nonce: Hex; token: Hex; value: bigint; createdIn?: Hex };
  /** Present, saying why, when the note is recorded without its creating transaction, so it cannot be paid out yet. */
  readonly notYetSpendable?: string;
}

/**
 * Records a deposit the vault's notes hold, once, and forgets it as in flight; `giveUp`, past its time to live, records
 * it without the transaction that made it if that still cannot be read.
 */
async function recordLandedDeposit(
  doors: DepositDoors,
  vault: Hex,
  d: Kept<DepositInFlight>,
  output: string,
  how: { readonly waiting: boolean; readonly giveUp: boolean }
): Promise<DepositRecorded> {
  const coin = inFlightCoin(d);
  let found = await creatingTransactionOfOutput(doors, vault, output, d.transactionHash);
  if (found.state === 'not-yet' && how.waiting) {
    found =
      (await untilSeen(doors, async () => {
        const again = await creatingTransactionOfOutput(doors, vault, output, d.transactionHash);
        return again.state === 'not-yet' ? null : again;
      })) ?? found;
  }
  if (found.state === 'not-yet') {
    /* The vault holds the note and its transaction is not readable yet: nothing is written, and asking again answers it. */
    if (!how.giveUp) throw new DepositLandedNotYetRecorded(vault, d.txRef);
    found = { state: 'unknown', why: 'this page could not read the transfer that brought it in' };
  }
  const note = { ...coin, ...(found.state === 'found' ? { createdIn: found.createdIn } : {}) };
  const pool = new SealedNotePool(
    doors.records('pool'),
    { signerId: doors.me.signerId, wrappingSecret: doors.me.wrappingSecret },
    doors.signers
  );
  const ATTEMPTS = 5;
  for (let attempt = 1; ; attempt += 1) {
    const now = await pool.load(vault);
    if (now.notes.some((n) => n.nonce.toLowerCase() === coin.nonce.toLowerCase())) break;
    try {
      await pool.save(vault, { notes: afterDeposit(now, note).notes }, now.readAt);
      break;
    } catch (cause) {
      if (!isALostPoolRace(cause) || attempt === ATTEMPTS) throw cause;
    }
  }
  /*
   * The coin is kept on this device before its record of the deposit on its way is let go, so a rebuild here finds
   * it even when the company's service withholds the journal and the pool. A keep that fails loses nothing filed.
   */
  try {
    await doors.kept?.keep(vault, [coin]);
  } catch {
    /* The deposit is recorded in the vault's pool; only this device's own extra copy of its coin is missing. */
  }
  await letGo(doors, vault, d.claim);
  return { note, ...(found.state === 'unknown' ? { notYetSpendable: found.why } : {}) };
}

/**
 * Where a deposit's coin stands as the chain and the vault's record show it: recorded, held, spent, made but never
 * named, or unseen. The one judge of whether a private deposit landed; it files nothing.
 */
export async function depositAsTheChainShows(
  doors: DepositDoors,
  vault: Hex,
  coin: { readonly nonce: string; readonly token: string; readonly value: string },
  view: VaultChainView
): Promise<{ readonly is: 'recorded' | 'held' | 'spent' | 'made-unnamed' | 'unseen'; readonly output: string }> {
  const { output, held } = await doors.builder.commitments({
    vault,
    coin: coin as { nonce: Hex; token: Hex; value: string }
  });
  const made = (view.everCreated ?? []).some((c) => bare(c) === bare(output));
  const pool = new SealedNotePool(
    doors.records('pool'),
    { signerId: doors.me.signerId, wrappingSecret: doors.me.wrappingSecret },
    doors.signers
  );
  const nonce = coin.nonce.toLowerCase();
  if (made && (await pool.load(vault)).notes.some((n) => n.nonce.toLowerCase() === nonce))
    return { is: 'recorded', output };
  if ((view.notes ?? []).some((n) => n.toLowerCase() === held.toLowerCase())) return { is: 'held', output };
  if (!made) return { is: 'unseen', output };
  for (const v of await doors.records('pool').versions(vault)) {
    if (v.neverEntered === true) continue;
    try {
      const page = openPool(v.sealed, doors.me.signerId, doors.me.wrappingSecret, { record: 'pool' }) as {
        notes?: { nonce?: string }[];
      };
      if ((page.notes ?? []).some((n) => String(n.nonce).toLowerCase() === nonce)) return { is: 'spent', output };
    } catch {
      /* a version this signer cannot open names nothing it can read */
    }
  }
  return { is: 'made-unnamed', output };
}

/**
 * What became of a deposit kept on its way, as `depositAsTheChainShows` judges its coin: recorded, forgotten or kept;
 * with `files` false, a deposit the vault holds is said to be owed its record and kept for a signer's wallet.
 */
export async function settleDepositInFlight(
  doors: DepositDoors,
  vault: Hex,
  view?: VaultChainView,
  files = true
): Promise<
  | { state: 'none' | 'never-landed' | 'already-recorded' | 'landed-owed-its-record' | 'landed-and-since-spent' }
  | ({ state: 'recorded' } & DepositRecorded)
> {
  const d = await doors.inFlight.get(vault);
  if (d === null) return { state: 'none' };
  const seen = view ?? (await notesAsThisDeviceReadsThem(doors, vault));
  const { is, output } = await depositAsTheChainShows(doors, vault, d.coin, seen);
  const until = depositCannotLandAfter(d.recordedAt);
  const past = (doors.clock ?? Date.now)() > until;
  if (is === 'recorded' || is === 'spent') {
    await letGo(doors, vault, d.claim);
    return { state: is === 'recorded' ? 'already-recorded' : 'landed-and-since-spent' };
  }
  if (is === 'held') {
    if (!files) return { state: 'landed-owed-its-record' };
    return {
      state: 'recorded',
      ...(await recordLandedDeposit(doors, vault, d, output, { waiting: false, giveUp: past }))
    };
  }
  if (is === 'made-unnamed') throw new DepositLandedNotYetRecorded(vault, d.txRef);
  if (past) {
    await letGo(doors, vault, d.claim);
    return { state: 'never-landed' };
  }
  throw new DepositStillInFlight(vault, d.txRef, until);
}

/**
 * The deposit the wallet paid for, handed to the service to send. A failure is a deposit that may have been sent, unless
 * the service marks it as having sent nothing; then its journal line is let go and the deposit is said not to be sent.
 */
async function sentToTheService(
  doors: DepositDoors,
  vault: Hex,
  transaction: string,
  claim: NonNullable<Awaited<ReturnType<DepositDoors['inFlight']['claim']>>>
): Promise<{ txRef: string; transactionHash: string | null }> {
  doors.progress?.('sending the deposit');
  try {
    return await doors.service.deposit(vault, transaction);
  } catch (e) {
    if (!sentNothing(e)) throw new DepositNotYetSeen(vault, '');
    /* Handed to the service: its word that nothing left is not this device's own, so the journal line is not marked. */
    await letGo(doors, vault, claim);
    throw new DepositNotSent(vault, messageOf(e));
  }
}

/** Refuses a deposit the wallet handed back other than as built, or one a change of the vault's secret began during. */
async function refuseADepositChangedOnItsWay(
  doors: DepositDoors,
  vault: Hex,
  coin: { readonly nonce: Hex },
  paid: { readonly transaction: string },
  read: TransactionRead | null,
  asBuilt: { readonly account: Hex; readonly coin: string },
  removals: Awaited<ReturnType<typeof removalsOnTheChainHere>>,
  claim: NonNullable<Parameters<typeof neverHandedOver>[4]>
): Promise<void> {
  const handedBack =
    typeof doors.builder.readTransaction === 'function'
      ? await doors.builder.readTransaction({ transaction: paid.transaction }).catch(() => null)
      : null;
  const notAsBuilt = whyNotTheDepositBuilt(handedBack, read, { vault, ...asBuilt });
  if (notAsBuilt !== null) {
    throw await neverHandedOver(doors, vault, coin.nonce, new DepositNotAsBuilt(vault, notAsBuilt), claim);
  }
  /* A removal counted while the deposit was built and paid for refuses it here, before it is sent. */
  const countNow = await removalsOnTheChainHere(doors, vault).catch((e: unknown) => e);
  if (countNow !== removals) {
    throw await neverHandedOver(
      doors,
      vault,
      coin.nonce,
      countNow instanceof Error
        ? refusedBeforeSending(new Error(`${countNow.message.replace(/ Try again\.$/u, '')} Nothing was sent.`))
        : new VaultSecretBeingChanged(vault),
      claim
    );
  }
}

/**
 * Puts a private deposit into the vault from this device; from the send on, every failure but one the send marks as
 * having sent nothing says the deposit may have landed.
 */
export async function depositIntoCompanyVault(
  doors: DepositDoors,
  vault: Hex,
  money: DepositMoney
): Promise<
  {
    txRef: string;
    transactionHash: string | null;
    /** What became of an earlier deposit kept on its way in `doors.inFlight`, settled before this one chose its coin. */
    earlier?: Awaited<ReturnType<typeof settleDepositInFlight>>;
    /** Present when the deposit's line could not be filed, so the deposit page's check panel does not show it. */
    notOnTheCheckPanel?: true;
  } & DepositRecorded
> {
  const vaultAddress = readVaultAddress(vault);
  if (vaultAddress === null) throw new NotAVaultAddress(vault);
  /* Read on this device: the vault must be one the company's account adopted, as this signer's own wallet reads the chain. */
  doors.progress?.('checking the vault');
  const answer = await takesDepositsOrThrow(doors, vault);
  /* Asked before a coin is chosen or the wallet is asked, so a deposit into a vault not yet started books nothing. */
  if (answer.of !== 'fundable') throw new Error(answer.why);
  const view = answer.view;
  if (view.state === undefined) throw new Error("the chain does not show this vault's state, so no money goes in.");
  // An earlier deposit from this device is settled first, even when this one is refused below: while it can still
  // land, no coin is chosen, because it could be the same coin.
  const earlier = await settleDepositInFlight(doors, vault, view);
  // Read before a coin is chosen, so a chain that cannot be read leaves no coin chosen or recorded; the deposit is
  // built with these, never the ledger's starting parameters.
  const chain = await chainForADeposit(doors, vault);
  const commitments = (coin: { nonce: Hex; token: Hex; value: bigint }) =>
    doors.builder.commitments({
      vault,
      coin: { nonce: coin.nonce, token: coin.token, value: coin.value.toString() }
    });
  const { coin, sender, removals, choosing, journalled } = await theCoinChosenHere(doors, vault, money, {
    state: view.state,
    chain
  });
  doors.progress?.('building the deposit');
  const built = await endedIfItThrows(doors, vault, coin.nonce, () =>
    doors.builder.deposit({
      vault,
      account: chain.account,
      coin: { nonce: coin.nonce, token: coin.token, value: coin.value.toString() },
      sender: sender.toString(),
      reference: '',
      chain
    })
  );
  // Read off the worker before the wallet is asked, and never moved below the send: afterwards a stopped worker
  // would read as a failure of a deposit that may have been sent.
  const { output, held } = await endedIfItThrows(doors, vault, coin.nonce, () => commitments(coin));
  // The built transaction must end inside the windows counted from its journal line and its record here, without the
  // clock margin, or a reader whose clock runs ahead could say it never landed while it still can.
  const recordedAt = (doors.clock ?? Date.now)();
  const read =
    typeof doors.builder.readTransaction === 'function'
      ? await doors.builder.readTransaction({ transaction: built.tx }).catch(() => null)
      : null;
  const endsBy = read?.timeToLive ?? null;
  if (endsBy === null || endsBy > depositLandsBy(choosing) || endsBy > depositLandsBy(recordedAt)) {
    throw await neverHandedOver(doors, vault, coin.nonce, new DepositMayOutliveItsWindow(vault));
  }
  // Kept before the wallet is asked, and never moved below the send: from the send on the money may move, and this is
  // what the next deposit from here looks for first.
  const coinOnTheWire = { nonce: coin.nonce, token: coin.token, value: coin.value.toString() };
  const first: DepositInFlight = { coin: coinOnTheWire, recordedAt, txRef: '', transactionHash: null };
  /* Kept only where nothing is: another tab's deposit into this vault, kept since this one settled, stops this one here. */
  const claim = await endedIfItThrows(doors, vault, coin.nonce, () => doors.inFlight.claim(vault, first));
  if (claim === null) {
    throw await neverHandedOver(doors, vault, coin.nonce, new DepositStartedElsewhere(vault));
  }
  let inFlight: Kept<DepositInFlight> = { ...first, claim };
  doors.progress?.('asking your wallet');
  let paid: { transaction: string; leaves: readonly unknown[] };
  try {
    paid = await doors.pay({
      company: doors.company,
      account: doors.account,
      vault: vaultAddress,
      transaction: built.tx
    });
  } catch (e) {
    throw await neverHandedOver(doors, vault, coin.nonce, e instanceof Error ? e : new Error(String(e)), claim);
  }
  /* The wallet balanced, proved and signed the deposit out of this device's sight: it is sent only if it still puts in exactly the coin built here. */
  const asBuilt = { account: chain.account, coin: output };
  await refuseADepositChangedOnItsWay(doors, vault, coin, paid, read, asBuilt, removals, claim);
  const sent = await sentToTheService(doors, vault, paid.transaction, claim);
  inFlight = { ...inFlight, txRef: sent.txRef, transactionHash: sent.transactionHash };
  await doors.inFlight
    .update(vault, claim, {
      coin: inFlight.coin,
      recordedAt: inFlight.recordedAt,
      txRef: sent.txRef,
      transactionHash: sent.transactionHash
    })
    .catch(() => {
      /* the record kept before still names the coin, and the chain is asked by its commitment */
    });
  doors.progress?.('recording the deposit');
  const seen = await untilSeen(doors, async () => {
    /* The deposit is sent: a read that fails now is asked again, and never reported as nothing sent. */
    const v = await notesAsThisDeviceReadsThem(doors, vault).catch(() => null);
    return (v?.notes ?? []).some((n) => n.toLowerCase() === held.toLowerCase()) ? true : null;
  });
  if (!seen) throw new DepositNotYetSeen(vault, sent.txRef);
  const recorded = await recordLandedDeposit(doors, vault, inFlight, output, { waiting: true, giveUp: false });
  doors.progress?.('done');
  return {
    txRef: sent.txRef,
    transactionHash: sent.transactionHash,
    ...recorded,
    ...(earlier.state === 'none' ? {} : { earlier }),
    ...(journalled ? {} : { notOnTheCheckPanel: true as const })
  };
}
