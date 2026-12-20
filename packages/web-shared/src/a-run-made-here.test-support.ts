/** A payroll run of three as an approving device makes it again, under a pay key the test's account ledger commits to. */
import { pureCircuits } from '../../../contracts/managed/contract/index.js';
import { ledgerTokenOf } from '../../../src/core/assets.js';
import { fromHex, type Hex, toHex } from '../../../src/core/crypto.js';
import { buildRun, type PaymentFacts } from '../../../src/midnight/payout-tree.js';
import { vouchedFreshOf } from '../../../src/midnight/record-tree.js';
import {
  anAccountLedger,
  payKeyEpochsOf
} from '../../../src/testing/an-account-ledger-answering-only-what-a-test-hands-it.js';
import { registryWithTestPrivateForms, TEST_TOKEN } from '../../../src/testing/assets.js';
import { payeeFor, payFor } from '../../../src/testing/payees.js';
import { vaultDetails } from '../../../src/testing/vault-details.js';
import { paymentEntriesOf } from './payment-entries.js';
import type { AccountLedgerView, RunMadeHere } from './what-this-device-made.js';

/** What the run's proposal's filing seals beside its salt: the head its raiser checked and a random value. */
export const RUN_VOUCHED = { head: '1a'.repeat(32) as Hex, r: '6d'.repeat(32) as Hex };
/** The fresh half of the run's salt, made from them: the run's salt is `retrySaltOf(no leg, RUN_FRESH)`. */
export const RUN_FRESH = vouchedFreshOf(RUN_VOUCHED.head, RUN_VOUCHED.r);

/** A run of three in `window`, made as the approving device makes it, with what the person's own wallet read: nobody
 * paid, and the pay key committed with `commit` (the account's own circuit unless a test gives its own). */
export const aRunMadeHere = (
  window: { opensAt: string; closesAt: string },
  commit: (key: Uint8Array) => Uint8Array = pureCircuits.payKeyCommitmentOf
) => {
  const facts: PaymentFacts[] = [0, 1, 2].map((i) => ({
    payee: payeeFor(`a${i + 1}`.repeat(32), 'undeployed'),
    token: ledgerTokenOf(TEST_TOKEN, 'shielded', registryWithTestPrivateForms()),
    amount: BigInt(100 + i)
  }));
  const pay = payFor(facts, { people: ['p1', 'p2', 'p3'] });
  const identity = { accountId: 'acc_1', runId: 'run_1:leg', payKeyEpoch: 0 };
  const tree = buildRun(identity, facts, vaultDetails, pay, TEST_TOKEN).tree;
  let made: RunMadeHere = {
    kind: 'payroll',
    payKeys: [pay.key],
    identity,
    facts,
    records: pay.records,
    asset: TEST_TOKEN,
    opensAt: window.opensAt,
    closesAt: window.closesAt,
    required: '0'
  };
  const asked = paymentEntriesOf(made, pureCircuits.paidOnceOf);
  made = {
    ...made,
    wallet: {
      payKeyCommitments: [toHex(commit(fromHex(pay.key)))],
      asked,
      held: [],
      heldBefore: [],
      openRounds: [],
      entries: 0
    }
  };
  return { made, root: tree.root, payees: tree.payees };
};

/** A ledger that holds every proposal asked about open, or none, has paid nobody, and holds the pay key `run` read. */
export const aLedgerHolding = (
  holds: 'every proposal' | 'none' = 'every proposal',
  run?: { readonly made: RunMadeHere }
): AccountLedgerView =>
  anAccountLedger({
    proposals: { member: () => holds === 'every proposal' },
    movements: { member: () => false },
    ...(run === undefined ? {} : { payKeyEpochs: payKeyEpochsOf(run.made.wallet?.payKeyCommitments ?? []) }),
    signerRoles: { member: () => false }
  });
