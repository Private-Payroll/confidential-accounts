import { base64 } from '@scure/base';
import { type CompanyLabel, companyLabelBytes } from 'midnight-identity/profile/company-label';
import { operationsFromContractState } from 'midnight-identity/profile/contract-keys';
import type { ThisBuildsAccountKeys } from 'midnight-identity/profile/creation-sign';

import ACCOUNT_MANIFEST from '../../../../contracts/managed/compiler/contract-manifest.json' with { type: 'json' };
import type { ArtefactKind } from '../../../../packages/web-shared/src/key-material.js';
import { runtimeVersionOf, zkConfigOver } from '../../../../packages/web-shared/src/zk-config.js';
import { readAccountDeploy } from '../../../../src/midnight/account-deploy.js';
import { CREATION_STEPS } from '../../../../src/midnight/deferral.js';
import { type HeldStateDeps, heldStateFromTheStart } from '../../../../src/midnight/held-from-the-start.js';
import { NETWORK } from '../config.js';
import { contractPieces } from './contract-pieces.js';
import { seatsInAccountState } from './view-doors.js';

/** The account a deploy creates, compared whole with the one its own constructor makes here over the one seat and this label, with
 * this build's checked keys, read as the service reads it (`readAccountDeploy`) before this wallet keeps it as the company's. */
export interface ConstructionDeps extends HeldStateDeps {
  /** The company account's compiled contract, with its witnesses. */
  readonly compiled: unknown;
}

/** Why the deploy is not the account its constructor makes for this person and this label, or null when it is. */
export async function startingStateRefusal(
  deps: ConstructionDeps,
  input: {
    readonly deploy: string;
    readonly label: CompanyLabel;
    readonly foundingKey: { readonly tag: string; readonly value: string };
    /** The second step's keys, as the page sent them. */
    readonly insert: readonly { readonly circuit: string; readonly key: string }[];
    /** This build's digests of every key, and how a key's digest is taken. */
    readonly build: ThisBuildsAccountKeys;
    readonly digest: (b: Uint8Array) => Uint8Array;
  }
): Promise<string | null> {
  const L = deps.ledger;
  let tx: { intents?: Map<unknown, { actions?: { address?: unknown; initialState?: { serialize(): Uint8Array } }[] }> };
  try {
    tx = L.Transaction.deserialize('signature', 'proof', 'pre-binding', base64.decode(input.deploy));
  } catch {
    return 'What the page sent as the deploy is not a transaction this wallet can read.';
  }
  const action =
    tx.intents instanceof Map && tx.intents.size === 1 ? [...tx.intents.values()][0]?.actions?.[0] : undefined;
  const state = action?.initialState;
  let seats: readonly string[];
  try {
    seats = seatsInAccountState(state!.serialize()).seats;
  } catch {
    return "The account the deploy creates is not laid out as a company's account.";
  }
  if (seats.length !== 1) return 'The account the deploy creates seats someone besides you.';
  const leaf = Uint8Array.from(seats[0]!.match(/../gu) ?? [], (x) => Number.parseInt(x, 16));
  /* Every key the constructor is run with, each this build's: the first step's as the deploy carries them, the second's as sent. */
  const deployed = operationsFromContractState(state, String(action?.address ?? ''));
  if (deployed.state !== 'read') return 'The circuits the deploy runs cannot be read.';
  const keys = new Map<string, Uint8Array>([
    ...deployed.operations.map((o) => [o.name, o.verifierKey] as [string, Uint8Array]),
    ...input.insert.map((k) => [k.circuit, base64.decode(k.key)] as [string, Uint8Array])
  ]);
  const same = (a: Uint8Array, b: Uint8Array | undefined) =>
    b !== undefined && a.length === b.length && a.every((x, i) => x === b[i]);
  for (const [step, wanted] of [
    ['first', input.build.first],
    ['second', input.build.second]
  ] as const) {
    for (const [circuit, digest] of wanted) {
      const key = keys.get(circuit);
      if (key === undefined || !same(input.digest(key), digest))
        return `The ${step} step's key for "${circuit}" is not this build's.`;
    }
  }
  const zkConfig = zkConfigOver(
    {
      artefact: async (kind: ArtefactKind, circuit: string) => {
        const key = keys.get(circuit);
        if (kind !== 'verifier' || key === undefined)
          throw new Error(`this wallet holds no checked ${kind} for "${circuit}".`);
        return key;
      }
    },
    (circuit) => circuit,
    runtimeVersionOf(ACCOUNT_MANIFEST, 'the company account')
  );
  let expected: Uint8Array;
  try {
    const made = await heldStateFromTheStart(deps, {
      compiled: deps.compiled,
      zkConfig,
      args: [leaf, companyLabelBytes(input.label)],
      circuits: CREATION_STEPS.first,
      holders: {
        committee: [{ tag: input.foundingKey.tag, value: input.foundingKey.value.toLowerCase() }],
        threshold: 1
      }
    });
    expected = made.serialize();
  } catch (e) {
    return `This wallet could not make the account's starting state itself (${e instanceof Error ? e.message : 'it did not run'}).`;
  }
  const verdict = readAccountDeploy(tx, {
    foundingKey: input.foundingKey,
    verifierKeys: new Map(CREATION_STEPS.first.map((c) => [c, keys.get(c)!] as [string, Uint8Array])),
    circuits: CREATION_STEPS.first,
    expectedState: expected
  });
  return 'refusal' in verdict
    ? 'The account the deploy creates does not start as its own constructor makes it for you and this label.'
    : null;
}

/** What the constructor is run with in this wallet, loaded when the creation screen first needs it, built for this wallet's own network. */
export const liveConstruction = async (): Promise<ConstructionDeps> => {
  const { ledger: L, runtime, compactJs, account, accountWitnesses, contracts } = await contractPieces();
  const { CompiledContract } = compactJs;
  return {
    ledger: L,
    runtimeState: runtime.ContractState,
    contracts,
    network: NETWORK,
    compiled: CompiledContract.make('ConfidentialAccount', account.Contract).pipe(
      CompiledContract.withWitnesses(accountWitnesses.witnesses)
    )
  };
};
