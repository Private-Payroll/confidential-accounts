/** The attempt journals: what is written down before a vault's money moves, and how a rebuild reads the payment
 * journal back over any store. A deposit's line is shown to the person, never read by a rebuild. */
import { z } from 'zod';

import type { Hex } from '../core/crypto.js';
import type { VaultCoin } from './vault-coins.js';
import type { DepositAttempt, DepositJournal, PaymentAttempt, PaymentJournal } from './vault-journals.js';
import {
  type FiledPoolVersion,
  openPool,
  passedOverAbove,
  type PassedOverVersion,
  type PoolSigner,
  sealedCoin,
  type SealedPages,
  type SealedPoolStore,
  sealPool
} from './vault-pool.js';
import type { AttemptedVaultCalls } from './vault-pool-reconciled.js';
import { assertNoSeatLosesAccess } from './vault-readers-kept.js';

/** One signer who can open a sealed record here. */
export interface JournalOpener {
  readonly id: string;
  readonly wrappingSecret: Hex;
}

/** How many times a write that lost its version to another writer is tried again against a fresh read. */
export const JOURNAL_WRITE_ATTEMPTS = 5;

/**
 * Thrown when a journal holds a line this build cannot read. Nothing is concluded from the other lines, since the
 * unread one may be the one that matters. New lines can still be added, and the unread one is kept as filed.
 */
export class JournalNotWhollyRead extends Error {
  constructor(
    called: string,
    readonly unread: number
  ) {
    super(
      `${called} holds ${unread === 1 ? 'a line' : `${unread} lines`} this build cannot read, so nothing is ` +
        'concluded from it: what it says may be the answer. Nothing was recorded, and a payment waiting on it stays ' +
        'in flight. Open the vault on a device whose build reads every line, or rebuild it from the chain and its ' +
        'history.'
    );
    this.name = 'JournalNotWhollyRead';
  }
}

type JournalKind = 'deposit-journal' | 'payment-journal';

/** One journal's page: its record, what it is called in a sentence, where its lines are, and how one line reads. */
interface JournalPage<K extends JournalKind, Line> {
  readonly record: K;
  readonly called: string;
  readonly linesOf: (page: SealedPages[K]) => readonly unknown[];
  readonly pageOf: (lines: readonly unknown[]) => SealedPages[K];
  readonly line: z.ZodType<Line>;
}

/* Keyed by the type's own steps, so a step added to PaymentAttempt and not here fails the typecheck. */
const PAYMENT_STEPS = { payment: 'payment', batch: 'batch', merge: 'merge' } as const satisfies {
  readonly [S in NonNullable<PaymentAttempt['step']>]: S;
};
/**
 * A payment journal line, read as the step it attempted. The check is loose, so a field this build does not know is
 * kept in the next version of the journal.
 */
export const paymentStep = z.looseObject({
  spent: sealedCoin,
  further: z.array(sealedCoin).optional(),
  step: z.enum(PAYMENT_STEPS).optional(),
  amount: z.bigint()
});
/** A payment journal line as `paymentStep` reads it. */
export type PaymentStep = z.output<typeof paymentStep>;
const paymentLine: z.ZodType<PaymentAttempt> = paymentStep.extend({ attemptedAt: z.string() });

/** One sealed journal: each append reads it as filed, adds one line and files the next version sealed to every
 * signer, so the line is stored before the append returns. */
export class SealedJournal<K extends JournalKind, Line> {
  constructor(
    private readonly store: SealedPoolStore,
    private readonly vault: string,
    private readonly me: JournalOpener,
    private readonly signers: () => Promise<readonly PoolSigner[]>,
    private readonly page: JournalPage<K, Line>
  ) {}

  /**
   * Every line as filed, kept unchanged in the next version, with the version, who it is wrapped for, and how many
   * later versions a seat that has left filed. A record that does not exist reads as an empty journal at version 0.
   */
  private async filed(): Promise<{
    lines: readonly unknown[];
    version: number;
    wrappedFor: readonly string[];
    passedOver: number;
  }> {
    const rec = await this.store.get(this.vault);
    const filed = this.store.filedPast?.(this.vault);
    const passedOver = filed !== undefined && filed > (rec?.version ?? 0) ? filed - (rec?.version ?? 0) : 0;
    if (!rec) return { lines: [], version: 0, wrappedFor: [], passedOver };
    const opened = openPool(rec, this.me.id, this.me.wrappingSecret, {
      record: this.page.record,
      unlabelled: this.store.unlabelledRecordsFiled === true ? 'accept' : 'refuse'
    });
    return {
      lines: this.page.linesOf(opened),
      version: rec.version,
      wrappedFor: rec.wrapped.map((w) => w.signerId),
      passedOver
    };
  }

  /** The journal as filed, every line read whole. @throws JournalNotWhollyRead when a line does not read as this
   * journal's: nothing is concluded from a journal missing a line. */
  async open(): Promise<{ lines: readonly Line[]; version: number; passedOver: number }> {
    const now = await this.filed();
    const read = this.read(now.lines);
    if (read.unread.length > 0) throw new JournalNotWhollyRead(this.page.called, read.unread.length);
    return { lines: read.lines, version: now.version, passedOver: now.passedOver };
  }

  /** The lines that read as this journal's lines, and those that do not, as filed. */
  private read(lines: readonly unknown[]): { lines: Line[]; unread: unknown[] } {
    const read: Line[] = [];
    const unread: unknown[] = [];
    for (const l of lines) {
      const line = this.page.line.safeParse(l);
      if (line.success) read.push(line.data);
      else unread.push(l);
    }
    return { lines: read, unread };
  }

  /** Files one line at the next version and returns it; the line is built again for the version each attempt files. */
  async append(
    vaultAddress: string,
    lineAt: (version: number) => Line,
    what: 'deposit' | 'payment'
  ): Promise<{ line: Line; version: number }> {
    if (vaultAddress !== this.vault) {
      throw new Error(
        `${this.page.called} was built for a different vault than the one whose ${what} is being ` +
          `recorded. Nothing is written and nothing is ${what === 'deposit' ? 'deposited' : 'paid'}. ` +
          'Neither address is printed.'
      );
    }
    let lost: unknown;
    for (let i = 1; i <= JOURNAL_WRITE_ATTEMPTS; i += 1) {
      const now = await this.filed();
      const to = await this.signers();
      /* Checked against the journal's own wrapped list on every write, so no signer loses the only record of a lost
       * note. */
      await assertNoSeatLosesAccess(this.store, now.wrappedFor, to, this.page.called);
      passedOverAbove(this.store, this.vault, this.page.record, now.version);
      const version = now.version + 1;
      const line = lineAt(version);
      try {
        await this.store.put(
          this.vault,
          sealPool(this.vault, this.page.pageOf([...now.lines, line]), to, version, this.page.record)
        );
        return { line, version };
      } catch (cause) {
        /*
         * Matched by name rather than `instanceof`, because a store in another bundle throws the same error from a
         * different class.
         */
        if (!(cause instanceof Error && cause.name === 'VaultPoolVersionAlreadyFiled')) throw cause;
        lost = cause;
      }
    }
    throw new Error(
      `the ${what}\x27s attempt could not be journalled: another writer filed the next version ` +
        `of ${this.page.called} first on all ${JOURNAL_WRITE_ATTEMPTS} attempts. Nothing is ` +
        `written, nothing is proved and nothing is ${what === 'deposit' ? 'deposited' : 'paid'}. ` +
        'Find what else is moving money in or out of this vault before trying again.',
      { cause: lost }
    );
  }

  /**
   * Files the lines that `change` makes from the lines as filed, and calls it again after every lost race; when it
   * gives null nothing is written. Returns whether a version was filed. It refuses for the same reasons as `append`.
   */
  async rewrite(change: (lines: readonly unknown[]) => readonly unknown[] | null): Promise<boolean> {
    let lost: unknown;
    for (let i = 1; i <= JOURNAL_WRITE_ATTEMPTS; i += 1) {
      const now = await this.filed();
      const lines = change(now.lines);
      if (lines === null) return false;
      const to = await this.signers();
      await assertNoSeatLosesAccess(this.store, now.wrappedFor, to, this.page.called);
      passedOverAbove(this.store, this.vault, this.page.record, now.version);
      try {
        await this.store.put(
          this.vault,
          sealPool(this.vault, this.page.pageOf(lines), to, now.version + 1, this.page.record)
        );
        return true;
      } catch (cause) {
        if (!(cause instanceof Error && cause.name === 'VaultPoolVersionAlreadyFiled')) throw cause;
        lost = cause;
      }
    }
    throw new Error(
      `${this.page.called} could not be changed: another writer filed its next version first on all ` +
        `${JOURNAL_WRITE_ATTEMPTS} attempts, so nothing was written.`,
      { cause: lost }
    );
  }
}

const PAYMENT_JOURNAL_PAGE: JournalPage<'payment-journal', PaymentAttempt> = {
  record: 'payment-journal',
  called: 'this vault\x27s payment journal',
  linesOf: (page) => page.attempts,
  pageOf: (attempts) => ({ attempts }),
  line: paymentLine
};

/** The payment journal a ledger is handed, over any store: `open()` refuses early, before anything is proved. */
export class PaymentJournalInStore implements PaymentJournal {
  private readonly journal: SealedJournal<'payment-journal', PaymentAttempt>;

  constructor(
    store: SealedPoolStore,
    vault: string,
    me: JournalOpener,
    /** Everybody who must be able to open what this writes: the pool's signers. */
    signers: () => Promise<readonly PoolSigner[]>
  ) {
    this.journal = new SealedJournal(store, vault, me, signers, PAYMENT_JOURNAL_PAGE);
  }

  async open(): Promise<{ attempts: readonly PaymentAttempt[]; version: number; passedOver: number }> {
    const now = await this.journal.open();
    return { attempts: now.lines, version: now.version, passedOver: now.passedOver };
  }

  async record(vaultAddress: string, attempt: PaymentAttempt): Promise<void> {
    await this.journal.append(vaultAddress, () => attempt, 'payment');
  }
}

/** One deposit journal line, as the deposit journal writes it. */
export interface DepositLine {
  readonly nonce: Hex;
  readonly token: Hex;
  readonly value: bigint;
  readonly attemptedAt: string;
  /** Set once the filing device knows its deposit was never handed over to be sent, so its coin can never be made. */
  readonly ended?: true;
}

const DEPOSIT_JOURNAL_PAGE: JournalPage<'deposit-journal', DepositLine> = {
  record: 'deposit-journal',
  called: 'this vault\x27s deposit journal',
  linesOf: (page) => page.notes,
  pageOf: (notes) => ({ notes }),
  line: z.looseObject({
    ...sealedCoin.shape,
    attemptedAt: z.string(),
    ended: z.literal(true).optional()
  })
};

/** Whether a journal line, read or not, names `nonce`. */
const namesNonce = (line: unknown, nonce: string): line is object =>
  typeof line === 'object' &&
  line !== null &&
  'nonce' in line &&
  typeof line.nonce === 'string' &&
  line.nonce.toLowerCase() === nonce.toLowerCase();

/** The deposit journal a ledger is handed, over any store: it files the coin the caller chose, before the call. */
export class DepositJournalInStore implements DepositJournal {
  private readonly journal: SealedJournal<'deposit-journal', DepositLine>;

  constructor(
    store: SealedPoolStore,
    vault: string,
    me: JournalOpener,
    /** Everybody who must be able to open what this writes: the pool's signers. */
    signers: () => Promise<readonly PoolSigner[]>,
    /** Called once the line is stored, before the ledger calls the contract. */
    private readonly written: () => void = () => undefined
  ) {
    this.journal = new SealedJournal(store, vault, me, signers, DEPOSIT_JOURNAL_PAGE);
  }

  async open(): Promise<{ attempts: readonly DepositLine[]; version: number; passedOver: number }> {
    const now = await this.journal.open();
    return { attempts: now.lines, version: now.version, passedOver: now.passedOver };
  }

  async file(vaultAddress: string, coin: Readonly<VaultCoin>, attemptedAt: string): Promise<DepositAttempt> {
    const { line } = await this.journal.append(vaultAddress, () => ({ ...coin, attemptedAt }), 'deposit');
    this.written();
    return { coin: { nonce: line.nonce, token: line.token, value: line.value }, attemptedAt: line.attemptedAt };
  }
}

/**
 * Marks the newest line for a coin as ended, when its deposit was never handed over to be sent. Writes nothing if there
 * is none or it is ended. Returns whether a version was filed; throws when it could not be marked.
 */
export async function endDepositNeverHandedOver(
  store: SealedPoolStore,
  vault: string,
  me: JournalOpener,
  signers: () => Promise<readonly PoolSigner[]>,
  nonce: string
): Promise<boolean> {
  const journal = new SealedJournal(store, vault, me, signers, DEPOSIT_JOURNAL_PAGE);
  return journal.rewrite((lines) => {
    const named = (l: unknown): l is object => namesNonce(l, nonce);
    const at = lines.reduce<number>((found, l, i) => (named(l) ? i : found), -1);
    const line = lines[at];
    if (!named(line) || ('ended' in line && line.ended === true)) return null;
    return lines.map((l, i) => (i === at ? { ...line, ended: true as const } : l));
  });
}

/**
 * One step a journal says was attempted: every note it was about to spend, the first as `spent`, and how much was
 * leaving. A merge sends nothing out and keeps one coin worth all of them.
 */
export interface AttemptedStep {
  readonly spent: VaultCoin;
  readonly further?: readonly VaultCoin[];
  readonly merge?: boolean;
  readonly amount: bigint;
}

/** The one spelling of the same note: nonce, token and value, hex read without regard to case as the chain reads
 * bytes. */
export const noteKey = (c: {
  readonly nonce: string;
  readonly token: string;
  readonly value: bigint | string;
}): string => `${c.nonce.toLowerCase()}:${c.token.toLowerCase()}:${c.value}`;

/** The one spelling of the notes a line spends, the first spent and every further one in order. */
export const spentNotesKey = (a: Pick<AttemptedStep, 'spent' | 'further'>): string =>
  [a.spent, ...(a.further ?? [])].map(noteKey).join('+');

/** The one spelling of "the same attempt", so a line read twice, or from two versions, is one attempt. */
export const attemptKey = (a: AttemptedStep): string =>
  `${spentNotesKey(a)}:${a.merge === true ? 'merge' : 'pays'}:${a.amount}`;

/** A payment journal line read as the step it attempted: `step: 'merge'` is a merge, any other pays out `amount`. */
export const stepOfLine = (line: {
  readonly spent: VaultCoin;
  readonly further?: readonly VaultCoin[];
  readonly step?: unknown;
  readonly amount: bigint;
}): AttemptedStep => ({
  spent: line.spent,
  amount: line.amount,
  ...(line.further === undefined || line.further.length === 0 ? {} : { further: line.further }),
  ...(line.step === 'merge' ? { merge: true } : {})
});

/** A payment journal version or line a read skipped, and why: said to the person, never taken as nothing. */
export interface JournalLineUnread {
  readonly version: number;
  readonly why: string;
}

const lineText = (line: unknown): string => {
  try {
    return JSON.stringify(line, (_k, v) => (typeof v === 'bigint' ? `${v}n` : v));
  } catch {
    return String(line);
  }
};

/** Everything the payment journal says was attempted against one vault, the union of the lines of every filed version,
 * in the shape the rebuild takes. A version or line that does not read is named in `unread`, never dropped silently. */
export const attemptsFromJournalVersions = (input: {
  payments: readonly (FiledPoolVersion | PassedOverVersion)[];
  opener: JournalOpener;
  /** `accept` only for versions read from a store that kept records before they were labelled. */
  unlabelled?: 'accept' | 'refuse';
}): AttemptedVaultCalls & {
  versionsRead: number;
  passedOver: number;
  unread: readonly JournalLineUnread[];
} => {
  const unread: JournalLineUnread[] = [];
  const saidAlready = new Set<string>();
  const say = (version: number, why: string, line?: unknown): void => {
    const key = line === undefined ? `${version}:${why}` : lineText(line);
    if (saidAlready.has(key)) return;
    saidAlready.add(key);
    unread.push({ version, why });
  };
  const pages: { version: number; lines: readonly unknown[] }[] = [];
  for (const v of input.payments) {
    if (v.neverEntered === true) continue;
    try {
      const opened = openPool(v.sealed, input.opener.id, input.opener.wrappingSecret, {
        record: PAYMENT_JOURNAL_PAGE.record,
        unlabelled: input.unlabelled ?? 'refuse'
      });
      pages.push({ version: v.version, lines: PAYMENT_JOURNAL_PAGE.linesOf(opened) });
    } catch (e) {
      say(v.version, e instanceof Error ? e.message : String(e));
    }
  }

  const payments = new Map<string, AttemptedStep>();
  for (const page of pages) {
    for (const line of page.lines) {
      const read = paymentStep.safeParse(line);
      if (!read.success) {
        say(
          page.version,
          'a payment journal line is not an attempt (the notes it spends and the amount), so it is not read',
          line
        );
        continue;
      }
      const { spent, further, step, amount } = read.data;
      const attempt = stepOfLine({ spent, further: further ?? [], step, amount });
      payments.set(attemptKey(attempt), attempt);
    }
  }

  return {
    payments: [...payments.values()],
    versionsRead: pages.length,
    passedOver: input.payments.filter((v) => v.neverEntered === true).length,
    unread
  };
};
