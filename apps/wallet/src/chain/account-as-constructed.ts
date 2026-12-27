import type { PreBinding, Proof, SignatureEnabled, Transaction } from '@midnightntwrk/ledger-v9';
import { base64 } from '@scure/base';
import type { CompanyLabel } from 'midnight-identity/profile/company-label';
import { operationsFromContractState } from 'midnight-identity/profile/contract-keys';
import type { ThisBuildsAccountKeys } from 'midnight-identity/profile/creation-sign';
import ACCOUNT_MANIFEST from 'vaults-contracts/account/contract-manifest.json' with { type: 'json' };
import { type AccountDeployExpectations, readAccountDeploy } from 'vaults-core/midnight/account-deploy.js';
import { accountConstructorArgs } from 'vaults-core/midnight/account-start.js';
import { FIRST_STEP_CIRCUITS, PLUGIN_CIRCUITS } from 'vaults-core/midnight/deferral.js';
import { type HeldStateDeps, heldStateFromTheStart } from 'vaults-core/midnight/held-from-the-start.js';
import type { ArtefactKind } from 'vaults-web-shared/key-material.js';
import { runtimeVersionOf, zkConfigOver } from 'vaults-web-shared/zk-config.js';

import { NETWORK } from '../config.js';
import { contractPieces } from './contract-pieces.js';
import { builtVerifierKeys } from './this-builds-account-keys.js';
import { accountFieldsIn, seatsInAccountState } from './view-doors.js';

/** The account a deploy creates, compared whole with the one its own constructor makes here over the one seat and this label, with
 * this build's checked keys, read as the service reads it (`readAccountDeploy`) before this wallet keeps it as the company's. */
export interface ConstructionDeps extends HeldStateDeps {
  /** The company account's compiled contract, with its witnesses. */
  readonly compiled: unknown;
  /** The plug-ins' verifier keys this wallet was built with: the constructor asks for every circuit's, none deployed. */
  readonly plugins: ReadonlyMap<string, Uint8Array>;
}

/** The deploy held to the account its constructor makes for this person and this label, and what it was held to. */
export async function deployAsConstructed(
  deps: ConstructionDeps,
  input: {
    readonly deploy: string;
    readonly label: CompanyLabel;
    readonly payKeyCommitment: string;
    readonly foundingKey: { readonly tag: string; readonly value: string };
    /** The later steps' keys, as the page sent them. */
    readonly insert: readonly { readonly circuit: string; readonly key: string }[];
    /** This build's digests of every key, and how a key's digest is taken. */
    readonly build: ThisBuildsAccountKeys;
    readonly digest: (b: Uint8Array) => Uint8Array;
  }
): Promise<{ readonly refusal: string } | { readonly expect: AccountDeployExpectations }> {
  const refusal = (why: string) => ({ refusal: why });
  const L = deps.ledger;
  let tx: Transaction<SignatureEnabled, Proof, PreBinding>;
  try {
    tx = L.Transaction.deserialize('signature', 'proof', 'pre-binding', base64.decode(input.deploy));
  } catch {
    return refusal('What the page sent as the deploy is not a transaction this wallet can read.');
  }
  const intents = [...(tx.intents?.values() ?? [])];
  const action = intents.length === 1 ? intents[0]?.actions[0] : undefined;
  const state = action !== undefined && 'initialState' in action ? action.initialState : undefined;
  let seats: readonly string[];
  try {
    const bytes = state!.serialize();
    seats = seatsInAccountState(bytes, await accountFieldsIn(bytes)).seats;
  } catch {
    return refusal("The account the deploy creates is not laid out as a company's account.");
  }
  if (seats.length !== 1) return refusal('The account the deploy creates seats someone besides you.');
  /* Every key the constructor is run with, each this build's: the first step's as the deploy carries them, the later steps' as sent. */
  const deployed = operationsFromContractState(state, action?.address ?? '');
  if (deployed.state !== 'read') return refusal('The circuits the deploy runs cannot be read.');
  const keys = new Map<string, Uint8Array>([
    ...deployed.operations.map((o) => [o.name, o.verifierKey] as [string, Uint8Array]),
    ...input.insert.map((k) => [k.circuit, base64.decode(k.key)] as [string, Uint8Array])
  ]);
  const same = (a: Uint8Array, b: Uint8Array | undefined) =>
    b !== undefined && a.length === b.length && a.every((x, i) => x === b[i]);
  for (const [step, wanted] of [
    ["The first step's", input.build.first],
    ["A later step's", input.build.later]
  ] as const) {
    for (const [circuit, digest] of wanted) {
      const key = keys.get(circuit);
      if (key === undefined || !same(input.digest(key), digest))
        return refusal(`${step} key for "${circuit}" is not this build's.`);
    }
  }
  const zkConfig = zkConfigOver(
    {
      artefact: async (kind: ArtefactKind, circuit: string) => {
        const key = keys.get(circuit) ?? deps.plugins.get(circuit);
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
      args: accountConstructorArgs({ ...input, foundingLeaf: seats[0]! }),
      circuits: FIRST_STEP_CIRCUITS,
      holders: {
        committee: [{ tag: input.foundingKey.tag, value: input.foundingKey.value.toLowerCase() }],
        threshold: 1
      }
    });
    expected = made.serialize();
  } catch (e) {
    return refusal(
      `This wallet could not make the account's starting state itself (${e instanceof Error ? e.message : 'it did not run'}).`
    );
  }
  const expect: AccountDeployExpectations = {
    foundingKey: input.foundingKey,
    verifierKeys: new Map(FIRST_STEP_CIRCUITS.map((c) => [c, keys.get(c)!] as [string, Uint8Array])),
    circuits: FIRST_STEP_CIRCUITS,
    expectedState: expected
  };
  return 'refusal' in readAccountDeploy(tx, expect)
    ? refusal('The account the deploy creates does not start as its own constructor makes it for you and this label.')
    : { expect };
}

/** What the constructor is run with in this wallet, loaded when the creation screen first needs it, built for this wallet's own network. */
export const liveConstruction = async (): Promise<ConstructionDeps> => {
  const { ledger: L, runtime, compiledAccount, contracts } = await contractPieces();
  const built = builtVerifierKeys();
  return {
    plugins: new Map(
      PLUGIN_CIRCUITS.flatMap((c) => {
        const key = built?.get(c);
        return key === undefined ? [] : [[c, key] as const];
      })
    ),
    ledger: L,
    runtimeState: runtime.ContractState,
    contracts,
    network: NETWORK,
    compiled: compiledAccount
  };
};
