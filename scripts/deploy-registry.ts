/** Deploys the private registry held by no one: Midnight.js's deploy would give it a one-key authority, so the deploy is built
 * here and its address confirmed only when the chain reads back no keys at threshold one. Run with MIDNIGHT_NETWORK_ID=<network>. */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { UnprovenTx } from '@midnightntwrk/midnight-js-types';
import { StaticProofServerContainer } from '@midnightntwrk/testkit-js';
import { newestManifestOf } from 'midnight-identity/wallet/released-versions';
import { CONTRACT_TABLE } from 'vaults-contracts/contract-sources';
import { networkRecord } from 'vaults-core/core/networks.js';
import { readContractAuthority } from 'vaults-core/midnight/contract-authority-read.js';
import { contractCallsOf } from 'vaults-core/midnight/contract-call-built.js';
import { accountModuleFor } from 'vaults-core/midnight/contract-modules.js';
import { contractStateAt } from 'vaults-core/midnight/contract-state-at.js';
import { heldStateFromTheStart } from 'vaults-core/midnight/held-from-the-start.js';
import { INTENT_LIFETIME_MS } from 'vaults-core/midnight/intent-lifetime.js';
import { publicDataProviderAt, transactionSettingsFor } from 'vaults-core/midnight/providers.js';

import { theNetwork } from '../src/network-setting.js';
import { settingsFrom } from '../src/settings.js';
import { storeDir } from '../src/wiring/deployment.js';
import { current } from './contract-version.mjs';
import {
  afterSendingRefusal,
  NO_OWNER,
  REGISTRY_CIRCUITS,
  registryAuthorityRefusal,
  registryDeployMissing
} from './deploy-registry-rules.js';
import { proofServerAnswers, QUIET_LOGGER, startEnvironment, testEnvironmentFor } from './test-environment.js';
import { bringUpWallet, type LiveWallet } from './wallet-bringup.js';

const ROOT = join(import.meta.dirname, '..');
const NETWORK = theNetwork();
const SEED_FILE = join(storeDir(ROOT, NETWORK), 'wallet.seed');
const COMPILED = join(ROOT, CONTRACT_TABLE.registry.compiled);
const PINNED = { expectedManifestHash: newestManifestOf('registry') };
const PROVER_PORT = settingsFrom().MIDNIGHT_PROVER_PORT;
/** How long the indexer is given to show the deployed state before the read-back is called unreachable. */
const READ_BACK_TRIES = 24;
const READ_BACK_PAUSE_MS = 5_000;

const line = (s = '') => console.log(s);

/** The unproven deploy of the registry held by no one, sealed as Midnight.js submits it, and its address. */
async function registryDeploy(): Promise<{ address: string; unprovenTx: UnprovenTx }> {
  const [L, runtime, contracts, { compiledRegistry }, zk, types] = await Promise.all([
    import('@midnightntwrk/midnight-js-protocol/v9'),
    import('@midnight-ntwrk/compact-runtime'),
    import('@midnightntwrk/midnight-js-contracts'),
    import('vaults-contracts/registry/compiled'),
    import('@midnightntwrk/midnight-js-node-zk-config-provider'),
    import('@midnightntwrk/midnight-js-types')
  ]);
  const calls = contractCallsOf({
    contracts,
    types,
    ledger: L,
    ContractState: runtime.ContractState,
    settingsFor: transactionSettingsFor,
    accountModuleFor
  });
  const state = await heldStateFromTheStart(
    { ledger: L, runtimeState: runtime.ContractState, contracts: calls, network: NETWORK },
    {
      compiled: compiledRegistry,
      zkConfig: new zk.NodeZkConfigProvider(COMPILED, PINNED),
      args: [],
      circuits: REGISTRY_CIRCUITS,
      holders: NO_OWNER
    }
  );
  const deploy = new L.ContractDeploy(state);
  const ttl = new Date(Date.now() + INTENT_LIFETIME_MS);
  const tx = L.Transaction.fromParts(
    networkRecord(NETWORK).id,
    undefined,
    undefined,
    L.Intent.new(ttl).addDeploy(deploy)
  );
  return {
    address: String(deploy.address).toLowerCase(),
    unprovenTx: types.LedgerTransaction.seal('v9', 'Unproven', tx)
  };
}

/** Proves the deploy on the proof server, has the wallet pay its fee, sends it, and waits until it lands. */
async function sendDeploy(
  live: LiveWallet,
  cfg: { proofServer: string; indexer: string; indexerWS: string },
  unprovenTx: UnprovenTx
) {
  const [{ submitTx }, { SucceedEntirely }, { httpClientProofProvider }, zk] = await Promise.all([
    import('@midnightntwrk/midnight-js-contracts'),
    import('@midnightntwrk/midnight-js-types'),
    import('@midnightntwrk/midnight-js-http-client-proof-provider'),
    import('@midnightntwrk/midnight-js-node-zk-config-provider')
  ]);
  const publicDataProvider = await publicDataProviderAt({ indexerUrl: cfg.indexer, indexerWsUrl: cfg.indexerWS });
  const zkConfigProvider = new zk.NodeZkConfigProvider(COMPILED, PINNED);
  const providers = {
    config: transactionSettingsFor(NETWORK),
    zkConfigProvider,
    proofProvider: httpClientProofProvider({ url: cfg.proofServer, zkConfigProvider }),
    walletProvider: live.wallet,
    midnightProvider: live.wallet,
    publicDataProvider
  };
  const landed = await submitTx(providers, { unprovenTx });
  if (landed.status !== SucceedEntirely)
    throw new Error(`the chain did not apply the deploy (${String(landed.status)}). Nothing to record.`);
  return publicDataProvider;
}

/** The authority read back at the address, asked again while the indexer has not shown the deploy or did not answer. */
async function authorityReadBack(publicData: Awaited<ReturnType<typeof publicDataProviderAt>>, address: string) {
  let read = await readContractAuthority((a) => contractStateAt(publicData, a), address);
  for (let i = 1; (read.state === 'absent' || read.state === 'unreachable') && i < READ_BACK_TRIES; i += 1) {
    await new Promise((r) => setTimeout(r, READ_BACK_PAUSE_MS));
    read = await readContractAuthority((a) => contractStateAt(publicData, a), address);
  }
  return read;
}

async function main(): Promise<void> {
  line(`  Deploying the private registry on ${NETWORK}, held by no one`);
  const missing = registryDeployMissing({
    fundedSeed: existsSync(SEED_FILE),
    keys:
      current(ROOT, CONTRACT_TABLE.registry.compiled, '.keys-version') === 0 &&
      REGISTRY_CIRCUITS.every((c) =>
        ['prover', 'verifier'].every((k) => existsSync(join(COMPILED, 'keys', `${c}.${k}`)))
      ),
    proofServer: await proofServerAnswers(PROVER_PORT)
  });
  if (missing !== null) throw new Error(missing);
  const { env, how } = testEnvironmentFor(NETWORK, QUIET_LOGGER);
  line(`  ${how}`);
  const cfg = await startEnvironment(env, new StaticProofServerContainer(PROVER_PORT), (s) => line(`  ${s}`));
  const live = await bringUpWallet(QUIET_LOGGER, cfg, readFileSync(SEED_FILE, 'utf8').trim(), NETWORK, ROOT, {
    withDust: true,
    requireDust: true,
    onNote: (m) => line(`  ${m}`)
  });
  live.payerDust.foundLate.addEventListener('abort', () =>
    line('  this wallet found a DUST spend late and lost its change: start again if the fee cannot be paid')
  );
  try {
    const { address, unprovenTx } = await registryDeploy();
    line('  the deploy is built so that no one holds it; proving and sending it');
    line(`  Not yet confirmed, its address ONCE THIS DEPLOY LANDS: ${address}`);
    try {
      const publicData = await sendDeploy(live, cfg, unprovenTx);
      const refusal = registryAuthorityRefusal(await authorityReadBack(publicData, address));
      if (refusal !== null) throw new Error(refusal);
    } catch (e) {
      throw new Error(afterSendingRefusal(address, e instanceof Error ? e.message : String(e)), { cause: e });
    }
    line('  read back from the chain: no keys, threshold one. No one can change its rules.');
    line();
    line(`  THE REGISTRY'S ADDRESS ON ${NETWORK}: ${address}`);
    line("  It goes into this network's record as its registry.");
  } finally {
    live.stop();
    await env.shutdown(false).catch(() => undefined); // the deploy's outcome is already printed; a slow shutdown changes nothing
  }
}

main().then(
  () => process.exit(0),
  (e: unknown) => {
    line();
    line(`  THE REGISTRY WAS NOT RECORDED. ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }
);
