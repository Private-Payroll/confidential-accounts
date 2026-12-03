/** The attempt journals: what is written down before a vault's money moves, so a note the chain makes before the
 * pool is written is never left without a name, and how a rebuild reads them back over any store. */
import { z } from 'zod';

import type { Hex } from '../core/crypto.js';
import {
  DEPOSIT_CLAIM_LIVE_MS,
  type DepositMoney,
  depositNonceAt,
  type DepositNonceKey,
  DepositSlotTaken
} from './deposit-nonce.js';
import type { VaultCoin } from './vault-coins.js';
import type { DepositAttempt, DepositJournal, PaymentAttempt, PaymentJournal } from './vault-ledger.js';
import {
  assertNoSignerWouldLoseAccess,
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
import type { AttemptedVaultCalls } from './vault-recovery.js';

/** One signer who can open a sealed record here. */
export interface JournalOpener {
  readonly id: string;
  readonly wrappingSecret: Hex;
}

/** How many times a write that lost its version to another writer is tried again against a fresh read. */
export const JOURNAL_WRITE_ATTEMPTS = 5;

/** A journal opened while holding a line this build does not read: nothing is concluded from the rest, since that line
 * may be the one that answers; a new line is still journalled, the unread one carried as filed. */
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
/** A payment journal line read as the step it attempted; loose, so a field this build does not read survives the next
 * version of the journal. */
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

  /** Every line as filed, carried as it is into the next version, with the version, who it is wrapped for and how many
   * versions above it a departed seat filed; an absent record is an empty journal at version 0. */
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
    what: 'deposit' | 'payment',
    /** Asked of the lines as filed on every attempt, those that read and those that do not: an error it answers stops
     * the append, and nothing is written. */
    refuse?: (lines: readonly Line[], unread: readonly unknown[]) => Error | null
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
      assertNoSignerWouldLoseAccess(
        now.wrappedFor,
        to.map((s) => s.id),
        this.page.called
      );
      const read = this.read(now.lines);
      const refused = refuse?.(read.lines, read.unread) ?? null;
      if (refused !== null) throw refused;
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
        /* By name, not by `instanceof`: a store in another bundle raises the same refusal from another class object. */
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

  /** Files the lines `change` makes of the lines as filed, asked again after every lost race; null writes nothing.
   * Answers whether a version was filed, and refuses as `append` does. */
  async rewrite(change: (lines: readonly unknown[]) => readonly unknown[] | null): Promise<boolean> {
    let lost: unknown;
    for (let i = 1; i <= JOURNAL_WRITE_ATTEMPTS; i += 1) {
      const now = await this.filed();
      const lines = change(now.lines);
      if (lines === null) return false;
      const to = await this.signers();
      assertNoSignerWouldLoseAccess(
        now.wrappedFor,
        to.map((s) => s.id),
        this.page.called
      );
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

/** The deposit journal a ledger is handed, over any store. Its claim derives the nonce from the vault's deposit
 * nonce key, the coin and the slot, so no caller supplies a nonce the vault's secret cannot name again. */
export class DepositJournalInStore implements DepositJournal {
  private readonly journal: SealedJournal<'deposit-journal', DepositLine>;

  constructor(
    store: SealedPoolStore,
    vault: string,
    me: JournalOpener,
    /** Everybody who must be able to open what this writes: the pool's signers. */
    signers: () => Promise<readonly PoolSigner[]>,
    /** The key this vault's deposit nonces are derived from. */
    private readonly nonces: DepositNonceKey,
    /** Called once the line is stored, before the ledger calls the contract. */
    private readonly written: () => void = () => undefined
  ) {
    this.journal = new SealedJournal(store, vault, me, signers, DEPOSIT_JOURNAL_PAGE);
  }

  async open(): Promise<{ attempts: readonly DepositLine[]; version: number; passedOver: number }> {
    const now = await this.journal.open();
    return { attempts: now.lines, version: now.version, passedOver: now.passedOver };
  }

  nonceAt(_vaultAddress: string, money: DepositMoney, slot: number): Hex {
    return depositNonceAt(this.nonces, money, slot);
  }

  /** A slot claimed within `DEPOSIT_CLAIM_LIVE_MS` and not ended, or named by a line that does not read, refuses with
   * `DepositSlotTaken`, read again after each lost race, so two devices depositing at once take different slots. */
  async claim(vaultAddress: string, money: DepositMoney, slot: number, attemptedAt: string): Promise<DepositAttempt> {
    const nonce = depositNonceAt(this.nonces, money, slot);
    const at = Date.parse(attemptedAt);
    const { line } = await this.journal.append(
      vaultAddress,
      () => ({
        nonce,
        token: money.token,
        value: money.value,
        attemptedAt
      }),
      'deposit',
      (lines, unread) => {
        /* A line naming this slot's nonce that does not read may be a live claim on it, so the slot counts as taken. */
        if (unread.some((l) => namesNonce(l, nonce))) return new DepositSlotTaken(slot);
        const recent = lines.some(
          (l) =>
            l.nonce.toLowerCase() === nonce.toLowerCase() &&
            l.token.toLowerCase() === money.token.toLowerCase() &&
            l.value === money.value &&
            l.ended !== true &&
            !(at - Date.parse(l.attemptedAt) >= DEPOSIT_CLAIM_LIVE_MS)
        );
        return recent ? new DepositSlotTaken(slot) : null;
      }
    );
    this.written();
    return { coin: { nonce: line.nonce, token: line.token, value: line.value }, attemptedAt: line.attemptedAt };
  }
}

/** Marks ended the newest line naming a coin whose deposit was never handed over to be sent; an ended line or no
 * line writes nothing. Answers whether a version was filed, and throws when the line could not be marked. */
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

/** One step a journal says was attempted: every note it was about to spend, the first as `spent`, and what was
 * leaving; a merge sends nothing out and keeps one coin worth all of them. */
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

/** A journal version or line a read skipped, and why: said to the person, never taken as nothing. */
export interface JournalLineUnread {
  readonly record: 'deposit-journal' | 'payment-journal';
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

/** Everything the journals say was attempted against one vault, the union of the lines of every filed version, in
 * the shape the rebuild takes. A version or line that does not read is named in `unread`, never dropped silently. */
export const attemptsFromJournalVersions = (input: {
  deposits: readonly (FiledPoolVersion | PassedOverVersion)[];
  payments: readonly (FiledPoolVersion | PassedOverVersion)[];
  opener: JournalOpener;
  /** `accept` only for versions read from a store that kept records before they were labelled. */
  unlabelled?: 'accept' | 'refuse';
}): AttemptedVaultCalls & {
  versionsRead: { deposits: number; payments: number };
  passedOver: { deposits: number; payments: number };
  unread: readonly JournalLineUnread[];
} => {
  const unread: JournalLineUnread[] = [];
  const saidAlready = new Set<string>();
  const say = (record: JournalLineUnread['record'], version: number, why: string, line?: unknown): void => {
    const key = line === undefined ? `${record}:${version}:${why}` : `${record}:${lineText(line)}`;
    if (saidAlready.has(key)) return;
    saidAlready.add(key);
    unread.push({ record, version, why });
  };
  const open = <K extends JournalKind>(
    filed: readonly (FiledPoolVersion | PassedOverVersion)[],
    page: Pick<JournalPage<K, unknown>, 'record' | 'linesOf'>
  ): { version: number; lines: readonly unknown[] }[] => {
    const pages: { version: number; lines: readonly unknown[] }[] = [];
    for (const v of filed) {
      if (v.neverEntered === true) continue;
      try {
        const opened = openPool(v.sealed, input.opener.id, input.opener.wrappingSecret, {
          record: page.record,
          unlabelled: input.unlabelled ?? 'refuse'
        });
        pages.push({ version: v.version, lines: page.linesOf(opened) });
      } catch (e) {
        say(page.record, v.version, e instanceof Error ? e.message : String(e));
      }
    }
    return pages;
  };

  const depositPages = open(input.deposits, DEPOSIT_JOURNAL_PAGE);
  const deposits = new Map<string, VaultCoin>();
  for (const page of depositPages) {
    for (const line of page.lines) {
      const read = sealedCoin.safeParse(line);
      if (!read.success) {
        say(
          'deposit-journal',
          page.version,
          'a deposit journal line is not a coin (nonce, token, value), so it is not read',
          line
        );
        continue;
      }
      deposits.set(noteKey(read.data), read.data);
    }
  }

  const paymentPages = open(input.payments, PAYMENT_JOURNAL_PAGE);
  const payments = new Map<string, AttemptedStep>();
  for (const page of paymentPages) {
    for (const line of page.lines) {
      const read = paymentStep.safeParse(line);
      if (!read.success) {
        say(
          'payment-journal',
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
    deposits: [...deposits.values()],
    payments: [...payments.values()],
    versionsRead: { deposits: depositPages.length, payments: paymentPages.length },
    passedOver: {
      deposits: input.deposits.filter((v) => v.neverEntered === true).length,
      payments: input.payments.filter((v) => v.neverEntered === true).length
    },
    unread
  };
};
