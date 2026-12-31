/**
 * Reads the size, k, of each compiled circuit it is handed, off the circuit itself: a number per file, or why it could not.
 * A contract's circuits and the network's own are in two formats, and neither prover package reads the other's.
 */
import { readFileSync } from 'node:fs';
import { parentPort, workerData } from 'node:worker_threads';

const engines = {
  contract: () => import('@midnightntwrk/zkir-v3'),
  network: () => import('@midnightntwrk/zkir-v2')
};
const sizes = [];
for (const { file, kind } of workerData.files) {
  try {
    const load = Object.hasOwn(engines, kind) ? engines[kind] : undefined;
    if (load === undefined) throw new Error(`a circuit of a format nothing here proves: ${String(kind)}`);
    const zkir = await load();
    sizes.push({ k: Number(zkir.Zkir.deserialize(new Uint8Array(readFileSync(file))).getK()) });
  } catch (e) {
    sizes.push({ why: e instanceof Error ? e.message : String(e) });
  }
}
parentPort.postMessage(sizes);
