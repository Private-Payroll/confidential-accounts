/** One payment from this wallet, driven through a handed-in facade: read back, confirmed, proved, written down, sent, watched. */
import { describeFailure } from '../lib/failure-text.js';
import type { SendController, SendDoors, SendPlan, SendState } from './send.js';
import { authorisedAndProven, balancedAndConfirmed, sendRun, submittedAndWatched } from './send-steps.js';

/** One send, driven start to finish: states arrive through `onState`, and the handle carries confirm, cancel and detach. */
export function runSend(
  doors: SendDoors,
  plan: SendPlan,
  onState: (state: SendState) => void
): SendController & { /** Resolves once nothing more will be told. */ readonly ended: Promise<void> } {
  const run = sendRun(onState);
  const { tell, leaveStages } = run;
  const ran = (async (): Promise<void> => {
    /* No state is reported before this returns, so the caller holds the handle before the first callback. */
    await Promise.resolve();
    try {
      const confirmed = await balancedAndConfirmed(run, doors, plan);
      if (confirmed === null) return;
      const proven = await authorisedAndProven(run, doors, confirmed);
      if (proven === null) return;
      await submittedAndWatched(run, doors, confirmed, proven);
    } catch (e) {
      /* A failure before the payment was submitted: nothing was sent. The last step tells every ending after that itself. */
      leaveStages();
      tell({
        name: 'refused',
        message: `${describeFailure(e)}. Nothing was sent and no money moved.`
      });
    } finally {
      leaveStages();
    }
  })();

  return {
    ended: ran.then(run.watched),
    confirm: () => run.decideAs('confirm'),
    cancel: () => run.decideAs('cancel'),
    /* Detaching silences this engine only: the written record is still settled by the home screen. */
    detach: run.detach
  };
}
