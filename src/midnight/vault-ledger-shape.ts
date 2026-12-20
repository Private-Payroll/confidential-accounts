/**
 * Whether a deployed vault holds the ledger this build's contract describes. The chain names no field: a reader
 * finds each one by its path in the state's nested arrays, so a vault of another build answers with another field.
 */

/**
 * How a ledger is stored: each field's kind in the ledger's own words (`cell`, `map`, `boundedMerkleTree`, ...) and
 * its path through the state's nested arrays, in the order the compiler declares them.
 */
export interface LedgerShape {
  readonly slots: readonly string[];
  readonly paths: readonly string[];
}

export type ShapeVerdict = { readonly of: 'matches' } | { readonly of: 'differs'; readonly why: string };

/** A vault deployed from another build, refused before anything is proved, submitted or spent. */
export class VaultLedgerShapeMismatch extends Error {
  constructor(
    message: string,
    readonly compiled: LedgerShape,
    readonly deployed: LedgerShape
  ) {
    super(message);
    this.name = 'VaultLedgerShapeMismatch';
  }
}

const NO_SHAPE: LedgerShape = { slots: [], paths: [] };

function fieldAt(fields: readonly string[], at: number): string {
  const named = fields[at];
  return typeof named === 'string' && named.length > 0 ? `"${named}"` : `field ${at + 1}`;
}

/**
 * Whether two shapes agree: as many fields, each at the same path and stored the same way. Two fields of one kind
 * swapped, or one kind holding other types, read the same: the chain holds no names or types to tell them apart.
 * @param fields the compiled field names, by position, so the answer names a field rather than a number.
 */
export function compareLedgerShape(
  compiled: LedgerShape,
  deployed: LedgerShape,
  fields: readonly string[] = []
): ShapeVerdict {
  const have = deployed.slots.length;
  const want = compiled.slots.length;
  if (have !== want) {
    const missing = fields.slice(have, want);
    const shortfall =
      have < want
        ? `It is missing ${want - have} of them${missing.length > 0 ? `, and by position those are ${missing.join(', ')}` : ''}. ` +
          "Reading one of those fields off this vault reads past the end of its ledger, and reading any field after a missing one reads a different field's value."
        : "It has more of them than this build's contract declares, so it was deployed from a contract this build is not. " +
          "Every field this build reads by position may be another field's value.";
    return {
      of: 'differs',
      why: `this vault holds ${have} ledger ${have === 1 ? 'field' : 'fields'} and the vault contract this build compiled has ${want}. ${shortfall}`
    };
  }
  for (let at = 0; at < want; at++) {
    if (deployed.slots[at] !== compiled.slots[at]) {
      return {
        of: 'differs',
        why:
          `this vault stores ${fieldAt(fields, at)} as a "${deployed.slots[at]}" and the vault contract this build compiled stores it as a "${compiled.slots[at]}". ` +
          "The two are different money: a value read out of the wrong kind of storage is either refused or is another field's."
      };
    }
    if (deployed.paths[at] !== compiled.paths[at]) {
      return {
        of: 'differs',
        why:
          `this vault holds ${fieldAt(fields, at)} at ${deployed.paths[at]} and the vault contract this build compiled holds it at ${compiled.paths[at]}, ` +
          "so a field read by its path here is another field's value."
      };
    }
  }
  return { of: 'matches' };
}

/** Throws `VaultLedgerShapeMismatch` unless the shapes agree, saying how and that nothing moved. */
export function assertLedgerShapesAgree(compiled: LedgerShape, deployed: LedgerShape, fields: readonly string[]): void {
  const verdict = compareLedgerShape(compiled, deployed, fields);
  if (verdict.of === 'matches') return;
  throw new VaultLedgerShapeMismatch(
    'this vault was deployed from a different build of the vault contract, so nothing here will deposit into it ' +
      `or pay out of it: ${verdict.why} Nothing was proved, submitted or spent. Deploy a vault from this build and use ` +
      "that one; money already held by this vault is reached by the build that deployed it, and no client can make this one the right shape - a contract's ledger is fixed when it is deployed.",
    compiled,
    deployed
  );
}

interface StateNode {
  type?: () => string;
  asArray?: () => (StateNode | undefined)[];
}

/** Every field under `node`, depth first: a field is any value that is not one of the ledger's nesting arrays. */
function fieldsUnder(node: StateNode | undefined, path: string, into: { slots: string[]; paths: string[] }): void {
  const kind = typeof node?.type === 'function' ? node.type() : 'unreadable';
  if (kind === 'array' && typeof node?.asArray === 'function') {
    node.asArray().forEach((child, i) => fieldsUnder(child, path === '' ? String(i) : `${path}.${i}`, into));
    return;
  }
  into.slots.push(kind);
  into.paths.push(path);
}

/** The state's top-level value, read without trusting it to be a contract state. */
function topOf(state: unknown): StateNode | undefined {
  const data: unknown = typeof state === 'object' && state !== null && 'data' in state ? state.data : undefined;
  const top: unknown = typeof data === 'object' && data !== null && 'state' in data ? data.state : undefined;
  return typeof top === 'object' && top !== null ? top : undefined;
}

/** The shape a deployed vault has, off its own state; no field is decoded, so a vault this build cannot read answers too. */
export function shapeOfDeployedState(state: unknown): LedgerShape {
  const top = topOf(state);
  if (!top || typeof top.asArray !== 'function' || typeof top.type !== 'function') {
    throw new VaultLedgerShapeMismatch(
      "this vault's state does not open as a ledger at all, so nothing here will deposit into it or pay out of it. " +
        'That is not an empty vault: an empty vault still has the shape its contract gave it. Nothing was proved, submitted or spent.',
      NO_SHAPE,
      NO_SHAPE
    );
  }
  const kind = top.type();
  if (kind !== 'array') {
    throw new VaultLedgerShapeMismatch(
      `this vault's state is a "${kind}" where a contract's ledger is an array of its fields, so nothing here will ` +
        'deposit into it or pay out of it. Nothing was proved, submitted or spent.',
      NO_SHAPE,
      { slots: [kind], paths: [''] }
    );
  }
  const shape = { slots: [] as string[], paths: [] as string[] };
  fieldsUnder(top, '', shape);
  return shape;
}

let compiledShape: Promise<{ shape: LedgerShape; fields: readonly string[] }> | null = null;

/**
 * The shape this build's own vault contract makes, by running its constructor (which calls no witness) over a zero
 * account; worked out once, and a failure is not kept, so one bad moment does not refuse every later call.
 */
export function compiledVaultLedgerShape(): Promise<{ shape: LedgerShape; fields: readonly string[] }> {
  compiledShape ??= (async () => {
    const { createConstructorContext } = await import('@midnight-ntwrk/compact-runtime');
    const { Contract, ledger } = await import('../../contracts/managed-vault/contract/index.js');
    const runsNoWitness = (): never => {
      throw new Error("reading a vault's ledger shape runs no circuit and no witness");
    };
    const built = await new Contract<object>({ noteToSpend: runsNoWitness, nonceSecret: runsNoWitness }).initialState(
      createConstructorContext({}, '0'.repeat(64)),
      { bytes: new Uint8Array(32) }
    );
    const { data } = built.currentContractState;
    return { shape: shapeOfDeployedState({ data }), fields: Object.keys(ledger(data)) };
  })().catch((cause: unknown) => {
    compiledShape = null;
    throw cause;
  });
  return compiledShape;
}

/** Throws `VaultLedgerShapeMismatch` unless `state` is a vault of this build's ledger; read once per vault found. */
export async function assertVaultLedgerIsThisBuilds(state: unknown): Promise<void> {
  const deployed = shapeOfDeployedState(state);
  const { shape, fields } = await compiledVaultLedgerShape();
  assertLedgerShapesAgree(shape, deployed, fields);
}
