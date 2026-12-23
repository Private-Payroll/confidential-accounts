/** A seat for a test: its leaf, the sealing key it publishes, and the openers of its own copies its wallet would hold. */
import { type Hex, toHex } from '../core/crypto.js';
import type { NonceSecretOpener } from '../midnight/company-nonce-secret.js';
import { type OwnCopyOpener, sealingKeyPairOf, type SecretReader } from '../midnight/on-chain-seal.js';
import { openSecretCopy, payKeyOpenerOf, SealUnopened } from '../midnight/on-chain-seal-opened.js';

export interface ASeat extends SecretReader, NonceSecretOpener {
  readonly open: OwnCopyOpener;
  /** Opens a pay key sealed to this seat at `account`. */
  readonly payKeyAt: (account: Hex) => (sealed: Hex) => Hex | null;
}

/** Seat `n` (1 to 99), at leaf `seat` where a test's directory already names one: the same key pair each time. */
export function aSeat(n: number, seat: string = toHex(new Uint8Array(32).fill(n))): ASeat {
  const { publicKey, secretKey } = sealingKeyPairOf(new Uint8Array(32).fill(n + 100));
  const open: OwnCopyOpener = (vault, parts) => {
    try {
      return openSecretCopy({ vault, parts, reader: seat, sealingSecret: secretKey });
    } catch (e) {
      if (e instanceof SealUnopened) return null;
      throw e;
    }
  };
  return {
    seat,
    sealingKey: publicKey,
    open,
    payKeyAt: (account) => payKeyOpenerOf(secretKey, { account, leaf: seat as Hex })
  };
}

/** The seat as a record names its reader. */
export const readerOf = (s: ASeat): SecretReader => ({ seat: s.seat, sealingKey: s.sealingKey });
