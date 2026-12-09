import { networkName } from 'midnight-identity/network';

import ACCOUNT_MANIFEST from '../../../../contracts/managed/compiler/contract-manifest.json' with { type: 'json' };
import type * as AccountModule from '../../../../contracts/managed/contract/index.js';
import REGISTRY_MANIFEST from '../../../../contracts/managed-registry/compiler/contract-manifest.json' with { type: 'json' };
import {
  type AnchorPlacement,
  buildAnchorCall,
  buildRecoverAnchorCall
} from '../../../../packages/web-shared/src/anchor-call-builder.js';
import { companyAddressRefusal } from '../../../../packages/web-shared/src/company-address-refused.js';
import { once } from '../../../../packages/web-shared/src/company-view-doors.js';
import type { ContractCalls } from '../../../../packages/web-shared/src/contract-call-built.js';
import {
  buildGovernedCall,
  type GovernedCallDeps,
  type GovernedCallOrder,
  type OpenedRound,
  type SignerMaterial
} from '../../../../packages/web-shared/src/governed-call-builder.js';
import {
  buildAccountDeploy,
  creationCarriedAgain,
  finishedCreation
} from '../../../../packages/web-shared/src/vault-builder.js';
import {
  byCircuitName,
  runtimeVersionOf,
  verifierOnlySource,
  zkConfigOver
} from '../../../../packages/web-shared/src/zk-config.js';
import { describeFailure } from '../lib/failure-text.js';
import { ACCOUNT_CIRCUITS_THE_WALLET_PROVES, REGISTRY_CIRCUITS_THE_WALLET_PROVES } from './account-circuits.js';
import { accountTreeOf, contractPieces } from './contract-pieces.js';
import {
  makePinnedKeyMaterialProvider,
  type PinnedKeyMaterial,
  type PinnedKeyMaterialOptions
} from './key-material.js';
import { builderProving, type keptProvers, type ProofEvent } from './proving.js';
import { type RegistryParts, registryPutBuilt, registryValuesAt } from './registry-put-built.js';

/**
 * The wallet's account builder: a signer's call to the company account, a new account's creation and a registry write,
 * built from what the ask carries and proved by the wallet's own prover with keys checked against this build.
 */

/** The account's state and the chain's parameters a call is built against, each base64. */
export interface CallChainOnTheWire {
  readonly accountState: string;
  readonly parameters: string;
}

/** What the account required when a batch of records was judged, as an anchor carries it. */
export interface HeldOnTheWire {
  readonly approvals: number;
  readonly signerRoot: string;
}

interface AnchorAsked {
  readonly network: string;
  readonly account: string;
  readonly material: SignerMaterial;
  readonly chain: CallChainOnTheWire;
  readonly previous: string;
  readonly batch: string;
  readonly held: HeldOnTheWire;
}

export type AccountBuilderAsk =
  | {
      readonly id: number;
      readonly ask: 'governed-call';
      readonly network: string;
      readonly account: string;
      readonly order: GovernedCallOrder;
      readonly material: SignerMaterial;
      readonly chain: CallChainOnTheWire;
      readonly opened: OpenedRound;
    }
  | ({ readonly id: number; readonly ask: 'anchor' } & AnchorAsked)
  | ({
      readonly id: number;
      readonly ask: 'recover-anchor';
      readonly resumesFrom: string;
      readonly latest: string;
      readonly lastRecovery: string;
      readonly proposal: string;
      readonly proposalSalt: string;
    } & AnchorAsked)
  | {
      readonly id: number;
      readonly ask: 'pay-key-standing';
      readonly account: string;
      readonly accountState: string;
      readonly key: string;
      readonly signingSecret: string;
      readonly wrappingPublicKey: string;
    }
  | {
      readonly id: number;
      readonly ask: 'account-deploy';
      readonly network: string;
      readonly foundingLeaf: string;
      readonly label: string;
      readonly foundingKey: { readonly tag: string; readonly value: string };
      /** The chain's time the steps are built by, in milliseconds; this device's clock when absent. */
      readonly now?: number;
      /** The verifier key of every circuit of the account, base64, as this wallet was built with them: the deploy is
       * built from them all and carries the first step's. */
      readonly verifiers: readonly (readonly [string, string])[];
    }
  | {
      readonly id: number;
      readonly ask: 'finished-creation';
      readonly network: string;
      readonly account: string;
      readonly signature: { readonly tag: string; readonly value: string };
      readonly now?: number;
      /** The verifier key of each circuit the second step inserts, base64, as this wallet was built with them. */
      readonly verifiers: readonly (readonly [string, string])[];
    }
  | {
      readonly id: number;
      readonly ask: 'creation-again';
      readonly network: string;
      readonly deploy: string;
      readonly insert: string;
      readonly now?: number;
    }
  /** One write to a private registry: `value` (base64) at `tag` (hex), built on the registry's state and the chain's parameters (base64). */
  | {
      readonly id: number;
      readonly ask: 'registry-put';
      readonly network: string;
      readonly registry: string;
      readonly tag: string;
      readonly value: string;
      readonly chain: { readonly registryState: string; readonly parameters: string };
    }
  /** What a private registry, in its state (base64), holds at each tag (hex). */
  | {
      readonly id: number;
      readonly ask: 'registry-values';
      readonly registryState: string;
      readonly tags: readonly string[];
    };

/** Where the company's pay-record key stands, read from the account's state. */
export interface PayKeyStandingAnswered {
  readonly committed: string | null;
  readonly isThisKey: boolean;
  readonly sealedMine: boolean;
  readonly round: {
    readonly commitment: string;
    readonly payload: string;
    readonly salt: string;
    readonly proposal: string;
    readonly open: boolean;
    readonly approvals: string;
    readonly needed: string;
    readonly stale: boolean;
    /** The account holds this seat's approval of it: its raise counted as its approval, or its approve. */
    readonly approvedHere: boolean;
  };
  readonly noVault: string;
  readonly wrap: readonly string[];
}

export type AccountBuilderAnswer =
  | { readonly id: number; readonly ok: true; readonly ask: 'governed-call' | 'anchor'; readonly tx: string }
  | {
      readonly id: number;
      readonly ok: true;
      readonly ask: 'recover-anchor';
      readonly tx: string;
      readonly placement: AnchorPlacement;
    }
  | {
      readonly id: number;
      readonly ok: true;
      readonly ask: 'pay-key-standing';
      readonly standing: PayKeyStandingAnswered;
    }
  | {
      readonly id: number;
      readonly ok: true;
      readonly ask: 'account-deploy';
      readonly account: string;
      readonly tx: string;
    }
  | { readonly id: number; readonly ok: true; readonly ask: 'finished-creation'; readonly tx: string }
  | {
      readonly id: number;
      readonly ok: true;
      readonly ask: 'creation-again';
      readonly account: string;
      readonly deploy: string;
      readonly insert: string;
    }
  | { readonly id: number; readonly ok: true; readonly ask: 'registry-put'; readonly tx: string }
  /** Each tag's value, base64, in the order asked, or null for a tag the registry does not hold. */
  | {
      readonly id: number;
      readonly ok: true;
      readonly ask: 'registry-values';
      readonly values: readonly (string | null)[];
    }
  | { readonly id: number; readonly ok: false; readonly error: string; readonly name?: string };

/** What the builder tells the thread that started it while it works. */
export type AccountBuilderWord =
  | { readonly kind: 'account-proof'; readonly id: number; readonly state: 'started' | 'ended' }
  | { readonly kind: 'keys-not-kept'; readonly file: string; readonly why: string };

const fromBase64 = (text: string): Uint8Array => {
  const binary = atob(text);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
};
const toBase64 = (bytes: Uint8Array): string => {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
};
const HEX64 = /^[0-9a-f]{64}$/iu;
const bytesOfHex = (hex: string): Uint8Array => {
  if (!HEX64.test(hex))
    throw new Error('a registry tag is thirty-two bytes of hex, and this is not one, so nothing was built.');
  return Uint8Array.from(hex.match(/../gu)!, (x) => Number.parseInt(x, 16));
};
const hexOf = (bytes: Uint8Array): string => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

/** What the account builder loads once: everything a build needs but the network, which each ask names. */
export type AccountBuildingDeps = Omit<GovernedCallDeps, 'network' | 'contracts' | 'accountPure'> & {
  readonly accountPure: typeof AccountModule.pureCircuits;
  readonly contracts: ContractCalls;
  readonly registry: RegistryParts;
};

export interface AccountBuilderOptions {
  /** Where the wallet's own key material is read from, and who is told when it is not kept. */
  readonly keyMaterial?: Omit<PinnedKeyMaterialOptions, 'accountCircuits' | 'compiledVerifierKeys'>;
  /** The wallet's proving workers; the browser's own when not given. */
  readonly provers?: ReturnType<typeof keptProvers>;
  /** Told as each proof starts and ends. */
  readonly onProof?: (event: ProofEvent) => void;
}

/** What every call to the company account is built with in this wallet: the contracts' pieces and the pinned account keys. */
export const accountCallsWith = (
  pieces: Awaited<ReturnType<typeof contractPieces>>,
  keys: Pick<PinnedKeyMaterial, 'accountVerifierKey'>
) => {
  const { ledger, runtime, compactJs, account, accountWitnesses, contracts } = pieces;
  const { CompiledContract } = compactJs;
  return {
    ledger,
    runtimeState: runtime.ContractState,
    accountTree: accountTreeOf(runtime),
    contracts,
    accountCompiled: CompiledContract.make('ConfidentialAccount', account.Contract).pipe(
      CompiledContract.withWitnesses(accountWitnesses.witnesses)
    ),
    accountZkConfig: zkConfigOver(
      verifierOnlySource((c) => keys.accountVerifierKey(c), 'the company account'),
      byCircuitName,
      runtimeVersionOf(ACCOUNT_MANIFEST, 'the company account')
    ),
    accountPure: account.pureCircuits,
    accountLedger: account.ledger
  };
};

/**
 * The builder's dependencies, loaded once, with the wallet's prover serving only the account circuits the wallet proves
 * and only keys whose verifier is the one this build's account was compiled with.
 */
export const accountBuilderDeps = (options: AccountBuilderOptions = {}): (() => Promise<AccountBuildingDeps>) =>
  once(async () => {
    const pieces = await contractPieces();
    const { runtime, compactJs, account, registry } = pieces;
    const keyMaterial = makePinnedKeyMaterialProvider({
      ...options.keyMaterial,
      accountCircuits: ACCOUNT_CIRCUITS_THE_WALLET_PROVES,
      compiledVerifierKeys: account.expectedVk,
      registryCircuits: REGISTRY_CIRCUITS_THE_WALLET_PROVES,
      compiledRegistryVerifierKeys: registry.expectedVk
    });
    const prove = builderProving(keyMaterial, {
      ...(options.provers === undefined ? {} : { provers: options.provers }),
      ...(options.onProof === undefined ? {} : { onProof: options.onProof })
    });
    const { CompiledContract } = compactJs;
    const deps: AccountBuildingDeps = {
      ...accountCallsWith(pieces, keyMaterial),
      registry: {
        compiled: CompiledContract.make('PrivateRegistry', registry.Contract).pipe(
          CompiledContract.withVacantWitnesses
        ),
        zkConfig: zkConfigOver(
          verifierOnlySource((c) => keyMaterial.registryVerifierKey(c), 'the private registry'),
          byCircuitName,
          runtimeVersionOf(REGISTRY_MANIFEST, 'the private registry')
        ),
        ledger: registry.ledger,
        contractState: runtime.ContractState
      },
      prove
    };
    return deps;
  });

/* The clock a creation's time to live is built by: the chain's time the action read, carried forward by this device's
   clock; a time that is not a plain positive number is refused. */
const clockOf = (at: number | undefined): (() => number) => {
  if (at === undefined) return Date.now;
  if (!Number.isSafeInteger(at) || at <= 0) throw new Error('that is not a time to build by, so nothing was built.');
  const from = Date.now();
  return () => at + (Date.now() - from);
};

const chainOf = (chain: CallChainOnTheWire) => ({
  accountState: fromBase64(chain.accountState),
  parameters: fromBase64(chain.parameters)
});

/* The verifier keys an ask carries, served to the builder by circuit name and by nothing else. */
const verifiersOf = (verifiers: readonly (readonly [string, string])[]) => {
  const keys = new Map(verifiers.map(([c, k]) => [c, fromBase64(k)] as [string, Uint8Array]));
  return {
    keys,
    zkConfig: zkConfigOver(
      {
        artefact: async (kind: string, circuit: string) => {
          const key = keys.get(circuit);
          if (kind !== 'verifier' || key === undefined)
            throw new Error(`this wallet holds no ${kind} for "${circuit}" to build the account with.`);
          return key;
        }
      },
      (circuit) => circuit,
      runtimeVersionOf(ACCOUNT_MANIFEST, 'the company account')
    )
  };
};

/** Where a signer's pay-record key stands on the account, and the key sealed to the wrapping key; refuses an ask that is not four keys. */
const payKeyStandingAnswer = async (
  d: AccountBuildingDeps,
  ask: Extract<AccountBuilderAsk, { ask: 'pay-key-standing' }>
): Promise<AccountBuilderAnswer> => {
  if (![ask.account, ask.key, ask.signingSecret, ask.wrappingPublicKey].every((h) => HEX64.test(String(h)))) {
    throw new Error(
      "that is not an account, a pay-record key, a signer's key and a wrapping key, so nothing was read."
    );
  }
  const [{ payKeyStandingOf }, { sealPayKeyTo }] = await Promise.all([
    import('../../../../src/midnight/pay-key-round.js'),
    import('../../../../src/midnight/run-keys.js')
  ]);
  const P = d.accountPure;
  const ledger = d.accountLedger!(d.runtimeState.deserialize(fromBase64(ask.accountState)).data);
  const s = payKeyStandingOf(P, {
    address: ask.account.toLowerCase(),
    account: ledger,
    key: ask.key.toLowerCase(),
    secretKey: ask.signingSecret.toLowerCase()
  });
  return {
    id: ask.id,
    ok: true,
    ask: 'pay-key-standing',
    standing: {
      committed: s.committed,
      isThisKey: s.isThisKey,
      sealedMine: s.sealedMine,
      round: {
        commitment: s.round.commitment,
        payload: s.round.payload,
        salt: s.round.salt,
        proposal: s.round.proposal,
        open: s.round.open,
        approvals: String(s.round.approvals),
        needed: String(s.round.needed),
        stale: s.round.stale,
        approvedHere: s.round.approvedHere
      },
      noVault: hexOf(P.noVault()),
      wrap: sealPayKeyTo(ask.key.toLowerCase(), ask.wrappingPublicKey.toLowerCase())
    }
  };
};

/** What a private registry holds at each of the tags asked, read from the state the ask carries. */
const registryValuesAnswered = (
  loaded: AccountBuildingDeps,
  ask: Extract<AccountBuilderAsk, { ask: 'registry-values' }>
): AccountBuilderAnswer => {
  const values = registryValuesAt(loaded.registry, fromBase64(ask.registryState), ask.tags.map(bytesOfHex));
  return {
    id: ask.id,
    ok: true,
    ask: 'registry-values',
    values: values.map((v) => (v === null ? null : toBase64(v)))
  };
};

/** A new company account's creation steps, built and proved here; none of them has a proof of its own. */
const creationAnswered = async (
  d: AccountBuildingDeps & { readonly network: string },
  ask: Extract<AccountBuilderAsk, { ask: 'account-deploy' | 'finished-creation' | 'creation-again' }>
): Promise<AccountBuilderAnswer> => {
  const network = networkName(ask.network);
  switch (ask.ask) {
    case 'account-deploy': {
      const built = await buildAccountDeploy(
        {
          ledger: d.ledger,
          runtimeState: d.runtimeState,
          contracts: d.contracts,
          prove: d.prove,
          network,
          accountCompiled: d.accountCompiled,
          accountKeys: verifiersOf(ask.verifiers).zkConfig,
          now: clockOf(ask.now)
        },
        { foundingLeaf: ask.foundingLeaf, label: ask.label, foundingKey: ask.foundingKey }
      );
      return { id: ask.id, ok: true, ask: 'account-deploy', account: built.address, tx: toBase64(built.proven) };
    }
    case 'finished-creation': {
      const built = await finishedCreation(
        { ledger: d.ledger, prove: d.prove, network, now: clockOf(ask.now) },
        {
          account: ask.account,
          keys: verifiersOf(ask.verifiers).keys,
          signature: ask.signature
        }
      );
      return { id: ask.id, ok: true, ask: 'finished-creation', tx: toBase64(built.proven) };
    }
    case 'creation-again': {
      const again = await creationCarriedAgain(
        { ledger: d.ledger, prove: d.prove, network, now: clockOf(ask.now) },
        {
          deploy: fromBase64(ask.deploy),
          insert: fromBase64(ask.insert)
        }
      );
      return {
        id: ask.id,
        ok: true,
        ask: 'creation-again',
        account: again.account,
        deploy: toBase64(again.deploy),
        insert: toBase64(again.insert)
      };
    }
  }
};

/** The company account or registry address an ask names, or undefined when it names none. */
const addressNamedBy = (ask: AccountBuilderAsk): unknown =>
  'account' in ask ? ask.account : 'registry' in ask ? ask.registry : undefined;

/** The answer to an ask this builder does not build. */
const notBuilt = (ask: { readonly id: number }): AccountBuilderAnswer => ({
  id: ask.id,
  ok: false,
  error: "the wallet's account builder was asked for something it does not build."
});

/** Answers one ask with the proved transaction or the reading; a refusal answers `ok: false` with the builder's reason. */
export const answerAccountAsk = async (
  deps: () => Promise<AccountBuildingDeps>,
  ask: AccountBuilderAsk
): Promise<AccountBuilderAnswer> => {
  try {
    const loaded = await deps();
    if (ask.ask === 'pay-key-standing') return await payKeyStandingAnswer(loaded, ask);
    if (ask.ask === 'registry-values') return registryValuesAnswered(loaded, ask);
    /* The network travels with each ask into what it builds; the builder holds no network of its own. */
    const d = { ...loaded, network: ask.network };
    switch (ask.ask) {
      case 'governed-call': {
        const built = await buildGovernedCall(d, {
          account: ask.account,
          order: ask.order,
          material: ask.material,
          chain: chainOf(ask.chain),
          opened: ask.opened
        });
        return { id: ask.id, ok: true, ask: 'governed-call', tx: toBase64(built.proven) };
      }
      case 'anchor': {
        const built = await buildAnchorCall(d, {
          account: ask.account,
          material: ask.material,
          previous: ask.previous,
          batch: ask.batch,
          held: ask.held,
          chain: chainOf(ask.chain)
        });
        return { id: ask.id, ok: true, ask: 'anchor', tx: toBase64(built.proven) };
      }
      case 'recover-anchor': {
        const built = await buildRecoverAnchorCall(d, {
          account: ask.account,
          material: ask.material,
          previous: ask.previous,
          batch: ask.batch,
          held: ask.held,
          resumesFrom: ask.resumesFrom,
          latest: ask.latest,
          lastRecovery: ask.lastRecovery,
          proposal: ask.proposal,
          proposalSalt: ask.proposalSalt,
          chain: chainOf(ask.chain)
        });
        return { id: ask.id, ok: true, ask: 'recover-anchor', tx: toBase64(built.proven), placement: built.placement };
      }
      case 'registry-put': {
        const tx = await registryPutBuilt(d, {
          registry: ask.registry,
          tag: bytesOfHex(ask.tag),
          value: fromBase64(ask.value),
          state: fromBase64(ask.chain.registryState),
          parameters: fromBase64(ask.chain.parameters)
        });
        return { id: ask.id, ok: true, ask: 'registry-put', tx: toBase64(tx) };
      }
      case 'account-deploy':
      case 'finished-creation':
      case 'creation-again':
        return await creationAnswered(d, ask);
      default:
        return notBuilt(ask);
    }
  } catch (e) {
    const refused = companyAddressRefusal(addressNamedBy(ask), e);
    if (refused !== null) return { id: ask.id, ok: false, error: refused.message, name: refused.name };
    const name = typeof e === 'object' && e !== null && 'name' in e ? e.name : undefined;
    return {
      id: ask.id,
      ok: false,
      error: describeFailure(e),
      ...(typeof name === 'string' && name !== 'Error' ? { name } : {})
    };
  }
};

/** Every ask this builder answers, by its kind: a kind left out does not compile. */
const ASK_KINDS = {
  'governed-call': true,
  anchor: true,
  'recover-anchor': true,
  'pay-key-standing': true,
  'account-deploy': true,
  'finished-creation': true,
  'creation-again': true,
  'registry-put': true,
  'registry-values': true
} as const satisfies Record<AccountBuilderAsk['ask'], true>;

/** Whether a message names an ask this builder answers; its parts are checked by the builder that answers it. */
const isAsk = (data: object): data is AccountBuilderAsk =>
  'id' in data &&
  typeof data.id === 'number' &&
  'ask' in data &&
  typeof data.ask === 'string' &&
  Object.hasOwn(ASK_KINDS, data.ask);

/** Anything a worker can be told and can tell. */
export interface WorkerScopeLike {
  postMessage(message: unknown): void;
  addEventListener(type: 'message', listener: (event: { data: unknown }) => void): void;
}

/**
 * Starts the builder in a worker scope: answers each ask in turn, tells the starter as each proof starts and ends, and
 * says ready only once it is listening, so no ask is dropped.
 */
export const startAccountBuilder = (scope: WorkerScopeLike, deps?: () => Promise<AccountBuildingDeps>): void => {
  let current: number | null = null;
  const say = (word: AccountBuilderWord): void => {
    try {
      scope.postMessage(word);
    } catch {
      /* the starter has gone */
    }
  };
  const loaded =
    deps ??
    accountBuilderDeps({
      keyMaterial: { onNotKept: (file, why) => say({ kind: 'keys-not-kept', file, why }) },
      onProof: (event) => {
        if (current !== null)
          say({ kind: 'account-proof', id: current, state: event.at === 'start' ? 'started' : 'ended' });
      }
    });
  let queue: Promise<unknown> = Promise.resolve();
  scope.addEventListener('message', ({ data }) => {
    if (typeof data !== 'object' || data === null || !('id' in data) || typeof data.id !== 'number') return;
    const id = data.id;
    queue = queue
      .then(async () => {
        current = id;
        const answer = isAsk(data) ? await answerAccountAsk(loaded, data) : notBuilt({ id });
        current = null;
        try {
          scope.postMessage(answer);
        } catch (e) {
          scope.postMessage({
            id,
            ok: false,
            error: `the builder could not hand back what it built (${describeFailure(e)}).`
          });
        }
      })
      .catch(() => {
        /* the starter has gone; the next ask is still answered */
      });
  });
  scope.postMessage({ kind: 'account-builder-ready' });
};
