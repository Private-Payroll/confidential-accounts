/* The person's answers in the wallet's window during one action: the one Confirm of what a step read, and its fees. */
import type { ActStop } from 'midnight-identity/profile/channel';

import { ActionStopped, type RunOf } from './action-run-shapes.js';
import type { Words } from './definition.js';

/** What one action's questions are handed by the run that owns them. */
export interface ActionConfirmsDoors {
  readonly run: Pick<RunOf, 'confirm' | 'stop'>;
  /** Aborted when the action ends or is stopped: an open question then answers no. */
  readonly cut: AbortSignal;
  readonly now: () => number;
  readonly deadline: number;
  readonly latched: () => ActStop | null;
  readonly closed: () => boolean;
  /** How many transactions or writes the action has handed over so far. */
  readonly handedOver: () => number;
  /** Where the action is, as its log lines name it. */
  readonly where: () => string;
  readonly log: (line: string) => void;
}

/** One action's questions, as a step reaches them. */
export interface ActionConfirms {
  confirm(lines: readonly Words[]): Promise<void>;
  confirmFee(lines: readonly Words[], fee?: bigint): Promise<boolean>;
  confirmItsOwnFee(lines: readonly Words[]): Promise<boolean>;
}

/** The questions of the action `doors` describe. */
export function actionConfirms(doors: ActionConfirmsDoors): ActionConfirms {
  const { now, deadline, cut } = doors;
  const { confirm: asked, stop } = doors.run;
  const stoppedYet = (): void => {
    const latched = doors.latched();
    if (latched !== null) throw new ActionStopped(latched);
    if (doors.closed() || stop.aborted) throw new ActionStopped('stopped');
  };
  /* The one Confirm comes before anything is handed over to be sent or written, and is asked once; Stop, the end and
   * the deadline answer no. A keep of the person's own sealed saved keys is not counted: it sends nothing out. */
  let confirmAsked = false;
  const askedInTheWindow = async (lines: readonly Words[], asks: 'read' | 'fee'): Promise<boolean> => {
    const yes = await new Promise<boolean>((resolve) => {
      if (cut.aborted) {
        resolve(false);
        return;
      }
      cut.addEventListener('abort', () => resolve(false), { once: true });
      Promise.resolve()
        .then(() => asked!(lines, cut, asks))
        .then(
          (said) => resolve(said === true),
          () => resolve(false)
        );
    });
    stoppedYet();
    if (!yes) return false;
    if (now() >= deadline) throw new ActionStopped('out-of-time');
    return true;
  };
  const confirm = async (lines: readonly Words[]): Promise<void> => {
    stoppedYet();
    if (confirmAsked || doors.handedOver() > 0 || asked === undefined) throw new ActionStopped('step-failed');
    confirmAsked = true;
    if (!(await askedInTheWindow(lines, 'read'))) throw new ActionStopped('stopped');
    doors.log(`${doors.where()}: confirmed in the window`);
  };
  /* The one ask after a hand-over, a fee from the person's own DUST: a no answers every later ask no, a yes covers
   * later fees no larger than `fee`. Stop, a window that cannot ask, or an ask while one is open answers no. */
  let feeAnswer: { readonly yes: boolean; readonly fee: bigint | undefined } | undefined;
  const confirmFee = async (lines: readonly Words[], fee?: bigint): Promise<boolean> => {
    stoppedYet();
    if (asked === undefined) return false;
    if (feeAnswer !== undefined) {
      if (!feeAnswer.yes) return false;
      if (fee !== undefined && feeAnswer.fee !== undefined && fee <= feeAnswer.fee) return true;
    }
    feeAnswer = { yes: false, fee };
    const yes = await askedInTheWindow(lines, 'fee');
    feeAnswer = { yes, fee };
    doors.log(`${doors.where()}: the fee ${yes ? 'confirmed' : 'declined'} in the window`);
    return yes;
  };
  /* The fee of the registry write after the steps, asked on its own: no earlier answer of the action covers it. */
  const confirmItsOwnFee = async (lines: readonly Words[]): Promise<boolean> => {
    stoppedYet();
    if (asked === undefined) return false;
    const yes = await askedInTheWindow(lines, 'fee');
    doors.log(`the registry write's fee ${yes ? 'confirmed' : 'declined'} in the window`);
    return yes;
  };
  return { confirm, confirmFee, confirmItsOwnFee };
}
