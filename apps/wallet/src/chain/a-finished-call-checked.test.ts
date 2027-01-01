// @vitest-environment node
/** The ledger's check of a finished call, on a call proved with real keys that carries no fee. */
import { LedgerParameters, Transaction, type WellFormedStrictness } from '@midnightntwrk/ledger-v9';
import { v9WellFormedCheck } from '@midnightntwrk/wallet-sdk-capabilities/validation';
import { deadlineOf } from 'vaults-core/midnight/intent-lifetime.js';
import { aProvenPut } from 'vaults-core/testing/a-transaction-the-ledger-built.test-support.js';
import { afterEach, expect, it, vi } from 'vitest';

import { checkedByTheLedger } from './a-finished-call-checked.js';
import { BalanceRefused } from './balance-refused.js';

const call = aProvenPut();
const at = { networkId: 'preprod', now: new Date((deadlineOf(call) ?? 0) - 60_000) };
const finished = call.bind();
const ledgerParameters = LedgerParameters.initialParameters();
const block = { hash: '', height: 1, protocolVersion: 1, timestamp: at.now, ledgerParameters };

afterEach(() => vi.restoreAllMocks());

/** Has the ledger look past the missing fee, and answers with what it was told to check. */
const withoutItsFee = () => {
  const real = Transaction.prototype.wellFormed;
  const asked: Pick<WellFormedStrictness, 'enforceBalancing' | 'verifySignatures' | 'enforceLimits'>[] = [];
  vi.spyOn(Transaction.prototype, 'wellFormed').mockImplementation(function (
    this: Transaction<never, never, never>,
    state,
    strictness,
    time
  ) {
    const { enforceBalancing, verifySignatures, enforceLimits } = strictness;
    asked.push({ enforceBalancing, verifySignatures, enforceLimits });
    strictness.enforceBalancing = false;
    return Reflect.apply(real, this, [state, strictness, time]);
  });
  return asked;
};

it('lets a call through that the wallet library’s own check refuses for its contract', () => {
  const flags = { enforceBalancing: false, verifySignatures: true, enforceLimits: true };
  expect(() => v9WellFormedCheck(finished, { ledgerParameters, flags, ...at })).toThrow('non-existant contract');
  const asked = withoutItsFee();
  /* RED WHEN: every conversion is refused after its proof, because no contract is in the state it is checked against. */
  expect(() => checkedByTheLedger(finished, block, at)).not.toThrow();
  /* RED WHEN: a call that is short of money, unsigned or too large is sent for the chain to refuse. */
  expect(asked).toEqual([{ enforceBalancing: true, verifySignatures: true, enforceLimits: true }]);
});

it('refuses a call that pays no fee, one past its time and one of another network', () => {
  expect(() => checkedByTheLedger(finished, block, at)).toThrow('invalid balance');
  withoutItsFee();
  const late = new Date(at.now.getTime() + 3_600_000);
  /* RED WHEN: a call that can no longer land is sent. */
  expect(() => checkedByTheLedger(finished, block, { ...at, now: late })).toThrow();
  expect(() => checkedByTheLedger(finished, block, { ...at, networkId: 'undeployed' })).toThrow('invalid network ID');
});

it('refuses what it cannot check', () => {
  /* RED WHEN: a call is sent that nothing checked, because the block of its fee was not told. */
  expect(() => checkedByTheLedger(finished, undefined, at)).toThrow(BalanceRefused);
  expect(() => checkedByTheLedger({}, block, at)).toThrow(BalanceRefused);
});
