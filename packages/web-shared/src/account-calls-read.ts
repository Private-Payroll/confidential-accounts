/**
 * The calls to the company account read from its transactions: which circuit each ran and which proposals it raised or
 * closed, the runs whose approvals vouch for their records, and the runs a removal has outrun.
 */
import type {
  AlignedValue,
  Bindingish,
  ContractCall,
  Op,
  Proofish,
  Signaturish,
  Transaction
} from '@midnightntwrk/ledger-v9';
import { SIGNER_LEAVES_FIELD } from 'midnight-identity/profile/account-state';

import type { Hex } from '../../../src/core/crypto.js';
import { vouchedFreshOf, vouchedRefusal } from '../../../src/midnight/record-tree.js';
import { NO_LEG } from '../../../src/midnight/spending-policy-record.js';
import { OPEN_PROPOSALS_FIELD } from './account-anchors-read.js';
import { bytesOf, hexOf } from './governance-payload.js';
import type { GovernedCallDeps } from './governed-call-builder.js';

/**
 * One call to the account as its transaction carries it: the circuit, the proposals it raised (found not open by its own
 * check, then written) and closed, and the signer leaves it seated; writing over an open proposal raises nothing.
 */
export interface CallOnTheAccount {
  readonly entryPoint: string;
  readonly opened: ReadonlySet<string>;
  readonly closed: ReadonlySet<string>;
  readonly seated: ReadonlySet<string>;
}

type AccountOp = Op<AlignedValue>;

/* The bytes of an aligned value of one atom, or null for any other shape. The ledger drops an atom's trailing zero bytes. */
const atomOf = (v: AlignedValue): Uint8Array | null => (v.value.length === 1 ? v.value[0]! : null);
/* Whether `op` indexes one field of the account's public state: to write it (`pushPath`), or to read it. */
const isFieldOfTheAccount = (op: AccountOp | undefined, writing: boolean, at: number): boolean => {
  if (typeof op !== 'object' || !('idx' in op) || op.idx.pushPath !== writing || op.idx.path.length !== 1) return false;
  const key = op.idx.path[0]!;
  const field = key.tag === 'value' ? atomOf(key.value) : null;
  return field !== null && field.length <= 1 && (field[0] ?? 0) === at;
};
const isOpenProposalsField = (op: AccountOp | undefined, writing: boolean): boolean =>
  isFieldOfTheAccount(op, writing, OPEN_PROPOSALS_FIELD);
const proposalKeyOf = (op: AccountOp | undefined): string | null => {
  if (typeof op !== 'object' || !('push' in op) || op.push.storage || op.push.value.tag !== 'cell') return null;
  const bytes = atomOf(op.push.value.content);
  if (bytes === null || bytes.length > 32) return null;
  const whole = new Uint8Array(32);
  whole.set(bytes);
  return hexOf(whole);
};
const opIs = (op: AccountOp | undefined, name: 'push' | 'ins' | 'rem'): boolean => typeof op === 'object' && name in op;
/* The answer a call's `member` check took from the chain, as the transaction carries it: true, false, or null when not one. */
const memberAnswerOf = (op: AccountOp | undefined): boolean | null => {
  const bytes = typeof op === 'object' && 'popeq' in op ? atomOf(op.popeq.result) : null;
  return bytes === null || bytes.length > 1 ? null : (bytes[0] ?? 0) === 1;
};

/** A transaction as the ledger reads it, whatever its signing, proving and binding. */
type TransactionRead = Pick<Transaction<Signaturish, Proofish, Bindingish>, 'intents'>;

/** What a call is read with: the ledger's reader of a transaction as the chain holds it, signed, proved and bound. */
interface TransactionReader {
  readonly Transaction: {
    deserialize(s: 'signature', p: 'proof', b: 'binding', raw: Uint8Array): TransactionRead;
  };
}

/** The circuit a call ran, by name. */
const entryPointOf = (call: ContractCall<Proofish>): string =>
  typeof call.entryPoint === 'string' ? call.entryPoint : new TextDecoder().decode(call.entryPoint);

/** What one call to the account did, read from its operations; the guaranteed part runs before the fallible. */
const callOnTheAccount = (call: ContractCall<Proofish>): CallOnTheAccount => {
  const opened = new Set<string>();
  const closed = new Set<string>();
  const seated = new Set<string>();
  /* The identities this call found not open, by its own membership check. */
  const notOpen = new Set<string>();
  for (const part of [call.guaranteedTranscript, call.fallibleTranscript]) {
    const program = part?.program ?? [];
    program.forEach((op, i) => {
      if (isFieldOfTheAccount(op, true, SIGNER_LEAVES_FIELD)) {
        const leaf = proposalKeyOf(program[i + 1]);
        if (leaf !== null && opIs(program[i + 2], 'push') && opIs(program[i + 3], 'ins')) seated.add(leaf);
        return;
      }
      const reading = isOpenProposalsField(op, false);
      if (!reading && !isOpenProposalsField(op, true)) return;
      const id = proposalKeyOf(program[i + 1]);
      if (id === null) return;
      if (reading) {
        if (program[i + 2] === 'member' && memberAnswerOf(program[i + 3]) === false) notOpen.add(id);
      } else if (opIs(program[i + 2], 'rem')) closed.add(id);
      else if (opIs(program[i + 2], 'push') && opIs(program[i + 3], 'ins') && notOpen.has(id)) opened.add(id);
    });
  }
  return { entryPoint: entryPointOf(call), opened, closed, seated };
};

/**
 * The calls to the account in one transaction, read from its bytes as the chain holds them, in segment order; refused
 * when the bytes are not such a transaction or it holds no parts.
 */
export function callsOnTheAccountIn(
  deps: { readonly ledger?: TransactionReader },
  raw: Uint8Array,
  account: string
): CallOnTheAccount[] {
  const here = String(account).toLowerCase().replace(/^0x/u, '');
  if (deps.ledger === undefined)
    throw new Error(
      'this device was not given the ledger, so which call raised or closed a proposal was not read. Reload the page'
    );
  let tx: TransactionRead;
  try {
    tx = deps.ledger.Transaction.deserialize('signature', 'proof', 'binding', raw);
  } catch (cause) {
    throw new Error(
      "a transaction in the account's history could not be read, so which call raised or closed a proposal is not known. Read again",
      { cause }
    );
  }
  if (tx.intents === undefined)
    throw new Error("a transaction in the account's history holds no parts this device can read. Read again");
  return [...tx.intents]
    .sort(([a], [b]) => a - b)
    .flatMap(([, intent]) => intent.actions)
    .filter((a): a is ContractCall<Proofish> => 'entryPoint' in a && String(a.address).toLowerCase() === here)
    .map(callOnTheAccount);
}

/**
 * Where one proposal stands on the chain, as the account's history at the indexer the person's own wallet names shows
 * it; a call is named only from a transaction that succeeded in full.
 */
export interface RoundOnChain {
  /** Open, cleared to its period, closed once no longer held, or never seen held (the chain cannot tell why). */
  readonly held: 'open' | 'cleared' | 'closed' | 'never';
  /** The account's count of approvals now; once closed, in the last state that held it; 0 when never held. */
  readonly approvals: number;
  /** When the first block whose state held it was made, in milliseconds. */
  readonly raisedAt?: number;
  /** The transaction of the call that raised it, read from that call's own operations. */
  readonly txRef?: string;
  /** The circuit that took it out of the open proposals, or every unread call of that block where none was read doing so. */
  readonly closedBy?: readonly string[];
  /** While held: the circuits of every call that landed without succeeding in full since it was raised. */
  readonly failedCalls?: readonly string[];
  /** The approvals its hold says it needed when it was raised; the account carries it out only at least at this many. */
  readonly needed?: number;
  /** A run's: the time, in seconds, from which the account lets it be paid; before it, any signer may still withdraw it. */
  readonly opensAt?: number;
  /**
   * Open, and a signer was removed or replaced since it was raised: a change to the company is then raised again, a run
   * carried out at one more approval for each removal.
   */
  readonly outrun?: true;
  /**
   * How many signers were removed or replaced since it was raised, when any were: a run is charged or paid only at its
   * hold's `needed` (or its vault's bar now, if higher) plus this many.
   */
  readonly removals?: number;
  /** Asked with a seat: the account's latest state holds that seat's approval marker for it. The account then refuses the seat's approve. */
  readonly approvedHere?: boolean;
  /** Asked with a seat, while held: its hold carries the withdraw key that seat makes, so that seat raised it. */
  readonly raisedHere?: boolean;
}

/**
 * Every account circuit that closes a proposal, so a block holding any beside a seating is never read as the seating's;
 * checked against the contract's source by a test.
 */
export const PROPOSAL_CLOSING_CIRCUITS: readonly string[] = Object.freeze([
  'adopt',
  'approveVaultChange',
  'cancel',
  'closeExpiredRun',
  'recoverAnchor',
  'removeSignerAndSetThreshold',
  'reseatSigner',
  'retireVault',
  'sealPayKey',
  'seatInvited',
  'setPolicy',
  'setPolicyBar',
  'setThreshold',
  'setVaultThreshold'
]);

export interface VouchedRunOnTheWire {
  readonly root: string;
  readonly payees: string;
  readonly opensAt: string;
  readonly closesAt: string;
  readonly required: string;
  readonly vault: string;
  readonly head: string;
  readonly r: string;
}

/**
 * The identity on chain a leg's run would have, raised over the head it seals, by the account's own functions; a device
 * that finds it is the run's own knows its approvers approved that head. Null for a run of no vault.
 */
export function vouchedRunIdentityOf(
  deps: Pick<GovernedCallDeps, 'accountPure'>,
  run: VouchedRunOnTheWire
): string | null {
  const P = deps.accountPure;
  if (P.retrySaltOf === undefined)
    throw new Error("this device was not given the account's functions a run's salt is made with. Reload the page");
  const whole = (what: string, v: string): bigint => {
    if (!/^(0|[1-9][0-9]*)$/u.test(String(v))) throw new Error(`a vouching run's ${what} is not a whole number`);
    return BigInt(v);
  };
  if (vouchedRefusal({ head: run.head, r: run.r }) !== null) return null;
  const vault = bytesOf('vault', String(run.vault).toLowerCase());
  if (hexOf(vault) === hexOf(P.noVault())) return null;
  const payload = P.runPayload(
    bytesOf('run root', String(run.root).toLowerCase()),
    whole('payee count', run.payees),
    whole('window', run.opensAt),
    whole('window', run.closesAt),
    whole('approvals', run.required)
  );
  const salt = P.retrySaltOf(
    NO_LEG(),
    bytesOf('fresh', vouchedFreshOf(run.head.toLowerCase() as Hex, run.r.toLowerCase() as Hex))
  );
  return hexOf(P.proposalIdOf(payload, vault, salt));
}

/** A payroll run that vouches for the head its raiser sealed: its identity on chain, and the block of the last state showing it paid or charged. */
export interface VouchingRun {
  readonly chainId: string;
  readonly height: number;
  readonly at: number;
}

/**
 * Every run whose approvals vouch for what it was raised over, oldest first: charged or paid, kept only where the last
 * state showing it so counts the approvals the account's `runApprovalsNeeded` gives for it.
 */
export function vouchingRunsIn(
  deps: Pick<GovernedCallDeps, 'accountPure' | 'accountLedger' | 'runtimeState'>,
  steps: readonly { readonly state: Uint8Array; readonly block: { readonly height: number; readonly at: number } }[]
): VouchingRun[] {
  const P = deps.accountPure;
  if (
    deps.accountLedger === undefined ||
    P.clearedMark === undefined ||
    P.paidFromMark === undefined ||
    P.removalCountKey === undefined ||
    P.runApprovalsNeeded === undefined
  ) {
    throw new Error(
      "this device was not given the account's reader, so which runs vouch for the company's records was not read. Reload the page"
    );
  }
  const cleared = hexOf(P.clearedMark());
  const paidFrom = hexOf(P.paidFromMark());
  const removalKey = P.removalCountKey();
  const neededFor = P.runApprovalsNeeded;
  /* The last state showing each run marked, and whether it counted enough approvals then. */
  const last = new Map<string, { readonly vouches: boolean; readonly height: number; readonly at: number }>();
  let height = Number.NaN;
  for (const step of steps) {
    /* One state per block: every step of a block shows the state after the whole block. */
    if (step.block.height === height) continue;
    height = step.block.height;
    const view = deps.accountLedger(deps.runtimeState.deserialize(step.state).data);
    const removals = view.proposalHolds.member(removalKey)
      ? BigInt(view.proposalHolds.lookup(removalKey).removals)
      : 0n;
    for (const [id, change] of view.openProposals) {
      const hold = view.proposalHolds.member(id) ? view.proposalHolds.lookup(id) : null;
      const marked = hexOf(change) === cleared || (hold !== null && hexOf(hold.runHold.placedBy) === paidFrom);
      if (!marked) continue;
      const approvals = view.approvalCounts.member(id) ? BigInt(view.approvalCounts.lookup(id)) : 0n;
      const vouches =
        hold !== null &&
        approvals >= BigInt(neededFor(BigInt(hold.needed), BigInt(view.threshold), removals, BigInt(hold.removals)));
      last.set(hexOf(id), { vouches, height: step.block.height, at: step.block.at });
    }
  }
  return [...last]
    .filter(([, l]) => l.vouches)
    .map(([chainId, l]) => ({ chainId, height: l.height, at: l.at }))
    .sort((a, b) => a.height - b.height);
}

/**
 * Every run open now by its identity on chain, with the signers removed or replaced since it was raised, read from the
 * newest state of the account's history, never from a list the service or the records give.
 */
export function runsOutrunIn(
  deps: Pick<GovernedCallDeps, 'accountPure' | 'accountLedger' | 'runtimeState'>,
  steps: readonly { readonly state: Uint8Array }[]
): Record<string, number> {
  const removalKey = deps.accountPure.removalCountKey?.();
  if (deps.accountLedger === undefined || removalKey === undefined) {
    throw new Error(
      "this device was not given the account's reader, so the runs open on the chain were not read. Reload the page"
    );
  }
  const newest = steps[steps.length - 1];
  if (newest === undefined) return {};
  const view = deps.accountLedger(deps.runtimeState.deserialize(newest.state).data);
  const now = view.proposalHolds.member(removalKey) ? BigInt(view.proposalHolds.lookup(removalKey).removals) : 0n;
  const out: Record<string, number> = {};
  for (const [id] of view.openProposals) {
    if (!view.runWindow.member(id) || !view.proposalHolds.member(id)) continue;
    const since = now - BigInt(view.proposalHolds.lookup(id).removals);
    if (since >= 0n && since <= BigInt(Number.MAX_SAFE_INTEGER)) out[hexOf(id)] = Number(since);
  }
  return out;
}
