/** A seat's own sealed copy of a vault's secret or of a pay key, opened by the opener the seat's wallet holds. */
import type { CopyHandedIn, PayKeyCopyHandedIn } from 'midnight-identity/profile/request';
import type { KeysRead } from 'midnight-identity/profile/unlock';
import { fromHex, type Hex, toHex } from 'vaults-core/core/crypto.js';
import { type NonceSecretOpener, NonceSecretUnreadable } from 'vaults-core/midnight/company-nonce-secret.js';
import type { OwnCopyOpener } from 'vaults-core/midnight/on-chain-seal.js';
import type { OwnPayKeyOpener } from 'vaults-core/midnight/pay-key-wraps.js';
import type { PayKeyCopy } from 'vaults-core/midnight/seat-directory.js';

import { CompanyKeyNotOpened } from './company-key-here.js';
import { SavedKeysDidNotOpen } from './saved-keys-refused.js';

type Me = { readonly signerId: string; readonly ownCopy?: OwnCopyOpener };

/**
 * The secret in the copy sealed to `me`'s seat among `copies`, opened with `me.ownCopy`; null when there is none, it does
 * not open, or this device holds no opener (only the wallet does).
 */
export function ownCopyAmong(
  me: Me,
  vault: Hex,
  copies: readonly { readonly reader: string; readonly parts: readonly string[] }[]
): Hex | null {
  const seat = me.signerId.toLowerCase();
  const copy = copies.find((c) => String(c.reader).toLowerCase() === seat);
  if (copy === undefined || me.ownCopy === undefined) return null;
  return me.ownCopy(
    vault,
    copy.parts.map((p) => fromHex(String(p).toLowerCase() as Hex))
  );
}

/**
 * How `me`'s seat opens a vault's 'nonce-secret' record.
 * @throws NonceSecretUnreadable where this device holds no opener of the seat's own copies (only its wallet does).
 */
export function nonceSecretOpenerOf(me: Me): NonceSecretOpener {
  if (me.ownCopy === undefined) {
    throw new NonceSecretUnreadable("this device does not hold its seat's own key; only the seat's wallet does");
  }
  return { seat: me.signerId.toLowerCase() as Hex, open: me.ownCopy };
}

/**
 * The opener of the copies `asked` that the seat's wallet opened in `released`: a vault's secret, only for the cells asked.
 * @throws SavedKeysDidNotOpen where `released` names a vault `asked` does not.
 */
export function releasedCopyOpener(
  asked: readonly CopyHandedIn[],
  released: Readonly<Record<string, string>>
): OwnCopyOpener {
  const cells = new Map(asked.map((c) => [c.vault.toLowerCase(), c.parts.join('').toLowerCase()]));
  if (Object.keys(released).some((v) => !cells.has(v.toLowerCase()))) {
    throw new SavedKeysDidNotOpen(
      'your wallet gave the secret of a vault this page did not ask for, so nothing it gave was used.'
    );
  }
  return (vault, parts) => {
    const v = vault.toLowerCase();
    const secret = Object.prototype.hasOwnProperty.call(released, v) ? released[v] : undefined;
    return secret !== undefined && cells.get(v) === parts.map(toHex).join('') ? secret.toLowerCase() : null;
  };
}

/**
 * The opener of the pay-key copies `asked` that the seat's wallet opened in `released`: a key only for a copy asked.
 * @throws SavedKeysDidNotOpen where `released` names a copy `asked` does not.
 */
export function releasedPayKeyOpener(
  asked: readonly PayKeyCopyHandedIn[],
  released: Readonly<Record<string, string>>
): OwnPayKeyOpener {
  const copies = new Set(asked.map((c) => c.sealed.toLowerCase()));
  if (Object.keys(released).some((sealed) => !copies.has(sealed.toLowerCase()))) {
    throw new SavedKeysDidNotOpen('your wallet gave a pay key this page did not ask for, so nothing it gave was used.');
  }
  return (sealed) => {
    const s = sealed.toLowerCase();
    const key = Object.prototype.hasOwnProperty.call(released, s) ? released[s] : undefined;
    return key === undefined ? null : (key.toLowerCase() as Hex);
  };
}

/**
 * This seat's pay key from its copy in a change of the company's key, opened by the wallet for this page, which is
 * asked only where `ask` is given; null when the wallet does not open it, now or when it was handed it before.
 * @throws CompanyKeyNotOpened when it was not opened here and the wallet may not be asked
 */
export async function payKeyReleasedHere(
  copy: PayKeyCopy,
  doors: {
    readonly held: () => OwnPayKeyOpener | undefined;
    /** Whether the wallet was handed this very copy on this visit: one it did not open then is not asked again. */
    readonly asked?: (sealed: string) => boolean;
    readonly ask: ((copies: readonly PayKeyCopyHandedIn[]) => Promise<unknown>) | null;
  }
): Promise<Hex | null> {
  const opened = async (): Promise<Hex | null> => {
    const open = doors.held();
    return open === undefined ? null : open(copy.sealed);
  };
  const held = await opened();
  if (held !== null) return held;
  if (doors.asked?.(copy.sealed) === true) return null;
  if (doors.ask === null) throw new CompanyKeyNotOpened();
  await doors.ask([{ seat: copy.seat, sealed: copy.sealed }]);
  return opened();
}

/** The sealed copies a company's ask hands the wallet, each kind only where some were given. */
export interface CopiesAsked {
  readonly copies?: readonly CopyHandedIn[];
  readonly payKeyCopies?: readonly PayKeyCopyHandedIn[];
}

/** The copies of each kind `company` names, leaving out a kind it names none of. */
export const copiesAskedOf = (company: CopiesAsked): CopiesAsked => ({
  ...(company.copies === undefined ? {} : { copies: company.copies }),
  ...(company.payKeyCopies === undefined ? {} : { payKeyCopies: company.payKeyCopies })
});

/**
 * The openers of the copies `asked` that the seat's wallet opened in `got`, each only where copies of its kind were asked.
 * @throws SavedKeysDidNotOpen where `got` opened a copy `asked` does not name.
 */
export function releasedOpeners(
  asked: CopiesAsked,
  got: Pick<KeysRead, 'copies' | 'payKeys'>
): {
  readonly ownCopy?: OwnCopyOpener;
  readonly ownPayKey?: OwnPayKeyOpener;
  /** The copies of pay keys asked, opened or not. */
  readonly payKeysAsked?: ReadonlySet<string>;
} {
  const ownCopy = releasedCopyOpener(asked.copies ?? [], got.copies ?? {});
  const ownPayKey = releasedPayKeyOpener(asked.payKeyCopies ?? [], got.payKeys ?? {});
  return {
    ...(asked.copies === undefined ? {} : { ownCopy }),
    ...(asked.payKeyCopies === undefined
      ? {}
      : { ownPayKey, payKeysAsked: new Set(asked.payKeyCopies.map((c) => c.sealed.toLowerCase())) })
  };
}
