/** A private deposit is built in the vault's worker where the runtime has no `Buffer`, as in every browser: a real stagenet
 * vault's state carried into this build's fields and started, run through the worker's own handler with only the prover stood in. */
import { createRequire } from 'node:module';

import * as runtime from '@midnight-ntwrk/compact-runtime';
import { CompiledContract } from '@midnightntwrk/compact-js';
import * as L from '@midnightntwrk/ledger-v9';
import * as contracts from '@midnightntwrk/midnight-js-contracts';
import { NodeZkConfigProvider } from '@midnightntwrk/midnight-js-node-zk-config-provider';
import * as midnightTypes from '@midnightntwrk/midnight-js-types';
import { beforeAll, describe, expect, it } from 'vitest';

import onStagenet from '../../../contracts/fixtures/a-vault-on-stagenet/state.json';
import * as vaultModule from '../../../contracts/managed-vault/contract/index.js';
import { provingKeysHere } from '../../../contracts/test/keys-on-disk.js';
import type { Hex } from '../../../src/core/crypto.js';
import { accountModuleFor } from '../../../src/midnight/contract-modules.js';
import { depositCoinFor } from '../../../src/midnight/deposits-on-the-chain.js';
import { transactionSettingsFor } from '../../../src/midnight/providers.js';
import { aVaultStateWith } from '../../../src/testing/a-vault-started-here.js';
import {
  anAccountCountingNoRemovals,
  aVaultTakingDepositsUnder
} from '../../../src/testing/a-vault-that-takes-a-deposit.js';
import { workerDepsWith } from '../../../src/testing/a-worker-built-with-only-what-a-test-hands-it.js';
import { contractCallsOf } from './contract-call-built.js';
import { answerVaultAsk, type WorkerDeps } from './vault-worker-entry.js';

const NET = onStagenet.network;
const VAULT = onStagenet.vault;
const { parameters } = onStagenet;
const SECRET = new Uint8Array(32).fill(0x51);
const runsNoWitness = (): never => {
  throw new Error('a deposit spends no note');
};

/** The stagenet vault's state in this build's shape, started and taking deposits under one secret: what the deposit circuit reads. */
const startedState = async (): Promise<Uint8Array> => {
  const theirs = runtime.ContractState.deserialize(Buffer.from(onStagenet.state, 'base64')).data.state.asArray() ?? [];
  const built = await new vaultModule.Contract<object>({
    noteToSpend: runsNoWitness,
    nonceSecret: runsNoWitness
  }).initialState(runtime.createConstructorContext({}, '0'.repeat(64)), { bytes: new Uint8Array(32) });
  /* Its own account, notes and count of payments, in the old shape's first, second and fourth places. */
  const carried = await aVaultStateWith(built.currentContractState.serialize(), {
    account: theirs[0]!,
    notes: theirs[1]!,
    payments: theirs[3]!
  });
  return aVaultTakingDepositsUnder(carried, SECRET);
};
/* The account's compiled keys are what its state must carry: false only in a run declared to have none. */
const HAS_KEYS = provingKeysHere();
const b64 = (b: Uint8Array) => Buffer.from(b).toString('base64');
/** The vault taking the deposit as its state is held, with the coin and sender its deposit key gives. */
const aDepositIntoTheVault = async () => {
  const vaultState = await startedState();
  const vaultLedger = vaultModule.ledger(runtime.ContractState.deserialize(vaultState).data);
  const paid = depositCoinFor(vaultLedger, vaultModule.pureCircuits, {
    token: '1d'.repeat(32) as Hex,
    value: 5_100_000n
  });
  return { ...paid, vaultState, account: Buffer.from(vaultLedger.account.bytes).toString('hex') };
};
let deposit: ReturnType<typeof depositCoinFor> & { readonly vaultState: Uint8Array; readonly account: string };
/* Written out before any test removes `Buffer`: a page holds these as text already. */
const wireChainWith = (vaultState: Uint8Array, accountState: Uint8Array) => ({
  blockHash: '99'.repeat(32),
  vaultState: b64(vaultState),
  zswapState: b64(new L.ZswapChainState().serialize()),
  parameters,
  accountState: b64(accountState)
});
let wireChain: ReturnType<typeof wireChainWith>;
/** The deposit ask the page sends: the coin and sender the chain's deposit key gives, and the block both contracts were read at. */
const depositAsk = (id: number) =>
  ({
    id,
    network: NET,
    ask: 'deposit',
    vault: VAULT,
    account: deposit.account,
    coin: { nonce: deposit.coin.nonce, token: deposit.coin.token, value: deposit.coin.value.toString() },
    sender: deposit.sender.toString(),
    reference: '',
    chain: wireChain
  }) as const;
const proved: (string | undefined)[] = [];

const deps = (): WorkerDeps =>
  workerDepsWith({
    contracts: contractCallsOf({
      contracts,
      types: midnightTypes,
      ledger: L,
      ContractState: runtime.ContractState,
      settingsFor: transactionSettingsFor,
      accountModuleFor
    }),
    compiled: CompiledContract.make('Vault', vaultModule.Contract).pipe(
      CompiledContract.withWitnesses({ noteToSpend: runsNoWitness, nonceSecret: runsNoWitness })
    ),
    zkConfig: new NodeZkConfigProvider(new URL('../../../contracts/managed-vault', import.meta.url).pathname),
    prove: async (_unproven: unknown, circuit?: string) => {
      proved.push(circuit);
      return { serialize: () => new Uint8Array([7]) };
    }
  });

/** Runs `go` with no `Buffer` anywhere global, as a browser's worker has none, and puts back what was there. */
const withoutBuffer = async <T>(go: () => Promise<T>): Promise<T> => {
  const g = globalThis as { Buffer?: unknown };
  const held = g.Buffer;
  delete g.Buffer;
  try {
    return await go();
  } finally {
    g.Buffer = held;
  }
};

describe.skipIf(!HAS_KEYS)(
  'a private deposit, built in the vault worker [needs contracts/managed-vault/keys and contracts/managed/keys; `npm run compact` then `npm run compact:vault -- --full` build them]',
  () => {
    beforeAll(async () => {
      deposit = await aDepositIntoTheVault();
      wireChain = wireChainWith(deposit.vaultState, await anAccountCountingNoRemovals());
    });

    it('RUNS THE DEPOSIT CIRCUIT WHERE THERE IS NO Buffer, AND REACHES THE PROVER', async () => {
      proved.length = 0;
      const answer = await withoutBuffer(() => answerVaultAsk(async () => deps(), depositAsk(1)));
      /* RED WHEN the worker leaves the runtime without a Buffer: the circuit stops in receiveShielded, as a real deposit's did on stagenet. */
      expect(answer).toMatchObject({ id: 1, ok: true, ask: 'deposit' });
      /* RED WHEN the circuit did not run to the end: the prover is reached only after it has. */
      expect(proved).toEqual(['deposit']);
    });

    it("BUILDS WITH THE Buffer A BROWSER IS GIVEN, WHICH IS THE PACKAGE AND NOT NODE'S OWN", async () => {
      /* In Node the bare name resolves to Node's own; a browser's bundle resolves it to the package on disk. */
      const required: unknown = createRequire(import.meta.url)('buffer/');
      const packaged =
        typeof required === 'object' && required !== null && 'Buffer' in required ? required.Buffer : null;
      expect(packaged, "the control: this is not Node's own Buffer").not.toBe(Buffer);
      proved.length = 0;
      const answer = await withoutBuffer(async () => {
        (globalThis as { Buffer?: unknown }).Buffer = packaged;
        return answerVaultAsk(async () => deps(), depositAsk(3));
      });
      /* RED WHEN the package a browser gets cannot do what the runtime asks of Buffer. */
      expect(answer).toMatchObject({ id: 3, ok: true, ask: 'deposit' });
      expect(proved).toEqual(['deposit']);
    });

    it('THE CONTROL: THE SAME ASK IN NODE, WITH ITS OWN Buffer, BUILDS TOO', async () => {
      proved.length = 0;
      const answer = await answerVaultAsk(async () => deps(), depositAsk(2));
      /* RED WHEN the ask itself is wrong, so the case above would be red for a reason that is not Buffer. */
      expect(answer).toMatchObject({ id: 2, ok: true, ask: 'deposit' });
      expect(proved).toEqual(['deposit']);
    });
  }
);
