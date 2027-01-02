/**
 * The company account's history, read in the vault worker at the indexer the person's own wallet names, and what is read
 * off it; nothing here is taken from the company's service.
 */
import { type Hex, HEX64 } from 'vaults-core/core/crypto.js';
import { lastRemovalIn, removalsOnChainIn } from 'vaults-core/midnight/account-rounds-read.js';
import type { ContractHistory } from 'vaults-core/midnight/contract-history.js';

import {
  accountDeployedIn,
  anchorsLandedIn,
  type AnchorsOnChain,
  batchHoldersIn,
  runsOutrunIn,
  seatsNamedBy,
  vouchingRunsIn
} from './governed-call-builder.js';
import { type Seating, seatingsIn, seatsInvitedIn } from './seats-invited-in.js';
import type { VaultBuilderDeps } from './vault-builder.js';
import type { VaultAnswer, VaultAsk } from './vault-worker-client.js';
import type { WorkerDeps } from './vault-worker-deps.js';

/* Kept per indexer and account, and read again only once the account has acted since: a history only ever grows. */
type HistoryRead = {
  readonly latest: string;
  readonly steps: Awaited<ReturnType<ContractHistory['of']>>;
  anchors?: AnchorsOnChain;
  seatings?: readonly Seating[];
};
const historiesRead = new Map<string, HistoryRead>();

/** The account's history, every step oldest first, read at the indexer the person's own wallet names. */
export async function historyHere(
  d: Pick<WorkerDeps, 'historyAt'>,
  ask: { readonly account: string; readonly indexer: { indexerUri: string; indexerWsUri: string } },
  what: string
): Promise<HistoryRead> {
  const account = String(ask.account).toLowerCase();
  if (!HEX64.test(account)) throw new Error(`${what} not read: that is not a company account this device can name.`);
  const { indexerContractHistory } = await import('vaults-core/midnight/contract-history.js');
  const history = (d.historyAt ?? ((i) => indexerContractHistory(i.indexerUri, i.indexerWsUri)))(ask.indexer);
  const key = `${ask.indexer.indexerUri}|${account}`;
  const latest = await history.latest(account);
  const known = historiesRead.get(key);
  if (known !== undefined && known.latest === latest) return known;
  const steps = await history.of(account);
  if (steps.length === 0) throw new Error(`${what} not read: its history at the indexer your wallet names is empty.`);
  const read = { latest, steps };
  historiesRead.set(key, read);
  return read;
}

/** Each state of the account read with its own reader. */
const fieldsReaderOf = (d: Pick<WorkerDeps, 'accountLedger' | 'runtimeState'>, what: string) => {
  const { accountLedger } = d;
  if (accountLedger === undefined) {
    throw new Error(`this device was not given the account's reader for its state, so ${what} not read.`);
  }
  return (state: Uint8Array) => accountLedger(d.runtimeState.deserialize(state).data);
};

/** The seat bar in one state of the account, read the one way a wallet reads it, under the account's own `policyBarKey`. */
export async function seatBarReaderHere(
  d: Pick<WorkerDeps, 'accountPure' | 'accountLedger' | 'runtimeState'>,
  what: string
): Promise<(state: Uint8Array) => number> {
  const { governanceInAccountState } = await import('midnight-identity/profile/account-state');
  const { policyBarKey } = d.accountPure;
  if (typeof policyBarKey !== 'function') {
    throw new Error(
      `this device was not given the account's function for the key its policy bar is kept under, so ${what} not read.`
    );
  }
  const fieldsOf = fieldsReaderOf(d, what);
  const barKey = Array.from(policyBarKey(), (b) => b.toString(16).padStart(2, '0')).join('');
  return (state) => governanceInAccountState(fieldsOf(state), barKey).seatBar;
}

/**
 * Every head the account's history shows, one per block, with its seat bar, who holds the account now as a batch's header
 * names them, and how it was deployed, each state read with the account's own functions.
 */
async function anchorsOnChainHere(
  d: Pick<WorkerDeps, 'accountPure' | 'accountLedger' | 'runtimeState' | 'historyAt' | 'ledger'>,
  ask: { readonly account: string; readonly indexer: { indexerUri: string; indexerWsUri: string } }
): Promise<AnchorsOnChain> {
  const history = await historyHere(d, ask, "the account's anchors were");
  if (history.anchors !== undefined) return history.anchors;
  const { steps } = history;
  const seatBarIn = await seatBarReaderHere(d, 'its anchors were');
  const { seatsInAccountState } = await import('midnight-identity/profile/account-state');
  const fieldsOf = fieldsReaderOf(d, 'its anchors were');
  const landed = anchorsLandedIn(d, steps, seatBarIn);
  const now = batchHoldersIn(d, steps[steps.length - 1]!.state);
  const deployed = accountDeployedIn(d, steps, (state) => seatsInAccountState(state, fieldsOf(state)));
  const read: AnchorsOnChain = {
    landed,
    now,
    seatsNow: seatsNamedBy(d, now.signers),
    deployed,
    vouching: vouchingRunsIn(d, steps, ask.account),
    removals: removalsOnChainIn(d, steps, seatBarIn, ask.account),
    lastRemoval: lastRemovalIn(d, steps)
  };
  history.anchors = read;
  return read;
}

/**
 * Which of the leaves asked about the account records paid, in its newest state at the indexer the wallet names; `false`
 * means only not yet seen there, never owed, and a state that cannot be read is refused.
 */
async function paidLeavesHere(
  d: Pick<WorkerDeps, 'accountPure' | 'accountLedger' | 'runtimeState' | 'historyAt'>,
  ask: {
    readonly account: string;
    readonly indexer: { indexerUri: string; indexerWsUri: string };
    readonly leaves: readonly string[];
  }
): Promise<Record<string, boolean>> {
  const movementOf = d.accountPure.paidMovementOf;
  if (d.accountLedger === undefined || typeof movementOf !== 'function') {
    throw new Error(
      "this device was not given the account's reader, so which payments the account records was not read. Reload the page"
    );
  }
  const leaves = ask.leaves.map((l) => String(l).toLowerCase());
  if (leaves.some((l) => !HEX64.test(l)))
    throw new Error('a payment was asked about by a leaf that is not thirty-two bytes');
  const { steps } = await historyHere(d, ask, 'which payments the account records was');
  const { recordedAt } = await import('./recorded-payments.js');
  const hex = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  const bytes = (h: string): Uint8Array => Uint8Array.from(h.match(/../gu) ?? [], (x) => Number.parseInt(x, 16));
  const latest = steps[steps.length - 1]!.state;
  const paid = await recordedAt(
    { queryContractState: async () => d.runtimeState.deserialize(latest) },
    d.accountLedger,
    String(ask.account),
    leaves.map((l) => hex(movementOf.call(d.accountPure, bytes(l))) as Hex)
  );
  if (paid === null)
    throw new Error(
      'which payments the account records was not read: its latest state at the indexer your wallet names could not be read. Read again.'
    );
  return Object.fromEntries(leaves.map((l, i) => [l, paid[i]!]));
}

/** Every run open now with the signers removed since its raise, read from the account's history (`runsOutrunIn`). */
async function runsOutrunHere(
  d: Pick<WorkerDeps, 'accountPure' | 'accountLedger' | 'runtimeState' | 'historyAt'>,
  ask: { readonly account: string; readonly indexer: { indexerUri: string; indexerWsUri: string } }
): Promise<Record<string, number>> {
  const { steps } = await historyHere(d, ask, 'which runs open on the chain a removal has outrun was');
  return runsOutrunIn(d, steps);
}

/** The seat each invitation's proposal took, worked out once per history read and kept on it (`seatsInvitedIn`). */
async function invitedSeatsHere(
  d: Pick<WorkerDeps, 'accountPure' | 'accountLedger' | 'runtimeState' | 'historyAt' | 'ledger'>,
  ask: {
    readonly account: string;
    readonly indexer: { indexerUri: string; indexerWsUri: string };
    readonly proposals: readonly string[];
  }
): Promise<Record<string, string | null>> {
  const history = await historyHere(d, ask, 'which seat each invitation took on the chain was');
  history.seatings ??= seatingsIn(d, history.steps, ask.account);
  return Object.fromEntries(seatsInvitedIn(history.seatings, ask.proposals));
}

/** The asks answered from the account's history; any other ask is answered elsewhere, so this gives undefined. */
export const accountHistoryAnswered = async (
  d: WorkerDeps,
  _withNetwork: VaultBuilderDeps,
  ask: VaultAsk
): Promise<VaultAnswer | undefined> => {
  switch (ask.ask) {
    case 'anchors-on-chain':
      return { id: ask.id, ok: true, ask: 'anchors-on-chain', ...(await anchorsOnChainHere(d, ask)) };
    case 'paid-leaves':
      return { id: ask.id, ok: true, ask: 'paid-leaves', paid: await paidLeavesHere(d, ask) };
    case 'runs-outrun':
      return { id: ask.id, ok: true, ask: 'runs-outrun', runs: await runsOutrunHere(d, ask) };
    case 'invited-seats':
      return { id: ask.id, ok: true, ask: 'invited-seats', seats: await invitedSeatsHere(d, ask) };
    default:
      return undefined;
  }
};
