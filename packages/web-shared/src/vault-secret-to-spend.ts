/** The vault's secret a step out of it is built with, from the company's records and this signer's own copy on the chain. */
import { fromHex, type Hex } from 'vaults-core/core/crypto.js';
import { NonceSecretUnreadable, openNonceSecrets } from 'vaults-core/midnight/company-nonce-secret.js';
import type { FiledPoolVersion, PassedOverVersion } from 'vaults-core/midnight/vault-pool.js';

import { refusedBeforeSending } from './hand-over.js';
import { nonceSecretOpenerOf } from './own-copy-opened.js';
import { versionsAsFiledOf } from './sealed-pool-read.js';
import type { NoteOnTheWire } from './vault-builder.js';
import type { PoolDoors } from './vault-doors.js';
import type { VaultBuilderClient } from './vault-worker-client.js';

type StepOnTheWire = Parameters<VaultBuilderClient['stepKept']>[0]['step'];

/** What reading the vault's secret to spend with needs: this signer, the company's records and the vault's own checks. */
type SpendDoors = Pick<PoolDoors, 'me' | 'records'> & {
  readonly builder: Pick<VaultBuilderClient, 'secretIsTheVaults' | 'ownChainCopy'>;
};

/**
 * Every secret of the vault in the company's records, oldest first; empty when there is none, or none opens here. When
 * the records cannot be read this throws, so a failed read is never taken for an empty one.
 */
export async function recordSecretsOf(doors: Pick<PoolDoors, 'me' | 'records'>, vault: Hex): Promise<Hex[]> {
  const filed = await doors.records('nonce-secret').get(vault);
  if (filed === null) return [];
  const opener = nonceSecretOpenerOf(doors.me);
  try {
    return openNonceSecrets(filed, vault, opener).secrets.map((s) => String(s).toLowerCase() as Hex);
  } catch (e) {
    /* Not opened here: what follows tries this signer's own copy on the chain, and refuses, naming why, without one. */
    if (e instanceof NonceSecretUnreadable) return [];
    throw e;
  }
}

/**
 * The secrets in the newest record, then in every earlier version, newest first, so one filed on top of the version the
 * vault uses never hides its secret from a payment. Writes nothing; a version that does not open adds nothing.
 */
async function everyFiledSecretOf(doors: Pick<PoolDoors, 'me' | 'records'>, vault: Hex): Promise<Hex[]> {
  const all = (await recordSecretsOf(doors, vault)).reverse();
  let versions: readonly (FiledPoolVersion | PassedOverVersion)[];
  try {
    versions = await versionsAsFiledOf(doors.records('nonce-secret'), vault);
  } catch {
    /* Versions that cannot be listed add no secret: the newest record's are still tried, then the chain's own copy. */
    versions = [];
  }
  const opener = nonceSecretOpenerOf(doors.me);
  for (const v of [...versions].reverse()) {
    if (v.neverEntered === true) continue;
    try {
      for (const s of [...openNonceSecrets(v.sealed, vault, opener).secrets].reverse()) {
        const secret = String(s).toLowerCase() as Hex;
        if (!all.includes(secret)) all.push(secret);
      }
    } catch {
      /* A version this device cannot open names no secret here. */
      continue;
    }
  }
  return all;
}

/**
 * This signer's own copy of the vault's secret on the chain, under the commitment `of` names: that commitment, and the
 * secret, null when there is no copy or it does not open. Callers use the secret only once the vault confirms it.
 */
export async function ownChainSecret(
  doors: SpendDoors,
  vault: Hex,
  state: string,
  of: 'commitment' | 'copies-written'
): Promise<{ readonly commitment: Hex | null; readonly secret: Hex | null }> {
  if (doors.builder.ownChainCopy === undefined) return { commitment: null, secret: null };
  const copy = await doors.builder.ownChainCopy({ vault, state, reader: doors.me.signerId, of });
  const commitment = copy.commitment === null ? null : (String(copy.commitment).toLowerCase() as Hex);
  /* A copy that does not open here names no secret: the caller goes on as if the chain held none for this signer. */
  const open = doors.me.ownCopy;
  return {
    commitment,
    secret:
      copy.parts === null || open === undefined
        ? null
        : open(
            vault,
            copy.parts.map((p) => fromHex(p as Hex))
          )
  };
}

const NO_SECRET_HERE =
  "the company's records hold no nonce secret for this vault, so nothing is built from one. File it " +
  'first: creating the vault again does.';

const COPIES_STILL_OWED =
  "this vault's new secret is set on the chain and its signers' sealed copies of it are still being " +
  'written, and the vault pays nothing until they are. Nothing was sent. The next action of a signer who raised or ' +
  "approved the vault's secret change writes them; then pay again.";

const NOT_YET_FILED =
  "neither the company's records nor a copy on the chain sealed to your key holds the secret this vault " +
  'holds now, so nothing was built from it. Nothing was sent. A signer whose copy is on the chain can pay now; you can ' +
  "once the company's records hold the vault's new secret.";

/** The secret a step out of the vault is built with: the one the vault holds now over `state`, from every filed version
 * newest first, then this signer's own copy on the chain. Refuses, naming what clears it, when none is the vault's. */
export async function theSecretToSpend(doors: SpendDoors, vault: Hex, state: string): Promise<Hex> {
  const isTheVaults = (secret: Hex) => doors.builder.secretIsTheVaults({ vault, state, secret });
  for (const secret of await everyFiledSecretOf(doors, vault)) if (await isTheVaults(secret)) return secret;
  const own = await ownChainSecret(doors, vault, state, 'commitment');
  if (own.secret !== null && (await isTheVaults(own.secret))) return own.secret;
  const written =
    own.commitment === null ? null : (await ownChainSecret(doors, vault, state, 'copies-written')).commitment;
  throw refusedBeforeSending(
    new Error(own.commitment !== null && written !== own.commitment ? COPIES_STILL_OWED : NOT_YET_FILED)
  );
}

/**
 * Every secret an earlier step of this vault may have been built with: those of every filed version, newest first, and,
 * given `state`, this signer's own copy on the chain. Throws when there is none.
 */
export async function secretsToTry(doors: SpendDoors, vault: Hex, state?: string): Promise<Hex[]> {
  const all = await everyFiledSecretOf(doors, vault);
  const own =
    state === undefined
      ? null
      : (
          await ownChainSecret(doors, vault, state, 'commitment').catch(() => {
            /* A copy that cannot be read is no secret to try: the records' secrets are still tried. */
            return { secret: null };
          })
        ).secret;
  if (own !== null && !all.includes(own)) all.push(own);
  if (all.length === 0) throw new Error(NO_SECRET_HERE);
  return all;
}

/**
 * The coin a step kept, tried under each of `secrets`, because a step's coin is named with the secret the vault had at
 * the time. Null when the chain holds none of them.
 */
export async function keptOnTheChainUnder(
  doors: { readonly builder: Pick<VaultBuilderClient, 'stepKept' | 'commitments'> },
  vault: Hex,
  secrets: readonly Hex[],
  step: StepOnTheWire,
  onChain: ReadonlySet<string>
): Promise<{ readonly kept: NoteOnTheWire; readonly output: string } | null> {
  for (const secret of secrets) {
    let kept: NoteOnTheWire | null;
    try {
      kept = await doors.builder.stepKept({ vault, secret, step });
    } catch {
      /* A line no step could have made under this secret proves nothing about this payment. */
      continue;
    }
    if (kept === null) continue;
    const { held, output } = await doors.builder.commitments({ vault, coin: kept });
    if (onChain.has(String(held).toLowerCase())) return { kept, output };
  }
  return null;
}
