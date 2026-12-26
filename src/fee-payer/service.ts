/**
 * The fee payer as a service of its own, the one process holding the wallet that pays: it adds a capped fee, hands
 * the transaction back, and lets go of the fee once the chain shows it cannot land. Serve it on loopback or behind https: its secret is a header.
 */
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';

import express from 'express';
import { fromBase64, toBase64 } from 'vaults-core/core/base64-bytes.js';
import { saysNothingWasSent } from 'vaults-core/core/nothing-was-sent.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import { INTENT_LIFETIME_MS } from 'vaults-core/midnight/intent-lifetime.js';
import type { FeePayer } from 'vaults-core/midnight/ledger.js';
import { ASK_THE_CHAIN_AGAIN_MS } from 'vaults-core/midnight/payer-time.js';
import { FeeNotPaid } from 'vaults-core/midnight/sponsor.js';
import { z } from 'zod';

/** How a transaction crosses the wire, in both directions. */
export interface TransactionCodec {
  read(bytes: Uint8Array): unknown;
  write(tx: unknown): Uint8Array | Promise<Uint8Array>;
}

export interface FeePayerDeps {
  /** A fee payer for one payment, over the one funded wallet this process holds, so each payment has its own record. */
  newPayer(): FeePayer;
  /** Reads the company's balanced transaction and writes the one with the fee added. */
  codec: TransactionCodec;
  /** The secret a caller must present. Compared in constant time. */
  secret: string;
  /** The clock, for the deadline rules. */
  now?: () => number;
  /** Schedules the settling of a booking: at its deadline, then again while the chain cannot say. Answers a cancel. */
  schedule?: (ms: number, run: () => void) => () => void;
}

/** The furthest ahead a booking's deadline may be: as long as any transaction this application builds can land. */
export const LONGEST_DEADLINE_MS = INTENT_LIFETIME_MS;

/** The shortest secret this service will run with. */
export const SHORTEST_SECRET = 32;

interface Booking {
  readonly payer: FeePayer;
  readonly finalised: unknown;
  /** Stops the timer that settles it; replaced each time that timer is set again. */
  cancel: () => void;
  /** Held until its settling starts. */
  state: 'held' | 'releasing';
  /** When the booking may be let go, in the clock's milliseconds. */
  readonly deadline: number;
}

/** Whether a presented secret is the right one, over digests so the compared lengths are always equal. */
export const secretMatches = (presented: string | undefined, secret: string): boolean => {
  if (typeof presented !== 'string') return false;
  const digest = (of: string): Buffer => createHash('sha256').update(of).digest();
  return timingSafeEqual(digest(presented), digest(secret));
};

const FEE_ASKED = z.object({
  company: z.string().min(1).max(200),
  tx: z.string().min(1),
  ttl: z.string()
});

/** The refusal for a request to add a fee, or `null` when it may go ahead. */
export function refusalForFeeRequest(body: unknown, now: number): string | null {
  const asked = FEE_ASKED.partial().safeParse(body ?? {});
  const missing = new Set(asked.success ? [] : asked.error.issues.map((issue) => issue.path[0]));
  const { company, tx, ttl } = asked.success ? asked.data : {};
  if (missing.has('company') || (asked.success && company === undefined)) {
    return (
      'this request does not say which company the transaction is for, and a fee is ' +
      'never paid without that record. Nothing was booked.'
    );
  }
  if (missing.has('tx') || (asked.success && tx === undefined))
    return 'this request carries no transaction to add a fee to. Nothing was booked.';
  const deadline = ttl === undefined ? Number.NaN : Date.parse(ttl);
  if (!Number.isFinite(deadline)) {
    return (
      'this request carries no deadline, and a fee is not added to a transaction that ' +
      'never expires. Nothing was booked.'
    );
  }
  if (deadline <= now)
    return "this transaction's deadline has already passed, so there is nothing to pay for. Nothing was booked.";
  if (deadline - now > LONGEST_DEADLINE_MS) {
    return (
      `this transaction's deadline is more than ${LONGEST_DEADLINE_MS / 60_000} minutes away, and the fee payer ` +
      'does not hold DUST for a transaction that long. Nothing was booked. Build it again ' +
      'with a nearer deadline.'
    );
  }
  return null;
}

const inSomeTime = (ms: number, run: () => void): (() => void) => {
  const t = setTimeout(run, ms);
  t.unref?.();
  return () => clearTimeout(t);
};

/** The bookings this process holds, each settled by what the chain shows of its transaction. */
function heldBookings(now: () => number, schedule: NonNullable<FeePayerDeps['schedule']>) {
  const bookings = new Map<string, Booking>();
  const drop = (id: string, held: Booking): void => {
    bookings.delete(id);
    held.cancel();
  };

  /* A payer that cannot read the chain has only the clock: its booking is over at its deadline. */
  const shownBy = async (held: Booking, due: boolean): Promise<boolean | null> => {
    if (held.payer.landed === undefined) return due || held.deadline <= now() ? false : null;
    return held.payer.landed(held.finalised, new Date(held.deadline)).catch(() => {
      /* A read that fails says nothing about the chain. */
      return null;
    });
  };

  /* Shown on the chain, its DUST is spent and nothing is released; released only once it can no longer land. */
  const settle = async (id: string, held: Booking, due = false): Promise<void> => {
    if (held.state !== 'held') return;
    held.state = 'releasing';
    try {
      const shown = await shownBy(held, due);
      if (shown === null) {
        held.state = 'held';
        return;
      }
      if (!shown) await held.payer.release?.(held.finalised);
      drop(id, held);
    } catch {
      /* A release that failed leaves it held, and it is asked again. */
      held.state = 'held';
    }
  };

  const settleIn = (id: string, held: Booking, ms: number): void => {
    held.cancel = schedule(Math.max(0, ms), () => {
      if (bookings.get(id) !== held) return;
      void settle(id, held, true).then(() => {
        if (bookings.get(id) === held && held.state === 'held') settleIn(id, held, ASK_THE_CHAIN_AGAIN_MS);
      });
    });
  };

  return {
    drop,
    settleAll: async (): Promise<void> => {
      for (const [id, held] of [...bookings]) await settle(id, held);
    },
    hold: (booking: Pick<Booking, 'payer' | 'finalised' | 'deadline'>): [string, Booking] => {
      const id = randomUUID();
      const held: Booking = { ...booking, cancel: () => undefined, state: 'held' };
      bookings.set(id, held);
      settleIn(id, held, held.deadline - now());
      return [id, held];
    }
  };
}
type HeldBookings = ReturnType<typeof heldBookings>;

/** The payer cannot pay now: said with the time it can again, when it knows one. */
const busy = (res: express.Response, error: string, until: number | null): void => {
  res.status(503).json({ nothingWasSent: true, error, ...(until === null ? {} : { until }) });
};

/* The fee added and the transaction booked. The wallet books coins while it balances, so one balance runs at a time. */
function feeRoute(app: express.Express, deps: FeePayerDeps, bookings: HeldBookings, now: () => number): void {
  let balancing = false;

  const paid = async (asked: z.infer<typeof FEE_ASKED>) => {
    const payer = deps.newPayer();
    const deadline = new Date(asked.ttl);
    payer.payingFor?.(asked.company);
    const tx = await deps.codec.read(fromBase64(asked.tx));
    const { finalised } = await payer.addFeeToHandBack(tx, deadline);
    const [booking, held] = bookings.hold({ payer, finalised, deadline: deadline.getTime() });
    try {
      return { tx: toBase64(await deps.codec.write(finalised)), submitBy: held.deadline };
    } catch (e) {
      bookings.drop(booking, held);
      await payer.release?.(finalised).catch(() => {
        /* the write failure is the error */
      });
      throw e;
    }
  };

  app.post('/fee', async (req, res) => {
    if (!balancing) await bookings.settleAll();
    const asked = FEE_ASKED.safeParse(req.body);
    const refusal = refusalForFeeRequest(req.body, now());
    if (refusal !== null || !asked.success) {
      const error = refusal ?? 'this is not a request for a fee. Nothing was booked.';
      res.status(409).json({ nothingWasSent: true, error });
      return;
    }
    if (balancing) {
      busy(res, 'the fee payer is already paying for another transaction, and it pays for one at a time.', null);
      return;
    }
    balancing = true;
    try {
      res.json(await paid(asked.data));
    } catch (e) {
      /* Nothing on this route submits. A payer that cannot pay now is told apart from one that refuses this transaction. */
      if (e instanceof FeeNotPaid) busy(res, messageOf(e), e.until);
      else res.status(saysNothingWasSent(e) ? 422 : 502).json({ nothingWasSent: true, error: messageOf(e) });
    } finally {
      balancing = false;
    }
  });
}

/** The service. An unauthenticated caller is told nothing beyond the status. */
export function feePayerApp(deps: FeePayerDeps): express.Express {
  if (typeof deps.secret !== 'string' || deps.secret.length < SHORTEST_SECRET) {
    throw new Error(
      `the fee payer was about to be served with a shared secret shorter than ${SHORTEST_SECRET} ` +
        'characters, so it was not served. The secret is all that stands between this service ' +
        'and anyone who can reach it.'
    );
  }
  const now = deps.now ?? Date.now;
  const bookings = heldBookings(now, deps.schedule ?? inSomeTime);
  const app = express();
  app.use((req, res, next) => {
    const header = req.headers.authorization;
    const presented = header?.startsWith('Bearer ') === true ? header.slice('Bearer '.length) : undefined;
    if (secretMatches(presented, deps.secret)) next();
    else res.status(401).end();
  });
  app.use(express.json({ limit: '2mb' }));
  feeRoute(app, deps, bookings, now);
  return app;
}
