import * as L from '@midnightntwrk/ledger-v9';
import { type AClaim, type Call, callsIn } from 'vaults-core/testing/a-transaction-the-ledger-built.test-support.js';
import { describe, expect, it } from 'vitest';

import { whyNotTheDepositBuilt } from './deposit-as-built.js';
import { readTransaction, type TransactionRead, type TransactionReader } from './transaction-read-here.js';

const VAULT = 'a1'.repeat(32);
const ACCOUNT = 'b2'.repeat(32);
const COIN = 'c3'.repeat(32);
const AS_BUILT = { vault: VAULT, account: ACCOUNT, coin: COIN };
const NOT_A_CALL = 'the deposit this device built could not be read as a call to this vault.';

/** The ledger's reader of a transaction no one has proved. */
const UNPROVEN: TransactionReader = {
  ledger: {
    Transaction: { deserialize: (s, _p, _b, raw) => L.Transaction.deserialize(s, 'pre-proof', 'pre-binding', raw) },
    entryPointHash: L.entryPointHash
  }
};

/** The ledger's transaction of these calls, read on this device, with the one coin a private deposit makes for the vault. */
const read = (calls: Call[]): TransactionRead => {
  const built = readTransaction(UNPROVEN, callsIn(calls).serialize());
  if (built === null) throw new Error('the ledger built a transaction this device cannot read');
  return { ...built, coinsForContracts: [{ contract: VAULT, commitment: COIN }] };
};
const whyNot = (calls: Call[]): string | null => {
  const built = read(calls);
  return whyNotTheDepositBuilt(built, built, AS_BUILT);
};
const deposit = (claims: AClaim[]): Call => [VAULT, 'deposit', { claims }];
const count: Call = [ACCOUNT, 'removalCount'];

describe('a private deposit this device built, against what the wallet handed back', () => {
  it("TAKES THE ACCOUNT CALL THE VAULT'S DEPOSIT CLAIMS, ONCE, INTO THE ACCOUNT IT WAS BUILT AGAINST, AND NO OTHER CALL", () => {
    /* RED WHEN: a deposit whose vault reads its account's removals is refused as not a call to this vault. */
    expect(whyNot([deposit([{ of: 1 }]), count])).toBeNull();
    /* RED WHEN: a call into another contract that the vault's call does not claim passes as the vault's own. */
    expect(whyNot([deposit([]), count])).toBe(NOT_A_CALL);
    /* RED WHEN: a call passes on a claim that names another circuit. */
    expect(whyNot([deposit([{ of: 1, circuit: 'recordPaymentFromVault' }]), count])).toBe(NOT_A_CALL);
    /* RED WHEN: one claim lets a second call with the same contract, circuit and commitment through. */
    expect(whyNot([deposit([{ of: 1 }]), count, [ACCOUNT, 'removalCount', { commitmentOf: 1 }]])).toBe(NOT_A_CALL);
    /* RED WHEN: the claimed call goes into a contract other than the account the deposit was built against. */
    expect(whyNot([deposit([{ of: 1 }]), ['d4'.repeat(32), 'removalCount']])).toBe(NOT_A_CALL);
    /* RED WHEN: a transaction that calls nothing passes as a deposit into the vault. */
    expect(whyNot([])).toBe(NOT_A_CALL);
    /* RED WHEN: a call into another contract passes though no call of the vault's claims it. */
    const unread = { ...read([deposit([{ of: 1 }]), count]), claims: [] };
    expect(whyNotTheDepositBuilt(unread, unread, AS_BUILT)).toBe(NOT_A_CALL);
  });
});
