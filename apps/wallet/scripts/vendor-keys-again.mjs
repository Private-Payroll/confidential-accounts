/** What the vendor door runs again with after a refusal, read from the one word the person typed. */

/** The flags a refused run is made again with when the person types `typed`, or null to stop. */
export const againWith = (typed) => (typed === 'PRUNE' ? ['--prune'] : null);

if (import.meta.main) {
  console.log((againWith(process.argv[2] ?? '') ?? []).join(' '));
}
