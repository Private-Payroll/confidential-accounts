/** A vendor entry for a test: added by the private address typed, paid monthly and not yet claimed, unless `over` says. */
import type { VendorRecord } from '../core/vendor-record.js';
import { theNetwork } from '../midnight/network.js';
import { payeeOf } from '../midnight/payee-address.js';
import { TEST_TOKEN } from './assets.js';
import { payeeFor } from './payees.js';

const NETWORK = theNetwork();

/** The private address a test vendor is added by, as typed. */
export const A_VENDORS_ADDRESS = payeeFor('41'.repeat(32), NETWORK).bech32;

/** One whole vendor entry, each field `over` names taken from it. */
export const aVendor = (over: Partial<VendorRecord> = {}): VendorRecord => ({
  id: 'ven_00000000000000000041',
  accountId: 'acc_x',
  name: 'Vendor 41',
  email: null,
  network: NETWORK,
  startDate: '2026-10-01',
  terms: { kind: 'monthly', asset: TEST_TOKEN, amount: 90000n },
  status: 'active',
  invitedAddress: A_VENDORS_ADDRESS,
  address: payeeOf(A_VENDORS_ADDRESS, NETWORK),
  wrappingPublicKey: null,
  handedOverBy: null,
  admittedBy: null,
  admittedAt: null,
  ...over
});
