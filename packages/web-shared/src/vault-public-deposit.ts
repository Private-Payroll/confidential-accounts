/** A public deposit into a company's vault, with the failures that name what happened to it. */
import { type AccountAddress, type CompanyLabel, readVaultAddress } from 'midnight-identity/profile/company-label';
import type { Hex } from 'vaults-core/core/crypto.js';
import type { VaultCallOnChain } from 'vaults-core/midnight/note-index.js';
import { PUBLIC_DEPOSIT_ENTRY } from 'vaults-core/midnight/public-deposit-call.js';

import { CompanyChangedMeanwhile, VaultNotAdopted } from './company-view-probe.js';
import { whyNotTheDepositBuilt } from './deposit-as-built.js';
import { ReadRanOutOfTime } from './read-bound.js';
import { type ChainHereDoors, type Pacing, until as lookUntil, type VaultOnChainDoors } from './vault-doors.js';
import { takesDepositsOrThrow } from './vault-fundable-here.js';
import {
  chainParametersForADeposit,
  DEPOSIT_CLOCKS_MAY_DIFFER_MS,
  type DepositDoors,
  NotAVaultAddress
} from './vault-private-deposit.js';
import { theWalletsIndexer } from './vault-read-here.js';
import type { VaultService } from './vault-service.js';
import { sentNothing } from './vault-start-stops.js';
import type { VaultBuilderClient } from './vault-worker-client.js';
import { VaultAskFailed } from './vault-worker-client.js';

/**
 * When a public deposit can no longer land, on this device's clock: its own time to live and the margin for a clock
 * ahead of the chain's; before then the same money is not put in again.
 * @param until the time to live read from the transaction the wallet signed
 */
export const publicDepositCannotLandAfter = (until: number): number => until + DEPOSIT_CLOCKS_MAY_DIFFER_MS;

/** The message a thrown value carries, or the value itself as text. */
const toldBy = (e: unknown): string =>
  String((typeof e === 'object' && e !== null ? Reflect.get(e, 'message') : undefined) ?? e);

/** What the vault receives in a public deposit: one public token, and an amount of it in its smallest unit. */
export interface PublicDepositMoney {
  readonly token: Hex;
  readonly value: bigint;
}

/**
 * The service did not send this public deposit, and the wallet has signed it: it can still land until
 * `publicDepositCannotLandAfter(until)`, so the same money is not put in again before then.
 */
export class PublicDepositSignedNotSent extends Error {
  constructor(
    readonly vault: Hex,
    readonly until: number,
    refusal: unknown
  ) {
    const at = new Date(publicDepositCannotLandAfter(until)).toLocaleTimeString();
    super(
      `the public deposit was not sent, so no money has moved yet. Your wallet already signed it, and ` +
        `until ${at} anyone can still send it. If they do, the money goes into this vault and nowhere else. Do not put ` +
        `the same money in again before ${at}, or the vault may receive it twice. The service said: ` +
        `${toldBy(refusal)}`
    );
    this.name = 'PublicDepositSignedNotSent';
  }
}

/**
 * The wallet signed a public deposit other than the one this device built, and this page did not send it; the wallet
 * can still send what it signed, so the money is not put in again before it can no longer land.
 */
export class PublicDepositNotAsBuilt extends PublicDepositSignedNotSent {
  constructor(vault: Hex, until: number, why: string) {
    super(vault, until, why);
    const at = new Date(publicDepositCannotLandAfter(until)).toLocaleTimeString();
    this.message =
      `this page did not send the public deposit, because your wallet handed back a deposit other than ` +
      `the one this device built: ${why} Your wallet already signed what it handed back, and until ${at} anyone ` +
      `holding it, your wallet included, can still send it. Do not put money in again before ${at}. If your wallet's ` +
      'public balance has not dropped by then, no money moved.';
    this.name = 'PublicDepositNotAsBuilt';
  }
}

/**
 * The company changed while the person approved a public deposit, so the check before the send stopped it: the vault
 * is no longer adopted (`notAdopted`), or who holds the company or its records moved meanwhile.
 */
export class PublicDepositStoppedByAChange extends PublicDepositSignedNotSent {
  constructor(
    vault: Hex,
    until: number,
    readonly notAdopted: boolean,
    refusal: unknown
  ) {
    super(vault, until, refusal);
    const at = new Date(publicDepositCannotLandAfter(until)).toLocaleTimeString();
    this.message =
      (notAdopted
        ? 'this page did not send the public deposit, because the company no longer adopts this vault: it was retired after this page first checked it. '
        : 'this page did not send the public deposit, because the company changed while you approved it in your wallet, so it was not sent on what was read before. ') +
      `No money moved. Your wallet already signed the deposit, and until ${at} anyone holding it can still send it. If anyone does, ` +
      (notAdopted
        ? 'the vault refuses it, because it is retired, and no money moves. '
        : 'the money goes into this vault. ') +
      `Do not put money in again before ${at}.`;
    this.name = 'PublicDepositStoppedByAChange';
  }
}

/** The change the company's check found before a send, read from the refusal and what caused it, or null for any other refusal. */
const changeFoundIn = (e: unknown): 'not-adopted' | 'changed' | null => {
  for (let at: unknown = e, depth = 0; at instanceof Error && depth < 4; at = at.cause, depth += 1) {
    if (at instanceof VaultNotAdopted) return 'not-adopted';
    if (at instanceof CompanyChangedMeanwhile) return 'changed';
  }
  return null;
};

/**
 * The chain took this public deposit and refused its part for the vault, so nothing went in and the money can be put
 * in again at once; raised only on the chain's own result for that part.
 */
export class PublicDepositRefused extends Error {
  constructor(
    readonly vault: Hex,
    readonly transactionHash: string
  ) {
    super(
      `the chain refused this public deposit (${transactionHash}), so nothing went into the vault and it will not ` +
        'be tried again. You can put money in again now.'
    );
    this.name = 'PublicDepositRefused';
  }
}

/**
 * This public deposit can no longer land and the chain does not show it: raised only on the indexer's clean answer
 * after its time to live and the clock margin have passed, so the money can be put in again.
 */
export class PublicDepositNeverLanded extends Error {
  constructor(
    readonly vault: Hex,
    readonly until: number
  ) {
    super(
      `the public deposit did not reach the chain before ${new Date(until).toLocaleTimeString()}, when it stopped ` +
        'being valid, so it never will and nothing went into the vault. You can put money in again now.'
    );
    this.name = 'PublicDepositNeverLanded';
  }
}

/**
 * A public deposit may have been sent and this page has not seen it arrive, so the money may have moved; raised for
 * every failure after the service began sending, so no screen reads it as a deposit that did not happen.
 */
export class PublicDepositNotYetSeen extends Error {
  constructor(
    readonly vault: Hex,
    readonly until: number,
    cause?: unknown
  ) {
    super(
      'the public deposit may have been sent, and this page was not told whether it arrived. Do not put the same ' +
        `money in again before ${new Date(publicDepositCannotLandAfter(until)).toLocaleTimeString()}. If it has not arrived by then, it never will. ` +
        'Open your wallet: if its public balance has dropped by this amount and you spent nothing else from it, the ' +
        'vault has it. "Check my last deposit" finds only private deposits, so it cannot tell you about this one.' +
        (cause === undefined ? '' : ` Details for support: ${toldBy(cause)}`),
      cause === undefined ? undefined : { cause }
    );
    this.name = 'PublicDepositNotYetSeen';
  }
}

// Whether a failed look for a landed deposit may come right if asked again; `NoteIndexUnreadable` is also what a
// transaction not yet indexed looks like, and anything else answers the same way every time.
const aLookThatMayClear = (e: unknown): boolean => {
  if (e instanceof ReadRanOutOfTime) return true;
  if (!(e instanceof VaultAskFailed)) return false;
  if (e.reason === 'took-too-long' || e.reason === 'stopped') return true;
  return e.reason === 'answered' && e.workerName === 'NoteIndexUnreadable';
};

export interface PublicDepositDoors extends Pacing {
  readonly service: VaultService;
  readonly builder: VaultBuilderClient;
  readonly company: CompanyLabel;
  readonly account: AccountAddress;
  readonly onChain: VaultOnChainDoors['onChain'];
  readonly indexer: ChainHereDoors['indexer'];
  readonly pay: DepositDoors['pay'];
  /** The time now, in milliseconds. */
  readonly clock?: () => number;
}

const HEX32_TOKEN = /^[0-9a-f]{64}$/u;

// Done only when the wallet's indexer shows the very transaction the wallet signed with the vault's part applied, so
// another deposit of the same token and amount is never taken for this one; returns that transaction's hash.
async function publicDepositSeenOnChain(
  doors: PublicDepositDoors,
  vault: Hex,
  transaction: string,
  livesUntil: number
) {
  doors.progress?.('waiting for the chain');
  const clock = doors.clock ?? Date.now;
  let lastFailure: unknown;
  type Look = { readonly found: VaultCallOnChain } | { readonly cannot: unknown } | { readonly never: true };
  const seen = await lookUntil<Look>(doors, async () => {
    try {
      const found = await doors.builder.vaultCallOnChain!({
        vault,
        entryPoints: [PUBLIC_DEPOSIT_ENTRY],
        transaction,
        indexer: await theWalletsIndexer(doors, vault)
      });
      if (found.of !== 'not-seen') return { found };
      return clock() > publicDepositCannotLandAfter(livesUntil) ? { never: true } : null;
    } catch (e) {
      lastFailure = e;
      return aLookThatMayClear(e) ? null : { cannot: e };
    }
  });
  if (seen === null) throw new PublicDepositNotYetSeen(vault, livesUntil, lastFailure);
  if ('never' in seen) throw new PublicDepositNeverLanded(vault, livesUntil);
  if ('cannot' in seen) throw new PublicDepositNotYetSeen(vault, livesUntil, seen.cannot);
  if (seen.found.of === 'refused') throw new PublicDepositRefused(vault, seen.found.transactionHash);
  if (seen.found.of !== 'landed') {
    throw new PublicDepositNotYetSeen(
      vault,
      livesUntil,
      new Error(seen.found.of === 'not-known' ? seen.found.why : seen.found.of)
    );
  }
  return seen.found.transactionHash;
}

/** Refuses a payment the wallet prepared that is not exactly this deposit's one public token and amount. */
const refuseWhatWasNotAsked = (
  paid: Awaited<ReturnType<PublicDepositDoors['pay']>>,
  money: PublicDepositMoney
): void => {
  const leaves = Array.isArray(paid?.leaves)
    ? (paid.leaves as readonly { token?: unknown; amount?: unknown; kind?: unknown }[])
    : [];
  if (
    leaves.length !== 1 ||
    leaves[0]?.kind !== 'unshielded' ||
    String(leaves[0]?.token).toLowerCase() !== money.token ||
    String(leaves[0]?.amount) !== money.value.toString()
  ) {
    throw new Error(
      'your wallet prepared a payment for something other than this public deposit, so this page did not ' +
        'send it and no money moved. You can put money in again now.'
    );
  }
};

/**
 * Puts one public token into the company's vault as it is: nothing is kept on this device, the wallet pays and signs,
 * and the deposit is sent only when it is exactly the one built here, and done only when the chain shows it.
 * @returns the service's reference and the chain's hash of the transaction the wallet signed
 * @throws NotAVaultAddress, before anything is read, for a vault address that is not one in lower case
 * @throws PublicDepositSignedNotSent, PublicDepositNotYetSeen, PublicDepositRefused or PublicDepositNeverLanded
 */
export async function depositPubliclyIntoCompanyVault(
  doors: PublicDepositDoors,
  vault: Hex,
  money: PublicDepositMoney
): Promise<{ txRef: string; transactionHash: string; token: Hex; value: bigint }> {
  // The vault is paid exactly as the wallet's reader of addresses takes it, so a name in another case is refused too.
  const vaultAddress = readVaultAddress(vault);
  if (vaultAddress === null || vaultAddress !== vault) throw new NotAVaultAddress(vault);
  /* The token as the asset's row names it: 64 lowercase hex characters, compared and sent as it is. */
  if (typeof money.token !== 'string' || !HEX32_TOKEN.test(money.token)) {
    throw new Error(
      'this is not a public token a vault can hold, so nothing was built or sent. No money moved. Reload the page and try again; if it happens again, the service needs attention.'
    );
  }
  if (typeof money.value !== 'bigint' || money.value <= 0n) throw new Error('an amount of nothing is not a deposit.');
  if (typeof doors.service.depositPublicly !== 'function') {
    throw new Error(
      'this page cannot send a public deposit, so nothing was built or sent. No money moved. Reload the page and try again; if it happens again, the service needs attention.'
    );
  }
  doors.progress?.('checking the vault');
  const answer = await takesDepositsOrThrow(doors, vault);
  /* Asked before the wallet is, so a deposit into a vault not yet started asks the wallet for nothing. */
  if (answer.of !== 'fundable') throw new Error(answer.why);
  const view = answer.view;
  if (view.state === undefined) throw new Error("the chain does not show this vault's state, so no money goes in.");
  const parameters = await chainParametersForADeposit(doors, vault);
  if (typeof doors.builder.publicDeposit !== 'function') {
    throw new Error(
      'this page cannot build a public deposit, so nothing was built or sent. No money moved. Reload the page and try again; if it happens again, the service needs attention.'
    );
  }
  /* A deposit this page could not read or watch arrive would end with nobody able to say it did, so it is not started. */
  if (typeof doors.builder.vaultCallOnChain !== 'function' || typeof doors.builder.readTransaction !== 'function') {
    throw new Error(
      'this page cannot watch the chain for a public deposit, so nothing was built or sent. No money moved. Reload the page and try again; if it happens again, the service needs attention.'
    );
  }
  doors.progress?.('building the deposit');
  const built = await doors.builder.publicDeposit({
    vault,
    token: money.token,
    amount: money.value.toString(),
    state: view.state,
    parameters
  });
  doors.progress?.('asking your wallet');
  const paid = await doors.pay({
    company: doors.company,
    account: doors.account,
    vault: vaultAddress,
    transaction: built.tx
  });
  refuseWhatWasNotAsked(paid, money);
  // When it can no longer land is read from what the wallet signed: the earliest intent's time to live, which the
  // service's fee can only bring sooner. One this device cannot read or follow could never be watched, so is not sent.
  const read = await doors.builder.readTransaction!({ transaction: paid.transaction });
  if (read === null || read.timeToLive === null || read.identifiers.length === 0) {
    throw new Error(
      'this page could not read the public deposit your wallet signed, so it did not send it and no ' +
        'money moved. You can put money in again now.'
    );
  }
  const livesUntil = read.timeToLive;
  if ((doors.clock ?? Date.now)() >= livesUntil) {
    throw new Error(
      `the public deposit your wallet signed stopped being valid at ${new Date(livesUntil).toLocaleTimeString()}, ` +
        'so this page did not send it and no money moved. You can put money in again now.'
    );
  }
  /*
   * The wallet's own account of what it paid (`leaves`) is its word; the transaction it signed is what lands. One that
   * is not the deposit built here is not sent, and, being signed, is said to be still sendable until it can no longer land.
   */
  const builtRead = await doors.builder.readTransaction!({ transaction: built.tx }).catch(() => null);
  const notAsBuilt = whyNotTheDepositBuilt(read, builtRead, { vault, token: money.token, amount: money.value });
  if (notAsBuilt !== null) throw new PublicDepositNotAsBuilt(vault, livesUntil, notAsBuilt);
  doors.progress?.('sending the deposit');
  let sent: { txRef: string; transactionHash: string | null };
  try {
    sent = await doors.service.depositPublicly(vault, paid.transaction);
  } catch (e) {
    if (!sentNothing(e)) throw new PublicDepositNotYetSeen(vault, livesUntil);
    const change = changeFoundIn(e);
    if (change !== null) throw new PublicDepositStoppedByAChange(vault, livesUntil, change === 'not-adopted', e);
    throw new PublicDepositSignedNotSent(vault, livesUntil, e);
  }
  const transactionHash = await publicDepositSeenOnChain(doors, vault, paid.transaction, livesUntil);
  doors.progress?.('done');
  return { txRef: sent.txRef, transactionHash, token: money.token, value: money.value };
}
