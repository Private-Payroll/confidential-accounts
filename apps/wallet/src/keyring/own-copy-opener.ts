/** Opens a seat's sealed copies of vaults' secrets and of pay keys inside the wallet, so its sealing key never leaves it. */
import type { Identity } from 'midnight-identity';
import type { CompanyLabel } from 'midnight-identity/profile/company-label';
import type { CopyHandedIn, PayKeyCopyHandedIn } from 'midnight-identity/profile/request';
import { seatKeysFor } from 'midnight-identity/profile/seat-keys';

import type { Keyring } from '../../../../packages/web-shared/src/keyring-blob.js';
import { fromHex, type Hex, toHex } from '../../../../src/core/crypto.js';
import type { OwnCopyOpener } from '../../../../src/midnight/on-chain-seal.js';
import { sealingKeyPairOf } from '../../../../src/midnight/on-chain-seal.js';
import { openSecretCopy, payKeyOpenerOf, SealUnopened } from '../../../../src/midnight/on-chain-seal-opened.js';
import { FOUNDING_SEAT } from './founding-seat.js';
import { watchFor } from './nothing-secret-crosses.js';

/** The sealing key seat `n` of the company publishes on its account, as hex. */
export const sealingKeyOfSeat = (identity: Identity, label: CompanyLabel, n: number): Hex =>
  toHex(sealingKeyPairOf(seatKeysFor(identity, label, n).sealingSeed).publicKey).toLowerCase() as Hex;

/** The opener of the copies sealed to seat `n` (whose leaf is `leaf`) of the company: only the opened secret comes out. */
export function ownCopyOpenerFor(identity: Identity, label: CompanyLabel, n: number, leaf: Hex): OwnCopyOpener {
  const { sealingSeed } = seatKeysFor(identity, label, n);
  const { secretKey } = sealingKeyPairOf(sealingSeed);
  /* Derived here, so the wallet's last check refuses an answer carrying it; the hybrid's secret key is this seed. */
  watchFor(sealingSeed);
  return (vault, parts) => {
    try {
      return openSecretCopy({ vault, parts, reader: leaf, sealingSecret: secretKey });
    } catch (e) {
      if (e instanceof SealUnopened) return null;
      throw e;
    }
  };
}

/** Opens a pay key sealed to seat `n` of the company (whose leaf is `at.leaf`) with that seat's own sealing secret. */
export function ownPayKeyOpenerFor(
  identity: Identity,
  label: CompanyLabel,
  n: number,
  at: { readonly account: Hex; readonly leaf: Hex }
): ReturnType<typeof payKeyOpenerOf> {
  const { sealingSeed } = seatKeysFor(identity, label, n);
  watchFor(sealingSeed);
  return payKeyOpenerOf(sealingKeyPairOf(sealingSeed).secretKey, at);
}

/* The number of the seat the saved keys hold for `label`, or null where this wallet holds no seat on that company. */
function seatHeldFor(identity: Identity, label: CompanyLabel, k: Keyring): number | null {
  const nOf = (s: { readonly seat?: number }): number => s.seat ?? FOUNDING_SEAT;
  const seat = Object.values(k.accounts).find(
    (s) => s.signingSecret.toLowerCase() === toHex(seatKeysFor(identity, label, nOf(s)).signingSecret)
  );
  return seat === undefined ? null : nOf(seat);
}

/** Each of `copies` opened by the seat the saved keys hold for `label`, vault to secret; a copy that does not open, or a
 * company this wallet holds no seat on, gives nothing. */
export function ownCopiesOpenedFrom(
  identity: Identity,
  label: CompanyLabel,
  k: Keyring,
  copies: readonly CopyHandedIn[]
): Record<string, Hex> {
  const n = seatHeldFor(identity, label, k);
  const out: Record<string, Hex> = {};
  if (n === null) return out;
  const openers = new Map<string, OwnCopyOpener>();
  for (const c of copies) {
    let open = openers.get(c.reader);
    if (open === undefined) {
      open = ownCopyOpenerFor(identity, label, n, c.reader);
      openers.set(c.reader, open);
    }
    const secret = open(c.vault, c.parts.map(fromHex));
    if (secret !== null) out[c.vault] = secret;
  }
  return out;
}

/** Each of `copies` opened by the seat the saved keys hold for `label` at `account`, sealed copy to pay key; a copy that
 * does not open, or a company this wallet holds no seat on, gives nothing. */
export function ownPayKeysOpenedFrom(
  identity: Identity,
  at: { readonly label: CompanyLabel; readonly account: Hex },
  k: Keyring,
  copies: readonly PayKeyCopyHandedIn[]
): Record<string, Hex> {
  const n = seatHeldFor(identity, at.label, k);
  const out: Record<string, Hex> = {};
  if (n === null) return out;
  for (const c of copies) {
    const leaf = c.seat.toLowerCase() as Hex;
    const key = ownPayKeyOpenerFor(identity, at.label, n, { account: at.account, leaf })(c.sealed as Hex);
    if (key !== null) out[c.sealed] = key;
  }
  return out;
}
