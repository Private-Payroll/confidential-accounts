/** A private deposit into a company's vault, built, paid for, sent and recorded in a signer's own wallet. */
import type { AccountAddress, CompanyLabel, VaultAddress } from 'midnight-identity/profile/company-label';
import { readVaultAddress } from 'midnight-identity/profile/company-label';
import type { Hex } from 'vaults-core/core/crypto.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import type { DepositMoney } from 'vaults-core/midnight/deposits-on-the-chain.js';

import { whyNotTheDepositBuilt } from './deposit-as-built.js';
import { depositHandedOver } from './deposit-handed-over.js';
import { endedIfItThrows, neverHandedOver } from './deposit-line-ended.js';
import { VaultSecretBeingChanged } from './deposit-on-device.js';
import { type HandOver, refusedBeforeSending } from './hand-over.js';
import { ownCallOnChain } from './own-call-on-chain.js';
import {
  DEPOSIT_TIME_TO_LIVE_MS,
  type DepositInFlight,
  DepositLandedNotYetRecorded,
  depositLandsBy,
  DepositMayOutliveItsWindow,
  DepositNotAsBuilt,
  DepositNotSent,
  DepositNotYetSeen,
  DepositStartedElsewhere,
  DepositStillInFlight,
  EarlierDepositEnded,
  EarlierDepositNotRecorded,
  NotAVaultAddress
} from './private-deposit-in-flight.js';
import {
  A_PRIVATE_DEPOSIT,
  type DepositRecorded,
  type DepositSettlingDoors,
  recordLandedDeposit,
  settleDepositInFlight
} from './private-deposit-settled.js';
import { removalsOnTheChainHere } from './removals-on-the-chain.js';
import type { TransactionRead } from './vault-builder.js';
import type { CoinsKeptHere } from './vault-coins-kept-here.js';
import { chainForADeposit, theCoinChosenHere } from './vault-deposit-chain.js';
import { until as untilSeen } from './vault-doors.js';
import { refusedByTheChain, stateOfAVaultThatTakesMoney } from './vault-fundable-here.js';
import { notesAsThisDeviceReadsThem } from './vault-step-reads.js';

/** What the wallet's own coins are asked for: the proven deposit, and what it is for. */
export interface DepositToPay {
  readonly company: CompanyLabel;
  readonly account: AccountAddress;
  readonly vault: VaultAddress;
  /** The proven deposit, base64. */
  readonly transaction: string;
}

export interface DepositDoors extends DepositSettlingDoors {
  /** The company's label, beside the account that carries it. */
  readonly company: CompanyLabel;
  /** Puts this wallet's own coins into the proven deposit and hands it back finished, base64; its fee is paid later. */
  readonly pay: (ask: DepositToPay) => Promise<string>;
  /** Where the finished deposit goes: from the person's own wallet, or through the service the company hosts itself. */
  readonly handOver: HandOver;
  /** The time now, in milliseconds. */
  readonly clock?: () => number;
  readonly kept: CoinsKeptHere;
  /** The coins kept here of the vault as they were when the person was asked, by nonce. */
  readonly coinsBefore: ReadonlySet<string>;
  /** Told as the finished deposit is about to be handed over, with the time until which it may then arrive. */
  readonly leaving?: (until: number) => void;
}

/** A deposit as this device built it, before the wallet's coins are in it. */
interface DepositBuilt {
  readonly coin: { readonly nonce: Hex; readonly token: Hex; readonly value: string };
  /** The proven deposit, base64. */
  readonly tx: string;
  readonly read: TransactionRead;
  /** The commitment the ledger records for the coin, and the one the vault holds. */
  readonly output: string;
  readonly held: string;
  readonly timeToLive: number;
  readonly removals: Awaited<ReturnType<typeof removalsOnTheChainHere>>;
  /** Whether its line was filed in the vault's deposit journal. */
  readonly journalled: boolean;
}

/** Where a built deposit goes, and the coin of an earlier one this press recorded. */
interface PaidInto {
  readonly account: Hex;
  readonly address: VaultAddress;
  readonly recordedNow: string | undefined;
}

/** A transaction read back in the vault worker, or null for one it cannot read. */
const readHere = async (doors: Pick<DepositDoors, 'builder'>, transaction: string): Promise<TransactionRead | null> =>
  (await doors.builder.readTransaction?.({ transaction }).catch(() => null)) ?? null;

/** The deposit built and read back; refused unless it ends inside the window counted from its journal line. */
async function builtHere(
  doors: DepositDoors,
  vault: Hex,
  money: DepositMoney,
  state: string,
  chain: Awaited<ReturnType<typeof chainForADeposit>>
): Promise<DepositBuilt> {
  const chosen = await theCoinChosenHere(doors, vault, money, { state, chain });
  const coin = { nonce: chosen.coin.nonce, token: chosen.coin.token, value: chosen.coin.value.toString() };
  doors.progress?.('building the deposit');
  const { built, output, held } = await endedIfItThrows(doors, vault, coin.nonce, async () => ({
    built: await doors.builder.deposit({
      vault,
      account: chain.account,
      coin,
      sender: chosen.sender.toString(),
      reference: '',
      chain
    }),
    ...(await doors.builder.commitments({ vault, coin }))
  }));
  const read = await readHere(doors, built.tx);
  const timeToLive = read?.timeToLive ?? null;
  /* Without the margin: a reader of the journal line who knows only its time must never say this one is over early. */
  if (read === null || timeToLive === null || timeToLive > chosen.choosing + DEPOSIT_TIME_TO_LIVE_MS) {
    throw await neverHandedOver(doors, vault, coin.nonce, new DepositMayOutliveItsWindow(vault));
  }
  return {
    coin,
    tx: built.tx,
    read,
    output,
    held,
    timeToLive,
    removals: chosen.removals,
    journalled: chosen.journalled
  };
}

/** Why a finished deposit is not handed over: it is not the one built here, or a signer left while it was made. */
async function whyNotSent(
  doors: DepositDoors,
  vault: Hex,
  b: DepositBuilt,
  account: Hex,
  finished: string
): Promise<Error | null> {
  const notAsBuilt = whyNotTheDepositBuilt(await readHere(doors, finished), b.read, {
    vault,
    account,
    coin: b.output
  });
  if (notAsBuilt !== null) return new DepositNotAsBuilt(vault, notAsBuilt);
  const countNow = await removalsOnTheChainHere(doors, vault).catch((e: unknown) => e);
  if (countNow === b.removals) return null;
  return countNow instanceof Error
    ? refusedBeforeSending(new Error(`${countNow.message.replace(/ Try again\.$/u, '')} Nothing was sent.`))
    : new VaultSecretBeingChanged(vault);
}

/**
 * Stops at a deposit into this vault that landed here since the person was asked: its record is let go once it lands, and
 * its coin, kept before that, says it was there. `recordedNow` is the coin of one this press recorded itself.
 */
async function refuseIfAnotherLanded(doors: DepositDoors, vault: Hex, recordedNow: string | undefined): Promise<void> {
  const { coinsBefore, kept } = doors;
  const { coins } = await kept.coins(vault);
  if (coins.some((c) => !coinsBefore.has(c.nonce) && c.nonce !== recordedNow)) throw new DepositStartedElsewhere(vault);
}

/**
 * The deposit kept here, paid with the wallet's coins, checked and handed over, its finished bytes on its record before
 * anybody is asked for its fee. Answers its record, let go only if it never left this wallet, and why a send failed.
 */
async function paidAndHandedOver(
  doors: DepositDoors,
  vault: Hex,
  b: DepositBuilt,
  { account, address, recordedNow }: PaidInto
): Promise<{ readonly kept: DepositInFlight & { readonly claim: string }; readonly sendFailed: Error | undefined }> {
  const { nonce } = b.coin;
  const first: DepositInFlight = {
    coin: b.coin,
    recordedAt: (doors.clock ?? Date.now)(),
    timeToLive: b.timeToLive
  };
  /* Kept only where nothing is: another tab's deposit into this vault, kept since this one settled, stops this one here. */
  const claim = await endedIfItThrows(doors, vault, nonce, () => doors.inFlight.claim(vault, first));
  if (claim === null) throw await neverHandedOver(doors, vault, nonce, new DepositStartedElsewhere(vault));
  const before = <T>(step: () => Promise<T>): Promise<T> => endedIfItThrows(doors, vault, nonce, step, claim);
  await before(() => refuseIfAnotherLanded(doors, vault, recordedNow));
  doors.progress?.('asking your wallet');
  const finished = await before(() =>
    doors.pay({ company: doors.company, account: doors.account, vault: address, transaction: b.tx })
  );
  const refused = await before(() => whyNotSent(doors, vault, b, account, finished));
  if (refused !== null) throw await neverHandedOver(doors, vault, nonce, refused, claim);
  const record: DepositInFlight = { ...first, transaction: finished };
  const sentUnder = await before(() => doors.inFlight.reclaim(vault, claim, record));
  if (sentUnder === null) throw await neverHandedOver(doors, vault, nonce, new DepositStartedElsewhere(vault));
  doors.progress?.('sending the deposit');
  doors.leaving?.(depositLandsBy(record));
  const sent = await depositHandedOver(doors.handOver, finished, {
    kind: A_PRIVATE_DEPOSIT,
    contract: vault,
    circuit: A_PRIVATE_DEPOSIT,
    account: doors.account
  });
  if (sent.of === 'never-left') {
    const stopped = new DepositNotSent(vault, messageOf(sent.why), { cause: sent.why });
    throw await neverHandedOver(doors, vault, nonce, stopped, sentUnder);
  }
  return { kept: { ...record, claim: sentUnder }, sendFailed: sent.of === 'may-land' ? sent.why : undefined };
}

/** The deposit looked for in the vault's notes until the chain shows it, or shows it refused; a failed send is looked for once. */
async function landedOrThrow(
  doors: DepositDoors,
  vault: Hex,
  b: DepositBuilt,
  kept: DepositInFlight & { readonly claim: string },
  sendFailed: Error | undefined
): Promise<void> {
  const look = async (): Promise<{ readonly refusedIn: string | null } | null> => {
    /* The deposit may be sent: a read that fails now is asked again, and never reported as nothing sent. */
    const v = await notesAsThisDeviceReadsThem(doors, vault).catch(() => null);
    if ((v?.notes ?? []).some((n) => n.toLowerCase() === b.held.toLowerCase())) return { refusedIn: null };
    const own = await ownCallOnChain(doors, vault, {
      transaction: kept.transaction ?? '',
      entryPoints: [A_PRIVATE_DEPOSIT]
    });
    return own.of === 'refused' ? { refusedIn: own.transactionHash } : null;
  };
  const seen = sendFailed === undefined ? await untilSeen(doors, look) : await look();
  if (seen === null)
    throw new DepositNotYetSeen(
      vault,
      depositLandsBy(kept),
      sendFailed === undefined ? undefined : messageOf(sendFailed),
      sendFailed === undefined ? undefined : { cause: sendFailed }
    );
  if (seen.refusedIn !== null) {
    throw await neverHandedOver(
      doors,
      vault,
      b.coin.nonce,
      await refusedByTheChain(doors, vault, seen.refusedIn),
      kept.claim
    );
  }
}

/**
 * Puts a private deposit into the vault from this wallet. From the moment a fee payer is asked, every failure but the
 * chain's own refusal says the deposit may still land, and its record is kept until the chain shows how it ended.
 * @throws EarlierDepositEnded, with nothing built, when an earlier one ended and the person was not told of it
 */
export async function depositIntoCompanyVault(
  doors: DepositDoors,
  vault: Hex,
  money: DepositMoney
): Promise<
  {
    /** Present when the deposit's line could not be filed, so the deposit page's check panel does not show it. */
    notOnTheCheckPanel?: true;
  } & DepositRecorded
> {
  const address = readVaultAddress(vault);
  if (address === null) throw new NotAVaultAddress(vault);
  /* An earlier deposit is settled before any coin is chosen: while it can still land, it could be the same coin. */
  const told = (await doors.inFlight.get(vault))?.told === true;
  const earlier = await settleDepositInFlight(doors, vault).catch((e: unknown) => {
    if (e instanceof DepositStillInFlight) throw e;
    throw new EarlierDepositNotRecorded(vault, { cause: e });
  });
  if (earlier.state !== 'none' && !told) throw new EarlierDepositEnded(vault, earlier.state !== 'never-landed');
  doors.progress?.('checking the vault');
  const state = await stateOfAVaultThatTakesMoney(doors, vault);
  /* Read before a coin is chosen, so a chain that cannot be read leaves no coin chosen or recorded. */
  const chain = await chainForADeposit(doors, vault);
  const built = await builtHere(doors, vault, money, state, chain);
  const { kept, sendFailed } = await paidAndHandedOver(doors, vault, built, {
    account: chain.account,
    address,
    recordedNow: earlier.state === 'recorded' ? earlier.note.nonce.toLowerCase() : undefined
  });
  if (sendFailed === undefined) doors.progress?.('waiting for the chain');
  await landedOrThrow(doors, vault, built, kept, sendFailed);
  doors.progress?.('recording the deposit');
  /* The money is in from here on, so whatever stops the record says so. */
  const recorded = await recordLandedDeposit(doors, vault, kept, built.output, { waiting: true, giveUp: false }).catch(
    (e: unknown) => {
      throw e instanceof DepositLandedNotYetRecorded ? e : new DepositLandedNotYetRecorded(vault, { cause: e });
    }
  );
  doors.progress?.('done');
  return {
    ...recorded,
    ...(built.journalled ? {} : { notOnTheCheckPanel: true as const })
  };
}
