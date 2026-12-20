/** Where a deposit's money comes from (its source), kept apart from the vault's private or public deposit step it ends in. */
import type { AccountAddress, CompanyLabel, VaultAddress } from 'midnight-identity/profile/company-label';

import { type AssetId, type AssetRegistry, assets, ledgerFormOf, ledgerTokenOf } from '../../../src/core/assets.js';
import type { Hex } from '../../../src/core/crypto.js';
import type { DepositMoney } from '../../../src/midnight/deposits-on-the-chain.js';
import { type DepositDoors, depositIntoCompanyVault } from './vault-private-deposit.js';
import { depositPubliclyIntoCompanyVault, type PublicDepositMoney } from './vault-public-deposit.js';

/** What the vault's deposit step hands a source to pay in: the proven deposit, and nothing else of it. */
export interface DepositAsk {
  /** The company's label, and the account that carries it: the wallet reads one off the other before it pays. */
  readonly company: CompanyLabel;
  readonly account: AccountAddress;
  readonly vault: VaultAddress;
  /** The proven deposit, base64. */
  readonly transaction: string;
}

/** What a source hands back: the deposit finished with the company's money in it, base64. */
export interface PaidIn {
  readonly transaction: string;
  readonly leaves: readonly unknown[];
}

/** What the company chose to bring: an asset, and an amount in its smallest unit. */
export interface Brought {
  readonly code: AssetId;
  readonly value: bigint;
}

/** A source whose money reaches the vault as a private coin, through the vault's private deposit. */
export interface PrivateDepositSource {
  readonly endsIn: 'private-deposit';
  /** What the vault receives from what the company brought. Throws, before anything is chosen, when this source cannot bring it. */
  readonly money: (brought: Brought) => DepositMoney;
  /** Puts the company's money into the proven deposit and returns it finished. */
  readonly payIn: (ask: DepositAsk) => Promise<PaidIn>;
}

/** A source whose money reaches the vault as a public token, through the vault's public deposit. */
export interface PublicDepositSource {
  readonly endsIn: 'public-deposit';
  /** What the vault receives from what the company brought. Throws, before anything is built, when this source cannot bring it. */
  readonly money: (brought: Brought) => PublicDepositMoney;
  /** Puts the company's public money into the proven deposit and returns it finished. */
  readonly payIn: (ask: DepositAsk) => Promise<PaidIn>;
}

/** The vault's step a source ends in is named by `endsIn`, and each step takes the money its own way. */
export type DepositSource = PrivateDepositSource | PublicDepositSource;

/**
 * A private token the company already holds, paid in by the signer's own wallet, which adds the coins the deposit needs.
 * @param pay the ask to the wallet, given exactly what the vault's step hands this source.
 */
export function privateTokenFromTheWallet(
  pay: (ask: DepositAsk) => Promise<PaidIn>,
  registry: AssetRegistry = assets
): PrivateDepositSource {
  return {
    endsIn: 'private-deposit',
    money: ({ code, value }) => {
      const asset = registry.require(code);
      if (ledgerFormOf(asset, 'shielded').of !== 'token') {
        throw new Error(
          `${asset.symbol} cannot be put into a vault privately. Nothing was sent. Choose a token that can be held privately.`
        );
      }
      return { token: ledgerTokenOf(code, 'shielded', registry) as Hex, value };
    },
    payIn: ({ company, account, vault, transaction }) => pay({ company, account, vault, transaction })
  };
}

/**
 * A public token the company already holds, put in as it is from the signer's wallet; anyone reading the chain sees it.
 * @param pay the ask to the wallet, given exactly what the vault's step hands this source.
 */
export function publicTokenFromTheWallet(
  pay: (ask: DepositAsk) => Promise<PaidIn>,
  registry: AssetRegistry = assets
): PublicDepositSource {
  return {
    endsIn: 'public-deposit',
    money: ({ code, value }) => {
      const asset = registry.require(code);
      if (ledgerFormOf(asset, 'unshielded').of !== 'token') {
        throw new Error(
          `${asset.symbol} cannot be put into a vault publicly. Nothing was sent. Put it in privately instead.`
        );
      }
      return { token: ledgerTokenOf(code, 'unshielded', registry) as Hex, value };
    },
    payIn: ({ company, account, vault, transaction }) => pay({ company, account, vault, transaction })
  };
}

/**
 * A deposit from one source, through the vault's step that source ends in; the amount and the source's refusal are
 * asked first, so a deposit that cannot be brought files and builds nothing.
 */
export async function depositFromSource(
  doors: Omit<DepositDoors, 'pay'>,
  vault: Hex,
  source: PrivateDepositSource,
  brought: Brought
): ReturnType<typeof depositIntoCompanyVault>;
export async function depositFromSource(
  doors: Omit<DepositDoors, 'pay'>,
  vault: Hex,
  source: PublicDepositSource,
  brought: Brought
): ReturnType<typeof depositPubliclyIntoCompanyVault>;
export async function depositFromSource(
  doors: Omit<DepositDoors, 'pay'>,
  vault: Hex,
  source: DepositSource,
  brought: Brought
): Promise<
  Awaited<ReturnType<typeof depositIntoCompanyVault>> | Awaited<ReturnType<typeof depositPubliclyIntoCompanyVault>>
>;
export async function depositFromSource(
  doors: Omit<DepositDoors, 'pay'>,
  vault: Hex,
  source: DepositSource,
  brought: Brought
): Promise<
  Awaited<ReturnType<typeof depositIntoCompanyVault>> | Awaited<ReturnType<typeof depositPubliclyIntoCompanyVault>>
> {
  if (brought.value <= 0n) throw new Error('an amount of nothing is not a deposit.');
  if (source.endsIn === 'public-deposit') {
    const money = source.money(brought);
    return depositPubliclyIntoCompanyVault({ ...doors, pay: (ask) => source.payIn(ask) }, vault, money);
  }
  if (source.endsIn !== 'private-deposit') {
    throw new Error('this page cannot make this kind of deposit, so nothing was chosen or sent.');
  }
  const money = source.money(brought);
  return depositIntoCompanyVault({ ...doors, pay: (ask) => source.payIn(ask) }, vault, money);
}
