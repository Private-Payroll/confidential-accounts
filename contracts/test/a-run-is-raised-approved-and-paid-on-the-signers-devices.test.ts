/** One run raised, approved, charged and paid on the signers' devices, on the real ledger, until its payment lands. */
import { describe, expect, it } from 'vitest';

import { aRunOnTheSignersDevices, THE_SERVICES_STATE_READ } from './a-run-on-the-signers-devices.test-support.js';
import { provingKeysHere } from './keys-on-disk.js';

const KEYS_ON_DISK = provingKeysHere();

describe.skipIf(!KEYS_ON_DISK)(
  "ONE RUN, RAISED, APPROVED, CHARGED AND PAID ON THE SIGNERS' DEVICES [needs contracts/managed-vault/keys and contracts/managed/keys; `npm run compact` then `npm run compact:vault -- --full` build them]",
  () => {
    const w = aRunOnTheSignersDevices();

    it(
      'a run raised on one device, approved on another, charged to its period and paid lands its payment on the chain',
      /* Every step is a call on the real ledger: a vault made and funded, a policy set, a run raised, approved, charged and paid. */
      { timeout: 120_000 },
      async () => {
        const t = await w.raisedApprovedChargedAndPaid();
        /* RED WHEN: a run from a vault under a policy is raised needing none of the approvals its band needs. */
        expect.soft(t.leg.required).toBe(1n);
        /* The second device holds the same seat, reads its approval marker on the chain, and builds and sends nothing. */
        expect
          .soft(t.approval instanceof Error ? t.approval.message : 'an approval was sent')
          .toMatch(/already counts your approval of this proposal/);
        /* RED WHEN: the raise or the approval reads who holds the contracts, on a device or at the service; the payment is the next test's. */
        expect.soft(t.readsBeforePaying).toEqual([]);
        /* RED WHEN: the approvals the run was raised needing are dropped when it is charged or paid. */
        expect
          .soft(t.done instanceof Error ? t.done.message : t.done.steps.map((st) => st.kind))
          .toEqual(['charge', 'payment']);
        expect.soft(t.landed).toEqual([
          [true, ''],
          [true, '']
        ]);
        expect.soft(t.paid).toEqual(t.leaves);
      }
    );

    /* Opening the vault for a step out of it asks the wallet only whether the account adopted the vault, never who holds it. */
    it(
      "nothing on the signers' devices, or in the service's reads of the account, from the raise to the payment landing, reads who holds the contracts",
      { timeout: 120_000 },
      async () => {
        const t = await w.raisedApprovedChargedAndPaid();
        expect(t.landed).toEqual([
          [true, ''],
          [true, '']
        ]);
        /* RED WHEN: a signer's device, or the service's read of the account for its directory, reads who holds the contracts during the run. */
        expect(t.reads.filter((r) => !r.startsWith(THE_SERVICES_STATE_READ))).toEqual([]);
      }
    );

    it(
      'the service pays the fee on a payment without reading who holds the vault or the account',
      { timeout: 120_000 },
      async () => {
        const t = await w.raisedApprovedChargedAndPaid();
        expect(t.landed).toEqual([
          [true, ''],
          [true, '']
        ]);
        /* RED WHEN: the service reads a contract's maintenance authority anywhere between the raise and the payment landing. */
        expect(t.reads).toEqual([]);
      }
    );
  }
);
