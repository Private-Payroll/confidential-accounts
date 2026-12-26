// @vitest-environment jsdom
/** The wallet's check that a deploy starts its company's account exactly as the account's constructor makes it. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import * as runtime from '@midnight-ntwrk/compact-runtime';
import { CompiledContract } from '@midnightntwrk/compact-js';
import * as L from '@midnightntwrk/ledger-v9';
import { TEST_MNEMONIC } from '@midnightntwrk/testkit-js';
import { sha256 } from '@noble/hashes/sha2.js';
import { identityFromWords } from 'midnight-identity/keys/derivation';
import { committeeKeyFor } from 'midnight-identity/profile/committee-key';
import { companyLabelOf } from 'midnight-identity/profile/company-label';
import type { ThisBuildsAccountKeys } from 'midnight-identity/profile/creation-sign';
import * as account from 'vaults-contracts/account';
import { provingKeysHere } from 'vaults-contracts/test/keys-on-disk';
import { witnesses } from 'vaults-contracts/witnesses';
import { FIRST_STEP_CIRCUITS, LATER_STEP_CIRCUITS } from 'vaults-core/midnight/deferral.js';
import { beforeAll, describe, expect, it } from 'vitest';

import { deployAsConstructed, liveConstruction } from './account-as-constructed.js';

const NET = 'undeployed';
/** Why the deploy is refused, or null when it is the account its constructor makes. */
const startingStateRefusal = async (...asked: Parameters<typeof deployAsConstructed>): Promise<string | null> => {
  const made = await deployAsConstructed(...asked);
  return 'refusal' in made ? made.refusal : null;
};
/* The commitments of a fixture asset blinding and pay-record key, made as a founding device makes them. */
const OTHER_PAY_KEY_COMMITMENT = account.pureCircuits.payKeyCommitmentOf(new Uint8Array(32).fill(0x0a));
const FIRST_PAY_KEY_COMMITMENT = account.pureCircuits.payKeyCommitmentOf(new Uint8Array(32).fill(0x0b));
const LABEL = companyLabelOf(new Uint8Array(32).fill(0x5a));
const identity = identityFromWords(TEST_MNEMONIC);
const KEYS = join(import.meta.dirname, '../../../../contracts/managed/keys');
const keyFile = (c: string) => new Uint8Array(readFileSync(join(KEYS, `${c}.verifier`)));
const b64 = (b: Uint8Array) => Buffer.from(b).toString('base64');
const hexOf = (b: Uint8Array) => Buffer.from(b).toString('hex');
const fromHex = (h: string) => Uint8Array.from(h.match(/../gu) ?? [], (x) => Number.parseInt(x, 16));
const builtKeys = (): ThisBuildsAccountKeys => {
  const digest = (c: string): [string, Uint8Array] => {
    const hex = account.expectedVk[c];
    if (hex === undefined) throw new Error(`this build carries no key digest for ${c}`);
    return [c, fromHex(hex)];
  };
  return { first: new Map(FIRST_STEP_CIRCUITS.map(digest)), later: new Map(LATER_STEP_CIRCUITS.map(digest)) };
};
const refusingProver: L.ProvingProvider = {
  check: async () => {
    throw new Error('asked to check');
  },
  prove: async () => {
    throw new Error('asked to prove');
  },
  lookupKey: async () => undefined
};
/** The named function a module exports, the module loaded by a path this app's typecheck does not follow. */
const exported = async (path: string, name: string): Promise<(...args: unknown[]) => unknown> => {
  const loaded: unknown = await import(/* @vite-ignore */ path);
  const found: unknown = typeof loaded === 'object' && loaded !== null ? Reflect.get(loaded, name) : undefined;
  if (typeof found !== 'function') throw new Error(`${path} exports no function ${name}`);
  return (...args) => Reflect.apply(found, undefined, args);
};

const ON_DISK = provingKeysHere();
let deploy: Uint8Array;

beforeAll(async () => {
  if (!ON_DISK) return;
  const callsTheProductBuilds = await exported(
    '../../../../contracts/test/the-calls-the-product-builds.js',
    'callsTheProductBuilds'
  );
  const buildAccountDeploy = await exported(
    '../../../../packages/web-shared/src/vault-builder.js',
    'buildAccountDeploy'
  );
  const { NodeZkConfigProvider } = await import('@midnightntwrk/midnight-js-node-zk-config-provider');
  const built = new NodeZkConfigProvider(join(KEYS, '..'));
  const made = await buildAccountDeploy(
    {
      ledger: L,
      runtimeState: runtime.ContractState,
      contracts: callsTheProductBuilds(),
      network: NET,
      accountCompiled: CompiledContract.make('ConfidentialAccount', account.Contract).pipe(
        CompiledContract.withWitnesses(witnesses)
      ),
      accountKeys: {
        getVerifierKey: async (c: string) => keyFile(c),
        getVerifierKeys: async (cs: readonly string[]) => cs.map((c): [string, Uint8Array] => [c, keyFile(c)]),
        getArtifactRuntimeVersion: () => built.getArtifactRuntimeVersion()
      },
      prove: async (tx: L.UnprovenTransaction) => tx.prove(refusingProver, L.CostModel.initialCostModel())
    },
    {
      foundingLeaf: '7c'.repeat(32),
      label: LABEL,
      payKeyCommitment: hexOf(FIRST_PAY_KEY_COMMITMENT),
      foundingKey: committeeKeyFor(identity, LABEL)
    }
  );
  const proven = typeof made === 'object' && made !== null && 'proven' in made ? made.proven : undefined;
  if (!(proven instanceof Uint8Array)) throw new Error('the builder made no deploy');
  deploy = proven;
}, 120_000);

describe.skipIf(!ON_DISK)(
  "A DEPLOY CHECKED AGAINST THE ACCOUNT'S CONSTRUCTOR [needs contracts/managed/keys; `npm run compact` builds them]",
  () => {
    const insert = () => LATER_STEP_CIRCUITS.map((c) => ({ circuit: c, key: b64(keyFile(c)) }));
    const input = (over: Record<string, unknown> = {}) => ({
      deploy: b64(deploy),
      label: LABEL,
      payKeyCommitment: hexOf(FIRST_PAY_KEY_COMMITMENT),
      foundingKey: committeeKeyFor(identity, LABEL),
      insert: insert(),
      build: builtKeys(),
      digest: sha256,
      ...over
    });

    it("runs the constructor only with keys it has checked are this build's, and compares what it makes with the deploy", async () => {
      const deps = await liveConstruction();
      /* The control: this build's deploy and keys start exactly as the constructor makes the account. */
      expect(await startingStateRefusal(deps, input())).toBeNull();
      /* RED WHEN: a key a later step adds is taken as sent rather than compared with this build's before anything runs. */
      const sent = insert();
      const swapped = sent.map((k, i) => (i === 0 ? { circuit: k.circuit, key: sent[1]!.key } : k));
      expect(await startingStateRefusal(deps, input({ insert: swapped }))).toMatch(
        /later step's key for ".+" is not this build's/u
      );
      /* RED WHEN: the state is compared with one the constructor made for anyone but this person. */
      const stranger = committeeKeyFor(identity, companyLabelOf(new Uint8Array(32).fill(0x6b)));
      expect(await startingStateRefusal(deps, input({ foundingKey: stranger }))).toContain(
        'does not start as its own constructor makes it'
      );
      /* RED WHEN: the state is compared with one the constructor made for other commitments than the company's own. */
      expect(await startingStateRefusal(deps, input({ payKeyCommitment: hexOf(OTHER_PAY_KEY_COMMITMENT) }))).toContain(
        'does not start as its own constructor makes it'
      );
    });

    it('refuses a deploy whose starting state holds one cell more than its constructor makes, whatever else it gets right', async () => {
      const tx = L.Transaction.deserialize<L.SignatureEnabled, L.Proof, L.PreBinding>(
        'signature',
        'proof',
        'pre-binding',
        deploy
      );
      const action = [...(tx.intents?.values() ?? [])][0]?.actions[0];
      if (!(action instanceof L.ContractDeploy)) throw new Error('the deploy holds no contract deploy');
      const read = runtime.ContractState.deserialize(action.initialState.serialize());
      let grown = runtime.StateValue.newArray();
      for (const cell of read.data.state.asArray() ?? []) grown = grown.arrayPush(cell);
      read.data = new runtime.ChargedState(grown.arrayPush(runtime.StateValue.newNull()));
      const other = new L.ContractDeploy(L.ContractState.deserialize(read.serialize()));
      const unproven = L.Transaction.fromParts(
        NET,
        undefined,
        undefined,
        L.Intent.new(new Date(Date.now() + 600_000)).addDeploy(other)
      );
      const bytes = (await unproven.prove(refusingProver, L.CostModel.initialCostModel())).serialize();
      /* RED WHEN: an account is kept as the company's without its whole starting state compared with the constructor's. */
      expect(await startingStateRefusal(await liveConstruction(), input({ deploy: b64(bytes) }))).toContain(
        'does not start as its own constructor makes it'
      );
    });
  }
);
