/**
 * Puts Midnight's public proving parameters in place for the circuits compiled here, each checked against Midnight's
 * published digest; exits non-zero when one is missing. `--every-compiled-circuit` also covers circuits no device is served.
 */
import { ensureProvingParameters, parameterSources } from '../src/server/proving-parameters.js';
import { everyCompiledCircuit } from '../src/server/proving-parameters-needed.js';
import { vaultArtefactPlaces } from '../src/server/vault-artefacts.js';
import { settingsFrom } from '../src/settings.js';
import { parametersFetched } from './fetch-proving-parameters-rules.js';

try {
  const { MIDNIGHT_PARAMS_DIR, MIDNIGHT_PARAM_SOURCE } = settingsFrom();
  const places = vaultArtefactPlaces(process.cwd(), MIDNIGHT_PARAMS_DIR);
  const circuits = process.argv.includes('--every-compiled-circuit') ? everyCompiledCircuit(places) : undefined;
  const verdict = parametersFetched(
    await ensureProvingParameters({
      places,
      sources: parameterSources(MIDNIGHT_PARAM_SOURCE),
      ...(circuits ? { circuits } : {})
    })
  );
  for (const line of verdict.lines) console.log(line);
  if (!verdict.ok) process.exitCode = 1;
} catch (e) {
  console.error(`the check of the public parameters stopped part way: ${e instanceof Error ? e.message : String(e)}`);
  process.exitCode = 1;
}
