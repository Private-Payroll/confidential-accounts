import { NETWORK } from 'midnight-identity/network';
import { readVaultAddress } from 'midnight-identity/profile/company-label';
import type { ActIntent } from 'midnight-identity/profile/request';

import { type OneOffAsked } from '../../../../packages/web-shared/src/one-off-raised-here.js';
import { type AssetId, type AssetRegistry, assets as theAssets } from '../../../../src/core/assets.js';
import { type Hex, HEX64 } from '../../../../src/core/crypto.js';
import { privacyOf } from '../../../../src/core/movement.js';
import { newProposalId } from '../../../../src/core/proposal-filing.js';
import { messageOf } from '../../../../src/core/what-was-thrown.js';
import type { NetworkName } from '../../../../src/midnight/network.js';
import {
  newOneOffSeed,
  type OneOffOpened,
  OneOffRefused,
  oneOffTidied
} from '../../../../src/midnight/one-off-record.js';
import { payeeOf } from '../../../../src/midnight/payee-address.js';
import { type Words } from './definition.js';

/* What the page asks of a one-off payment, read and checked against the record that pays it. */

export const why = (key: string, values?: Readonly<Record<string, string | number>>): Words => ({
  key: `act.one-off-payment.why.${key}`,
  ...(values === undefined ? {} : { values })
});

/* The refusals that mean the proposal's record can never be the payment shown (another vault, currency, filer, vendor address or keys); a record not found yet is not among them. */
export const NEVER_MATCHES = new RegExp(
  [
    'another one-off payment, or another version',
    'raised by another proposal',
    'paid from another vault',
    'paid in another currency',
    'filed by another seat',
    'pays another address than the vendor',
    'pays other keys than the vendor'
  ].join('|'),
  'u'
);

/**
 * The payment the page asks for, read from its fields and tidied by the record's own rules (`oneOffTidied`); the words
 * of the refusal when it is not one a one-off payment can carry.
 */
export function oneOffAskedOf(
  intent: ActIntent,
  network: NetworkName = NETWORK,
  registry: AssetRegistry = theAssets
): Omit<OneOffAsked, 'opensAt' | 'closesAt'> | Words {
  const f = intent.fields;
  const vault = readVaultAddress(f['vault']);
  if (vault === null) return why('not-a-vault');
  if (f['token'] === undefined || !HEX64.test(f['token'])) return why('not-a-currency');
  if (f['amount'] === undefined || !/^[1-9][0-9]*$/u.test(f['amount'])) return why('nothing');
  const address = (f['payee'] ?? '').trim();
  let form: 'private' | 'public';
  try {
    form = privacyOf(payeeOf(address, network));
  } catch (e) {
    return why('payee', { says: messageOf(e) });
  }
  const given = {
    vault: vault as string,
    asset: f['token'] as AssetId,
    amount: BigInt(f['amount']),
    form,
    payee: { ref: f['vendor'] ?? null, name: f['payeeName'] ?? null, address, network },
    reason: f['reason'] ?? ''
  };
  let tidied: OneOffOpened;
  try {
    tidied = oneOffTidied(
      {
        ...given,
        vault: given.vault as Hex,
        proposal: { id: newProposalId(), chainId: '00'.repeat(32) as Hex },
        run: { opensAt: 0n, closesAt: 1n, required: 0n },
        seed: newOneOffSeed()
      },
      registry
    );
  } catch (e) {
    if (e instanceof OneOffRefused) return why('not-a-payment', { says: e.message });
    throw e;
  }
  return {
    vault: tidied.vault,
    asset: tidied.asset,
    amount: tidied.amount,
    form: tidied.form,
    payee: tidied.payee,
    reason: tidied.reason
  };
}

/**
 * Why the one-off's own record, opened by this wallet, is not the payment the window showed, or null when every fact
 * matches.
 */
export const notAsShown = (
  shown: Omit<OneOffAsked, 'opensAt' | 'closesAt'>,
  record: Pick<OneOffOpened, 'vault' | 'asset' | 'amount' | 'payee' | 'reason'>
): string | null => {
  if (record.vault.toLowerCase() !== shown.vault.toLowerCase()) return 'it pays from another vault';
  if (record.asset.toLowerCase() !== shown.asset.toLowerCase()) return 'it pays in another currency';
  if (record.amount !== shown.amount) return 'it pays another amount';
  if (record.payee.address !== shown.payee.address) return 'it pays another address';
  if ((record.payee.ref ?? null) !== (shown.payee.ref ?? null)) return 'it names another vendor entry';
  if ((record.payee.name ?? null) !== (shown.payee.name ?? null)) return 'it names the payee otherwise';
  if (record.reason !== shown.reason) return 'it gives another reason';
  return null;
};

export { HEX64 };
