/** Which of the company's vaults owe a new secret, read by the signers page on load from the chain alone, by the
 * reasons the wallet's own rule takes from the chain; a vault whose read fails is named unread, never owing nothing. */
import type { AccountAddress } from 'midnight-identity/profile/company-label';
import { removalsOnTheChainHere } from 'vaults-web-shared/removals-on-the-chain.js';
import { publishedKeysOnce } from 'vaults-web-shared/sealing-keys-here.js';
import type { VaultBuilderClient, VaultOnChainOnTheWire } from 'vaults-web-shared/vault-worker-client.js';
import {
  type OwedOnTheChain,
  seatsWithNoCopyOnTheChain,
  secretOwedOnTheChain,
  whenTheSecretWasSetHere
} from 'vaults-web-shared/who-holds-the-vaults-secret.js';

import { type Hex, HEX64 } from '../../../../src/core/crypto.js';
import { onTheChainIn, type PageView, vaultOnChainIn, walletIndexerIn } from './filing-judge.js';
import { keyringFor } from './keyring-person.js';
import { theVaultBuilder } from './vault-builder.js';

/** What the read found: each vault owing a new secret with why, and those the chain could not be read for, or that nothing could be read. */
export type VaultSecretsOwed =
  | {
      readonly of: typeof OWED_READ.read;
      readonly owed: readonly { readonly vault: string; readonly why: OwedOnTheChain }[];
      readonly unread: readonly string[];
    }
  | { readonly of: typeof OWED_READ.unread };

/** Whether the read of the vaults owing a new secret read anything, compared by the code. */
export const OWED_READ = { read: 'read', unread: 'unread' } as const;

/** Why a vault owes a new secret, as the read names it beside each vault. */
export { OWED_ON_THE_CHAIN } from 'vaults-web-shared/who-holds-the-vaults-secret.js';

type Indexer = { readonly indexerUri: string; readonly indexerWsUri: string } | null;
interface OwedDoors {
  readonly account: AccountAddress;
  readonly builder: VaultBuilderClient;
  readonly indexer: () => Promise<Indexer>;
}

/** Each seat's published sealing key the seal can use, or null, for the seats asked; read once for every vault. */
type KeysOf = ReturnType<typeof publishedKeysOnce>;

/** Why the chain says `vault`'s secret must change, false when it owes nothing (a secret not set yet takes no money),
 * null when the chain shows no vault there yet or its copies cannot be read here; throws when a read fails. */
async function owedOnTheChain(
  doors: OwedDoors,
  seats: readonly Hex[],
  keysOf: KeysOf,
  vault: Hex,
  read: VaultOnChainOnTheWire
): Promise<OwedOnTheChain | false | null> {
  if (!read.onChain) return null;
  const commitment = (typeof read.nonceCommitment === 'string' ? read.nonceCommitment.toLowerCase() : '') as Hex;
  if (!HEX64.test(commitment) || /^0+$/u.test(commitment)) return false;
  const copyOf = doors.builder.ownChainCopy;
  if (copyOf === undefined) return null;
  const owed = await secretOwedOnTheChain({
    chainRemovals: await removalsOnTheChainHere(doors, vault),
    set: () => whenTheSecretWasSetHere(doors, vault, commitment),
    uncopied: async () => {
      const keys = await keysOf(vault, seats);
      return seatsWithNoCopyOnTheChain(
        copyOf,
        vault,
        read.state,
        seats.filter((_, i) => keys[i] !== null)
      );
    }
  });
  return owed?.why ?? false;
}

/** The company's vaults owing a new secret, and those not read, in the wallet's order; `unread` when who is signed in or
 * the company's vaults could not be read; null with no one signed in or no account on the chain, where nothing is owed. */
export async function vaultSecretsOwed(personId: string, view: PageView): Promise<VaultSecretsOwed | null> {
  let doors: OwedDoors;
  let vaults: readonly Hex[];
  let seats: readonly Hex[];
  let indexer: Indexer;
  try {
    if (!(await keyringFor(personId))) return null;
    const where = await onTheChainIn(view);
    if (where === null) return null;
    const holders = await view.holders();
    vaults = holders.adoptedVaults.map((v) => v.toLowerCase() as Hex);
    seats = holders.seats.map((s) => s.toLowerCase() as Hex);
    indexer = await walletIndexerIn(view);
    const named = indexer;
    doors = { account: where.account, builder: await theVaultBuilder(), indexer: async () => named };
  } catch {
    /* Nothing was read, so nothing is said to be owed or not: the page says the read failed. */
    return { of: OWED_READ.unread };
  }
  const keysOf = publishedKeysOnce(doors, seats);
  /* Every vault read through the view in one ask at the indexer the wallet names; when it fails, each on its own. */
  const at = indexer;
  const reads =
    at === null || vaults.length === 0
      ? null
      : await Promise.all(
          vaults.map((v) =>
            vaultOnChainIn(view, v, at).then(
              (read) => ({ ok: true as const, read }),
              () => ({ ok: false as const })
            )
          )
        );
  const found = await Promise.all(
    vaults.map(async (vault, i) => {
      const got = reads?.[i];
      /* A wallet that names no indexer, or a vault whose own read failed, leaves that vault named unread, never owing nothing. */
      if (got === undefined || !got.ok) return { vault, owed: null };
      const { read } = got;
      try {
        return { vault, owed: await owedOnTheChain(doors, seats, keysOf, vault, read) };
      } catch {
        /* This vault's read failed: it is named unread, never counted as owing nothing. */
        return { vault, owed: null };
      }
    })
  );
  return {
    of: OWED_READ.read,
    owed: found.flatMap((f) => (typeof f.owed === 'string' ? [{ vault: f.vault, why: f.owed }] : [])),
    unread: found.flatMap((f) => (f.owed === null ? [f.vault] : []))
  };
}
