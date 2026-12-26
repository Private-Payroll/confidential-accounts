/** Who has held a vault since its first transaction, read on this device against the company's super admins today. */
import type { AccountHolders } from 'midnight-identity/profile/records-key';
import { whyNotInstallable } from 'midnight-identity/profile/request';
import type { Hex } from 'vaults-core/core/crypto.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import type { Committee } from 'vaults-core/midnight/vault-committee.js';

import { refusedBeforeSending } from './hand-over.js';
import { ReadRanOutOfTime } from './read-bound.js';
import type { ChainHereDoors, CreateVaultDoors } from './vault-doors.js';
import { theWalletsIndexer } from './vault-read-here.js';
import { NOT_READ_IN_TIME, RAN_OUT, untilReadHere } from './vault-start-steps.js';
import {
  NOT_BUILT,
  START_READ_STOP,
  VaultNotBuilt,
  VaultNotReadHere,
  VaultNotTheCompanys,
  VaultStartOwed
} from './vault-start-stops.js';
import type { VaultBuilderClient } from './vault-worker-client.js';

/** The company's account as the wallet reads it before a vault exists, so asked by the account the vault will be pinned to. */
export async function theAccountBeforeAVault(
  doors: Pick<CreateVaultDoors, 'onChain' | 'account'>
): Promise<AccountHolders> {
  try {
    return (await doors.onChain(doors.account as string as Hex)).holders;
  } catch (e) {
    throw new VaultNotBuilt(
      NOT_BUILT.committeeUnread,
      `your wallet could not say who holds your company's account (${messageOf(e)}), so no vault was built.`
    );
  }
}

/**
 * The committee a new vault is born held by: the one holding the company's account, at its threshold, as this signer's
 * own wallet reads it; refused only when no contract may be held by it.
 */
export async function theCommitteeAVaultIsBornHeldBy(doors: CreateVaultDoors): Promise<Committee> {
  const holders = await theAccountBeforeAVault(doors);
  const committee: Committee = {
    committee: holders.committee.map((k) => ({ tag: k.tag, value: k.value })),
    threshold: holders.threshold
  };
  const notInstallable = whyNotInstallable(committee);
  if (notInstallable !== null)
    throw new VaultNotBuilt(NOT_BUILT.committeeNotInstallable, `no vault was built: ${notInstallable}`);
  return committee;
}

/** A read that did not answer within SERVICE_READ_BOUND_MS, on its own or as the cause of a vault not read here. */
export const ranOutOfTime = (e: unknown): boolean =>
  e instanceof ReadRanOutOfTime || (e instanceof VaultNotReadHere && e.cause instanceof ReadRanOutOfTime);

type BornHeldReadWith = {
  readonly indexer: { readonly indexerUri: string; readonly indexerWsUri: string };
  readonly holders: Committee;
};

/** The indexer and committee a vault's deploy is read against; refuses before any read of the deploy when this device has no reader for it, or the indexer or the committee cannot be named. */
async function bornHeldReadWith(doors: CreateVaultDoors, vault: Hex): Promise<BornHeldReadWith> {
  if (doors.builder.vaultAsDeployed === undefined) {
    throw new VaultNotTheCompanys(
      vault,
      'this device cannot read how this vault was created, so it is not set up from here and ' +
        'no money is put into it. Reload the page and try again; if it still cannot be read, create a new vault.'
    );
  }
  const indexer = await doors.indexer();
  if (indexer === null) {
    throw new VaultStartOwed(
      vault,
      'your wallet did not say which indexer it reads the chain through, so this device cannot ' +
        'read how the vault was created.'
    );
  }
  const holders = await theCommitteeAVaultIsBornHeldBy(doors).catch((e: unknown) => {
    if (e instanceof VaultNotBuilt) {
      throw new VaultStartOwed(
        vault,
        "your wallet could not say which committee holds your company's account, so this device cannot " +
          'read how the vault was created.'
      );
    }
    throw e;
  });
  return { indexer, holders };
}

/**
 * Why the vault is not one held by the company's committee since its first transaction, on this build's circuits and
 * with nothing written; null when it is. With `again`, who holds it and its circuits are read as they are now.
 * @param shown asks whether the chain shows the vault yet, for a device that has just sent it
 * @throws VaultStartOwed when it cannot be read, VaultNotTheCompanys on a device with no reader for it
 */
export async function whyNotBornHeldHere(
  doors: CreateVaultDoors,
  vault: Hex,
  o: { readonly again: boolean; readonly shown?: () => Promise<boolean> }
): Promise<string | null> {
  let deployedWith: BornHeldReadWith | undefined;
  const asDeployed = await untilReadHere(doors, async () => {
    try {
      if (o.shown !== undefined && !(await o.shown())) return null;
    } catch (e) {
      if (ranOutOfTime(e)) return RAN_OUT;
      throw new VaultStartOwed(
        vault,
        `the chain could not be read for it on this device (${messageOf(e)}).`,
        START_READ_STOP.chainUnread
      );
    }
    deployedWith ??= await bornHeldReadWith(doors, vault);
    try {
      return await doors.builder.vaultAsDeployed!({
        vault,
        account: doors.account,
        ...deployedWith,
        ...(o.again ? { again: true } : {})
      });
    } catch (e) {
      if (ranOutOfTime(e)) return RAN_OUT;
      throw new VaultStartOwed(
        vault,
        `how this vault was made could not be read on this device (${messageOf(e).replace(/\.$/u, '')}). Try again in a minute.`,
        START_READ_STOP.chainUnread
      );
    }
  });
  /* Only the device that made it sent it: a signer who opens, approves or carries is told what was read. */
  if (asDeployed === RAN_OUT)
    throw new VaultStartOwed(
      vault,
      `${o.shown !== undefined ? 'it was sent, and ' : ''}${NOT_READ_IN_TIME}`,
      START_READ_STOP.chainUnread
    );
  if (asDeployed === null) throw new VaultStartOwed(vault, 'it was sent and the chain has not shown it yet.');
  return asDeployed.refusal;
}

/**
 * Refuses money for a vault the company did not hold from its first transaction, as this wallet reads the chain: its
 * deploy held to the super admins the company had at that block, so a vault older than a change of them still takes money.
 * @throws `nothingWasSent`, when it was not, and when it could not be read
 */
export async function heldFromItsFirstTransactionOrThrow(
  doors: Pick<ChainHereDoors, 'account' | 'indexer'> & {
    readonly builder: Pick<VaultBuilderClient, 'vaultAsDeployed'>;
  },
  vault: Hex
): Promise<void> {
  const notRead = (e: unknown): Error =>
    refusedBeforeSending(
      new Error(
        `this wallet could not read who held this vault when it was made (${messageOf(e)}), so no money goes in. ` +
          'Nothing was sent and no money moved. Try again in a minute.',
        { cause: e }
      )
    );
  let refusal: string | null;
  try {
    if (doors.builder.vaultAsDeployed === undefined) throw new Error('it has no reader for it');
    const indexer = await theWalletsIndexer(doors, vault);
    const { account } = doors;
    ({ refusal } = await doors.builder.vaultAsDeployed({ vault, account, holders: 'at-its-deploy', indexer }));
  } catch (e) {
    throw notRead(e);
  }
  if (refusal !== null) throw refusedBeforeSending(new Error(`No money goes into this vault: ${refusal}`));
}
