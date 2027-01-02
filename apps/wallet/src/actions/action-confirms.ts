/* The person's answers in the wallet's window during one action: the one Confirm of what a step read, its fees, and whether
 * a payment is proved on this device after all. */
import type { ActStop } from 'midnight-identity/profile/channel';

import { ActionStopped, type Asks, type RunOf } from './action-run-shapes.js';
import type { Words } from './definition.js';

/** What one action's questions are handed by the run that owns them. */
export interface ActionConfirmsDoors {
  readonly run: Pick<RunOf, 'confirm' | 'stop'> & {
    readonly definition: Pick<RunOf['definition'], 'feeAsks' | 'sendsOnce'>;
  };
  /** Aborted when the action ends or is stopped: an open question then answers no. */
  readonly cut: AbortSignal;
  readonly now: () => number;
  readonly deadline: number;
  readonly latched: () => ActStop | null;
  readonly closed: () => boolean;
  /** Ends the run here: nothing more is sent or called, and no later step starts. */
  readonly close: () => void;
  /** How many transactions or writes the action has handed over so far. */
  readonly handedOver: () => number;
  /** Where the action is, as its log lines name it. */
  readonly where: () => string;
  readonly log: (line: string) => void;
}

/** One action's questions, as a step reaches them. */
export interface ActionConfirms {
  confirm(lines: readonly Words[], about?: 'earlier'): Promise<void>;
  confirmFee(lines: readonly Words[], fee?: bigint): Promise<boolean>;
  confirmItsOwnFee(lines: readonly Words[]): Promise<boolean>;
  proveHereInstead(lines: readonly Words[]): Promise<boolean>;
  /** Whether the person said no to a fee, which ended the action. */
  saidNoToAFee(): boolean;
}

/** Said with a fee question whose yes also pays the action's later fees. */
const COVERS_THE_REST: Words = { key: 'act.fee.covers-the-rest' };

/** The questions of the action `doors` describe. */
export function actionConfirms(doors: ActionConfirmsDoors): ActionConfirms {
  const { now, deadline, cut } = doors;
  const { confirm: asked, stop } = doors.run;
  const stoppedYet = (): void => {
    const latched = doors.latched();
    if (latched !== null) throw new ActionStopped(latched);
    if (doors.closed() || stop.aborted) throw new ActionStopped('stopped');
  };
  /* The one Confirm, asked once, before anything is handed over to be sent or written. Stop, the end of the action and
   * the deadline answer no. Only the person's sealed saved keys and what was filed earlier may be written before. */
  let confirmAsked = false;
  const askedInTheWindow = async (lines: readonly Words[], asks: Asks): Promise<boolean> => {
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
  const confirm = async (lines: readonly Words[], about?: 'earlier'): Promise<void> => {
    stoppedYet();
    if (confirmAsked || doors.handedOver() > 0 || asked === undefined) throw new ActionStopped('step-failed');
    confirmAsked = true;
    if (!(await askedInTheWindow(lines, about ?? 'read'))) throw new ActionStopped('stopped');
    doors.log(`${doors.where()}: confirmed in the window`);
  };
  /* A fee from the person's own DUST: a no ends the run, a yes covers later fees no larger than `fee`. Where `feeAsks` is
   * set, the question is the payment itself, and a no is its own answer and ends nothing. */
  let saidNo = false;
  let feeAnswer: { readonly yes: boolean; readonly fee: bigint | undefined } | undefined;
  const confirmFee = async (lines: readonly Words[], fee?: bigint): Promise<boolean> => {
    stoppedYet();
    if (asked === undefined) return false;
    if (feeAnswer !== undefined) {
      if (!feeAnswer.yes) return false;
      if (fee !== undefined && feeAnswer.fee !== undefined && fee <= feeAnswer.fee) return true;
    }
    feeAnswer = { yes: false, fee };
    /* What a yes covers is said with the question, where the action may send again. */
    const covers = fee === undefined || doors.run.definition.sendsOnce === true ? [] : [COVERS_THE_REST];
    const yes = await askedInTheWindow([...lines, ...covers], doors.run.definition.feeAsks ?? 'fee');
    feeAnswer = { yes, fee };
    if (!yes && doors.run.definition.feeAsks === undefined) {
      saidNo = true;
      doors.close();
    }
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
  /* The answer holds for the rest of the action. Whoever asks this remembers the yes and does not ask again. */
  const proveHereInstead = async (lines: readonly Words[]): Promise<boolean> => {
    stoppedYet();
    if (asked === undefined) return false;
    const yes = await askedInTheWindow(lines, 'prove-here');
    doors.log(`${doors.where()}: proving on this device ${yes ? 'confirmed' : 'declined'} in the window`);
    return yes;
  };
  return { confirm, confirmFee, confirmItsOwnFee, proveHereInstead, saidNoToAFee: () => saidNo };
}
