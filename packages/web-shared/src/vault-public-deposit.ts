/** A public deposit into a company's vault, built, paid for and sent in a signer's own wallet, with how each one ends. */
import { readVaultAddress } from 'midnight-identity/profile/company-label';
import type { Hex } from 'vaults-core/core/crypto.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import { PUBLIC_DEPOSIT_ENTRY } from 'vaults-core/midnight/public-deposit-call.js';
import type { PublicDepositExpectations } from 'vaults-core/wiring/deposit-submission.js';

import { whyNotTheDepositBuilt } from './deposit-as-built.js';
import { depositHandedOver } from './deposit-handed-over.js';
import { refusedBeforeSending } from './hand-over.js';
import { ownCallOnChain } from './own-call-on-chain.js';
import { DepositNotSent, DepositNotYetSeen, NotAVaultAddress } from './private-deposit-in-flight.js';
import {
  type PublicDepositInFlight,
  publicDepositKept,
  publicDepositLandsBy,
  publicDepositNeverLeft,
  publicDepositsOver,
  type PublicDepositsSettlingDoors
} from './public-deposits-in-flight.js';
import { chainParametersForADeposit } from './vault-deposit-chain.js';
import { type ChainHereDoors, type Pacing, until as lookUntil } from './vault-doors.js';
import { refusedByTheChain, stateOfAVaultThatTakesMoney } from './vault-fundable-here.js';
import type { DepositDoors } from './vault-private-deposit.js';
import type { VaultBuilderClient } from './vault-worker-client.js';

/** What the vault receives in a public deposit: one public token, and an amount of it in its smallest unit. */
export interface PublicDepositMoney {
  readonly token: Hex;
  readonly value: bigint;
}

export interface PublicDepositDoors extends Pacing, PublicDepositsSettlingDoors {
  readonly builder: VaultBuilderClient;
  readonly company: DepositDoors['company'];
  readonly onChain: ChainHereDoors['onChain'];
  readonly vaultsHere?: ChainHereDoors['vaultsHere'];
  readonly pay: DepositDoors['pay'];
  readonly handOver: DepositDoors['handOver'];
  readonly leaving?: DepositDoors['leaving'];
  /** The transactions in this vault's list as it was when the person was asked: any other in it stops this one. */
  readonly shown: ReadonlySet<string>;
  /** The address a public coin's change is paid to, by its owner's key: the ledger's own function. */
  readonly addressOf: () => Promise<PublicDepositExpectations['addressOf']>;
}

const HEX32_TOKEN = /^[0-9a-f]{64}$/u;

const notStarted = (why: string): Error =>
  refusedBeforeSending(new Error(`${why} Nothing was sent and no money moved.`));

/** The deposit proved for this vault, token and amount, on the chain's current state and parameters; base64. */
async function builtHere(doors: PublicDepositDoors, vault: Hex, money: PublicDepositMoney): Promise<string> {
  const { publicDeposit, vaultCallOnChain, readTransaction } = doors.builder;
  /* A deposit this wallet could not read or watch arrive would end with nobody able to say it did, so it is not started. */
  if (publicDeposit === undefined || vaultCallOnChain === undefined || readTransaction === undefined)
    throw notStarted('this wallet cannot build a public deposit and watch it arrive.');
  doors.progress?.('checking the vault');
  const state = await stateOfAVaultThatTakesMoney(doors, vault);
  const parameters = await chainParametersForADeposit(doors, vault);
  doors.progress?.('building the deposit');
  const built = await doors.builder.publicDeposit!({
    vault,
    token: money.token,
    amount: money.value.toString(),
    state,
    parameters
  });
  return built.tx;
}

/** The finished deposit as it is kept, once it reads as exactly the one built here and says when it can no longer land. */
async function asBuiltAndNamed(
  doors: PublicDepositDoors,
  vault: Hex,
  money: PublicDepositMoney,
  built: string,
  finished: string
): Promise<PublicDepositInFlight> {
  const read = async (transaction: string) => doors.builder.readTransaction!({ transaction }).catch(() => null);
  const [paid, asBuilt] = [await read(finished), await read(built)];
  const why = whyNotTheDepositBuilt(paid, asBuilt, { vault, token: money.token, amount: money.value });
  if (why !== null)
    throw new DepositNotSent(vault, `the deposit the wallet finished is not the one this device built: ${why}`);
  if (paid === null || paid.timeToLive === null || paid.identifiers.length === 0)
    throw new DepositNotSent(vault, 'this wallet could not read until when it can arrive');
  return { token: money.token, value: money.value.toString(), transaction: finished, timeToLive: paid.timeToLive };
}

/** Looks for the deposit by its own transaction until the chain shows how it ended; a failed send is looked for once. */
async function landedOrThrow(
  doors: PublicDepositDoors,
  vault: Hex,
  deposit: PublicDepositInFlight,
  sendFailed: Error | undefined
): Promise<string> {
  let unread: string | undefined;
  const look = async (): Promise<{ readonly of: 'landed' | 'refused'; readonly transactionHash: string } | null> => {
    const seen = await ownCallOnChain(doors, vault, {
      transaction: deposit.transaction,
      entryPoints: [PUBLIC_DEPOSIT_ENTRY]
    });
    if (seen.of === 'landed' || seen.of === 'refused') return seen;
    unread = seen.of === 'not-seen' ? undefined : seen.why;
    return null;
  };
  if (sendFailed === undefined) doors.progress?.('waiting for the chain');
  const seen = sendFailed === undefined ? await lookUntil(doors, look) : await look();
  if (seen === null)
    throw new DepositNotYetSeen(
      vault,
      publicDepositLandsBy(deposit),
      sendFailed === undefined ? unread : messageOf(sendFailed),
      sendFailed === undefined ? undefined : { cause: sendFailed }
    );
  await publicDepositsOver(doors.publicInFlight, vault, new Set([deposit.transaction]));
  if (seen.of === 'refused') throw await refusedByTheChain(doors, vault, seen.transactionHash);
  return seen.transactionHash;
}

/**
 * Puts one public token into the company's vault from this wallet. It is kept on this device before anybody is asked for
 * its fee, and done only when the chain shows this very transaction.
 * @returns the chain's hash of the transaction
 * @throws DepositNotSent, DepositRefusedOnChain or DepositNotYetSeen; anything else before it is handed over
 */
export async function depositPubliclyIntoCompanyVault(
  doors: PublicDepositDoors,
  vault: Hex,
  money: PublicDepositMoney
): Promise<{ transactionHash: string }> {
  /* The vault is paid exactly as the reader of addresses takes it, so a name in another case is refused too. */
  const address = readVaultAddress(vault);
  if (address === null || address !== vault) throw new NotAVaultAddress(vault);
  if (!HEX32_TOKEN.test(money.token)) throw notStarted('this is not a public token a vault can hold.');
  if (money.value <= 0n) throw notStarted('an amount of nothing is not a deposit.');
  const built = await builtHere(doors, vault, money);
  doors.progress?.('asking your wallet');
  const finished = await doors.pay({
    company: doors.company,
    account: doors.account,
    vault: address,
    transaction: built
  });
  const deposit = await asBuiltAndNamed(doors, vault, money, built, finished);
  const expect = { addressOf: await doors.addressOf() };
  await publicDepositKept(doors.publicInFlight, vault, deposit, doors.shown);
  doors.progress?.('sending the deposit');
  doors.leaving?.(publicDepositLandsBy(deposit));
  const sent = await depositHandedOver(doors.handOver, finished, {
    kind: 'public-deposit',
    contract: vault,
    circuit: PUBLIC_DEPOSIT_ENTRY,
    account: doors.account,
    expect
  });
  if (sent.of === 'never-left') {
    await publicDepositNeverLeft(doors.publicInFlight, vault, finished);
    throw new DepositNotSent(vault, messageOf(sent.why), { cause: sent.why });
  }
  const failed = sent.of === 'may-land' ? sent.why : undefined;
  const transactionHash = await landedOrThrow(doors, vault, deposit, failed);
  doors.progress?.('done');
  return { transactionHash };
}
