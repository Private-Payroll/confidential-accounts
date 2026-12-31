/** Puts Midnight's public proving parameters in place for every circuit compiled here, so that the real prover runs. */
import { join } from 'node:path';

import { CONTRACT_TABLE, type ContractName } from 'vaults-contracts/contract-sources';
import { vendorParameters } from 'vaults-wallet/scripts/vendor-network-keys.mjs';

import {
  everyCompiledCircuit,
  type ParameterNeeds,
  parametersFolder,
  parametersNeeded
} from '../src/server/proving-parameters-needed.js';
import { settingsFrom } from '../src/settings.js';

/**
 * Fetches the parameters of every size needed, each checked by the wallet's own provider before it is written.
 * @returns whether every circuit was read and every file it needs is in place
 */
export async function fetchParameters(
  { needs, unread }: ParameterNeeds,
  { into, source, log }: { into: string; source: string | undefined; log: (line: string) => void }
): Promise<boolean> {
  for (const why of unread) log(`  !! REFUSED ${why}, so the parameters it needs were not looked for.`);
  if (needs.size === 0) log('  !! REFUSED: no compiled circuit was read. Compile the contracts, then run this again.');
  const refused = await vendorParameters({ sizes: [...needs.keys()], into, source, log });
  return refused === 0 && unread.length === 0 && needs.size > 0;
}

if (import.meta.main) {
  const root = process.cwd();
  const { MIDNIGHT_PARAM_SOURCE } = settingsFrom();
  const compiled = (contract: ContractName): string => join(root, CONTRACT_TABLE[contract].compiled);
  const needed = await parametersNeeded(
    everyCompiledCircuit({ compiled: compiled('vault'), account: compiled('account') })
  );
  const into = parametersFolder(root);
  const ok = await fetchParameters(needed, { into, source: MIDNIGHT_PARAM_SOURCE, log: console.log });
  console.log(
    ok
      ? `  Every compiled circuit has its public parameters in ${into}, checked.`
      : '  NOT ALL IN PLACE: read the lines above.'
  );
  if (!ok) process.exitCode = 1;
}
