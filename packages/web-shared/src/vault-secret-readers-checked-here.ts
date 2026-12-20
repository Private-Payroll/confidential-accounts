/** Before a secret run is raised or approved: this signer's own copy opens, and every reader checks out against the wallet. */
import { type FirstSecretShown, MOST_READER_NAME, MOST_SECRET_READERS } from 'midnight-identity/profile/request';

import { type Hex } from '../../../src/core/crypto.js';
import type { RosterVaultKeys } from '../../../src/core/vault-keys.js';
import { readerRefusalOf, type SeatsAsTheWalletRead } from '../../../src/midnight/secret-readers.js';
import { ownCopyAmong } from './own-copy-opened.js';
import { sealingKeysHere } from './sealing-keys-here.js';
import type { CreateVaultDoors } from './vault-doors.js';
import { type RunSecret } from './vault-pool-opened.js';
import { START_STOP, VaultStartOwed } from './vault-start-stops.js';
import type { SecretRunOnTheWire } from './vault-worker-client.js';

/** Refuses unless this signer's seat is a reader and the copy the run would write for it opens, in their wallet, to its
 * secret. Nothing is raised or approved when it refuses. */
export function thisSignersCopyOpens(
  doors: CreateVaultDoors,
  vault: Hex,
  secret: RunSecret,
  run: SecretRunOnTheWire,
  readers: readonly Hex[]
): void {
  const me = doors.me.signerId.toLowerCase();
  if (!readers.some((r) => String(r).toLowerCase() === me)) {
    throw new VaultStartOwed(
      vault,
      "the seats this vault's secret would be sealed to do not include yours, " +
        "so you could not read this vault's secret back from the chain. Nothing was approved."
    );
  }
  if (ownCopyAmong(doors.me, vault, run.copies) !== secret.secret.toLowerCase()) {
    throw new VaultStartOwed(
      vault,
      'the copy of its secret the vault would keep for you does not open with the key your ' +
        'own recovery words give. Nothing was approved.'
    );
  }
}

/** Each seat's name as the roster gives it, for the wallet's screen and a refusal's words; null when the roster is not read. */
async function namesOf(sources: CreateVaultDoors['secretReaders']): Promise<Map<string, string> | null> {
  let roster: readonly RosterVaultKeys[];
  try {
    roster = await sources.roster();
  } catch {
    return null; // names only label what a person reads; the check rests on the seats the wallet reads
  }
  return new Map(
    roster.flatMap((e) =>
      e.keys === null || e.keys.recordsKeySeat === null ? [] : [[e.keys.recordsKeySeat.toLowerCase(), e.name] as const]
    )
  );
}

/** Every seat the run seals a copy to is one the account holds now, as this signer's wallet reads it afresh, with a
 * sealing key it published; none missing and none extra (`readerRefusalOf`). @throws VaultStartOwed naming why. */
export async function everyReaderChecksOut(
  doors: CreateVaultDoors,
  vault: Hex,
  readers: readonly string[]
): Promise<void> {
  const sources = doors.secretReaders;
  const seatsOf = [...new Set(readers.map((r) => r.toLowerCase()))];
  const names = await namesOf(sources);
  const firstSecret: FirstSecretShown | undefined =
    seatsOf.length === 0 || seatsOf.length > MOST_SECRET_READERS
      ? undefined
      : {
          readers: seatsOf.map((key) => {
            const name = names?.get(key);
            return name === undefined || name === '' ? { key } : { key, name: name.slice(0, MOST_READER_NAME) };
          })
        };
  let seats: SeatsAsTheWalletRead | null;
  try {
    seats = await sources.read(vault, firstSecret);
  } catch (e) {
    throw new VaultStartOwed(
      vault,
      `your wallet did not say who holds the company and this vault (${e instanceof Error ? e.message : String(e)}). ` +
        'Nothing was approved.',
      START_STOP.walletNotAnswered
    );
  }
  const sealable =
    seats === null ? [] : (await sealingKeysHere(doors, vault, seats.seats, 'pass-over')).map((r) => r.seat);
  const refused = readerRefusalOf({ readers, seats, sealable, vault, account: doors.account, names });
  if (refused !== null) throw new VaultStartOwed(vault, refused.says, refused.code);
}
