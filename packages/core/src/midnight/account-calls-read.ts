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
import ACCOUNT_INFO from 'vaults-contracts/account/contract-info.json' with { type: 'json' };

import { bytesOf, type Hex, toHex } from '../core/crypto.js';
import type { AccountFunctions } from './account-functions.js';
import { fieldAt, fieldPathsOf } from './ledger-field-paths.js';
import { partApplied, type PartResult } from './part-results.js';
import { vouchedFreshOf, vouchedRefusal } from './record-tree.js';
import { NO_LEG } from './spending-policy-record.js';

/**
 * One call to the account as its transaction carries it: its circuit, the proposals it raised (checked not open, then
 * written) and closed, the signer leaves it seated and removed, and the keys it wrote in `signerRoles`.
 */
export interface CallOnTheAccount {
  readonly entryPoint: string;
  readonly opened: ReadonlySet<string>;
  readonly closed: ReadonlySet<string>;
  readonly seated: ReadonlySet<string>;
  readonly unseated: ReadonlySet<string>;
  readonly marked: ReadonlySet<string>;
  /** The part after its guaranteed one did not apply, or no result of it is served: nothing of that part is read here. */
  readonly cutShort?: true;
}

type AccountOp = Op<AlignedValue>;

/* The bytes of an aligned value of one atom, or null for any other shape. The ledger drops an atom's trailing zero bytes. */
const atomOf = (v: AlignedValue): Uint8Array | null => (v.value.length === 1 ? v.value[0]! : null);
/* Every field of the compiled account, by the path its contract-info gives it. */
const ACCOUNT_FIELDS = fieldPathsOf(ACCOUNT_INFO);

/* The steps of an operation's path that lead to a ledger field; they end where a map's key begins. */
const stepsOf = (op: Extract<AccountOp, { idx: unknown }>): number[] => {
  const steps: number[] = [];
  for (const key of op.idx.path) {
    const step = key.tag === 'value' ? atomOf(key.value) : null;
    if (step === null || step.length > 1) break;
    steps.push(step[0] ?? 0);
  }
  return steps;
};

// The ledger field an operation selects from the state's root, or null. A write right after a `swap` belongs to the
// call's context. Throws for a path that leads to no field, so it is never read as another field's.
const fieldSelectedBy = (program: readonly AccountOp[], i: number, writing: boolean): string | null => {
  const op = program[i];
  if (typeof op !== 'object' || !('idx' in op) || op.idx.pushPath !== writing) return null;
  const before = program[i - 1];
  const fromTheRoot = writing
    ? typeof before !== 'object' || !('idx' in before || 'swap' in before)
    : typeof before === 'object' && 'dup' in before && before.dup.n === 0;
  return fromTheRoot ? (fieldAt(ACCOUNT_FIELDS, stepsOf(op))?.name ?? null) : null;
};
const proposalKeyOf = (op: AccountOp | undefined): string | null => {
  if (typeof op !== 'object' || !('push' in op) || op.push.storage || op.push.value.tag !== 'cell') return null;
  const bytes = atomOf(op.push.value.content);
  if (bytes === null || bytes.length > 32) return null;
  const whole = new Uint8Array(32);
  whole.set(bytes);
  return toHex(whole);
};
const opIs = (op: AccountOp | undefined, name: 'push' | 'ins' | 'rem'): boolean => typeof op === 'object' && name in op;
/*
 * The chain's answer to a call's `member` check, as the transaction carries it: true or false, or null when this is no
 * such answer.
 */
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
const callOnTheAccount = (call: ContractCall<Proofish>, fallibleApplied: boolean): CallOnTheAccount => {
  const opened = new Set<string>();
  const closed = new Set<string>();
  const seated = new Set<string>();
  const unseated = new Set<string>();
  const marked = new Set<string>();
  /* The identities this call found not open, by its own membership check. */
  const notOpen = new Set<string>();
  for (const part of [call.guaranteedTranscript, fallibleApplied ? call.fallibleTranscript : undefined]) {
    const program = part?.program ?? [];
    program.forEach((_, i) => {
      const written = fieldSelectedBy(program, i, true);
      if (written === 'signerLeaves' || written === 'signerRoles') {
        const key = proposalKeyOf(program[i + 1]);
        if (key !== null && opIs(program[i + 2], 'push') && opIs(program[i + 3], 'ins'))
          (written === 'signerLeaves' ? seated : marked).add(key);
        else if (key !== null && written === 'signerLeaves' && opIs(program[i + 2], 'rem')) unseated.add(key);
        return;
      }
      const reading = fieldSelectedBy(program, i, false) === 'proposals';
      if (!reading && written !== 'proposals') return;
      const id = proposalKeyOf(program[i + 1]);
      if (id === null) return;
      if (reading) {
        if (program[i + 2] === 'member' && memberAnswerOf(program[i + 3]) === false) notOpen.add(id);
      } else if (opIs(program[i + 2], 'rem')) closed.add(id);
      else if (opIs(program[i + 2], 'push') && opIs(program[i + 3], 'ins') && notOpen.has(id)) opened.add(id);
    });
  }
  const isCut = !fallibleApplied && call.fallibleTranscript !== undefined;
  return {
    entryPoint: entryPointOf(call),
    opened,
    closed,
    seated,
    unseated,
    marked,
    ...(isCut ? { cutShort: true as const } : {})
  };
};

/**
 * The calls to the account in one transaction the ledger read already, in segment order.
 * @param parts Of a transaction applied only in part, the results served; absent, each call is read whole.
 */
export const callsOnTheAccountOf = (
  tx: TransactionRead,
  account: string,
  parts?: readonly PartResult[]
): CallOnTheAccount[] =>
  [...(tx.intents ?? [])]
    .sort(([a], [b]) => a - b)
    .flatMap(([segment, intent]) =>
      intent.actions
        .filter(
          (a): a is ContractCall<Proofish> =>
            'entryPoint' in a && String(a.address).toLowerCase() === account.toLowerCase().replace(/^0x/u, '')
        )
        .map((call) => callOnTheAccount(call, parts === undefined || partApplied(parts, segment) === true))
    );

/**
 * The calls to the account in one transaction, read from its bytes as the chain holds them, in segment order; refused
 * when the bytes are not such a transaction or it holds no parts.
 * @param parts Of a transaction applied only in part, the results served: what did not apply is not read.
 */
export function callsOnTheAccountIn(
  deps: { readonly ledger?: TransactionReader },
  raw: Uint8Array,
  account: string,
  parts?: readonly PartResult[]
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
  return callsOnTheAccountOf(tx, here, parts);
}

/**
 * Where one proposal stands on the chain, as the account's history at the indexer the person's own wallet names shows
 * it; a call is named only where the part of its transaction that it is in applied.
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
  /**
   * The circuits that took it out of the open proposals; if no read call did, every unread call of that block; none if
   * nothing read explains it.
   */
  readonly closedBy?: readonly string[];
  /** While held: the circuits of every call that landed without succeeding in full since it was raised. */
  readonly failedCalls?: readonly string[];
  /** The approvals its record says it needed when it was raised. The account never carries it out with fewer. */
  readonly needed?: number;
  /** A run's: the time, in seconds, from which the account lets it be paid; before it, any signer may still withdraw it. */
  readonly opensAt?: number;
  /**
   * Open, and a signer was removed or replaced since it was raised. A change to the company must then be raised again;
   * a run can still be carried out, with one more approval for each removal.
   */
  readonly outrun?: true;
  /**
   * An open change to the company that is past its deadline, or so near it that an approval sent now could not reach
   * the chain in time.
   */
  readonly expired?: true;
  /**
   * How many signers were removed or replaced since it was raised, when any were. A run is charged or paid only with
   * this many approvals beyond `needed`, or beyond its vault's bar now if that is higher.
   */
  readonly removals?: number;
  /** A change to the company, read with the seat bar: the anchored head and the seat bar at the end of the block that raised it. */
  readonly atRaise?: { readonly head: string; readonly seatBar: number };
  /**
   * Given when a seat was asked about: the account's latest state holds that seat's approval of this proposal, so the
   * account would refuse another from it.
   */
  readonly approvedHere?: boolean;
  /**
   * Given when a seat was asked about, while the proposal is held: the proposal's record carries the withdraw key that
   * seat makes, so that seat raised it.
   */
  readonly raisedHere?: boolean;
}

/**
 * Every account circuit that closes a proposal. If a block holds any of them beside a seating, the closing is not read
 * as the seating's. A test checks this list against the contract's source.
 */
export const PROPOSAL_CLOSING_CIRCUITS: readonly string[] = Object.freeze([
  'adopt',
  'approveVaultChange',
  'cancel',
  'closeDeadProposal',
  'grantHelper',
  'recordBatchFromVault',
  'recordPaymentFromVault',
  'recoverAnchor',
  'removeSignerAndSetThreshold',
  'reseatSigner',
  'revokeGrant',
  'rotateCompanyKeys',
  'seatInvited',
  'setBrake',
  'setPolicy',
  'setPolicyBar',
  'setThreshold',
  'setVaultThreshold',
  'vaultGovernance'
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
 * The chain identity a leg's run would have if raised over the head it seals, by the account's own functions. When it
 * equals the run's own, the run's approvers approved that head. Null for a run with no vault.
 */
export function vouchedRunIdentityOf(
  deps: Pick<AccountFunctions, 'accountPure'>,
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
  if (toHex(vault) === toHex(P.noVault())) return null;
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
  return toHex(P.proposalIdOf(payload, vault, salt));
}

/** A payroll run that vouches for the head its raiser sealed: its identity on chain, and the block of the last state showing it paid or charged. */
export interface VouchingRun {
  readonly chainId: string;
  readonly height: number;
  readonly at: number;
}

/** The account's circuits that use one leaf of an approved run, and close the run with its last leaf. */
const LEAF_USING_CIRCUITS: ReadonlySet<string> = new Set([
  'approveVaultChange',
  'recordBatchFromVault',
  'recordPaymentFromVault'
]);

/** One step of the account's history, as `vouchingRunsIn` reads it. */
export interface HistoryStep {
  readonly state: Uint8Array;
  readonly block: { readonly height: number; readonly at: number };
  readonly entryPoint?: string;
  readonly succeeded?: boolean;
  readonly parts?: readonly PartResult[];
  readonly raw?: Uint8Array;
}

/** Whether a step's transaction applied, whole or in part: what each of its calls then did is read from its bytes. */
export const appliedAtAll = (step: Pick<HistoryStep, 'succeeded' | 'parts'>): boolean =>
  step.succeeded === true || step.parts !== undefined;

/**
 * Every run with enough approvals to vouch for the head it was raised over, oldest first, judged by the last state that
 * shows it charged or paid. A run closed by its last leaf is judged by the last state that held it open.
 */
export function vouchingRunsIn(
  deps: Pick<AccountFunctions, 'accountPure' | 'accountLedger' | 'runtimeState'> & {
    readonly ledger?: TransactionReader;
  },
  steps: readonly HistoryStep[],
  account: string
): VouchingRun[] {
  const neededFor = deps.accountPure.runApprovalsNeeded;
  if (deps.accountLedger === undefined || neededFor === undefined) {
    throw new Error(
      "this device was not given the account's reader, so which runs vouch for the company's records was not read. Reload the page"
    );
  }
  /* The last state showing each run paid or charged, and whether it counted enough approvals then. */
  const last = new Map<string, { readonly vouches: boolean; readonly height: number; readonly at: number }>();
  /* Whether each run held the account's count of approvals in the last state that held it open. */
  const counted = new Map<string, boolean>();
  let height = Number.NaN;
  for (const step of steps) {
    if (appliedAtAll(step) && step.raw !== undefined && LEAF_USING_CIRCUITS.has(step.entryPoint ?? '')) {
      for (const call of callsOnTheAccountIn(deps, step.raw, account, step.parts)) {
        if (!LEAF_USING_CIRCUITS.has(call.entryPoint)) continue;
        for (const id of call.closed) {
          last.set(id, { vouches: counted.get(id) === true, height: step.block.height, at: step.block.at });
        }
      }
    }
    /* One state per block: every step of a block shows the state after the whole block. */
    if (step.block.height === height) continue;
    height = step.block.height;
    const view = deps.accountLedger(deps.runtimeState.deserialize(step.state).data);
    for (const [id, record] of view.proposals) {
      if (!view.proposalState.member(id)) continue;
      const needed = neededFor(record.needed, view.threshold, view.removals, record.removals);
      const vouches = view.approvalCounts.lookup(id).read() >= needed;
      counted.set(toHex(id), vouches);
      const marked = view.proposalState.lookup(id).charged || view.uses.lookup(id).read() > 0n;
      if (marked) last.set(toHex(id), { vouches, height: step.block.height, at: step.block.at });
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
  deps: Pick<AccountFunctions, 'accountLedger' | 'runtimeState'>,
  steps: readonly { readonly state: Uint8Array }[]
): Record<string, number> {
  if (deps.accountLedger === undefined) {
    throw new Error(
      "this device was not given the account's reader, so the runs open on the chain were not read. Reload the page"
    );
  }
  const newest = steps[steps.length - 1];
  if (newest === undefined) return {};
  const view = deps.accountLedger(deps.runtimeState.deserialize(newest.state).data);
  const out: Record<string, number> = {};
  for (const [id, record] of view.proposals) {
    if (!view.proposalState.member(id)) continue;
    const since = view.removals - record.removals;
    if (since >= 0n && since <= BigInt(Number.MAX_SAFE_INTEGER)) out[toHex(id)] = Number(since);
  }
  return out;
}
