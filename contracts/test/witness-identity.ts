/** The check that every witness hands back the private state it was given, taking the witness map as an argument. */
import type { WitnessContext } from '@midnight-ntwrk/compact-runtime';

import { type AccountPrivateState, type SignerPath, VACANT_SLOT, type witnesses } from '../src/witnesses.js';

/** Every witness's name, from the map itself rather than from a list here. */
export type WitnessName = keyof typeof witnesses;

/** What a witness answers, as this check reads it: the state it hands back, and its value. */
export type WitnessResult = readonly [object, unknown];

/** A witness as this check calls it: the context, then the arguments it takes after it. */
export type WitnessFn = (context: WitnessContext<unknown, AccountPrivateState>, ...rest: unknown[]) => WitnessResult;

const isPair = (v: unknown): v is WitnessResult =>
  Array.isArray(v) && v.length === 2 && typeof v[0] === 'object' && v[0] !== null;

/**
 * A map of witnesses as this check calls them, each answer taken as the pair every witness returns.
 * @throws Error from a wrapped witness that answers anything but a pair.
 */
export const calledAsPairs = (
  map: Readonly<Record<string, (...args: never[]) => unknown>>
): Record<string, WitnessFn> =>
  Object.fromEntries(
    Object.entries(map).map(([name, fn]): [string, WitnessFn] => [
      name,
      (context, ...rest) => {
        const answer: unknown = Reflect.apply(fn, undefined, [context, ...rest]);
        if (!isPair(answer)) throw new Error(`${name} did not return a pair`);
        return answer;
      }
    ])
  );

/** A path a device already holds; `pinAnyLeaf` makes `signerPath` answer it for any leaf, without the tree. */
export const PINNED_PATH: SignerPath = { leaf: VACANT_SLOT, path: [] };

/** A signer tree that answers with a path, so the branch of `signerPath` a real, unpinned device takes is run. */
export const aTreeThatFindsAPath = (found: SignerPath = PINNED_PATH): unknown => ({
  signers: { findPathForLeaf: () => found }
});

/** What each witness takes after the context; keyed by the witness map, so a new witness does not compile without one. */
export const EXTRA_ARGUMENTS: Record<WitnessName, readonly unknown[]> = {
  localSecretKey: [],
  signerBlinding: [],
  signerScope: [],
  inviteeCoinSecretKey: [],
  inviteAddressSalt: [],
  signerRights: [],
  runOpening: [new Uint8Array(32).fill(0x2b)],
  signerPath: [VACANT_SLOT],
  assetId: [],
  assetBlinding: [],
  proposalSalt: [],
  changeAmount: [],
  changeBatchDigest: [],
  withdrawKey: [new Uint8Array(32).fill(0x2a)],
  withdrawSecret: [new Uint8Array(32).fill(0x2a)],
  policyOpening: [],
  periodSpent: [],
  legTaken: [],
  payKeyAt: [0n],
  totalBlinding: []
};

const isWitnessName = (name: string): name is WitnessName =>
  Object.prototype.hasOwnProperty.call(EXTRA_ARGUMENTS, name);

/**
 * Runs every witness in a map and names each that did not hand back the very object it was given, or threw.
 * @returns one line per such witness; identity, not equality, since a spread copy is deeply equal.
 */
export const witnessesThatDidNotHandBackWhatTheyWereGiven = (
  map: Readonly<Record<string, WitnessFn>>,
  state: AccountPrivateState,
  ledger: unknown = {}
): string[] => {
  /* The withdraw witnesses read the address: 32 bytes of hex, as an account's address is. */
  const context: WitnessContext<unknown, AccountPrivateState> = {
    ledger,
    privateState: state,
    contractAddress: 'c0'.repeat(32)
  };

  const wrong: string[] = [];
  for (const [name, witness] of Object.entries(map)) {
    if (!isWitnessName(name)) {
      wrong.push(`${name}: this check does not know how to call it`);
      continue;
    }
    let result: WitnessResult;
    try {
      result = witness(context, ...EXTRA_ARGUMENTS[name]);
    } catch (e) {
      wrong.push(`${name}: threw - ${e instanceof Error ? e.message : String(e)}`);
      continue;
    }
    if (result[0] !== state) wrong.push(`${name}: handed back a different object`);
  }
  return wrong;
};
