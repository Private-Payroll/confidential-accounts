/** A payment that draws on two notes is built with both, through the worker, and the pool after it lands holds neither. */
import { ContractState, createWitnessContext } from '@midnight-ntwrk/compact-runtime';
import * as L from '@midnightntwrk/ledger-v9';
import { LedgerTransaction } from '@midnightntwrk/midnight-js-types';
import { ledger } from 'vaults-contracts/vault';
import { type EventOnTheWire, vaultNoteCommitment } from 'vaults-core/midnight/note-index.js';
import { payeeFor } from 'vaults-core/testing/payees.js';
import { describe, expect, it } from 'vitest';

import { answeredTo, workerDepsWith } from './testing/a-worker-built-with-only-what-a-test-hands-it.js';
import { fromHex } from './vault-builder.js';
import type { WorkerDeps } from './vault-worker-deps.js';
import { answerVaultAsk } from './vault-worker-entry.js';

const VAULT = 'ab'.repeat(32);
const ACCOUNT = 'c0'.repeat(32);
const TOKEN = '9b'.repeat(32);
const A = { nonce: '11'.repeat(32), token: TOKEN, value: '120', createdIn: '0e'.repeat(32) };
const B = { nonce: '12'.repeat(32), token: TOKEN, value: '100', createdIn: '0f'.repeat(32) };
const b64 = (s: string) => Buffer.from(s).toString('base64');
/** A path of sixteen steps, each a node, a sum and a side as their bytes: what an approved leaf's path looks like on the wire. */
const PATH = Array.from({ length: 16 }, () => ['00'.repeat(32), '00'.repeat(16), '00']).flat();

/** The events of the transaction that made `note`, filing it for this vault at `index`. */
const eventsMaking = async (note: typeof A, index: number): Promise<EventOnTheWire[]> => {
  const coin = { nonce: note.nonce, token: note.token, value: BigInt(note.value) };
  const commitment = await vaultNoteCommitment(coin, VAULT);
  const details = { tag: 'zswapOutput', contract: VAULT, mtIndex: String(index), commitment };
  return [{ transactionHash: note.createdIn, details }];
};

/** Where the chain filed `note`, as the circuit takes it. */
const placeOf = (note: typeof A, mtIndex: bigint) => ({
  nonce: fromHex(note.nonce),
  color: fromHex(note.token),
  value: BigInt(note.value),
  mt_index: mtIndex
});

/** What the runtime hands a witness: a vault with nothing in it, which this witness never reads. */
const CONTEXT = createWitnessContext(ledger(new ContractState().data), undefined, VAULT);

type Witnesses = Parameters<NonNullable<WorkerDeps['compiledWith']>>[0];

/** The worker with its call builder stood in: it asks the witness as the circuit would, and records the call. */
const standIn = () => {
  const seen: { args?: readonly unknown[] | undefined; offered?: unknown } = {};
  let witnesses: Witnesses | null = null;
  const unprovenTx = LedgerTransaction.seal('v9', 'Unproven', L.Transaction.fromParts('undeployed'));
  const worker = workerDepsWith({
    compiledWith: (w) => (witnesses = w),
    contracts: {
      buildDeploy: async () => {
        throw new Error('no deploy here');
      },
      buildCall: async (_zk, call) => {
        seen.args = call.args;
        const amount = call.args?.[3];
        if (witnesses === null || typeof amount !== 'bigint') throw new Error('the call was not a payment out');
        seen.offered = witnesses.noteToSpend(CONTEXT, fromHex(TOKEN), amount)[1];
        const change = { nonce: 'cc'.repeat(32), type: TOKEN, value: 20n };
        const outputs = [{ recipient: { is_left: false, left: '', right: VAULT }, coinInfo: change }];
        return { private: { unprovenTx, transaction: null, nextZswapLocalState: { outputs } } };
      }
    },
    prove: async () => ({ serialize: () => new Uint8Array([1]) }),
    random: (n) => new Uint8Array(n).fill(7)
  });
  return { worker, seen };
};

/** A payment of `amount` asked of the worker, drawing on A and on each of `further`. */
const asked = async (worker: WorkerDeps, amount: string, further: readonly (readonly [typeof A, number])[]) =>
  answerVaultAsk(async () => worker, {
    id: 1,
    network: 'undeployed',
    ask: 'payout',
    vault: VAULT,
    account: ACCOUNT,
    order: {
      asset: TOKEN,
      form: 'shielded',
      symbol: 'tUSD',
      vault: VAULT,
      proposal: '0f'.repeat(32),
      salt: '5a'.repeat(32),
      root: '9a'.repeat(32),
      payees: '1',
      opensAt: '1',
      closesAt: '2'
    },
    payment: {
      index: 0,
      kind: 'shielded',
      payee: payeeFor('5a'.repeat(32), 'undeployed').bech32,
      token: TOKEN,
      amount,
      blinding: '0b'.repeat(32),
      nonce: '0c'.repeat(32),
      leaf: '0d'.repeat(32),
      path: PATH,
      paid: false
    },
    note: A,
    events: await eventsMaking(A, 41),
    further: await Promise.all(
      further.map(async ([note, index]) => ({ note, events: await eventsMaking(note, index) }))
    ),
    secret: '5a'.repeat(32),
    chain: {
      blockHash: 'B1',
      vaultState: b64('V'),
      zswapState: b64('Z'),
      parameters: b64('P'),
      accountState: b64('A')
    }
  });

describe('a payment that draws on two notes, through the worker', () => {
  it('OFFERS THE FIRST NOTE TO THE WITNESS AND PUTS THE FURTHER ONE IN THE CALL, EACH AT THE PLACE THE CHAIN FILED IT', async () => {
    const { worker, seen } = standIn();
    const answer = answeredTo(await asked(worker, '200', [[B, 42]]), 'payout');
    /* RED WHEN: the witness is handed anything but the first note chosen, at the index its own transaction filed it. */
    expect(seen.offered).toEqual(placeOf(A, 41n));
    /* RED WHEN: the further note does not reach the call - the payment would draw on one note and be refused - or the worker drops it. */
    expect(seen.args?.[5]).toEqual([placeOf(B, 42n)]);
    expect(answer).toMatchObject({ spent: A.nonce, change: { value: '20' } });
  });

  it('A NOTE NAMED TWICE, OR NOTES THAT DO NOT COVER THE PAYMENT, ARE REFUSED BEFORE ANYTHING IS BUILT', async () => {
    const { worker, seen } = standIn();
    /* RED WHEN: one note offered twice, or notes holding less than the payment, reach the call builder. */
    await expect(asked(worker, '200', [[A, 41]])).rejects.toThrow(/different notes/);
    await expect(asked(worker, '221', [[B, 42]])).rejects.toThrow(/do not cover/);
    expect(seen.args).toBeUndefined();
  });

  it("THE POOL AFTER IT LANDED HOLDS NEITHER NOTE, THROUGH THE WORKER'S OWN ANSWER", async () => {
    const answer = await answerVaultAsk(async () => workerDepsWith({}), {
      id: 3,
      network: 'undeployed',
      ask: 'after-payment',
      notes: [A, B],
      spent: A.nonce,
      further: [B.nonce],
      amount: '200',
      change: { nonce: 'cc'.repeat(32), token: TOKEN, value: '20' },
      createdIn: 'dd'.repeat(32)
    });
    /* RED WHEN: the worker drops the further note on its way to the pool's rule - the record would keep a spent note. */
    expect(answer).toMatchObject({
      ok: true,
      notes: [{ nonce: 'cc'.repeat(32), value: '20', createdIn: 'dd'.repeat(32) }]
    });
  });
});
