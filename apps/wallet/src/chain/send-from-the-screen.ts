/** A payment as the screen starts it: made in the wallet's worker, with its records and its yes kept on this side. */
import { describeFailure } from '../lib/failure-text.js';
import type { Proved } from '../session/proved.js';
import type { RehearsalScenario } from './rehearsal.js';
import {
  notKnownWords,
  recipientBech32,
  type SendController,
  type SendFacts,
  type SendPlan,
  type SendState
} from './send.js';
import type { PendingOutcome, SendRecords } from './send-record.js';
import { beingMade, refusedBesideItsLike } from './sends-being-made.js';
import type { ToLeave, WalletAsks } from './wallet-asks.js';
import { type Asked, type WalletWorker, WalletWorkerGone } from './wallet-worker-client.js';

/** The way a payment of one account goes. */
export interface SendWay {
  readonly account: number;
  /** The worker of the open wallet, asked for at the press. */
  readonly worker: () => WalletWorker;
  /** Which wallet pays. */
  readonly walletId: string;
  /** On a pretend chain of this name, which keeps its own records, and of which this page keeps no notes. */
  readonly pretend?: { readonly name: string; readonly scenario: RehearsalScenario };
  /** Ends what only this way uses. */
  readonly stop?: () => Promise<void>;
}

/** The handle the screen holds on its payment. */
export interface SendOnScreen extends Omit<SendController, 'confirm'> {
  /**
   * Says yes, with the passkey asked for this payment.
   *
   * @throws Error, with nothing sent, for a passkey that was not asked for this.
   */
  readonly confirm: (proved: Proved<'send'>) => void;
  /** Resolves once the payment has ended, or is told as not known yet, whether or not the screen was left. */
  readonly ended: Promise<void>;
}

const isOver = ({ name }: SendState): boolean => name !== 'working' && name !== 'confirm' && name !== 'unknown';

/** The records one payment is looked up in, written to and taken back from, and whether it now stands on them. */
function onRecord(records: SendRecords | undefined) {
  let written: ToLeave['draft'] | null = null;
  const kept = (): SendRecords => {
    if (records === undefined) throw new Error('this payment was given no records');
    return records;
  };
  return {
    written: () => written,
    atThePress: (payment: Parameters<SendRecords['atThePress']>[0]) => kept().atThePress(payment),
    write: async (leaving: ToLeave | null): Promise<null> => {
      if (leaving === null) throw new Error('a payment names what is to be written down of it');
      const { draft, before } = leaving;
      await kept().write(draft, before);
      written = draft;
      return null;
    },
    takeBack: async (): Promise<null> => {
      const [key = ''] = written?.identifiers ?? [];
      await kept().takeBack(key);
      written = null;
      return null;
    },
    leftUnsaved: async (key: string): Promise<null> => {
      await kept().leftUnsaved(key);
      return null;
    },
    settle: async ({ key, outcome }: { readonly key: string; readonly outcome: PendingOutcome }): Promise<null> => {
      await kept().settle(key, outcome);
      return null;
    }
  };
}

/**
 * Starts one payment. Left before Confirm it is cancelled; left after it, it goes on, and the home screen tells how it ended.
 */
export function startSend(
  way: SendWay & { readonly pending?: SendRecords },
  plan: SendPlan,
  onState: (state: SendState) => void
): SendOnScreen {
  const { account, walletId, pretend } = way;
  const payment = { recipientBech32: recipientBech32(plan.recipient), stars: plan.stars };
  const record = onRecord(way.pending);
  let confirmed = false;
  let left = false;
  let last: SendState | null = null;
  let facts: SendFacts | null = null;
  let note: ReturnType<typeof beingMade> | null = null;
  let asked: Asked<'send'> | null = null;
  let nowEnded = (): void => undefined;
  const ended = new Promise<void>((resolve) => {
    nowEnded = resolve;
  });

  const told = (state: SendState): void => {
    last = state;
    if (state.name === 'confirm') ({ facts } = state);
    if (!left) onState(state);
    if (left && state.name === 'refused') note?.stopped(state);
    else if (isOver(state) || state.name === 'unknown') note?.over();
    if (isOver(state) || state.name === 'unknown') nowEnded();
    /* The home screen asks the chain from here on. */
    if (left && state.name === 'unknown') asked?.letGo();
  };

  /**
   * The worker ended, or could not begin. If it ended before the person's yes, nothing was sent, though the payment's
   * record may have been written.
   */
  const gone = (cause: unknown): void => {
    if (last !== null && (isOver(last) || last.name === 'unknown')) return;
    const draft = cause instanceof WalletWorkerGone && !cause.yesGiven ? null : record.written();
    if (draft === null || facts === null) {
      told({ name: 'refused', message: `${describeFailure(cause)}. Nothing was sent and no money moved.` });
      return;
    }
    const { identifiers } = draft;
    const message = notKnownWords({ letGo: false, back: false });
    told({ name: 'unknown', identifiers, facts, stillWaiting: true, message, details: describeFailure(cause) });
  };

  const what: WalletAsks['send']['ask'] = { account, ...payment, ...(pretend !== undefined && { pretend }) };
  /* No state is reported before this returns, so the caller holds the handle before the first of them. */
  void Promise.resolve()
    .then(() => {
      asked = way.worker().ask('send', what, {
        news: told,
        stillWanted: () => confirmed,
        questions: {
          'at-the-press': async (same) => {
            if (pretend === undefined) refusedBesideItsLike(walletId, same);
            return record.atThePress(same);
          },
          leave: record.write,
          'not-left': record.takeBack,
          'left-unsaved': record.leftUnsaved,
          'keep-outcome': record.settle
        }
      });
      if (left) asked.say('cancel');
      return asked.answer;
    })
    .then(() => undefined, gone);

  return {
    ended,
    confirm: (proved) => {
      if (left || confirmed || last?.name !== 'confirm') return;
      proved.use('send', walletId);
      confirmed = true;
      if (pretend === undefined) note = beingMade(walletId, payment);
      asked?.say('confirm');
    },
    cancel: () => {
      if (!confirmed) asked?.say('cancel');
    },
    detach: () => {
      left = true;
      if (!confirmed) asked?.say('cancel');
      else if (last?.name === 'unknown') asked?.letGo();
    }
  };
}
