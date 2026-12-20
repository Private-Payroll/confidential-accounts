/** The verdict on a fetch of Midnight's public proving parameters, in a file that touches no network: whether what the
 * server's own `ensureProvingParameters` found is enough to prove with, and what to print. */
import type { ParameterOutcome } from '../src/server/proving-parameters.js';
import { servedCircuits } from '../src/server/proving-parameters-needed.js';

/** The labels of the network's own shielded circuits, as the server's own list writes them. */
const NETWORK_LABELS: readonly string[] = servedCircuits({ compiled: '', account: '', params: '' })
  .filter((c) => c.label.endsWith('(network)'))
  .map((c) => c.label);

/** What the server's own reader says of a compiled circuit whose file is not on this machine. */
const ABSENT = 'its compiled circuit is not here';

/** Whether every compiled vault and account circuit has its public parameters here and genuine, and the lines that say
 * so; the network's own circuits, which this check does not fetch, may be absent and left out, never unreadable. */
export function parametersFetched(o: ParameterOutcome): { ok: boolean; lines: string[] } {
  const lines: string[] = [];
  const left = o.unread.filter((u) => NETWORK_LABELS.some((label) => u === `${label}: ${ABSENT}`));
  const unread = o.unread.filter((u) => !left.includes(u));
  if (o.present.length > 0) lines.push(`already here and checked: ${o.present.join(', ')}`);
  for (const f of o.fetched)
    lines.push(`fetched ${f.name} (${f.bytes} bytes) from ${f.from}, checked against Midnight's published digest`);
  for (const a of o.setAside)
    lines.push(`${a.from} was not the published file; it was renamed to ${a.to} and replaced`);
  if (left.length > 0) lines.push(`not fetched here: ${left.join('; ')} (this check does not fetch them)`);
  const problems: string[] = [];
  for (const m of o.missing)
    problems.push(`${m.name} is missing and could not be fetched: ${m.why}; needed by: ${m.circuits.join(', ')}`);
  for (const u of unread) problems.push(`${u}, so the parameters it needs were not looked for`);
  if (problems.length === 0 && o.present.length + o.fetched.length === 0) {
    problems.push('no circuit was checked, so no public parameters are in place');
  }
  if (problems.length === 0) {
    lines.push('every compiled vault and account circuit has its public parameters here, checked');
    return { ok: true, lines };
  }
  lines.push('THE PUBLIC PARAMETERS ARE NOT ALL IN PLACE:');
  for (const p of problems) lines.push(`  - ${p}.`);
  return { ok: false, lines };
}
