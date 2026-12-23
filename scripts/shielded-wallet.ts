/** The shielded sub-wallet's scan, and the one place anything waits for it: a bounded wait that says how it ended.
 * The SDK's `isCompleteWithin` decides what caught up means; nothing here keeps a shielded state cache. */
import { sleep } from 'vaults-core/midnight/retry.js';

/** Blocks of slack allowed against the tip. A live chain keeps producing them. */
export const SHIELDED_GAP = 10n;

/** The wait's bound in milliseconds: 12 minutes, the dust wallet's sync-from-genesis bound, not a timing of this scan.
 * @throws when the override is not a positive number, as such a wait would never end. */
export function deadlineFromEnv(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === '') return 12 * 60_000;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(
      `MIDNIGHT_SHIELDED_SCAN_TIMEOUT_MS is set to ${JSON.stringify(raw)}, which is not a ` +
        'positive number of milliseconds. A wait with no usable deadline does not return, and a ' +
        'door that does not return is worse than one that refuses.\n' +
        'Unset it and open the same door again.'
    );
  }
  return parsed;
}

export const SHIELDED_SCAN_TIMEOUT_MS = deadlineFromEnv(process.env.MIDNIGHT_SHIELDED_SCAN_TIMEOUT_MS);

/** **NO SHIELDED SCAN HAS BEEN TIMED IN THIS REPOSITORY.** */
export const deadlineIsMeasured = false;

export const SHIELDED_DEADLINE_IS_NOT_MEASURED =
  'THE DEADLINE ABOVE IS NOT A MEASUREMENT. No shielded scan has ever been timed here; ' +
  'it inherits the dust wallet\x27s genesis-replay bound, which was measured on a different ' +
  'sub-wallet and a different event stream. The elapsed time this run prints is the first ' +
  'reading of it.';

/** A property of anything, `undefined` of nothing. */
export const field = (of: unknown, name: string): unknown =>
  of === null || of === undefined ? undefined : Reflect.get(Object(of), name);

/** `BigInt` of a value as it arrives, throwing as `BigInt` does. */
export const toBig = (value: unknown): bigint => {
  const made: unknown = Reflect.apply(BigInt, undefined, [value]);
  if (typeof made !== 'bigint') throw new TypeError('not a whole number');
  return made;
};

const isIterable = (value: unknown): value is Iterable<unknown> =>
  value !== null && value !== undefined && typeof Reflect.get(Object(value), Symbol.iterator) === 'function';

/** The shielded state's progress, wherever the facade hangs it. */
export const shieldedProgressOf = (state: unknown): unknown =>
  field(field(state, 'shielded'), 'progress') ?? field(field(field(state, 'shielded'), 'state'), 'progress') ?? null;

/** Whether the wallet says anything about its position: `isConnected` is true only once a first batch is applied. */
export const shieldedProgressKnown = (p: unknown): boolean => {
  if (!p) return false;
  const connected = field(p, 'isConnected');
  if (typeof connected === 'boolean') return connected;
  return typeof field(p, 'isCompleteWithin') === 'function';
};

/** The platform's own definition, called and not reimplemented. */
export const shieldedCaughtUp = (p: unknown, gap: bigint = SHIELDED_GAP): boolean => {
  if (!p) return false;
  // The SDK's answer when it has one; when that throws, the stricter arithmetic below can only say no.
  try {
    const within = field(p, 'isCompleteWithin');
    if (typeof within === 'function') return Boolean(Reflect.apply(within, p, [gap]));
  } catch {
    /* fall through */
  }
  // An absent index is unknown, and unknown is not caught up: a missing field must never read as a zero gap.
  try {
    if (field(p, 'isConnected') !== true) return false;
    const rawA = field(p, 'appliedIndex');
    const rawH = field(p, 'highestRelevantWalletIndex');
    if (rawA === undefined || rawA === null || rawH === undefined || rawH === null) return false;
    const a = toBig(rawA);
    const h = toBig(rawH);
    return (a > h ? a - h : h - a) <= gap;
  } catch {
    return false;
  }
};

/** A number that moves, so a door that is waiting does not look like a door that has hung. */
export const describeShieldedProgress = (p: unknown): string => {
  if (!p) return 'the shielded wallet reports no progress yet';
  if (!shieldedProgressKnown(p)) return 'no event applied yet — the scan has not delivered its first batch';
  try {
    const rawA = field(p, 'appliedIndex');
    const rawH = field(p, 'highestRelevantWalletIndex');
    // Never `?? 0n`: a missing index printed as zero reads as a position.
    if (rawA === undefined || rawA === null || rawH === undefined || rawH === null) {
      return 'the shielded wallet reports itself connected and names no position';
    }
    const a = toBig(rawA);
    const h = toBig(rawH);
    const behind = h > a ? h - a : 0n;
    return `shielded ${a.toLocaleString()} of ${h.toLocaleString()} — ${behind.toLocaleString()} events behind`;
  } catch {
    return 'the shielded progress could not be read as numbers';
  }
};

/** What the wallet holds of one colour, not counting pending outputs: `null` means it could not be read, `0n` none.
 * It says only whether the wallet has seen a colour, never which coin a call created. */
export const shieldedHeldOf = (state: unknown, colour: string): bigint | null => {
  const wanted = String(colour ?? '').toLowerCase();
  if (!wanted) return null;
  let shielded: unknown;
  try {
    shielded = field(state, 'shielded');
  } catch {
    return null;
  }
  if (!shielded) return null;

  try {
    const balances = field(shielded, 'balances');
    if (balances && typeof balances === 'object') {
      let total: bigint | null = null;
      const entries: [string, unknown][] = Object.entries(balances);
      for (const [key, value] of entries) {
        if (String(key).toLowerCase() !== wanted) continue;
        total = (total ?? 0n) + toBig(value);
      }
      return total ?? 0n;
    }
  } catch {
    return null;
  }

  // Reached only by a state that carries coins and no balances map; an unrecognised shape reads as `null`.
  try {
    const coins = field(shielded, 'availableCoins');
    if (!isIterable(coins)) return null;
    let total = 0n;
    for (const entry of [...coins]) {
      const c = field(entry, 'coin') ?? entry;
      if (String(field(c, 'type') ?? '').toLowerCase() !== wanted) continue;
      total += toBig(field(c, 'value')); // a value that will not parse throws out to null
    }
    return total;
  } catch {
    return null;
  }
};

export type ShieldedWaitOutcome = {
  /** `caught-up` reached the tip; `found` satisfied `until` first; `deadline` ran out. */
  readonly reached: 'caught-up' | 'found' | 'deadline';
  /** The platform's predicate at the moment the wait ended. */
  readonly caughtUp: boolean;
  /** Whether the wallet said anything about its position at all. */
  readonly known: boolean;
  /** The caller was waiting for its own coin, so a caught-up scan settles nothing about whether it exists. */
  readonly awaitedOwnCoin: boolean;
  readonly waitedMs: number;
  readonly describe: string;
};

export interface ShieldedWaitOptions {
  /** When given, only this or the deadline ends the wait: a coin just submitted sits within the gap of the tip. */
  until?: () => boolean;
  timeoutMs?: number;
  gap?: bigint;
  /** Between polls. The scan is minutes long; a tighter loop buys nothing. */
  pollMs?: number;
}

/** Waits for the scan, never past its deadline, and returns how the wait ended; the caller writes the sentence. */
export async function waitForShieldedScan(
  live: { state: () => unknown },
  note: (s: string) => void,
  options: ShieldedWaitOptions = {}
): Promise<ShieldedWaitOutcome> {
  const gap = options.gap ?? SHIELDED_GAP;
  const timeoutMs = options.timeoutMs ?? SHIELDED_SCAN_TIMEOUT_MS;
  const pollMs = options.pollMs ?? 2_000;
  const until = options.until;

  const outcome = (reached: ShieldedWaitOutcome['reached'], waitedMs: number): ShieldedWaitOutcome => {
    const p = shieldedProgressOf(live.state());
    return {
      reached,
      caughtUp: shieldedCaughtUp(p, gap),
      known: shieldedProgressKnown(p),
      awaitedOwnCoin: until !== undefined,
      waitedMs,
      describe: describeShieldedProgress(p)
    };
  };

  /** With a caller's own question, reaching the tip is not an answer to it. */
  const satisfied = (): boolean => (until ? until() : shieldedCaughtUp(shieldedProgressOf(live.state()), gap));

  if (satisfied()) return outcome(until ? 'found' : 'caught-up', 0);

  note('waiting for the shielded sub-wallet to scan — it has no cache here, so it replays from genesis every run');
  note(`  deadline ${Math.round(timeoutMs / 1000)}s. ${SHIELDED_DEADLINE_IS_NOT_MEASURED}`);

  const started = Date.now();
  let printed = 0;
  for (;;) {
    const elapsed = Date.now() - started;
    if (satisfied()) return outcome(until ? 'found' : 'caught-up', elapsed);
    if (elapsed > timeoutMs) return outcome('deadline', elapsed);
    if (elapsed - printed >= 10_000) {
      printed = elapsed;
      note(
        `  ${String(Math.round(elapsed / 1000)).padStart(4)}s  ${describeShieldedProgress(shieldedProgressOf(live.state()))}`
      );
    }
    await sleep(pollMs);
  }
}

/** Why no coin is held: each `kind` has its own remedy, and `holding` names the state in words. */
export type NoCoinReason = {
  readonly kind: 'cannot-read' | 'never-waited' | 'not-scanned-yet' | 'not-caught-up' | 'no-such-coin';
  readonly holding: string;
  readonly message: string;
};

const NOTHING_SPENT = 'Nothing was proved and nothing was spent by this run.';

const cannotRead = (shortColour: string): NoCoinReason => ({
  kind: 'cannot-read',
  holding: 'THE COIN LIST COULD NOT BE READ',
  message:
    'THE COIN LIST COULD NOT BE READ, AND THAT IS NOT A BALANCE OF NOTHING. The wallet\x27s ' +
    'shielded state did not answer with a number this door could use, so it does not know ' +
    `whether it holds any of colour ${shortColour} and will not guess.\n` +
    `${NOTHING_SPENT} This is a fault in this machine\x27s wallet or in this door, not a ` +
    'statement about the chain.'
});

const neverWaited = (shortColour: string): NoCoinReason => ({
  kind: 'never-waited',
  holding: 'THE SHIELDED SCAN WAS NEVER WAITED FOR',
  message:
    'THE SHIELDED SCAN WAS NEVER WAITED FOR BY THIS RUN, so this door has no idea whether ' +
    `it holds any of colour ${shortColour}. It is not saying the coin is missing and it is ` +
    'not saying the scan is behind.\n' +
    'This is a defect in the door rather than a condition to wait out: the wallet was ' +
    'brought up without asking for the shielded wait, and running it again unchanged ' +
    `produces this same answer forever.\n${NOTHING_SPENT}`
});

const notScannedYet = (outcome: ShieldedWaitOutcome): NoCoinReason => ({
  kind: 'not-scanned-yet',
  holding: 'THE WALLET HAS NOT SCANNED IT YET',
  message:
    'THE WALLET HAS NOT SCANNED IT YET, AND THAT IS NOT THE TRANSACTION HAVING FAILED. ' +
    `${outcome.describe}, after ${Math.round(outcome.waitedMs / 1000)}s.\n` +
    'THIS DOOR WILL NOT SAY THE COIN DOES NOT EXIST. It submitted it itself, and a scan ' +
    'that has reached the tip says nothing about a transaction that may not be in a block ' +
    `yet.\n${SHIELDED_DEADLINE_IS_NOT_MEASURED}`
});

const noSuchCoin = (shortColour: string, outcome: ShieldedWaitOutcome): NoCoinReason => ({
  kind: 'no-such-coin',
  holding: 'THERE IS NO SUCH COIN',
  message:
    `THERE IS NO SUCH COIN. The shielded scan HAS caught up — ${outcome.describe} — and this ` +
    `wallet holds nothing of colour ${shortColour}.\n` +
    'Waiting will not change this answer. Either the coin was never minted to this wallet\x27s ' +
    `own coin public key, or it was already spent. ${NOTHING_SPENT}`
});

const notCaughtUp = (outcome: ShieldedWaitOutcome): NoCoinReason => ({
  kind: 'not-caught-up',
  holding: 'THE SCAN HAS NOT CAUGHT UP',
  message:
    'THE SCAN HAS NOT CAUGHT UP, AND THAT IS NOT THE SAME AS THERE BEING NO SUCH COIN. ' +
    `${outcome.describe}, after ${Math.round(outcome.waitedMs / 1000)}s.\n` +
    (outcome.known
      ? 'The wallet is reporting a position and had not reached the tip when the deadline passed.'
      : 'The wallet had not applied a single event when the deadline passed, so it has not yet ' +
        'said anything about where it is.') +
    '\n' +
    'THIS DOOR IS NOT SAYING THE COIN IS MISSING. It is saying it cannot see far enough to ' +
    `answer. ${SHIELDED_DEADLINE_IS_NOT_MEASURED}\n` +
    `${NOTHING_SPENT} Run this door again — it reaches nothing until this check passes.`
});

/** @param held what `shieldedHeldOf` answered: `null` means the coin list could not be read. */
export function whyNoCoin(colour: string, outcome: ShieldedWaitOutcome | null, held: bigint | null = 0n): NoCoinReason {
  const shortColour = `${String(colour ?? '').slice(0, 16)}…`;
  if (held === null) return cannotRead(shortColour);
  if (!outcome) return neverWaited(shortColour);
  // The caller submitted this coin itself, so whether it exists is not on the table.
  if (outcome.awaitedOwnCoin) return notScannedYet(outcome);
  if (outcome.caughtUp) return noSuchCoin(shortColour, outcome);
  return notCaughtUp(outcome);
}
