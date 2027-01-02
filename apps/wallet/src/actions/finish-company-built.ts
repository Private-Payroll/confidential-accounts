/** A company's account built in this wallet: its deploy, its later steps signed at once, and either carried again. */
import { sha256 } from '@noble/hashes/sha2.js';
import { base64 } from '@scure/base';
import { committeeSigningKeyFor } from 'midnight-identity/profile/committee-key';
import { type AccountAddress, readAccountAddress } from 'midnight-identity/profile/company-label';
import { buildCreationInsert, type CreationUpdate } from 'midnight-identity/profile/contract-keys';
import { creationShown } from 'midnight-identity/profile/creation-sign';
import {
  CREATION_STEPS,
  FIRST_STEP_CIRCUITS,
  LATER_STEP_CIRCUITS,
  PLUGIN_CIRCUITS
} from 'vaults-core/midnight/deferral.js';
import { A_STEP_IS_BUILT_AGAIN_BELOW_MS } from 'vaults-core/midnight/intent-lifetime.js';
import type { ChainCall } from 'vaults-web-shared/hand-over.js';
import type { SavedCreation } from 'vaults-web-shared/keyring-blob.js';

import { deployAsConstructed } from '../chain/account-as-constructed.js';
import { refuse } from './finish-company-founding.js';
import {
  type BuiltCreation,
  type Clock,
  type CreationRun,
  type FinishCompanyReach,
  keptAs
} from './finish-company-run.js';

type Insert = readonly { readonly circuit: string; readonly key: string }[];
type DeployExpected = Extract<ChainCall, { readonly kind: 'account-deploy' }>['expect'];
type StepExpected = Extract<ChainCall, { readonly kind: 'creation-step' }>['expect'];

const verifiersFor = (
  reach: Pick<FinishCompanyReach, 'verifiers'>,
  circuits: readonly string[]
): (readonly [string, string])[] => {
  const all = reach.verifiers() ?? refuse('not-built-with-keys');
  return circuits.map((c) => [c, base64.encode(all.get(c) ?? refuse('not-built-with-keys'))] as const);
};

/* The keys the later steps insert. They are this build's own, so they are not saved with the creation. */
const laterKeys = (reach: Pick<FinishCompanyReach, 'verifiers'>): Insert =>
  verifiersFor(reach, LATER_STEP_CIRCUITS).map(([circuit, key]) => ({ circuit, key }));

const keysOfThisBuild = (reach: Pick<FinishCompanyReach, 'built'>) => {
  const built = reach.built();
  return built.of === 'built' ? built.keys : refuse('not-built-with-keys');
};

/** What the deploy must match: the account its constructor makes here, for this person and this label. */
export const deployExpected = async <K, I, U extends CreationUpdate>(
  { reach, f }: Pick<CreationRun<K, I, U>, 'reach' | 'f'>,
  tx: string
): Promise<DeployExpected> => {
  const made = await deployAsConstructed(await reach.construction(), {
    deploy: tx,
    label: f.label,
    ...f.start,
    foundingKey: f.seat.walletKey,
    insert: laterKeys(reach),
    build: keysOfThisBuild(reach),
    digest: sha256
  });
  return 'refusal' in made ? refuse('deploy-not-as-made') : made.expect;
};

/* A later step as this wallet builds it: what it inserts, at the counter its place gives it. */
const laterStep = <K, I, U extends CreationUpdate>(
  L: Awaited<ReturnType<FinishCompanyReach<K, I, U>['ledger']>>,
  account: string,
  step: number,
  insert: Insert
) => {
  const circuits: readonly string[] = CREATION_STEPS[step] ?? [];
  const keys = insert.filter((k) => circuits.includes(k.circuit));
  const { update } = buildCreationInsert(L, {
    address: account,
    step,
    onChain: CREATION_STEPS.slice(0, step).flat(),
    keys: new Map(keys.map((k) => [k.circuit, base64.decode(k.key)] as [string, Uint8Array])),
    steps: CREATION_STEPS
  });
  return { keys, dataToSign: update.dataToSign };
};

/** What a later step is held to: the insert this wallet builds itself, signed once by the founding key. */
export const stepExpected = async <K, I, U extends CreationUpdate>(
  { reach, f }: Pick<CreationRun<K, I, U>, 'reach' | 'f'>,
  account: string,
  step: number
): Promise<StepExpected> => {
  const L = await reach.ledger();
  const insert = laterKeys(reach);
  return {
    account,
    step,
    foundingKey: f.seat.walletKey,
    expectedDataToSign: laterStep(L, account, step, insert).dataToSign,
    verify: (key, data, signature) =>
      key.tag === 'schnorr' &&
      signature.tag === 'schnorr' &&
      L.verifySignature({ tag: 'schnorr', value: key.value }, data, { tag: 'schnorr', value: signature.value })
  };
};

type StepSigned = { readonly tx: string; readonly signature: { readonly tag: string; readonly value: string } };

/** One later step of the account, signed with the company's committee key and built here as its own transaction. */
export const stepSigned = async <K, I, U extends CreationUpdate>(
  { reach, ctx, f }: CreationRun<K, I, U>,
  account: AccountAddress,
  step: number,
  clock: Clock
): Promise<StepSigned> => {
  const L = await reach.ledger();
  const { keys, dataToSign } = laterStep(L, account, step, laterKeys(reach));
  const sig = L.signData(committeeSigningKeyFor(ctx.held.identity, f.label), dataToSign);
  const signature = { tag: String(sig.tag), value: String(sig.value) };
  const finished = await reach.build({
    ask: 'finished-creation',
    network: reach.network,
    account,
    step,
    signature,
    verifiers: keys.map((k) => [k.circuit, k.key] as const),
    now: clock.now()
  });
  return { tx: finished.tx, signature };
};

/** The account's deploy and its later steps, signed with the company's committee key, built here and kept. */
export const creationBuilt = async <K, I, U extends CreationUpdate>(
  run: CreationRun<K, I, U>,
  clock: Clock
): Promise<void> => {
  const { reach, ctx, f } = run;
  const keys = keysOfThisBuild(reach);
  const insert = laterKeys(reach);
  const deploy = await reach.build({
    ask: 'account-deploy',
    network: reach.network,
    foundingLeaf: f.seat.leaf,
    label: f.label,
    ...f.start,
    foundingKey: f.seat.walletKey,
    verifiers: verifiersFor(reach, [...FIRST_STEP_CIRCUITS, ...LATER_STEP_CIRCUITS, ...PLUGIN_CIRCUITS]),
    now: clock.now()
  });
  await deployExpected(run, deploy.tx);
  const shown = creationShown(
    await reach.ledger(),
    ctx.held.identity,
    {
      company: f.label,
      account: readAccountAddress(deploy.account) ?? refuse('deploy-not-as-made'),
      deploy: deploy.tx,
      insert
    },
    keys,
    sha256,
    await reach.labelIn()
  );
  const signed: StepSigned[] = [];
  for (let step = 1; step < CREATION_STEPS.length; step++)
    signed.push(await stepSigned(run, shown.account, step, clock));
  const at = reach.now();
  await keptAs(run, {
    ...f.creation,
    deploy: { account: shown.account, tx: deploy.tx, builtAt: at },
    signed: signed.map((one) => ({ ...one, builtAt: at })),
    recorded: false
  });
};

/* Builds the same account's transactions again with a new expiry, and saves them before either is sent. */
const carriedAgain = async <K, I, U extends CreationUpdate>(
  run: CreationRun<K, I, U>,
  c: BuiltCreation,
  clock: Clock
): Promise<void> => {
  const { reach } = run;
  const again = await reach.build({
    ask: 'creation-again',
    network: reach.network,
    deploy: c.deploy.tx,
    inserts: c.signed.map((s) => s.tx),
    now: clock.now()
  });
  if (again.account.toLowerCase() !== c.deploy.account) refuse('carried-elsewhere');
  const at = reach.now();
  const next: SavedCreation = {
    ...c,
    deploy: { ...c.deploy, tx: again.deploy, builtAt: at },
    signed: c.signed.map((s, i) => ({ ...s, tx: again.inserts[i] ?? refuse('carried-elsewhere'), builtAt: at }))
  };
  await keptAs(run, next);
};

/** The life a transaction has left by the chain's clock; one whose time to live cannot be read has none. */
export const lifeLeft = async (
  reach: Pick<FinishCompanyReach, 'timeToLive'>,
  tx: string,
  clock: Clock
): Promise<number> => {
  const ttl = await reach.timeToLive(tx);
  return ttl === null ? Number.NEGATIVE_INFINITY : ttl - clock.now();
};

/**
 * Builds the saved transactions again when those still to land would soon expire by the chain's clock. `owed` is the
 * one later step still to land, or null for all of them. @returns true when it built them again
 */
export const carriedIfShort = async <K, I, U extends CreationUpdate>(
  run: CreationRun<K, I, U>,
  c: BuiltCreation,
  clock: Clock,
  owed: number | null
): Promise<boolean> => {
  const still = owed === null ? [c.deploy.tx, ...c.signed.map((s) => s.tx)] : [c.signed[owed - 1]!.tx];
  const left = Math.min(...(await Promise.all(still.map((tx) => lifeLeft(run.reach, tx, clock)))));
  if (left >= A_STEP_IS_BUILT_AGAIN_BELOW_MS) return false;
  await carriedAgain(run, c, clock);
  return true;
};
