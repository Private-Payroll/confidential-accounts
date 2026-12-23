/** A person on the roster for a test: active and payable at a private address, not yet admitted, unless `over` says. */
import type { RosterEmployee } from '../core/types.js';
import { PAIR_NETWORK } from '../midnight/network.js';
import { TEST_TOKEN } from './assets.js';
import { payeeFor } from './payees.js';

/** One whole roster entry, each field `over` names taken from it. */
export const aPerson = (over: Partial<RosterEmployee> = {}): RosterEmployee => ({
  id: 'emp_00000000000000000051',
  accountId: 'acc_x',
  name: 'Person 51',
  email: null,
  title: '',
  asset: TEST_TOKEN,
  baseAmount: 100000n,
  startDate: '2026-10-01',
  status: 'active',
  wrappingPublicKey: null,
  handedOverBy: null,
  admittedBy: null,
  admittedAt: null,
  selfRaised: false,
  address: payeeFor('51'.repeat(32), PAIR_NETWORK),
  ...over
});
