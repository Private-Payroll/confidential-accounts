/** Where each proposal stands on the chain, read from the account's history with the account's own ledger reader. */
import { canonicalContractAddress, encodeContractAddress } from '@midnight-ntwrk/compact-runtime';

import type { Ledger } from '../../../contracts/managed/contract/index.js';
import { HEX64 } from '../../../src/midnight/directory-change-shape.js';
import { callsOnTheAccountIn, type RoundOnChain } from './account-calls-read.js';
import { bytesOf, hexOf } from './governance-payload.js';
import type { GovernedCallDeps } from './governed-call-builder.js';

/** One step of the account's history, as the indexer gives it. */
type HistoryStep = {
  readonly kind: string;
  readonly transaction: string;
  readonly state: Uint8Array;
  readonly entryPoint?: string;
  readonly block: { readonly height: number; readonly at: number };
  readonly succeeded: boolean;
  readonly raw?: Uint8Array;
};

/** The steps of one block, and the block's time. */
type Block = { readonly at: number; readonly steps: HistoryStep[] };

type Call = {
  readonly entryPoint: string;
  readonly transaction: string;
  readonly opened?: ReadonlySet<string>;
  readonly closed?: ReadonlySet<string>;
};

/** What a proposal's standing is read from in one state of the account. */
type View = Pick<Ledger, 'approvals' | 'openProposals' | 'approvalCounts' | 'proposalHolds' | 'runWindow'>;

/** The history's steps grouped by block, oldest first. */
function blocksOf(steps: readonly HistoryStep[]): Block[] {
  const blocks: Block[] = [];
  for (const step of steps) {
    const last = blocks[blocks.length - 1];
    if (last !== undefined && last.steps[0]!.block.height === step.block.height) last.steps.push(step);
    else blocks.push({ at: step.block.at, steps: [step] });
  }
  return blocks;
}

const callsIn = (b: Block) => b.steps.filter((x) => x.kind === 'call');

/** Each block's calls that succeeded, read once per block. */
function succeededCallsOf(
  deps: Partial<Pick<GovernedCallDeps, 'ledger'>>,
  account: string | undefined
): (b: Block) => Call[] {
  /* The calls of a block's transactions that succeeded in full: each transaction read once, its calls to the account alone. */
  const succeededIn = (b: Block): Call[] => {
    const read = new Set<string>();
    return callsIn(b)
      .filter((x) => x.succeeded)
      .flatMap((x): Call[] => {
        if (x.raw === undefined) return [{ entryPoint: x.entryPoint ?? '', transaction: x.transaction }];
        if (read.has(x.transaction)) return [];
        read.add(x.transaction);
        if (account === undefined)
          throw new Error(
            'which call raised or closed a proposal was not read: this device was not told whose calls to read. Reload the page'
          );
        return callsOnTheAccountIn(deps, x.raw, account).map((c) => ({ ...c, transaction: x.transaction }));
      });
  };
  const bySucceeded = new Map<Block, Call[]>();
  const succeeded = (b: Block): Call[] => {
    const known = bySucceeded.get(b);
    if (known !== undefined) return known;
    const calls = succeededIn(b);
    bySucceeded.set(b, calls);
    return calls;
  };
  return succeeded;
}

/** The calls of these blocks that failed, by entry point. */
const failedCallsFrom = (blocks: readonly Block[]): string[] =>
  blocks
    .flatMap(callsIn)
    .filter((x) => !x.succeeded)
    .map((x) => x.entryPoint ?? '');

const removalsIn = (v: View, id: Uint8Array): bigint | null =>
  v.proposalHolds.member(id) ? v.proposalHolds.lookup(id).removals : null;

/** Whether signers were removed since the proposal was raised, and how many, by the account's own count where it keeps one. */
function removalsSinceRaised(
  now: View,
  id: Uint8Array,
  removalKey: Uint8Array | undefined
): { outrun: boolean; since: number } {
  const atRaise = removalKey === undefined ? null : removalsIn(now, id);
  const removalsNow = removalKey === undefined ? null : (removalsIn(now, removalKey) ?? 0n);
  const outrun = atRaise !== null && removalsNow !== null && atRaise !== removalsNow;
  const since = outrun && removalsNow! > atRaise! ? Number(removalsNow! - atRaise!) : 0;
  return { outrun, since };
}

/** Whether this seat raised the proposal, by the withdraw key its hold keeps. */
function raisedHereOf(
  now: View,
  id: Uint8Array,
  withdrawKeyHere: ((proposal: Uint8Array) => Uint8Array) | undefined
): { raisedHere?: boolean } {
  const heldKey = now.proposalHolds.member(id) ? now.proposalHolds.lookup(id).withdrawKey : undefined;
  /* A proposal no hold is read for says nothing of who raised it: absent, never read as another seat's. */
  return withdrawKeyHere === undefined || heldKey === undefined
    ? {}
    : { raisedHere: hexOf(heldKey) === hexOf(withdrawKeyHere(id)) };
}

/** The latest time it was held: an identity proposed again after it closed is read from that second time on. */
function heldSpanOf(views: readonly View[], id: Uint8Array): { first: number; gone: number } {
  let first = -1;
  let gone = -1;
  views.forEach((v, i) => {
    const held = v.openProposals.member(id);
    if (held && (first < 0 || gone >= 0)) {
      first = i;
      gone = -1;
    }
    if (!held && first >= 0 && gone < 0) gone = i;
  });
  return { first, gone };
}

/**
 * Where each proposal in `chainIds` stands, from the account's history, each block's state read once with the account's
 * own reader; with `seat`, whether that seat approved it and raised it. Refused when a transaction's bytes cannot be read.
 */
export function roundsOnChainIn(
  deps: Pick<GovernedCallDeps, 'accountPure' | 'accountLedger' | 'runtimeState'> &
    Partial<Pick<GovernedCallDeps, 'ledger'>>,
  steps: readonly HistoryStep[],
  chainIds: readonly string[],
  seat?: { readonly account: string; readonly signingSecret: string },
  account?: string
): ReadonlyMap<string, RoundOnChain> {
  const cleared = deps.accountPure.clearedMark;
  const read = deps.accountLedger;
  if (read === undefined || typeof cleared !== 'function') {
    throw new Error(
      "this device was not given the account's reader, so where its proposals stand on the chain was not read. Reload the page"
    );
  }
  const markerOf = seat === undefined ? undefined : approvalMarkerOf(deps, seat);
  const withdrawKeyHere = seat === undefined ? undefined : withdrawKeyMadeBy(deps, seat);
  /* The account's own count of signers removed, where this device was given where it keeps it. */
  const removalKey = deps.accountPure.removalCountKey?.();
  const viewOf = (state: Uint8Array): View => read(deps.runtimeState.deserialize(state).data);
  /* The indexer gives every step of a block the state after the whole block, so a block is read once, from its last
   * step; which call moved a proposal is read from the transactions' bytes. */
  const blocks = blocksOf(steps);
  const views = blocks.map((b) => viewOf(b.steps[b.steps.length - 1]!.state));
  const succeeded = succeededCallsOf(deps, account);
  const latest = views[views.length - 1];
  const out = new Map<string, RoundOnChain>();
  for (const asked of chainIds) {
    const hex = String(asked).toLowerCase();
    if (!HEX64.test(hex)) throw new Error('a proposal was asked about by an identity that is not thirty-two bytes');
    const id = bytesOf('proposal', hex);
    const mine =
      markerOf === undefined ? {} : { approvedHere: latest !== undefined && latest.approvals.member(markerOf(id)) };
    const { first, gone } = heldSpanOf(views, id);
    if (first < 0) {
      out.set(hex, { held: 'never', approvals: 0, ...mine });
      continue;
    }
    const raised = blocks[first]!;
    const raisedBy = succeeded(raised);
    const opener = raisedBy.find((c) => c.opened?.has(hex));
    const proposes = raisedBy.filter((c) => c.opened === undefined && c.entryPoint === 'propose');
    const txRef = opener?.transaction ?? (proposes.length === 1 ? proposes[0]!.transaction : undefined);
    const base = { raisedAt: raised.at, ...(txRef === undefined ? {} : { txRef }) };
    /* Held: the latest state. Closed: the last state that held it, the one before the block that closed it. */
    const now = views[gone >= 0 ? gone - 1 : views.length - 1]!;
    const approvals = now.approvalCounts.member(id) ? Number(now.approvalCounts.lookup(id)) : 0;
    const needed = now.proposalHolds.member(id) ? Number(now.proposalHolds.lookup(id).needed) : undefined;
    const neededRead = needed === undefined || !Number.isSafeInteger(needed) ? {} : { needed };
    if (gone >= 0) {
      const closing = succeeded(blocks[gone]!);
      const closers = closing.filter((c) => c.closed?.has(hex));
      const named = closers.length > 0 ? closers : closing.filter((c) => c.closed === undefined);
      /* Every call of that block read from its bytes and none took it out: the history and its transactions disagree. */
      if (named.length === 0 && callsIn(blocks[gone]!).every((x) => x.raw !== undefined)) {
        throw new Error(
          "where a proposal stands was not read: the account's history shows it closed in a block where no call read " +
            "from that block's transactions closed it, so how it closed is not known. Read again; if it happens again, the indexer " +
            'your wallet names is serving a history its transactions do not explain'
        );
      }
      out.set(hex, {
        held: 'closed',
        approvals,
        ...neededRead,
        ...base,
        closedBy: [...new Set(named.map((c) => c.entryPoint))],
        ...mine
      });
      continue;
    }
    const failedCalls = failedCallsFrom(blocks.slice(first));
    const { outrun, since } = removalsSinceRaised(now, id, removalKey);
    const window = now.runWindow.member(id) ? Number(now.runWindow.lookup(id).opensAt) : undefined;
    const raisedHere = raisedHereOf(now, id, withdrawKeyHere);
    out.set(hex, {
      held: hexOf(now.openProposals.lookup(id)) === hexOf(cleared()) ? 'cleared' : 'open',
      approvals,
      ...base,
      ...(failedCalls.length === 0 ? {} : { failedCalls }),
      ...neededRead,
      ...(window === undefined || !Number.isSafeInteger(window) ? {} : { opensAt: window }),
      ...(outrun ? { outrun: true as const } : {}),
      ...(since > 0 && Number.isSafeInteger(since) ? { removals: since } : {}),
      ...mine,
      ...raisedHere
    });
  }
  return out;
}

/** A seat's account address and signing secret as the bytes the account's derivations take. */
function seatBytesOf(seat: { readonly account: string; readonly signingSecret: string }): {
  readonly account: Uint8Array;
  readonly secret: Uint8Array;
} {
  return {
    account: encodeContractAddress(canonicalContractAddress(seat.account)),
    secret: bytesOf('signing secret', String(seat.signingSecret).toLowerCase())
  };
}

/**
 * One seat's approval marker in one account, made with the account's own `approvalNullifierOf`; refused where it lacks it.
 */
export function approvalMarkerOf(
  deps: Pick<GovernedCallDeps, 'accountPure'>,
  seat: { readonly account: string; readonly signingSecret: string }
): (proposal: Uint8Array) => Uint8Array {
  const derive = deps.accountPure.approvalNullifierOf;
  if (typeof derive !== 'function') {
    throw new Error(
      "this device was not given the account's function for an approval, so whether your approval is already counted was not read. Reload the page"
    );
  }
  const { account, secret } = seatBytesOf(seat);
  return (proposal) => derive.call(deps.accountPure, secret, account, proposal);
}

/**
 * The withdraw key one seat makes for a proposal, with the account's own derivations; undefined where it lacks them.
 */
function withdrawKeyMadeBy(
  deps: Pick<GovernedCallDeps, 'accountPure'>,
  seat: { readonly account: string; readonly signingSecret: string }
): ((proposal: Uint8Array) => Uint8Array) | undefined {
  const { withdrawSecretOf, withdrawKeyOf } = deps.accountPure;
  if (typeof withdrawSecretOf !== 'function' || typeof withdrawKeyOf !== 'function') return undefined;
  const { account, secret } = seatBytesOf(seat);
  return (proposal) =>
    withdrawKeyOf.call(deps.accountPure, withdrawSecretOf.call(deps.accountPure, secret, account, proposal));
}
