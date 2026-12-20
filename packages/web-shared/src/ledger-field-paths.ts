/** Where each ledger field of a compiled contract sits in its state, as its `contract-info.json` states it. */

/** One field and the steps from the state's root to it. */
export type FieldPath = { readonly name: string; readonly path: readonly number[] };

type LedgerEntry = { readonly name: string; readonly index: number | readonly number[] };

const isRecord = (v: unknown): v is Readonly<Record<string, unknown>> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const isStep = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;
const isEntry = (v: unknown): v is LedgerEntry =>
  isRecord(v) &&
  typeof v.name === 'string' &&
  (isStep(v.index) || (Array.isArray(v.index) && v.index.length > 0 && v.index.every(isStep)));

/**
 * Every ledger field's path: the compiler writes a number while the top level is flat and an array once it nests.
 * @throws when the contract's facts carry no field table in that shape.
 */
export function fieldPathsOf(contractInfo: unknown): readonly FieldPath[] {
  const ledger = isRecord(contractInfo) ? contractInfo.ledger : undefined;
  if (!Array.isArray(ledger) || !ledger.every(isEntry))
    throw new Error("a compiled contract's field table is not in the shape this reader knows, so no field was read");
  return ledger.map((f) => ({ name: f.name, path: typeof f.index === 'number' ? [f.index] : [...f.index] }));
}

const startsWith = (path: readonly number[], steps: readonly number[]): boolean =>
  steps.length <= path.length && steps.every((s, i) => s === path[i]);

/**
 * The field whose whole path a run of steps from the state's root begins with, or `undefined` while the steps are only
 * the start of a path; steps past the path walk inside the field.
 * @throws when the steps lead to no field, so an access this reader cannot place is never read as another field's.
 */
export function fieldAt(paths: readonly FieldPath[], steps: readonly number[]): FieldPath | undefined {
  const reached = paths.find((f) => startsWith(steps, f.path));
  if (reached !== undefined) return reached;
  if (paths.some((f) => startsWith(f.path, steps))) return undefined;
  throw new Error(`no ledger field sits at [${steps.join(', ')}], so that access was not read as any field`);
}
