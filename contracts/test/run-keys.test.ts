/**
 * A run belongs to the account, not to the laptop that raised it: if its raiser's laptop dies, any other signer must be able to rebuild
 * and pay it; the test to read first is "THE ONE THAT MATTERS".
 */
import { payoutSeedOfPayKey } from 'vaults-core/core/company-key.js';
import { toHex } from 'vaults-core/core/crypto.js';
import { buildRetryRun, buildRun, type PaymentFacts } from 'vaults-core/midnight/payout-tree.js';
import {
  payeeBlindingOf,
  payRecordNonceOf,
  type RunIdentity,
  runKeyOf,
  runSecrets
} from 'vaults-core/midnight/run-keys.js';
import { payeeFor, payFor, TEST_PAY_KEY } from 'vaults-core/testing/payees.js';
import { vaultDetails } from 'vaults-core/testing/vault-details.js';
import { describe, expect, it } from 'vitest';

const ID: RunIdentity = { accountId: 'acct-1', runId: 'payroll-2026-09', payKeyEpoch: 0 };

/* The token every run here pays, as its 32 bytes and as the 64 hex characters a run names it by. */
const TOKEN_BYTES = new Uint8Array(32).fill(0x11);
const TOKEN = toHex(TOKEN_BYTES);
const staff = (n: number): PaymentFacts[] =>
  Array.from({ length: n }, (_, i) => ({
    payee: payeeFor(new Uint8Array(32).fill(i + 1), 'undeployed'),
    token: TOKEN,
    amount: BigInt(1_000 + i)
  }));

// The vault's own circuits, passed in and never reimplemented here; both are passed because `buildRun` derives a leaf by the
// payee's own kind, though every payee in this file is shielded.
const detailsOf = vaultDetails;

describe('a run is derived, not generated', () => {
  it('THE ONE THAT MATTERS: a second admin rebuilds a run byte for byte, with no contact with the first', () => {
    // Two calls standing in for two machines: nothing passes between them but the run's pay key and its identity.
    const byA = buildRun(ID, staff(50), detailsOf, payFor(staff(50)), TOKEN);
    const byB = buildRun(ID, staff(50), detailsOf, payFor(staff(50)), TOKEN);

    expect(byB.tree.root).toBe(byA.tree.root);
    expect(byB.tree.leaves).toEqual(byA.tree.leaves);
    for (let i = 0; i < 50; i++) {
      const a = byA.payeeArgs(i);
      const b = byB.payeeArgs(i);
      expect(b.nonce).toBe(a.nonce);
      expect(b.blinding).toBe(a.blinding);
      expect(b.details).toBe(a.details);
      expect(b.leaf).toBe(a.leaf);
    }
  });

  it('a different run on the same account derives different blindings and THE SAME NONCES, so the account refuses paying one person twice for one month', () => {
    const one = buildRun(ID, staff(3), detailsOf, payFor(staff(3)), TOKEN);
    const two = buildRun({ ...ID, runId: 'payroll-2026-10' }, staff(3), detailsOf, payFor(staff(3)), TOKEN);
    expect(two.tree.root).not.toBe(one.tree.root);
    expect(two.payeeArgs(0).blinding).not.toBe(one.payeeArgs(0).blinding);
    expect(two.payeeArgs(0).nonce).toBe(one.payeeArgs(0).nonce);
  });

  it('a different ACCOUNT derives different blindings from the same seed and run id', () => {
    const one = buildRun(ID, staff(3), detailsOf, payFor(staff(3)), TOKEN);
    const two = buildRun({ ...ID, accountId: 'acct-2' }, staff(3), detailsOf, payFor(staff(3)), TOKEN);
    expect(two.payeeArgs(0).blinding).not.toBe(one.payeeArgs(0).blinding);
  });

  it("a later epoch's pay key derives other blindings and other nonces, so a month paid under an earlier key is not refused by its nonce", () => {
    const one = buildRun(ID, staff(3), detailsOf, payFor(staff(3)), TOKEN);
    const two = buildRun(
      { ...ID, payKeyEpoch: 1 },
      staff(3),
      detailsOf,
      payFor(staff(3), { key: '6b'.repeat(32) }),
      TOKEN
    );
    expect(two.payeeArgs(0).blinding).not.toBe(one.payeeArgs(0).blinding);
    expect(two.payeeArgs(0).nonce).not.toBe(one.payeeArgs(0).nonce);
  });

  it('a nonce is one person, one month, one kind, one occurrence: change any one and it changes', () => {
    const base = { person: 'emp_a', month: '2026-09', kind: 'salary', occurrence: 0 };
    const n = payRecordNonceOf(TEST_PAY_KEY, base);
    expect(payRecordNonceOf(TEST_PAY_KEY, { ...base })).toBe(n);
    expect(payRecordNonceOf(TEST_PAY_KEY, { ...base, person: 'emp_b' })).not.toBe(n);
    expect(payRecordNonceOf(TEST_PAY_KEY, { ...base, month: '2026-10' })).not.toBe(n);
    expect(payRecordNonceOf(TEST_PAY_KEY, { ...base, kind: 'bonus' })).not.toBe(n);
    expect(payRecordNonceOf(TEST_PAY_KEY, { ...base, occurrence: 1 })).not.toBe(n);
    expect(payRecordNonceOf('6b'.repeat(32), base)).not.toBe(n);
  });

  it('refuses a month in any spelling but YYYY-MM, which would give one month two nonces', () => {
    const base = { person: 'emp_a', month: '2026-09', kind: 'salary', occurrence: 0 };
    for (const month of ['2026-9', '2026-09 ', '2026/09', '2026-13', '2026-00', 'Sep 2026']) {
      expect(() => payRecordNonceOf(TEST_PAY_KEY, { ...base, month })).toThrow(/YYYY-MM/);
    }
    expect(() => payRecordNonceOf(TEST_PAY_KEY, { ...base, occurrence: -1 })).toThrow(/occurrence/);
    expect(() => payRecordNonceOf(TEST_PAY_KEY, { ...base, occurrence: 1.5 })).toThrow(/occurrence/);
    expect(() => payRecordNonceOf(TEST_PAY_KEY, { ...base, person: ' ' })).toThrow(/person/);
    expect(() => payRecordNonceOf(TEST_PAY_KEY, { ...base, kind: '' })).toThrow(/kind/);
    expect(() => payRecordNonceOf('5a'.repeat(31), base)).toThrow(/32 bytes/);
  });

  it('refuses a run whose records do not name every payment', () => {
    expect(() => buildRun(ID, staff(3), detailsOf, payFor(staff(2)), TOKEN)).toThrow(
      /3 payments and says what 2 of them are for/
    );
    /* And one record too many: a record that names nobody's payment is a record nobody checked. */
    expect(() => buildRun(ID, staff(3), detailsOf, payFor(staff(4)), TOKEN)).toThrow(
      /3 payments and says what 4 of them are for/
    );
  });

  it("a retry under its leg's pay key pays at the leg's leaves; under a newer key it pays the same positions from that key", () => {
    const whole = buildRun(ID, staff(4), detailsOf, payFor(staff(4)), TOKEN);
    const newer = { payKeyEpoch: 1, key: '6b'.repeat(32), detailsOf };
    // RED WHEN: a retry under the leg's own key gets leaves of its own, which the chain would pay a second time.
    for (const same of [buildRetryRun(whole, [1, 3]), buildRetryRun(whole, [1, 3], { ...newer, payKeyEpoch: 0 })])
      expect(same.tree.leaves).toEqual([whole.tree.leaves[1], whole.tree.leaves[3]]);
    // RED WHEN: a retry raised under a newer pay key is built under the leg's, so its leaves are not that key's.
    const retried = buildRetryRun(whole, [1, 3], newer);
    const underNewer = buildRun(
      { ...ID, payKeyEpoch: 1 },
      staff(4),
      detailsOf,
      payFor(staff(4), { key: newer.key }),
      TOKEN
    );
    expect(retried.tree.leaves).toEqual([underNewer.tree.leaves[1], underNewer.tree.leaves[3]]);
    expect([retried.identity.payKeyEpoch, retried.originalIndices]).toEqual([1, [1, 3]]);
  });

  it('every payee gets a different nonce, and a nonce is never a blinding', () => {
    const run = buildRun(ID, staff(20), detailsOf, payFor(staff(20)), TOKEN);
    const all = new Set<string>();
    for (let i = 0; i < 20; i++) {
      const a = run.payeeArgs(i);
      all.add(a.nonce);
      all.add(a.blinding);
    }
    expect(all.size).toBe(40);
  });

  it("KNOWING PAID PAYEES' NONCES GIVES NOTHING AWAY, which is what stops a watcher claiming the next payee", () => {
    // A payment publishes its payee's nonce, so a leaking schedule would hand a watcher the rest of the payroll; this cannot prove HKDF
    // one-way, only that no shared prefix, arithmetic relation or neighbour-derived value hands the answer over.
    const nonceOf = (i: number) =>
      payRecordNonceOf(TEST_PAY_KEY, { person: `emp_${i}`, month: '2026-09', kind: 'salary', occurrence: 0 });
    const known = Array.from({ length: 40 }, (_, i) => nonceOf(i));
    const next = nonceOf(40);

    expect(known).not.toContain(next);
    for (const n of known) {
      expect(next.slice(0, 8)).not.toBe(n.slice(0, 8));
      expect(BigInt(`0x${next}`) - BigInt(`0x${n}`)).not.toBe(0n);
    }
    // And the pay-record key itself is not recoverable by concatenating what leaked.
    expect(known.join('')).not.toContain(TEST_PAY_KEY);
  });

  it('a retry run reuses the original secrets, so the same person cannot be paid twice', () => {
    const run = buildRun(ID, staff(10), detailsOf, payFor(staff(10)), TOKEN);
    const retry = buildRetryRun(run, [7, 9]);

    // A tree of its own, of only the two it names - so an approval of it pays nobody else - and
    // each person paid with the leaf they already had, so the same leaf is refused a second time.
    expect(retry.tree.root).not.toBe(run.tree.root);
    expect(retry.tree.payees).toBe(2n);
    expect([retry.payeeArgs(0).leaf, retry.payeeArgs(1).leaf]).toEqual([run.tree.leaves[7], run.tree.leaves[9]]);

    const first = retry.payeeArgs(0);
    expect(first.originalIndex).toBe(7);
    expect(first.path).toEqual(retry.tree.pathFor(0));
    expect(first.nonce).toBe(run.payeeArgs(7).nonce);
    expect(first.blinding).toBe(run.payeeArgs(7).blinding);
    expect(first.amount).toBe(run.payeeArgs(7).amount);
  });

  it('refuses a retry that names somebody twice, or somebody who is not in the run', () => {
    const run = buildRun(ID, staff(4), detailsOf, payFor(staff(4)), TOKEN);
    expect(() => buildRetryRun(run, [1, 1])).toThrow(/listed twice/i);
    expect(() => buildRetryRun(run, [9])).toThrow(/not in the original run/i);
    expect(() => buildRetryRun(run, [])).toThrow(/nothing outstanding/i);
  });

  it('THE SCHEDULE ITSELF IS PINNED, because changing it strands every run already raised', () => {
    // A known-answer test: every run ever raised has leaves that only these exact bytes reproduce, so a change to the HKDF parameters would
    // strand every approved, unpaid run, and swapping the `info` strings of the nonce and the blinding survives every property test.
    const id = { accountId: 'acct-vector', runId: 'run-vector', payKeyEpoch: 0 };
    expect(payoutSeedOfPayKey('11'.repeat(32))).toBe(
      'c7273a505d37b5028533d30adbbce706fdbe298250be5c874cf62255dc1086a1'
    );
    const key = runKeyOf('11'.repeat(32), id);
    expect(key).toBe('a85f7927518184074b05f0411ecf589ac2f35e0f3d9237a065e42c58fda05a71');

    expect(payeeBlindingOf(key, 0)).toBe('390df3a4b2e5cf2621af1058a401f2b48b1de6e8c4472e143af92762935bf672');
    expect(payeeBlindingOf(key, 1)).toBe('f8c7a9ba9166289eb5ef4c95cef2a221ce937d4a53ec9f2ba4ba6f2ce7aad0c9');
    /* Two digits, so an index is not being truncated or read as one character. */
    expect(payeeBlindingOf(key, 41)).toBe('6dc3c7292fb9ccdfe3964b72e5a7b3646cbb2d226123e215c1c9d5ee578e3688');

    // The nonce is a person and a month, not a position: every payment already recorded is refused a second time by these exact
    // bytes, so a change to the derivation would let every month already paid be paid again.
    const payKey = '11'.repeat(32);
    const record = { person: 'emp_vector', month: '2026-09', kind: 'salary', occurrence: 0 };
    expect(payRecordNonceOf(payKey, record)).toBe('686847efc17a04ee4227fec5dee53433f5fc355bd5bc728c3718b09d496028d4');
    expect(payRecordNonceOf(payKey, { ...record, occurrence: 1 })).toBe(
      '61762ebda1b077598fe0be4dc06703a118e806cbab6bc7394fabdd15c7dea677'
    );
    /* Two digits, so an occurrence is not being truncated or read as one character. */
    expect(payRecordNonceOf(payKey, { ...record, month: '2026-10', occurrence: 12 })).toBe(
      '94313ee91c2b6c4d65e6d68f813c3316ce485a7f305d6d8cf6bb78e83d8da67a'
    );
  });

  it('refuses a run with nobody in it, and a negative payee index', () => {
    expect(() => runSecrets(ID, payFor([]))).toThrow(/at least one payee/i);
    expect(() => payeeBlindingOf('a'.repeat(64), -1)).toThrow(/non-negative/i);
  });
});
