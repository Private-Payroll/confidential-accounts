/**
 * Who of a payroll run has been paid, read from the payments the chain recorded and never from a status we store:
 * completion is derived here, since the account keeps no count of it.
 */
import { fromHex, type Hex, toHex } from '../core/crypto.js';
import type { PaymentsAmong } from '../core/ledger.js';
import { mayBePast, surelyPast } from './proposal-past-its-time.js';
import { registerFor, type SkipDecision, skippedIndices, skipReasonFor, type SkipRegister } from './run-skips.js';

/** What is known of one payee of one run: `paid` from the chain, `skipped` from a person's decision it never records. */
export interface PayeeStatus {
  /** Where they sit in the run: the index their merkle path proves. */
  index: number;
  leaf: Hex;
  /** Paid by the chain; skipped by a named decision; failed when tried and refused; unsent when nobody has tried. */
  state: 'paid' | 'skipped' | 'failed' | 'unsent';
  paid: boolean;
  skipped: boolean;
  /** Why they are being skipped and who said so. Present only when skipped. */
  skipDecision?: SkipDecision;
  /** What happened when we tried. Absent means nobody has. */
  attempts?: PayeeAttempts;
}

/** What our own submission history says about one payee. Never the chain's opinion. */
export interface PayeeAttempts {
  tries: number;
  /** The last refusal, verbatim. An operator cannot act on "it failed". */
  lastError?: string;
}

/**
 * Where a run's window stands by a device clock that may be `CLOCK_AHEAD_SECONDS` off the chain's: `open` only while the
 * chain surely holds it open, `closed` once it surely holds it closed, `closing` while it may hold either.
 */
export type RunPhase = 'not started' | 'open' | 'closing' | 'closed';

export interface RunStatus {
  /** Whether the leaves reported on were proved to be this proposal's; a view that is not must be shown as unverified. */
  verified: boolean;
  paid: PayeeStatus[];
  /** Unpaid and not deliberately skipped: the ones somebody has to act on. */
  outstanding: PayeeStatus[];
  /** Unpaid on purpose. Never counted as a problem. */
  skipped: PayeeStatus[];
  /** Tried and refused: the ones an operator has to do something about first. */
  failed: PayeeStatus[];
  /** Every payee paid or deliberately skipped, derived from the payments: the chain holds no such flag. */
  complete: boolean;
  phase: RunPhase;
  /** The people still owed once the window has closed whom no retry that may still pay covers: they need a new proposal. */
  stranded: PayeeStatus[];
}

/** The subset of the account's ledger this needs, kept narrow so a status view can touch nothing. */
export interface ChainView {
  movements: { member(value: Uint8Array): boolean };
}

/** The run's approved window, in seconds since the Unix epoch. */
export interface RunWindow {
  from: bigint;
  until: bigint;
}

export interface RunInputs {
  /** The run's payout leaves, in the order the tree was built. */
  leaves: Hex[];
  /** The window the signers approved. */
  window: RunWindow;
  /** What proves these leaves are the run's: the proposal id the contract makes from their root must be this one. */
  proposal?: {
    /** The id recorded when the leg was raised; nothing here asks the chain whether it still holds that run. */
    id: Hex;
    /** The contract's own id derivation, passed in so it is never written a second time here. */
    idFrom: (leaves: Hex[], window: RunWindow) => Hex;
  };
  /** Who we are deliberately not paying and on whose say-so: ours, not the chain's, checked against this run first. */
  skips?: SkipRegister;
  /** What our submissions did, per payee index. Absent for anyone never tried. */
  attempts?: Record<number, PayeeAttempts>;
  /** Later retries of some of these payees, by index into `leaves`, each with its own window; only `stranded` reads it. */
  retries?: { indices: number[]; window: RunWindow }[];
}

/** Where `window` stands at `t` by this device's clock, judged against the chain's time as `RunPhase` says. */
const phaseAt = (window: RunWindow, t: bigint): RunPhase => {
  if (surelyPast(window.until, t)) return 'closed';
  if (mayBePast(window.until, t)) return 'closing';
  return surelyPast(window.from, t) ? 'open' : 'not started';
};

/**
 * Reads a run's progress off the chain, by leaf alone, so a payment a retry made of the same leaf is counted too.
 *
 * @param inputs the run's leaves, window, and any deliberate skips
 * @param chain the account's ledger
 * @param movementOf the contract's own `paidMovementOf` circuit, passed in and never written again here
 * @param now seconds since the Unix epoch by this device's clock, to compare against the window
 * @throws Error when the leaves do not rebuild the proposal id given
 */
export const runStatus = (
  inputs: RunInputs,
  chain: ChainView,
  movementOf: (leaf: Uint8Array) => Uint8Array,
  now: number | bigint = Math.floor(Date.now() / 1_000)
): RunStatus => {
  let verified = false;
  if (inputs.proposal) {
    const rebuilt = inputs.proposal.idFrom(inputs.leaves, inputs.window);
    if (rebuilt !== inputs.proposal.id) {
      throw new Error(
        "these are not that run's payees: the proposal id rebuilt from these leaves is " +
          `${rebuilt}, and the run on chain is ${inputs.proposal.id}. ` +
          'Reporting on them would describe a different payroll.'
      );
    }
    verified = true;
  }

  /* The run's own identity, never a stand-in for it. See `registerFor`. */
  const register = inputs.skips ? registerFor(inputs.skips, inputs.proposal?.id, inputs.leaves.length) : undefined;
  const skip = new Set(register ? skippedIndices(register) : []);

  const all: PayeeStatus[] = inputs.leaves.map((leaf, index) => {
    const isPaid = chain.movements.member(movementOf(fromHex(leaf)));
    /* Paid wins over a skip: somebody paid before the skip was decided has their money on the chain. */
    const isSkipped = !isPaid && skip.has(index);
    const attempts = inputs.attempts?.[index];
    const state: PayeeStatus['state'] = isPaid
      ? 'paid'
      : isSkipped
        ? 'skipped'
        : (attempts?.tries ?? 0) > 0
          ? 'failed'
          : 'unsent';
    return {
      index,
      leaf,
      state,
      paid: isPaid,
      skipped: isSkipped,
      skipDecision: isSkipped && register ? skipReasonFor(register, index) : undefined,
      attempts
    };
  });

  const paid = all.filter((p) => p.state === 'paid');
  const skipped = all.filter((p) => p.state === 'skipped');
  const failed = all.filter((p) => p.state === 'failed');
  const outstanding = all.filter((p) => p.state === 'failed' || p.state === 'unsent');

  const t = BigInt(now);
  const phase = phaseAt(inputs.window, t);

  return {
    verified,
    paid,
    outstanding,
    skipped,
    failed,
    complete: outstanding.length === 0,
    phase,
    /* A payee a retry may still pay is reachable, so is not stranded. */
    stranded:
      phase === 'closed'
        ? outstanding.filter(
            (p) => !(inputs.retries ?? []).some((r) => r.indices.includes(p.index) && phaseAt(r.window, t) !== 'closed')
          )
        : []
  };
};

/**
 * The payees to attempt next: the same list whether a run is new, interrupted or retried, since the account refuses
 * a payee already paid. Nothing once the chain may hold the window closed, as a payment then may be refused.
 */
export const stillToPay = (status: RunStatus): number[] =>
  status.phase === 'closed' || status.phase === 'closing' ? [] : status.outstanding.map((p) => p.index);

/** A line an operator can read, the unverified disclaimer first on every branch. */
export const describeRun = (status: RunStatus): string => {
  const total = status.paid.length + status.outstanding.length + status.skipped.length;
  const skipped = status.skipped.length > 0 ? `, ${status.skipped.length} skipped` : '';
  const unverified = status.verified ? '' : 'UNVERIFIED against the proposal — ';

  if (status.stranded.length > 0) {
    return (
      `${unverified}${status.paid.length} of ${total} paid${skipped} — the window has CLOSED with ` +
      `${status.stranded.length} still owed. They need a new proposal; nothing can pay them ` +
      `from this run.`
    );
  }
  if (status.complete) {
    return status.skipped.length > 0
      ? `${unverified}all ${status.paid.length} paid${skipped}`
      : `${unverified}all ${total} paid`;
  }
  if (status.phase === 'not started') {
    return `${unverified}not started — ${total} payees${skipped}, window opens later`;
  }
  /* Failed is named apart from outstanding, so a refused payment is never read as a leaver. */
  const failed = status.failed.length > 0 ? `, ${status.failed.length} FAILED and needing attention` : '';
  return (
    `${unverified}${status.paid.length} of ${total} paid${skipped}${failed}, ` +
    `${status.outstanding.length} outstanding`
  );
};

/**
 * A run's payments as a ledger answered for its leaves: a ledger that cannot answer is a different fact from one that
 * answers nobody, so a caller branches on `answered` before it reaches any count.
 */
export type RunPayments =
  /** The question was not answered, and `why` says so in words an operator can act on. */
  | { readonly answered: false; readonly payees: number; readonly why: string }
  /** The question was answered, and `status` is about these people. */
  | { readonly answered: true; readonly status: RunStatus; readonly sentence: string };

/**
 * Reads a run's progress from a ledger's answer about its own payees.
 *
 * @param inputs the run's leaves, window and any deliberate skips, from the company's own record; null when it has none
 * @param among what the ledger said about exactly those leaves, or `null` when the ledger does not hold this account
 * @param now seconds since the Unix epoch by this device's clock
 * @throws Error when the ledger answers with a leaf that is not one of this run's
 */
export const runPayments = (
  inputs: RunInputs | null,
  among: PaymentsAmong | null,
  now: number | bigint = Math.floor(Date.now() / 1_000)
): RunPayments => {
  /* Refused, never reported: over no leaves `complete` would be true and the run would read "all 0 paid". */
  if (inputs === null || inputs.leaves.length === 0) {
    return {
      answered: false,
      payees: 0,
      why:
        'this run has no payout leaves on record, so there is nothing to check against ' +
        'the payments the account holds. The leaves are not secret and are not on chain — ' +
        'the run reaches the chain as a single root — so they live with the run here, and ' +
        'a run raised without them cannot be reported on. They can be rebuilt from the ' +
        'payroll that was approved.'
    };
  }

  if (among === null) {
    return {
      answered: false,
      payees: inputs.leaves.length,
      why:
        'this account is not on the ledger this service is wired to, so nothing can be ' +
        'said about who has been paid.'
    };
  }

  if (!among.known) {
    return {
      answered: false,
      payees: inputs.leaves.length,
      why:
        'the ledger this service is wired to does not record payments, so it cannot say ' +
        'who has been paid. This is not a statement that nobody has been: it is that ' +
        'nobody here can tell you either way.'
    };
  }

  /* An answer naming a leaf this run does not hold is about something else. It cannot tell a wrong subset of the
     right leaves; the reader of the set is held to that. */
  const asked = new Set(inputs.leaves);
  for (const leaf of among.paid) {
    if (!asked.has(leaf)) {
      throw new Error(
        "the ledger answered with a payment that is not one of this run's payees, so this " +
          'view would be describing something other than this run. Nothing is being reported.'
      );
    }
  }

  /* Both sides spelled one way before they are compared, so a leaf in another casing still matches. */
  const spelling = (h: Hex) => toHex(fromHex(h));
  const paid = new Set(among.paid.map(spelling));
  /* The ledger already applied the contract's derivation, so what is left here is the leaf it was asked about. */
  const alreadyDerived = (leaf: Uint8Array) => leaf;
  const chain: ChainView = { movements: { member: (v) => paid.has(toHex(v)) } };

  const status = runStatus(inputs, chain, alreadyDerived, now);
  return { answered: true, status, sentence: describeRun(status) };
};
