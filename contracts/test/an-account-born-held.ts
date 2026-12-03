/** The one place a test makes a company's account, as its founding signer's browser and wallet create it: the deploy
 * held by that signer's committee key, then the second step the wallet signs; nothing is sent. */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { CompiledContract } from '@midnight-ntwrk/compact-js';
import * as runtime from '@midnight-ntwrk/compact-runtime';
import { NodeZkConfigProvider } from '@midnight-ntwrk/midnight-js-node-zk-config-provider';
import * as L from '@midnightntwrk/ledger-v9';
import type { Identity } from 'midnight-identity';
import { committeeKeyFor } from 'midnight-identity/profile/committee-key';
import type { CompanyLabel } from 'midnight-identity/profile/company-label';
import {
  type CreationSignature,
  creationSignatureFor,
  type ThisBuildsAccountKeys
} from 'midnight-identity/profile/creation-sign';
import { type CreationRequest, parseAsk, REQUEST_SCHEMA } from 'midnight-identity/profile/request';

import { labelInAccountState } from '../../apps/wallet/src/chain/company-label-on-chain.js';
import { buildAccountDeploy, finishedCreation } from '../../packages/web-shared/src/vault-builder.js';
import type { Provable } from '../../packages/web-shared/src/vault-proof-workers.js';
import { CREATION_STEPS } from '../../src/midnight/deferral.js';
import type { NetworkName } from '../../src/midnight/network.js';
import * as account from '../managed/contract/index.js';
import { witnesses } from '../src/witnesses.js';
import { callsTheProductBuilds } from './the-calls-the-product-builds.js';

const MANAGED = join(import.meta.dirname, '..', 'managed');
const ORIGIN = 'https://payroll.example';
const b64 = (b: Uint8Array) => Buffer.from(b).toString('base64');
const NEVER_ASKED = {
  check: async () => {
    throw new Error('asked to check a circuit');
  },
  prove: async () => {
    throw new Error('asked to prove a circuit');
  },
  lookupKey: async () => undefined
};
const fromHex = (h: string) => Uint8Array.from(h.match(/../gu)!, (x) => Number.parseInt(x, 16));

/** One of this build's account verifier key files. */
export const accountKeyFile = (c: string): Uint8Array =>
  new Uint8Array(readFileSync(join(MANAGED, 'keys', `${c}.verifier`)));

/** SHA-256, as the wallet takes a key's digest. */
export const digest = (b: Uint8Array): Uint8Array => new Uint8Array(createHash('sha256').update(b).digest());

const compiledDigestOf = (circuit: string): Uint8Array => {
  const written = account.expectedVk[circuit];
  if (written === undefined) throw new Error(`the compiler wrote no key digest for ${circuit}`);
  return fromHex(written);
};

/** This build's account keys as the wallet holds them, the digests the compiler wrote; read only when a test asks,
 * since a compile without keys carries none. */
export const thisBuilds = (): ThisBuildsAccountKeys => ({
  first: new Map(CREATION_STEPS.first.map((c) => [c, compiledDigestOf(c)] as [string, Uint8Array])),
  second: new Map(CREATION_STEPS.second.map((c) => [c, compiledDigestOf(c)] as [string, Uint8Array]))
});

/** The device's builder's deps for an account, as the vault worker loads them. Nothing is proved: a deploy and an update call no circuit. */
export const accountBuilderDeps = (network: NetworkName) => {
  return {
    ledger: L,
    runtimeState: runtime.ContractState,
    contracts: callsTheProductBuilds(),
    network,
    accountCompiled: CompiledContract.make('ConfidentialAccount', account.Contract).pipe(
      CompiledContract.withWitnesses(witnesses)
    ),
    accountKeys: new NodeZkConfigProvider(MANAGED),
    prove: async (unproven: Provable) => {
      if (!(unproven instanceof L.Transaction)) throw new Error('a deploy and an update are each a ledger transaction');
      return unproven.prove(NEVER_ASKED, L.CostModel.initialCostModel());
    }
  };
};

/** The page's ask of the founding signer's wallet for the second press. */
export const creationAskOf = (
  label: CompanyLabel,
  deploy: Uint8Array,
  address: string,
  now: number,
  over: Record<string, unknown> = {}
): CreationRequest => {
  const ask = parseAsk(
    {
      schema: REQUEST_SCHEMA,
      kind: 'creation',
      requester: { name: 'Payroll', rdns: 'example.payroll' },
      purpose: 'To finish creating your company.',
      nonce: 'n-1',
      expiresAt: now + 600_000,
      company: label,
      account: address,
      deploy: b64(deploy),
      insert: CREATION_STEPS.second.map((c) => ({ circuit: c, key: b64(accountKeyFile(c)) })),
      ...over
    },
    ORIGIN,
    now
  );
  if (ask.kind !== 'creation') throw new Error('the ask read back is not a creation');
  return ask;
};

export interface AnAccountBornHeld {
  /** The deploy, held by the founding signer's committee key at 1, counter 0. */
  readonly deploy: Awaited<ReturnType<typeof buildAccountDeploy>>;
  /** What the founding signer's wallet handed back for the second press. */
  readonly answer: CreationSignature;
  /** The second step, signed by that key, inserting the rest of this build's circuits. */
  readonly insert: { proven: Uint8Array; bytesWritten: number };
  /** The founding signer's committee key for the company: what holds the account. */
  readonly foundingKey: { tag: string; value: string };
}

/** A company's account as its founding signer's two presses make it, not sent. */
export async function anAccountBornHeld(input: {
  readonly network: NetworkName;
  readonly founder: Identity;
  readonly label: CompanyLabel;
  readonly foundingLeaf: string;
  readonly now?: number;
}): Promise<AnAccountBornHeld> {
  const now = input.now ?? Date.now();
  const foundingKey = committeeKeyFor(input.founder, input.label);
  const deps = accountBuilderDeps(input.network);
  const deploy = await buildAccountDeploy(deps, { foundingLeaf: input.foundingLeaf, label: input.label, foundingKey });
  const answer = creationSignatureFor(
    L,
    input.founder,
    creationAskOf(input.label, deploy.proven, deploy.address, now),
    now,
    thisBuilds(),
    digest,
    labelInAccountState
  );
  const keys = new Map(CREATION_STEPS.second.map((c) => [c, accountKeyFile(c)] as [string, Uint8Array]));
  const insert = await finishedCreation(deps, { account: deploy.address, keys, signature: answer.signature });
  return { deploy, answer, insert, foundingKey: { tag: foundingKey.tag, value: foundingKey.value } };
}
