/** An address and the wallet it belongs to, as one value, so no screen can show one with another's name. */
import type { Identity, PayeeAddress } from 'midnight-identity';
import { addressFor } from 'midnight-identity';
import type { NetworkName } from 'midnight-identity/network';

import { unshieldedAddressFor } from '../chain/public-address.js';
import { assertWalletAccount, defaultNameOf, displayNameOf, MAIN_ACCOUNT } from './subwallets.js';

/* Private to this file, so `ownedAddressFor` is the only way to have one. */
declare const ownedBrand: unique symbol;

export interface OwnedAddress {
  readonly [ownedBrand]: true;
  /** The shielded address: private payments, and what payroll pays. */
  readonly address: PayeeAddress;
  /** The unshielded address: ordinary NIGHT transfers, and the faucet, which rejects shielded and DUST addresses. */
  readonly unshieldedBech32: string;
  /** The slot this address belongs to. Always one the interface offers. */
  readonly account: number;
  /** The person's name for the wallet, or the slot's own fixed name. */
  readonly name: string;
  /** The slot stated as itself: 'main wallet' or 'subwallet N'. */
  readonly slot: string;
  /** What every surface prints: the slot's own name, or a personal one with the slot in brackets, since two may share a name. */
  readonly owner: string;
}

/**
 * The addresses of one account, with their owner.
 *
 * @throws for an account the pickers do not offer
 */
export function ownedAddressFor(
  identity: Identity,
  account: number,
  names: Readonly<Record<string, string>>,
  network: NetworkName
): OwnedAddress {
  assertWalletAccount(account);
  const name = displayNameOf(account, names);
  const slot = account === MAIN_ACCOUNT ? 'main wallet' : `subwallet ${account}`;
  const owner = name === defaultNameOf(account) ? name : `${name} (${slot})`;
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the brand is given here and nowhere else
  return Object.freeze({
    address: addressFor(identity.moneyAt(account).zswap, network),
    unshieldedBech32: unshieldedAddressFor(identity, account),
    account,
    name,
    slot,
    owner
  }) as OwnedAddress;
}
