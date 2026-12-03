/**
 * The worker a company vault's transactions, and the account's raises and approvals, are built and proved in; it
 * proves only with material that hashes to this build's, and reads the chain only at the indexer the wallet names.
 */
import { ensureBuffer } from 'midnight-identity/browser';
import { networkName } from 'midnight-identity/network';

import type { Hex } from '../../../src/core/crypto.js';
import { accountCallsAnswered } from './account-calls-answered.js';
import { accountHistoryAnswered, historyHere } from './account-history-here.js';
import { accountReadsAnswered } from './account-reads-answered.js';
import { roundsOnChainIn } from './account-rounds-read.js';
import { fromBase64 } from './base64-bytes.js';
import { chainReadsAnswered } from './chain-reads-answered.js';
import { creationAnswered } from './creation-answered.js';
import { depositsAndNotesAnswered } from './deposits-and-notes-answered.js';
import type { RoundOnChain } from './governed-call-builder.js';
import { payoutsAnswered } from './payouts-answered.js';
import { provingToldOf, toldThePage } from './proving-told-to-the-page.js';
import { SERVICE_READ_BOUND_MS } from './read-bound.js';
import { aReadArrived, aReadEnded } from './reads-go-first.js';
import { superAdminAnswered } from './super-admins-answered.js';
import { readTransaction, type VaultBuilderDeps } from './vault-builder.js';
import { vaultCallOnChainAnswered } from './vault-call-on-chain-answered.js';
import { vaultNotesAnswered } from './vault-notes-rebuilt-here.js';
import { retireAnswered } from './vault-retire-built.js';
import type { VaultAnswer, VaultAsk } from './vault-worker-client.js';
import { ASK_STARTED, CHAIN_READS, WALLET_VAULT_BUILDER } from './vault-worker-client.js';
import { loadDeps, type LoaderScope, type WorkerDeps } from './vault-worker-deps.js';
import { setNonceSecretAnswered, startStandingAnswered, writeSecretCopyAnswered } from './vault-worker-start.js';
import { whyItFailed } from './why-it-failed.js';

export { creatingTransactionOfNote } from './deposits-and-notes-answered.js';
export { provingToldOf, toldOfEachCall } from './proving-told-to-the-page.js';
export { readsGoFirst } from './reads-go-first.js';
export {
  checkedAccountKeys,
  provingWarmed,
  type ThisBuild,
  thisBuildsSources,
  VAULT_ARTEFACT_BASE
} from './this-builds-proving-material.js';
export { loadDeps, type WorkerDeps } from './vault-worker-deps.js';

/** Every answerer an ask not answered in this file is handed to, in turn, until one answers it. */
const ANSWERED_ELSEWHERE = [
  creationAnswered,
  chainReadsAnswered,
  depositsAndNotesAnswered,
  payoutsAnswered,
  accountReadsAnswered,
  accountCallsAnswered,
  accountHistoryAnswered,
  vaultNotesAnswered
] as const;

/**
 * Where each of the company's proposals stands, read from the account's history at the wallet's indexer, never the
 * service; with `seat`, also whether that seat approved or raised it, the secret staying in this worker.
 */
async function roundsOnChainHere(
  d: Pick<WorkerDeps, 'accountPure' | 'accountLedger' | 'runtimeState' | 'historyAt' | 'ledger'>,
  ask: {
    readonly account: string;
    readonly indexer: { indexerUri: string; indexerWsUri: string };
    readonly chainIds: readonly string[];
    readonly seat?: string;
  }
): Promise<Record<string, RoundOnChain>> {
  const { steps } = await historyHere(d, ask, "where the company's proposals stand on the chain was");
  return Object.fromEntries(
    roundsOnChainIn(
      d,
      steps,
      ask.chainIds,
      ask.seat === undefined ? undefined : { account: ask.account, signingSecret: ask.seat },
      ask.account
    )
  );
}

/**
 * A failure as it crosses to the page: its whole chain of reasons, its own name if it has one, and how proving
 * material was refused when anything in the chain was such a refusal.
 */
const failureFor = (id: number, e: unknown): { id: number; ok: false; error: string; name?: string; kind?: string } => {
  const name = typeof e === 'object' && e !== null && 'name' in e ? e.name : undefined;
  let kind: string | undefined;
  const seen = new Set<unknown>();
  for (
    let at: unknown = e;
    at !== null && typeof at === 'object' && !seen.has(at) && kind === undefined;
    at = (at as { cause?: unknown }).cause
  ) {
    seen.add(at);
    const k = at as { name?: unknown; kind?: unknown };
    if (k.name === 'ProvingMaterialRefused' && typeof k.kind === 'string') kind = k.kind;
  }
  return {
    id,
    ok: false,
    error: whyItFailed(e),
    ...(typeof name === 'string' && name !== 'Error' ? { name } : {}),
    ...(kind === undefined ? {} : { kind })
  };
};

/**
 * The contract runtime turns every coin's commitment into hex with Node's `Buffer`, which a browser's worker lacks;
 * every ask puts one where the runtime looks first, replacing none already there.
 */
const giveTheRuntimeABuffer = (): void => ensureBuffer();

/** A one-off payment opened with its key, and the leaf it makes in the vault's tree where this worker can make one. */
const oneOffOpenedAnswered = async (
  d: WorkerDeps,
  ask: Extract<VaultAsk, { ask: 'one-off-opened' }>
): Promise<VaultAnswer> => {
  const [{ openOneOff }, { oneOffBuiltHere }, { buildOneOffRun }] = await Promise.all([
    import('../../../src/midnight/one-off-record.js'),
    import('./one-off-here.js'),
    import('../../../src/midnight/payout-tree.js')
  ]);
  const o = openOneOff(ask.rec, ask.key as Hex);
  const leaf =
    d.vaultDetails === undefined
      ? null
      : (oneOffBuiltHere(o, {
          detailsOf: d.vaultDetails,
          treeOf: buildOneOffRun
        }).tree.tree.leaves[0]?.toLowerCase() ?? null);
  return {
    id: ask.id,
    ok: true,
    ask: 'one-off-opened',
    oneOff: {
      vault: o.vault,
      asset: o.asset,
      token: o.token,
      amount: o.amount.toString(),
      reason: o.reason,
      payee: { ref: o.payee.ref, name: o.payee.name, address: o.payee.address },
      proposal: { id: o.proposal.id, chainId: o.proposal.chainId },
      leaf
    }
  };
};

/** This device's own seat, worked out from its signing material. */
const ownSeatAnswered = async (ask: Extract<VaultAsk, { ask: 'own-seat' }>): Promise<VaultAnswer> => {
  /* The one definition of a signer's leaf, the one every writer of a seat calls, over this signer's own material. */
  const [{ storedSignerLeaf }, { MidnightCommitments }] = await Promise.all([
    import('../../../src/core/signer-leaf.js'),
    import('../../../src/midnight/commitments.js')
  ]);
  const m = ask.material;
  if (!/^[0-9a-f]{64}$/iu.test(m?.signingSecret ?? '') || !/^[0-9a-f]{64}$/iu.test(m?.blinding ?? '')) {
    throw new Error('this device holds no usable key for its seat, so its seat cannot be worked out.');
  }
  return { id: ask.id, ok: true, ask: 'own-seat', seat: storedSignerLeaf(m, MidnightCommitments).toLowerCase() };
};

/** One answer for one ask, built with `deps`; `startVaultWorker` turns a throw into a failure carrying its whole chain of reasons. Exported so it can be driven without a Worker. */
export const answerVaultAsk = async (deps: () => Promise<WorkerDeps>, ask: VaultAsk): Promise<VaultAnswer> => {
  giveTheRuntimeABuffer();
  const d = await deps();
  /* A time to live is judged by the node's clock: an ask carrying the service's measured clock difference is built by the
     service's clock, so a slow device does not build steps short of life. */
  const offset = 'clockOffsetMs' in ask ? ask.clockOffsetMs : undefined;
  const byTheirClock =
    typeof offset === 'number' && Number.isFinite(offset) && offset !== 0 ? { now: () => Date.now() + offset } : {};
  /* The network travels with each ask into what it builds; nothing in this worker holds a network of its own. */
  const withNetwork: VaultBuilderDeps = { ...d, network: networkName(ask.network), ...byTheirClock };
  switch (ask.ask) {
    case 'address-claim-refusal': {
      const { signedClaimRefusal } = await import('./signed-claim-refusal.js');
      return {
        id: ask.id,
        ok: true,
        ask: 'address-claim-refusal',
        refusal: await signedClaimRefusal(ask.claim, ask.for)
      };
    }
    case 'one-off-opened':
      return oneOffOpenedAnswered(d, ask);
    case 'rounds-on-chain':
      return { id: ask.id, ok: true, ask: 'rounds-on-chain', rounds: await roundsOnChainHere(d, ask) };
    case 'start-standing':
      return startStandingAnswered(d, ask);
    case 'set-nonce-secret':
      return setNonceSecretAnswered(withNetwork, ask);
    case 'write-secret-copy':
      return writeSecretCopyAnswered(withNetwork, ask);
    case 'retire':
      return retireAnswered(withNetwork, ask);
    case 'warm-proving': {
      await d.provingWarmed();
      return { id: ask.id, ok: true, ask: 'warm-proving' };
    }
    case 'own-seat':
      return ownSeatAnswered(ask);
    case 'vault-call-on-chain':
      return vaultCallOnChainAnswered(d, withNetwork, ask);
    case 'account-committee':
    case 'contract-authority':
    case 'super-admin-update':
    case 'super-admin-signed':
    case 'super-admin-joined':
      return superAdminAnswered(d, ask);
    case 'transaction-read':
      return {
        id: ask.id,
        ok: true,
        ask: 'transaction-read',
        read: readTransaction(withNetwork, fromBase64(ask.transaction))
      };
    default: {
      for (const answered of ANSWERED_ELSEWHERE) {
        const answer = await answered(d, withNetwork, ask);
        if (answer !== undefined) return answer;
      }
      return {
        id: (ask as { id: number }).id,
        ok: false,
        error: 'this worker was asked for something it does not build.'
      };
    }
  }
};

/** The thread the vault worker answers on: it hears each ask and posts each answer and word to the page. */
interface VaultWorkerScope {
  addEventListener(type: 'message', listener: (event: { readonly data: VaultAsk }) => void): void;
  postMessage(m: unknown): void;
}

/**
 * Starts answering the page, each ask built with `deps` (the worker's own loader unless a test hands another) and told
 * to the page as it starts; a failure goes back as its whole chain of reasons, and an answer that cannot be copied as one.
 */
export const startVaultWorker = (
  ...started: [scope: VaultWorkerScope & LoaderScope] | [scope: VaultWorkerScope, deps: () => Promise<WorkerDeps>]
): void => {
  const [scope] = started;
  const deps = started.length === 1 ? loadDeps(started[0]) : started[1];
  const say = (word: unknown) => toldThePage(scope, word);
  scope.addEventListener('message', (event) => {
    const ask = event.data;
    if (typeof ask !== 'object' || ask === null || typeof ask.id !== 'number') return;
    let counted = CHAIN_READS.has(ask.ask);
    let bound: ReturnType<typeof setTimeout> | undefined;
    const noLongerCounted = (): void => {
      clearTimeout(bound);
      if (counted) {
        counted = false;
        aReadEnded();
      }
    };
    if (counted) aReadArrived();
    let told = false;
    const loaded = (): Promise<WorkerDeps> =>
      deps().then((d) => {
        if (!told) {
          told = true;
          say({ kind: ASK_STARTED, started: ask.id });
          if (counted) bound = setTimeout(noLongerCounted, SERVICE_READ_BOUND_MS);
        }
        return d;
      });
    void answerVaultAsk(provingToldOf(loaded, ask, say), ask)
      .then(
        (answer) => {
          try {
            scope.postMessage(answer);
          } catch (e) {
            say(failureFor(ask.id, e));
          }
        },
        (e: unknown) => say(failureFor(ask.id, e))
      )
      .finally(noLongerCounted);
  });
  scope.postMessage({ kind: 'vault-worker-ready' });
};

/* A worker the person's wallet starts under its own builder's name starts this builder itself, with the wallet's own keys and prover, so it is not also started here with the page's. */
if (
  typeof self !== 'undefined' &&
  typeof self.postMessage === 'function' &&
  typeof self.window === 'undefined' &&
  self.name !== WALLET_VAULT_BUILDER
) {
  startVaultWorker(self);
}
