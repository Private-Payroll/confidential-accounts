/** What the vendor door runs again with after a refusal, read from the one word the person typed. */

const ANSWERS = new Map([
  ['REPIN', ['--repin']],
  ['PRUNE', ['--prune', '--repin']]
]);

/** The flags a refused run is made again with when the person types `typed`, or null to stop: a prune also takes new pins. */
export const againWith = (typed) => ANSWERS.get(typed) ?? null;

if (import.meta.main) {
  console.log((againWith(process.argv[2] ?? '') ?? []).join(' '));
}
