import type { Hex } from '../../../src/core/crypto.js';
import {
  admitToNonceSecret,
  type NonceSecretReader,
  openNonceSecrets
} from '../../../src/midnight/company-nonce-secret.js';
import type { DeviceRecords, DeviceSigner } from './deposit-on-device.js';
import { nonceSecretOpenerOf } from './own-copy-opened.js';

const NO_SEALING_KEY =
  "their seat has published no sealing key on the company's account, so no copy can be sealed to it. They publish it " +
  'from their own wallet first';

/** Files, for each vault named, one next version of its nonce secret also sealed to each seat named that lacks it and
 * published a sealing key on the account, as a run seals; a seat with none is returned in `skipped` with why. */
export async function giveEachVaultSecretHere(input: {
  readonly vaultIds: readonly string[];
  readonly me: DeviceSigner;
  readonly seats: readonly string[];
  readonly records: DeviceRecords;
  /** The sealing key each seat published on the account, as read for `vault`; null for a seat that published none. */
  readonly sealingKeys: (vault: Hex, seats: readonly string[]) => Promise<readonly (Uint8Array | null)[]>;
}): Promise<{
  readonly given: readonly string[];
  readonly had: readonly string[];
  readonly skipped: readonly { readonly seat: string; readonly why: string }[];
}> {
  const seats = [...new Set(input.seats.map((s) => s.toLowerCase()))];
  const skipped: { seat: string; why: string }[] = [];
  const store = input.records('nonce-secret');
  const opener = nonceSecretOpenerOf(input.me);
  const given: string[] = [];
  const had: string[] = [];
  for (const vault of input.vaultIds) {
    const rec = await store.get(vault);
    if (rec === null)
      throw new Error(`vault ${vault} has no nonce secret filed, so there is no copy to give. Nothing more was filed.`);
    const holding = openNonceSecrets(rec, vault, opener).readers;
    const lacking = seats.filter((k) => !holding.includes(k));
    const keys = lacking.length === 0 ? [] : await input.sealingKeys(vault as Hex, lacking);
    const readers: NonceSecretReader[] = [];
    lacking.forEach((seat, i) => {
      const sealingKey = keys[i];
      if (sealingKey instanceof Uint8Array) readers.push({ seat: seat as Hex, sealingKey });
      else if (!skipped.some((x) => x.seat === seat)) skipped.push({ seat, why: NO_SEALING_KEY });
    });
    if (readers.length === 0) {
      if (lacking.length === 0) had.push(vault);
      continue;
    }
    await store.put(vault, admitToNonceSecret(rec, vault, opener, readers));
    given.push(vault);
  }
  return { given, had, skipped };
}
