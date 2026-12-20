// Which proposal each call to the account raised or closed, read from its transaction's bytes: the compiled account
// and the installed ledger are real, and no proof is made, so the bytes carry the pre-proof marker.
import * as runtime from '@midnight-ntwrk/compact-runtime';
import * as L from '@midnightntwrk/ledger-v9';
import { describe, expect, it } from 'vitest';

import ACCOUNT_INFO from '../../../contracts/managed/compiler/contract-info.json' with { type: 'json' };
import { ledger as accountReader } from '../../../contracts/managed/contract/index.js';
import {
  AccountSimulator,
  change,
  invitePayloadFor,
  privateStateFor,
  transactionOfCalls
} from '../../../contracts/test/simulator.js';
import { type CallOnTheAccount, callsOnTheAccountIn } from './governed-call-builder.js';
import { fieldPathsOf } from './ledger-field-paths.js';

const A = privateStateFor(1);
const B = privateStateFor(2);
const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');
const unproven = {
  ledger: {
    Transaction: {
      deserialize: (s: string, _p: string, b: string, raw: Uint8Array) =>
        Reflect.apply(L.Transaction.deserialize, L.Transaction, [s, 'pre-proof', b, raw])
    }
  }
};
const read = (raw: Uint8Array, account: string) =>
  callsOnTheAccountIn(unproven, raw, account).map((c: CallOnTheAccount) => ({
    entryPoint: c.entryPoint,
    opened: [...c.opened],
    closed: [...c.closed]
  }));

describe('A CALL TO THE ACCOUNT, READ FROM ITS TRANSACTION', () => {
  it("THE PATH READ AS THE PROPOSALS IS THE ONE THE COMPILED ACCOUNT'S OWN READER READS THEM FROM", async () => {
    const sim = await AccountSimulator.liveAccount([A, B], 2n);
    const key = new Uint8Array(32).fill(9);
    const bytes32 = new runtime.CompactTypeBytes(32);
    const map = new runtime.StateMap().insert(
      { value: bytes32.toValue(key), alignment: bytes32.alignment() },
      runtime.StateValue.newNull()
    );
    /* The state with the map naming `key` in place of whatever is at `path`. */
    const withMapAt = (at: runtime.StateValue, path: readonly number[]): runtime.StateValue => {
      if (path.length === 0) return runtime.StateValue.newMap(map);
      const [here, ...rest] = path;
      return (at.asArray() ?? []).reduce(
        (out, f, i) => out.arrayPush(i === here ? withMapAt(f, rest) : f),
        runtime.StateValue.newArray()
      );
    };
    const paths = fieldPathsOf(ACCOUNT_INFO);
    const found = paths.filter(({ path }) => {
      try {
        return accountReader(withMapAt(sim.contractStateForCall.data.state, path)).proposals.member(key);
      } catch {
        return false;
      }
    });
    /* RED WHEN: the path the device reads a call's raises and closes from is not the compiled account's proposals. */
    expect(found.map((f) => f.name)).toEqual(['proposals']);
  });

  it("A RAISE OPENS ITS PROPOSAL, AN APPROVAL OPENS AND CLOSES NOTHING, A WITHDRAWAL CLOSES IT, AND ANOTHER CONTRACT'S CALL IS NOT THE ACCOUNT'S", async () => {
    const sim = await AccountSimulator.liveAccount([A, B], 2n);
    sim.at(1_800_000_000);
    const c = change(0n, 761);
    const payload = invitePayloadFor(privateStateFor(3));
    const id = hex(sim.proposalId(payload, c.salt));
    await sim.as(sim.applying(A, c)).propose(payload);
    const raised = transactionOfCalls([{ call: sim.lastCall, entryPoint: 'propose' }]);
    await sim.as(B).approve(sim.proposalId(payload, c.salt));
    const approved = transactionOfCalls([{ call: sim.lastCall, entryPoint: 'approve' }]);
    await sim.as(A).cancel(sim.proposalId(payload, c.salt));
    const withdrawn = transactionOfCalls([
      { call: sim.lastCall, entryPoint: 'cancel' },
      { call: sim.lastCall, entryPoint: 'payout', address: 'cd'.repeat(32) }
    ]);
    /* RED WHEN: a raise is not read as opening the proposal it raised. */
    expect(read(raised, sim.address)).toEqual([{ entryPoint: 'propose', opened: [id], closed: [] }]);
    /* RED WHEN: an approval, which writes only the count of approvals beside the open proposals, is read as raising or closing one. */
    expect(read(approved, sim.address)).toEqual([{ entryPoint: 'approve', opened: [], closed: [] }]);
    /* RED WHEN: a withdrawal is not read as closing its proposal, or a call to another contract in its transaction is read as the account's. */
    expect(read(withdrawn, sim.address)).toEqual([{ entryPoint: 'cancel', opened: [], closed: [id] }]);
    /* RED WHEN: bytes that are not a transaction are read as one holding no call. */
    expect(() => read(new Uint8Array([1, 2, 3]), sim.address)).toThrow(/could not be read/u);
  });
});
