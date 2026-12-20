/** A deposit is built with the ledger parameters the chain holds now and no others: the ledger's starting parameters
 * refuse to be asked, and the call builder and prover are stand-ins that record what they were handed. */
import * as L from '@midnightntwrk/ledger-v9';
import { LedgerTransaction } from '@midnightntwrk/midnight-js-types';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { workerDepsWith } from '../../../src/testing/a-worker-built-with-only-what-a-test-hands-it.js';
import { buildDeposit, type VaultBuilderDeps } from './vault-builder.js';
import { LEDGER_PARAMETERS_HEADER } from './vault-private-deposit.js';
import type { WorkerDeps } from './vault-worker-deps.js';
import { answerVaultAsk } from './vault-worker-entry.js';

const VAULT = 'cd'.repeat(32);
const ACCOUNT = 'ef'.repeat(32);
const COIN = { nonce: 'c1'.repeat(32), token: 'ab'.repeat(32), value: 5n };
const CHAIN_PARAMETERS = new Uint8Array([9, 8, 7, 6, 5]);
const base64 = (b: Uint8Array) => Buffer.from(b).toString('base64');
const chainWith = (parameters: Uint8Array) => ({
  blockHash: '99'.repeat(32),
  vaultState: new Uint8Array([1]),
  zswapState: new Uint8Array([2]),
  parameters,
  accountState: new Uint8Array([4])
});
const deposit = (parameters: Uint8Array) => ({
  vault: VAULT,
  account: ACCOUNT,
  coin: COIN,
  sender: 1n,
  reference: new Uint8Array(32),
  chain: chainWith(parameters)
});

afterEach(() => {
  vi.restoreAllMocks();
});

const standIns = () => {
  vi.spyOn(L.LedgerParameters, 'initialParameters').mockImplementation(() => {
    throw new Error("the ledger's starting parameters were asked for");
  });
  const asked: { circuitId: string; parameters: Uint8Array; network: string }[] = [];
  const unprovenTx = LedgerTransaction.seal('v9', 'Unproven', L.Transaction.fromParts('undeployed'));
  const worker: WorkerDeps = workerDepsWith({
    contracts: {
      buildDeploy: async () => {
        throw new Error('no deploy here');
      },
      buildCall: async (_zk, call) => {
        asked.push({ circuitId: call.circuitId, parameters: call.read.parameters, network: call.network });
        return { private: { unprovenTx, transaction: null, nextZswapLocalState: null } };
      }
    },
    prove: async () => ({ serialize: () => new Uint8Array([1]) }),
    random: (n) => new Uint8Array(n).fill(4)
  });
  const deps: VaultBuilderDeps = { ...worker, network: 'undeployed' };
  return { worker, deps, asked };
};

describe('the ledger parameters a deposit is built with', () => {
  it("ARE THE CHAIN'S, AS HANDED OVER, AND NEVER THE LEDGER'S STARTING ONES", async () => {
    const { deps, asked } = standIns();
    await buildDeposit(deps, deposit(CHAIN_PARAMETERS));
    /* RED WHEN: the deposit is built with `LedgerParameters.initialParameters()` - the stand-in throws. */
    expect(
      asked,
      'RED WHEN: the call is built with anything but the parameters the chain served, or for another network'
    ).toEqual([{ circuitId: 'deposit', parameters: CHAIN_PARAMETERS, network: 'undeployed' }]);
  });

  it('REFUSES TO BUILD WITH NO PARAMETERS, AND BUILDS NOTHING', async () => {
    const { deps, asked } = standIns();
    /* RED WHEN: a deposit with no parameters falls back to some others instead of refusing. */
    await expect(buildDeposit(deps, deposit(new Uint8Array(0)))).rejects.toThrow(
      /current ledger parameters were not handed over, so nothing was built or sent/
    );
    expect(asked).toEqual([]);
  });

  it("REACH THE BUILDER FROM THE PAGE'S ASK, THROUGH THE WORKER, AS THE SAME BYTES", async () => {
    const { worker, asked } = standIns();
    const wire = {
      blockHash: '99'.repeat(32),
      vaultState: base64(new Uint8Array([1])),
      zswapState: base64(new Uint8Array([2])),
      parameters: base64(CHAIN_PARAMETERS),
      accountState: base64(new Uint8Array([4]))
    };
    const answer = await answerVaultAsk(async () => worker, {
      id: 7,
      network: 'undeployed',
      ask: 'deposit',
      vault: VAULT,
      account: ACCOUNT,
      coin: { nonce: COIN.nonce, token: COIN.token, value: '5' },
      sender: '1',
      reference: '',
      chain: wire
    });
    expect(answer).toMatchObject({ id: 7, ok: true, ask: 'deposit' });
    /* RED WHEN: the worker drops the ask's parameters or hands the builder other bytes. */
    expect(asked.map((a) => Array.from(a.parameters))).toEqual([Array.from(CHAIN_PARAMETERS)]);
    /* An ask that names none is refused, never built with some. */
    await expect(
      answerVaultAsk(async () => worker, {
        id: 8,
        network: 'undeployed',
        ask: 'deposit',
        vault: VAULT,
        account: ACCOUNT,
        coin: { nonce: COIN.nonce, token: COIN.token, value: '5' },
        sender: '1',
        reference: '',
        // @ts-expect-error an ask arrives untyped on the worker's port, and this one names no parameters
        chain: { ...wire, parameters: undefined }
      }),
      'RED WHEN: an ask with no parameters is built with the ledger starting ones'
    ).rejects.toThrow(/current ledger parameters were not handed over, so nothing was built or sent/);
    expect(asked).toHaveLength(1);
  });

  it('THE VERSION THE PAGE ACCEPTS IS THE ONE THE INSTALLED LEDGER WRITES, AND THE LEDGER READS NO OTHER', () => {
    const written = Buffer.from(L.LedgerParameters.initialParameters().serialize());
    /* RED WHEN: the ledger is upgraded to write another version and the page still accepts only the old one. */
    expect(
      written.toString('latin1').startsWith(LEDGER_PARAMETERS_HEADER),
      'the page refuses what this ledger writes'
    ).toBe(true);
    const asWritten = written.toString('latin1');
    const version = /\[v(\d+)\]/u.exec(asWritten)![1]!;
    for (const other of [String(Number(version) - 1), String(Number(version) + 1)]) {
      const relabelled = Buffer.from(asWritten.replace(`[v${version}]`, `[v${other}]`), 'latin1');
      /* RED WHEN: the ledger reads another version too, and the page's refusal of it refuses a deposit the worker could build. */
      expect(() => L.LedgerParameters.deserialize(relabelled), `v${other}`).toThrow();
    }
    expect(() => L.LedgerParameters.deserialize(written), 'the control: the ledger reads what it writes').not.toThrow();
  });
});
