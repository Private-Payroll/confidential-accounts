/** Where each proposal stands on the chain, read from the account's history with the account's own ledger reader. */
import { canonicalContractAddress, encodeContractAddress } from '@midnight-ntwrk/compact-runtime';
import { type Ledger, ProposalKind } from 'vaults-contracts/account';

import { bytesOf, toHex } from '../core/crypto.js';
import { headInState } from './account-anchors-read.js';
import { appliedAtAll, callsOnTheAccountIn, type RoundOnChain } from './account-calls-read.js';
import type { AccountFunctions } from './account-functions.js';
import type { ContractHistoryEntry } from './contract-history.js';
import { HEX64 } from './directory-change-shape.js';
import { governanceMayBePastDeadline } from './proposal-past-its-time.js';

/** One step of the account's history, as the indexer gives it. */
type HistoryStep = Omit<ContractHistoryEntry, 'kind'> & { readonly kind: string };

/** The steps of one block, and the block's time. */
type Block = { readonly at: number; readonly steps: HistoryStep[] };

type Call = {
  readonly entryPoint: string;
  readonly transaction: string;
  readonly opened?: ReadonlySet<string>;
  readonly closed?: ReadonlySet<string>;
  readonly unseated?: ReadonlySet<string>;
  readonly marked?: ReadonlySet<string>;
  readonly cutShort?: true;
};

/** What a proposal's standing is read from in one state of the account. */
type View = Pick<Ledger, 'approvals' | 'proposals' | 'proposalState' | 'approvalCounts' | 'removals'>;

const lastStateOf = (b: Block): Uint8Array => b.steps[b.steps.length - 1]!.state;

/** The anchored head and the seat bar the account held at the end of block `b`. */
function heldAtTheEndOf(
  deps: Pick<AccountFunctions, 'accountPure' | 'accountLedger' | 'runtimeState'>,
  b: Block,
  seatBarIn: (state: Uint8Array) => number
): { readonly head: string; readonly seatBar: number } {
  const state = lastStateOf(b);
  const seatBar = seatBarIn(state);
  if (!Number.isSafeInteger(seatBar) || seatBar < 1)
    throw new Error("the approvals a change of who is seated needs could not be read from the account's state");
  return { head: headInState(deps, state).head, seatBar };
}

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

/** Each block's calls that applied, read once per block. */
function appliedCallsOf(
  deps: Partial<Pick<AccountFunctions, 'ledger'>>,
  account: string | undefined
): (b: Block) => Call[] {
  /* Each transaction is read once, and only its calls to the account. */
  const appliedIn = (b: Block): Call[] => {
    const read = new Set<string>();
    return callsIn(b)
      .filter(appliedAtAll)
      .flatMap((x): Call[] => {
        if (x.raw === undefined) return [{ entryPoint: x.entryPoint ?? '', transaction: x.transaction }];
        if (read.has(x.transaction)) return [];
        read.add(x.transaction);
        if (account === undefined)
          throw new Error(
            'which call raised or closed a proposal was not read: this device was not told whose calls to read. Reload the page'
          );
        return callsOnTheAccountIn(deps, x.raw, account, x.parts).map((c) => ({ ...c, transaction: x.transaction }));
      });
  };
  const byBlock = new Map<Block, Call[]>();
  return (b) => {
    const known = byBlock.get(b);
    if (known !== undefined) return known;
    const calls = appliedIn(b);
    byBlock.set(b, calls);
    return calls;
  };
}

/** The calls of these blocks whose transactions did not succeed in full, by entry point. */
const failedCallsFrom = (blocks: readonly Block[]): string[] =>
  blocks
    .flatMap(callsIn)
    .filter((x) => !x.succeeded)
    .map((x) => x.entryPoint ?? '');

/**
 * The circuits of `block` that took proposal `hex` out; if no read call did, every unread call of it; none if nothing
 * read explains it, which is told as such and stops no other answer.
 */
function closedByIn(block: Block, applied: (b: Block) => Call[], hex: string): string[] {
  const closing = applied(block);
  const closers = closing.filter((c) => c.closed?.has(hex));
  const named = closers.length > 0 ? closers : closing.filter((c) => c.closed === undefined);
  return [...new Set(named.map((c) => c.entryPoint))];
}

/** Whether signers were removed since the proposal was raised, and how many, by the account's own count. */
function removalsSinceRaised(now: View, id: Uint8Array): { outrun: boolean; since: number } {
  const atRaise = now.proposals.lookup(id).removals;
  const outrun = atRaise !== now.removals;
  const since = outrun && now.removals > atRaise ? Number(now.removals - atRaise) : 0;
  return { outrun, since };
}

/** Whether this seat raised the proposal, by the withdraw key its hold keeps. */
function raisedHereOf(
  now: View,
  id: Uint8Array,
  withdrawKeyHere: ((proposal: Uint8Array) => Uint8Array) | undefined
): { raisedHere?: boolean } {
  const heldKey = now.proposals.lookup(id).withdrawKey;
  return withdrawKeyHere === undefined ? {} : { raisedHere: toHex(heldKey) === toHex(withdrawKeyHere(id)) };
}

/** The latest time it was held: an identity proposed again after it closed is read from that second time on. */
function heldSpanOf(views: readonly View[], id: Uint8Array): { first: number; gone: number } {
  let first = -1;
  let gone = -1;
  views.forEach((v, i) => {
    const held = v.proposals.member(id);
    if (held && (first < 0 || gone >= 0)) {
      first = i;
      gone = -1;
    }
    if (!held && first >= 0 && gone < 0) gone = i;
  });
  return { first, gone };
}

/**
 * Where each proposal in `chainIds` stands, from the account's history read once per block; with `seat`, whether that
 * seat approved and raised it; with `seatBarIn`, a company change's `atRaise`. Refused when a transaction is unread.
 */
export function roundsOnChainIn(
  deps: Pick<AccountFunctions, 'accountPure' | 'accountLedger' | 'runtimeState'> &
    Partial<Pick<AccountFunctions, 'ledger' | 'now'>>,
  steps: readonly HistoryStep[],
  chainIds: readonly string[],
  seat?: { readonly account: string; readonly signingSecret: string },
  account?: string,
  seatBarIn?: (state: Uint8Array) => number
): ReadonlyMap<string, RoundOnChain> {
  const read = deps.accountLedger;
  if (read === undefined) {
    throw new Error(
      "this device was not given the account's reader, so where its proposals stand on the chain was not read. Reload the page"
    );
  }
  const markerOf = seat === undefined ? undefined : approvalMarkerOf(deps, seat);
  const withdrawKeyHere = seat === undefined ? undefined : withdrawKeyMadeBy(deps, seat);
  const viewOf = (state: Uint8Array): View => read(deps.runtimeState.deserialize(state).data);
  /* The indexer gives every step of a block the state after the whole block, so a block is read once, from its last
   * step; which call moved a proposal is read from the transactions' bytes. */
  const blocks = blocksOf(steps);
  const views = blocks.map((b) => viewOf(b.steps[b.steps.length - 1]!.state));
  const applied = appliedCallsOf(deps, account);
  const out = new Map<string, RoundOnChain>();
  for (const asked of chainIds) {
    const hex = String(asked).toLowerCase();
    if (!HEX64.test(hex)) throw new Error('a proposal was asked about by an identity that is not thirty-two bytes');
    const id = bytesOf('proposal', hex);
    const { first, gone } = heldSpanOf(views, id);
    if (first < 0) {
      out.set(hex, { held: 'never', approvals: 0, ...(markerOf === undefined ? {} : { approvedHere: false }) });
      continue;
    }
    const raised = blocks[first]!;
    const raisedBy = applied(raised);
    const opener = raisedBy.find((c) => c.opened?.has(hex));
    const proposes = raisedBy.filter((c) => c.opened === undefined && c.entryPoint === 'propose');
    const txRef = opener?.transaction ?? (proposes.length === 1 ? proposes[0]!.transaction : undefined);
    const base = { raisedAt: raised.at, ...(txRef === undefined ? {} : { txRef }) };
    /* Held: the latest state. Closed: the last state that held it, the one before the block that closed it. */
    const now = views[gone >= 0 ? gone - 1 : views.length - 1]!;
    /* A proposal's approvals leave the chain with it, so whether this seat approved is read where it was last held. */
    const mine = markerOf === undefined ? {} : { approvedHere: now.approvals.lookup(id).member(markerOf(id)) };
    const record = now.proposals.lookup(id);
    const approvals = Number(now.approvalCounts.lookup(id).read());
    const needed = Number(record.needed);
    const neededRead = {
      ...(Number.isSafeInteger(needed) ? { needed } : {}),
      ...(record.kind !== ProposalKind.governance || seatBarIn === undefined
        ? {}
        : { atRaise: heldAtTheEndOf(deps, raised, seatBarIn) })
    };
    if (gone >= 0) {
      out.set(hex, {
        held: 'closed',
        approvals,
        ...neededRead,
        ...base,
        closedBy: closedByIn(blocks[gone]!, applied, hex),
        ...mine
      });
      continue;
    }
    const failedCalls = failedCallsFrom(blocks.slice(first));
    const { outrun, since } = removalsSinceRaised(now, id);
    const isRun = record.kind === ProposalKind.run;
    const window = isRun ? Number(record.window.opensAt) : undefined;
    const raisedHere = raisedHereOf(now, id, withdrawKeyHere);
    const expired = governanceMayBePastDeadline(record, BigInt(Math.floor((deps.now ?? Date.now)() / 1000)));
    out.set(hex, {
      held: isRun && now.proposalState.lookup(id).charged ? 'cleared' : 'open',
      approvals,
      ...base,
      ...(failedCalls.length === 0 ? {} : { failedCalls }),
      ...neededRead,
      ...(window === undefined || !Number.isSafeInteger(window) ? {} : { opensAt: window }),
      ...(outrun ? { outrun: true as const } : {}),
      ...(expired ? { expired: true as const } : {}),
      ...(since > 0 && Number.isSafeInteger(since) ? { removals: since } : {}),
      ...mine,
      ...raisedHere
    });
  }
  return out;
}

/**
 * One removal the account carried for a seat: the proposal it closed, and the anchored head and the seat bar the account
 * held at the end of the block that raised it.
 */
export interface RemovalOnChain {
  readonly proposal: string;
  readonly head: string;
  readonly seatBar: number;
}

const CARRYING_A_REMOVAL: ReadonlySet<string> = new Set(['removeSignerAndSetThreshold', 'reseatSigner']);

/**
 * Every removal the account carried, by the seat it removed, oldest first, read per call: the call that removed a seat
 * and wrote its retirement mark names the removal it closed, raised in the first block of the span that held it up to then.
 * @throws when a carrying call's bytes are not served, or it removed, marked or closed other than one seat and its proposal
 */
export function removalsOnChainIn(
  deps: Pick<AccountFunctions, 'accountPure' | 'accountLedger' | 'runtimeState'> &
    Partial<Pick<AccountFunctions, 'ledger'>>,
  steps: readonly HistoryStep[],
  seatBarIn: (state: Uint8Array) => number,
  account: string
): Readonly<Record<string, readonly RemovalOnChain[]>> {
  const read = deps.accountLedger;
  const keyOf = deps.accountPure.retiredSeatKeyOf;
  if (read === undefined || keyOf === undefined) {
    throw new Error(
      "this device was not given the account's reader, so the removals it carried were not read. Reload the page"
    );
  }
  const notRead = (why: string): Error =>
    new Error(`the removals the account carried were not read: ${why}. Read again`);
  const out: Record<string, RemovalOnChain[]> = {};
  const blocks = blocksOf(steps);
  const views = blocks.map((b) => read(deps.runtimeState.deserialize(lastStateOf(b)).data));
  const applied = appliedCallsOf(deps, account);
  blocks.forEach((b, carry) => {
    for (const call of applied(b).filter((c) => CARRYING_A_REMOVAL.has(c.entryPoint))) {
      /* One whose removing part did not apply, or is not shown to have, removed nobody and is no removal. */
      if (call.cutShort === true && call.unseated?.size === 0) continue;
      if (call.unseated === undefined || call.marked === undefined || call.closed === undefined)
        throw notRead("a carrying call's transaction was not served with it");
      const [seat, ...more] = call.unseated;
      if (seat === undefined || more.length > 0)
        throw notRead('a call that carried a removal removed other than one seat');
      if (!call.marked.has(toHex(keyOf.call(deps.accountPure, bytesOf('seat', seat)))))
        throw notRead("a call that removed a seat did not write that seat's retirement mark");
      if (call.closed.size !== 1) throw notRead('a call that retired a seat closed other than one proposal');
      const proposal = [...call.closed][0]!;
      const { first, gone } = heldSpanOf(views.slice(0, carry), bytesOf('proposal', proposal));
      const raised = blocks[first >= 0 && gone < 0 ? first : carry]!;
      (out[seat] ??= []).push({ proposal, ...heldAtTheEndOf(deps, raised, seatBarIn) });
    }
  });
  return out;
}

/**
 * The time of the block the account's own count of removals last rose in, or null while it never has: read from the states,
 * so a removal that no call served explains is counted all the same.
 */
export function lastRemovalIn(
  deps: Pick<AccountFunctions, 'accountLedger' | 'runtimeState'>,
  steps: readonly HistoryStep[]
): number | null {
  const read = deps.accountLedger;
  if (read === undefined)
    throw new Error(
      "this device was not given the account's reader, so when a signer was last removed was not read. Reload the page"
    );
  let counted = 0n;
  let last: number | null = null;
  for (const block of blocksOf(steps)) {
    const { removals } = read(deps.runtimeState.deserialize(lastStateOf(block)).data);
    if (removals > counted) last = block.at;
    counted = removals;
  }
  return last;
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
  deps: Pick<AccountFunctions, 'accountPure'>,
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
  deps: Pick<AccountFunctions, 'accountPure'>,
  seat: { readonly account: string; readonly signingSecret: string }
): ((proposal: Uint8Array) => Uint8Array) | undefined {
  const { withdrawSecretOf, withdrawKeyOf } = deps.accountPure;
  if (typeof withdrawSecretOf !== 'function' || typeof withdrawKeyOf !== 'function') return undefined;
  const { account, secret } = seatBytesOf(seat);
  return (proposal) =>
    withdrawKeyOf.call(deps.accountPure, withdrawSecretOf.call(deps.accountPure, secret, account, proposal));
}
