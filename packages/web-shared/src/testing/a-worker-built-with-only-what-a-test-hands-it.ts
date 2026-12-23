/** What the device's worker is built with, as a test stands it in: the compiled contracts, and every other piece refusing by name. */
import { ContractState } from '@midnight-ntwrk/compact-runtime';
import * as Ledger from '@midnightntwrk/ledger-v9';
import * as AccountModule from 'vaults-contracts/account';
import * as VaultModule from 'vaults-contracts/vault';
import { NO_KEY_FILES } from 'vaults-core/midnight/no-key-files.test-support.js';
import { answers } from 'vaults-web-shared/vault-worker-ask.js';
import type { VaultAnswer, VaultAsk } from 'vaults-web-shared/vault-worker-client.js';
import type { WorkerDeps } from 'vaults-web-shared/vault-worker-deps.js';

const notHanded = (piece: string) => (): never => {
  throw new Error(`this test's worker is never asked to use ${piece}`);
};
const keysNotHanded = (piece: string) => ({
  getVerifierKey: notHanded(`${piece}.getVerifierKey`),
  getVerifierKeys: notHanded(`${piece}.getVerifierKeys`)
});

/** A worker's pieces: the compiled contracts and ledger, what `handed` holds, and every other piece refusing when it is used. */
export const workerDepsWith = (handed: Partial<WorkerDeps>): WorkerDeps => ({
  vault: VaultModule,
  ledger: Ledger,
  runtimeState: ContractState,
  accountLedger: AccountModule.ledger,
  accountPure: AccountModule.pureCircuits,
  contracts: { buildCall: notHanded('contracts.buildCall'), buildDeploy: notHanded('contracts.buildDeploy') },
  compiled: 'no compiled vault was handed',
  zkConfig: NO_KEY_FILES,
  accountCompiled: 'no compiled account was handed',
  accountZkConfig: NO_KEY_FILES,
  prove: notHanded('prove'),
  vaultKeys: keysNotHanded('vaultKeys'),
  provingWarmed: notHanded('provingWarmed'),
  ...handed
});

/** The worker's answer to `ask`. @throws unless it answered that ask. */
export const answeredTo = <A extends VaultAsk['ask']>(
  answer: VaultAnswer,
  ask: A
): Extract<VaultAnswer, { ask: A }> => {
  if (!answers(answer, ask)) throw new Error(`the worker did not answer ${ask}: ${JSON.stringify(answer)}`);
  return answer;
};
