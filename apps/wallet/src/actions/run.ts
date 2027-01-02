/** Runs one action whole, and says how each step ended. */
import type { ActEnded, ActStop, StepAt } from 'midnight-identity/profile/channel';
import {
  ACT_ENDED_SCHEMA,
  ACT_REFUSED_CODE,
  ACT_REFUSED_KEY,
  MOST_ACT_STEPS,
  readOutcome
} from 'midnight-identity/profile/channel';
import type { ReadKeysReleased } from 'midnight-identity/profile/read-keys-release';
import { entersOnly, intentShapeOf, routeOf, writesIn } from 'midnight-identity/profile/request';

import { alwaysPaysOwnFees } from '../accounts/own-fees.js';
import { actionConfirms } from './action-confirms.js';
import {
  actionLog,
  ActionStopped,
  cutAtStop,
  cutFromOutside,
  DEADLINE_MARGIN_MS,
  HEARTBEAT_MS,
  heldThrough,
  mayLandOnAStop,
  MOST_ACT_MS,
  PAGE_PATIENCE_MS,
  type Raced,
  REGISTRY_WRITE_MS,
  type RunEnded,
  type RunOf,
  type RunState,
  type SeenOfTheSteps,
  thrown
} from './action-run-shapes.js';
import { actionSavedKeys } from './action-saved-keys.js';
import { listedOnceOver, mustBeRead } from './how-it-ended.js';
import { keysAtTheEnd, readKeysAtTheEnd } from './keys-at-the-end.js';
export {
  ActionStopped,
  DEADLINE_MARGIN_MS,
  HEARTBEAT_MS,
  PAGE_PATIENCE_MS,
  REGISTRY_WRITE_MS,
  type RunState
} from './action-run-shapes.js';
import { withinItsTime } from 'vaults-core/midnight/payer-time.js';
import { CompanyChangedMeanwhile } from 'vaults-web-shared/company-view-probe.js';
import { ServiceNotReached, serviceNotReached } from 'vaults-web-shared/hand-over.js';
import {
  type AnsweredCall,
  creationRecordSource,
  feeSource,
  invitationSource,
  superAdminChangeSource
} from 'vaults-web-shared/service-asks.js';

import { MARK_UNREAD } from '../keyring/keyring-marks.js';
import { checkedChannel, SecretWouldCross } from '../keyring/nothing-secret-crosses.js';
import {
  type ActionDefinition,
  type Held,
  type StepContext,
  type StepEnd,
  StepRefused,
  type StepStage,
  type Words
} from './definition.js';
import {
  type CompanyReadAgain,
  gateRefusal,
  type MovingSend,
  serviceCallOver,
  StepViews,
  type StraightDoor
} from './step-views.js';

/**
 * Lines kept under the window's headline at the end: all but the first when done, all of them after a no to a fee, and
 * otherwise only the unread-mark line.
 */
const moreAtTheEnd = (shown: readonly Words[], ended: ActEnded['ended'], isANo: boolean): readonly Words[] => {
  if (ended === 'done') return shown.slice(1);
  return isANo ? shown : shown.filter(({ key }) => key === MARK_UNREAD);
};

/**
 * Runs one action step by step over its ask's one channel, within the wallet's own deadline and limits, and always ends
 * with exactly one terminal answer; nothing leaves this wallet after Stop.
 */
export async function runAction(run: RunOf): Promise<RunEnded> {
  const { request, definition, now = Date.now } = run;
  /* Every message to the page is checked for a secret of the saved keys first (`nothing-secret-crosses.ts`). */
  const channel = checkedChannel(run.channel);
  const log = actionLog(run.log, request.intent.name);
  const deadline = Math.min(request.expiresAt - DEADLINE_MARGIN_MS, now() + MOST_ACT_MS);
  let total = 1;
  /*
   * How many transactions and writes have been handed over so far, answered or not: every service call that writes, and
   * every transaction this wallet sent itself.
   */
  let handedOver = 0;
  /* How many of `handedOver` only entered something that was already filed. */
  let entered = 0;
  /*
   * How many transactions this wallet handed to the chain or to the company's own service itself. The page never sees
   * them, and after a stop each of them may still land.
   */
  let sentStraight = 0;
  /* How many of `sentStraight` went through, so that a later refusal is never told as if nothing had been paid. */
  let went = 0;
  /* Whether the network refused the last transaction handed over in a way that means it can never land. */
  let notTaken = false;
  let current = 1;
  let says: Words | null = null;
  /* The kind of refusal the step that refused named, if it named one. */
  let refusedCode: string | undefined;
  const shownAtTheEnd: Words[] = [];
  const told: Record<string, string | number> = {};
  /* How each step ended, by its place, once it has. */
  const seen: SeenOfTheSteps = { passed: [] };
  /* The read keys a reader's action hands over, sent only when it ends done (`releaseReadKeys`). */
  let readKeys: ReadKeysReleased | null = null;
  /* Set once the action is ending: nothing is handed over after it. */
  let closed = false;
  /* Set by a call the page refused or did not answer: the action stops at that step, whatever the step does. */
  let latched: ActStop | null = null;
  /* Every write handed over, in turn: the next waits for the page's answer to the one before. */
  let queue: Promise<unknown> = Promise.resolve();
  /* Whether the step running now has returned. */
  let stepSettled = true;
  let ended: RunEnded | null = null;
  /* The opened wallet, reachable from a step only until the action ends. */
  let released = false;
  const keys = (): Held => {
    if (released) throw new ActionStopped('stopped');
    return run.held;
  };
  const held = heldThrough(keys);
  /* Aborted at Stop, at the deadline and when the action ends: what each step is given to stop building. */
  const cut = cutAtStop(run.stop);

  /*
   * What a stop for a refused check says of its refusal: the key of the words, and the code the step named, each only
   * in the shape the page reads. Never the words' values, which can hold what was entered or read.
   */
  const refusalOf = (why: ActStop | null): { refused?: string; code?: string } => {
    if (why !== 'check-failed' || says === null || !ACT_REFUSED_KEY.test(says.key)) return {};
    return {
      refused: says.key,
      ...(refusedCode !== undefined && ACT_REFUSED_CODE.test(refusedCode) ? { code: refusedCode } : {})
    };
  };
  /* A step begins with nothing said of what it is doing. */
  const startsStep = (n: number): void => {
    current = n;
    seen.doing = undefined;
  };
  const endedAs = (n: number, end: StepEnd | void) => {
    seen.passed[n - 1] = end ?? 'done';
    return { of: 'ran' as const };
  };
  const where = (): RunState => {
    const { doing, ...rest } = seen;
    return {
      step: current,
      steps: total,
      ...rest,
      ...(doing === undefined ? {} : { doing }),
      passed: [...seen.passed]
    };
  };
  const watch = (): void => {
    run.watch?.(where());
  };
  const nowDoing = (stage: StepStage | undefined): void => {
    if (seen.doing === stage) return;
    seen.doing = stage;
    watch();
  };
  /* A message refused for holding a secret stops the action where it is: nothing more is sent for it. */
  const sending = <T>(send: () => T): T => {
    try {
      return send();
    } catch (e) {
      if (!(e instanceof SecretWouldCross)) throw e;
      latched = 'step-failed';
      closed = true;
      watch();
      throw new ActionStopped(latched);
    }
  };

  const inTurn = <T>(next: () => Promise<T>): Promise<T> => {
    const mine = queue.then(next);
    queue = mine.catch(() => undefined);
    return mine;
  };
  const shape = intentShapeOf(request.intent.name);
  /*
   * The views opened by the step now running, which are also the gate every send of that step passes (`StepViews`), and
   * whether the words the action ends with came from that gate.
   */
  let views: StepViews | null = null,
    saidByTheGate = false;
  /*
   * If nothing was handed over yet, the gate's words are shown. If something was, the step's own words about what it
   * sent are shown instead.
   */
  const latchedAtTheGate = (words: Words): ActStop => {
    says = words;
    saidByTheGate = handedOver === 0;
    latched = 'check-failed';
    closed = true;
    watch();
    return latched;
  };
  const show = (words: Words): void => {
    shownAtTheEnd.push(words);
  };
  /* The person's saved keys, opened once on a step's first use, and let go when the action ends. */
  const saved = actionSavedKeys({
    run,
    keys,
    now,
    deadline,
    latched: () => latched,
    closed: () => closed,
    latch: (why) => {
      latched = why;
      closed = true;
      watch();
    },
    show,
    sending,
    latchWith: (words) => latchedAtTheGate(words),
    inTurn,
    keep: (at, sealed, ifVersion) => channel.keep(at, sealed, ifVersion)
  });

  const gate = async (
    into: readonly { readonly vault: string }[] = [],
    calls: readonly MovingSend[] = []
  ): Promise<void> => {
    if (latched !== null) throw new ActionStopped(latched);
    if (closed || run.stop.aborted) throw new ActionStopped('stopped');
    const noting = saved.noted();
    if (noting !== null) await noting;
    try {
      if (views?.changed() === true) throw new CompanyChangedMeanwhile([]);
      await views?.check(into, calls);
    } catch (e) {
      const { words, marks } = gateRefusal(e, handedOver);
      throw Object.assign(
        words === null ? (e instanceof Error ? e : new Error(String(e))) : new ActionStopped(latchedAtTheGate(words)),
        marks
      );
    }
  };
  /*
   * Sends a transaction of this wallet's own. The gate runs when the send starts, unless the send always runs it
   * itself, and again each time the send asks. A send may be marked as handed over only after the gate has run.
   */
  const sendStraight = async <T>(
    send: (door: StraightDoor) => Promise<T>,
    into: readonly { readonly vault: string }[] = [],
    calls: readonly { readonly circuit: string; readonly contract: string }[] = [],
    readAgain: CompanyReadAgain = 'as-it-starts'
  ): Promise<T> => {
    let handed = false;
    const before = seen.doing;
    let readAgainNow = false;
    const ready = async (): Promise<void> => {
      await inTurn(() => gate(into, calls));
      readAgainNow = true;
    };
    if (readAgain === 'as-it-starts') await ready();
    try {
      const done = await send({
        ready,
        wentBefore: () => went > 0,
        handedOver: () => {
          if (!readAgainNow) throw new Error('this wallet sends nothing before it has read the company again');
          handed = true;
          handedOver += 1;
          sentStraight += 1;
          notTaken = false;
          /* From here to its end the send waits on its fee and the network: said so by a step that says what it does. */
          if (seen.doing !== undefined) nowDoing('awaiting-network');
        },
        refusedForGood: () => {
          if (!handed) return;
          handed = false;
          handedOver -= 1;
          sentStraight -= 1;
          notTaken = true;
        }
      });
      if (handed) went += 1;
      return done;
    } finally {
      if (handed) views?.sent(calls);
      else views?.notSent(calls);
      if (seen.doing === 'awaiting-network') nowDoing(before);
    }
  };
  const callOne = async (
    at: StepAt,
    method: 'GET' | 'PUT' | 'POST',
    path: string,
    body?: string
  ): Promise<{ status: number; body: unknown }> => {
    if (latched !== null) throw new ActionStopped(latched);
    if (closed || run.stop.aborted) throw new ActionStopped('stopped');
    if (now() >= deadline) throw new ActionStopped('out-of-time');
    const route = shape === undefined ? null : routeOf(shape, method, path);
    if (route === null) {
      latched = 'call-refused';
      closed = true;
      watch();
      throw new ActionStopped(latched);
    }
    const carries = writesIn(route);
    const noting = carries ? saved.noted() : null;
    if (noting !== null) {
      await noting;
      if (latched !== null) throw new ActionStopped(latched);
      if (closed || run.stop.aborted) throw new ActionStopped('stopped');
    }
    if (carries) handedOver += 1;
    if (entersOnly(route)) entered += 1;
    const answered = sending(() => channel.call(at, method, path, body));
    const patience = Math.max(0, Math.min(PAGE_PATIENCE_MS, deadline - now()));
    const outcome = await withinItsTime(answered, patience, () => 'late' as const);
    if (typeof outcome === 'object') {
      return { status: outcome.status, body: outcome.body };
    }
    if (outcome === 'gone') throw new ActionStopped('stopped');
    if (outcome === 'unreached' || outcome === 'late') {
      /* No answer from the service does not stop the action: a step decides whether it can go on without it. */
      /* Once anything of this action was handed over, no unanswered call says nothing was sent. */
      throw new ServiceNotReached(
        outcome === 'late'
          ? "the company's service did not answer in time"
          : "the company's service could not be reached",
        !carries && handedOver === 0
      );
    }
    latched = outcome === 'refused' ? 'call-refused' : 'no-call-answer';
    closed = true;
    watch();
    throw new ActionStopped(latched);
  };
  const callsAt = (at: StepAt) => ({
    inTurn: serviceCallOver((method, path, body) => inTurn(() => callOne(at, method, path, body))),
    direct: serviceCallOver((method, path, body) => callOne(at, method, path, body))
  });
  const tell = (outcome: Readonly<Record<string, string | number>>): void => {
    Object.assign(told, outcome);
  };
  const releaseReadKeys = (given: ReadKeysReleased): void => {
    readKeys = given;
  };
  const sentByTheWallet = (): void => {
    handedOver += 1;
    sentStraight += 1;
    views?.sent();
  };
  const { confirm, confirmFee, confirmItsOwnFee, proveHereInstead, saidNoToAFee } = actionConfirms({
    run,
    cut: cut.signal,
    now,
    deadline,
    latched: () => latched,
    closed: () => closed,
    close: () => void (closed = true),
    handedOver: () => handedOver - entered,
    where: () => `step ${current} of ${total}`,
    log
  });

  const finish = async (why: ActStop | null, step: number): Promise<RunEnded> => {
    closed = true;
    await saved.keptNoted();
    if (ended !== null) return ended;
    released = true;
    cut.abort();
    /* A stop counts a transaction this wallet sent itself as not confirmed, since it may be on the chain; an action that
     * ran to its end read back what it sent, so it ends with nothing unconfirmed. */
    const mayLandYet = mayLandOnAStop(sentStraight, seen);
    const mayLand = why === null ? 0 : mayLandYet.count;
    const answer: ActEnded = Object.freeze({
      schema: ACT_ENDED_SCHEMA,
      nonce: request.nonce,
      intent: request.intent.name,
      ended: why === null ? ('done' as const) : ('stopped' as const),
      step,
      steps: total,
      unconfirmed: mayLand,
      ...(why === null ? {} : { why }),
      ...refusalOf(why),
      ...((): { outcome?: Readonly<Record<string, string | number>> } => {
        const outcome = Object.keys(told).length === 0 ? undefined : readOutcome({ ...told }, request.intent.name);
        return outcome === undefined || outcome === null ? {} : { outcome };
      })(),
      ...keysAtTheEnd(saved.toldAtTheEnd(), request, run.held.identity, saved.ownCompanyOf),
      ...readKeysAtTheEnd(request.intent.name, why, readKeys)
    });
    const asItEnded = (end: ActEnded): RunEnded => ({
      ended: end,
      says: end.ended === 'done' ? (shownAtTheEnd[0] ?? null) : says,
      more: moreAtTheEnd(shownAtTheEnd, end.ended, saidNoToAFee()),
      abandoned: !stepSettled,
      /* What was sent before a no to a fee was read back before the fee was asked. */
      ...(end.ended === 'done' ? {} : { ...mayLandYet.held, ...(saidNoToAFee() && went > 0 && { went }) }),
      ...(end.ended !== 'done' && notTaken && { notTaken }),
      listed: listedOnceOver(definition, request, where(), end)
    });
    let sent: ActEnded = mustBeRead(asItEnded(answer)) ? Object.freeze({ ...answer, stays: true as const }) : answer;
    try {
      channel.answer(sent);
    } catch (e) {
      if (!(e instanceof SecretWouldCross)) throw e;
      /* The end answer held a secret: it is not sent, and the page is told the action stopped, with nothing else. */
      sent = Object.freeze({
        schema: ACT_ENDED_SCHEMA,
        nonce: request.nonce,
        intent: request.intent.name,
        ended: 'stopped' as const,
        step,
        steps: total,
        unconfirmed: mayLandYet.count,
        why: 'step-failed' as const,
        stays: true as const
      });
      channel.answer(sent);
    }
    ended = Object.freeze(asItEnded(sent));
    log(
      sent.ended === 'done'
        ? `done, ${sent.steps} of ${sent.steps} steps`
        : `stopped at step ${sent.step} of ${sent.steps}: ${sent.why ?? 'step-failed'} (unconfirmed ${sent.unconfirmed})` +
            (sent.refused === undefined
              ? ''
              : ` (refused: ${sent.refused}${sent.code === undefined ? '' : ` ${sent.code}`})`)
    );
    return ended;
  };

  /* After a cut, what the step already handed over decides how the action ends. */
  const afterTheCut = async (
    raced: { readonly of: 'cut'; readonly why: ActStop },
    ran: Promise<Raced>
  ): Promise<RunEnded> => {
    /* A transaction already with the page is waited for, so the counts say what the page did with it. */
    closed = true;
    cut.abort();
    await queue;
    if (latched !== null) return finish(latched, current);
    if (raced.why !== 'stopped') return finish(raced.why, current);
    /* After Stop, a step that is only finishing what it already handed over may still finish, and counts as done. */
    const bound = Math.max(0, Math.min(PAGE_PATIENCE_MS, deadline - now()));
    const after = await withinItsTime(ran, bound, () => null);
    if (latched !== null) return finish(latched, current);
    if (after?.of !== 'ran') return finish(raced.why, current);
    return current === total ? finish(null, total) : finish(raced.why, current + 1);
  };
  /* After a step settles, a latched stop or a failed step ends the action; null lets the next step run. */
  const afterTheStep = async (raced: Exclude<Raced, { readonly of: 'cut' }>): Promise<RunEnded | null> => {
    await queue;
    const stopped = latched === null ? (views?.stoppedWith(handedOver) ?? null) : null;
    if (stopped !== null) latchedAtTheGate(stopped);
    if (latched !== null) {
      /* A step that says why its refused transaction was refused keeps its words; the end still says it was refused. */
      /* What the gate found is what the action ends saying, whatever a step that caught the stop threw after it. */
      if (raced.of === 'failed' && raced.error instanceof StepRefused && !saidByTheGate) says = raced.error.words;
      return finish(latched, current);
    }
    /* A step that words what the no came to keeps its words and its code; the last one may still end as done. */
    if (saidNoToAFee() && (raced.of === 'failed' ? !(raced.error instanceof StepRefused) : current < total))
      return finish('stopped', current);
    if (raced.of === 'failed') {
      if (raced.error instanceof StepRefused) {
        says = raced.error.words;
        refusedCode = raced.error.code;
        return finish('check-failed', current);
      }
      /*
       * When the service gave no answer and the step had no way round it, the action stops with `no-call-answer`, so
       * the page says that the call may have been sent.
       */
      const why =
        raced.error instanceof ActionStopped
          ? raced.error.why
          : serviceNotReached(raced.error)
            ? 'no-call-answer'
            : 'step-failed';
      return finish(why, current);
    }
    return null;
  };

  /* Before the first step: the steps counted, Stop and the deadline read, and the action's own check run. Null lets the first step run. */
  const beforeTheSteps = async (steps: ReturnType<ActionDefinition['steps']>): Promise<RunEnded | null> => {
    total = Math.max(1, Math.min(steps.length, MOST_ACT_STEPS));
    if (steps.length === 0 || steps.length > MOST_ACT_STEPS) return finish('too-many', 1);
    if (run.stop.aborted) return finish('stopped', 1);
    if (now() >= deadline) return finish('out-of-time', 1);

    let found: Words | null;
    try {
      found = await definition.check(request.intent, held);
    } catch (e) {
      log(`its check threw: ${thrown(e)}`);
      found = { key: 'act.over.check-threw' };
    }
    if (found !== null) {
      says = found;
      return finish('check-failed', 1);
    }
    return null;
  };

  /* The registry write a step named owed (`registryEntryOwed`), the last one named. */
  let owedWrite: ((context: StepContext) => Promise<void>) | null = null;
  /* What a step, or the registry write after the steps, is handed: the action's doors at `at`, through its own views. */
  const contextAt = (at: StepAt, stepViews: StepViews, feeOfItsOwn = false): StepContext => {
    const answeredAt: AnsweredCall = (method, path, body) => inTurn(() => callOne(at, method, path, body));
    return {
      intent: request.intent,
      asker: request.requester,
      person: request.person ?? null,
      held,
      at,
      signal: cut.signal,
      timeLeft: () => deadline - now(),
      keyring: saved.savedKeysAt(at),
      tell,
      show,
      confirm,
      confirmFee: feeOfItsOwn ? confirmItsOwnFee : confirmFee,
      saidNoToAFee,
      proveHereInstead,
      heldByAService: (notSentHere) => void (seen.heldByAService = notSentHere),
      sentByTheWallet,
      proposingApproves: (approves) => {
        seen.proposingApproves = approves;
        watch();
      },
      doing: (stage) => {
        /* A step cut off and still running says nothing of the one after it. */
        if (at.step === current) nowDoing(stage ?? undefined);
      },
      releaseReadKeys,
      viewFor: stepViews.viewFor,
      sendStraight,
      movesWhoHolds: stepViews.movesWhoHolds,
      invitations: invitationSource(answeredAt),
      fees: feeSource(answeredAt),
      paysOwnFees: alwaysPaysOwnFees(),
      creation: creationRecordSource(answeredAt),
      superAdmins: superAdminChangeSource(answeredAt),
      registryEntryOwed: (write) => {
        owedWrite = write;
      }
    };
  };
  /* The registry write a step named owed, after every step passed: at most `REGISTRY_WRITE_MS`, Stop or the deadline;
   * whatever it throws is logged and changes nothing of how the action ends, and what was not written stays owed. */
  const owedAfterTheSteps = async (outside: Promise<ActStop>): Promise<void> => {
    const write = owedWrite;
    if (write === null || latched !== null || closed || run.stop.aborted || now() >= deadline) return;
    watch();
    const at: StepAt = { step: total, steps: total };
    const stepViews = (views = new StepViews(callsAt(at)));
    const said = await withinItsTime(
      Promise.race([
        write(contextAt(at, stepViews, true)).then(
          () => null,
          (e: unknown) => `it threw: ${thrown(e)}`
        ),
        outside.then((why) => `the action was cut short (${why})`)
      ]),
      Math.max(0, Math.min(REGISTRY_WRITE_MS, deadline - now())),
      () => 'its time ran out'
    ).finally(() => {
      stepViews.end();
    });
    if (said !== null) log(`the registry entry owed was not written, and stays owed: ${said}`);
  };

  let beat: ReturnType<typeof setInterval> | undefined;
  try {
    const steps = definition.steps(request.intent);
    const early = await beforeTheSteps(steps);
    if (early !== null) return early;

    beat = setInterval(() => {
      channel.step({ step: current, steps: total });
    }, HEARTBEAT_MS);

    const outside = cutFromOutside(run.stop, cut.signal, () => deadline - now());

    for (const [i, step] of steps.entries()) {
      startsStep(i + 1);
      if (latched !== null) return await finish(latched, i);
      if (run.stop.aborted) return await finish('stopped', current);
      if (now() >= deadline) return await finish('out-of-time', current);
      const at: StepAt = { step: current, steps: total };
      channel.step(at);
      watch();
      log(`step ${current} of ${total} started: ${step.title.key}`);
      stepSettled = false;
      const stepViews = (views = new StepViews(callsAt(at)));
      const ran: Promise<Raced> = Promise.resolve()
        .then(() => step.run(contextAt(at, stepViews)))
        .then(
          (end) => endedAs(at.step, end),
          (error: unknown) => {
            log(`step ${at.step} of ${at.steps} threw: ${thrown(error)}`);
            return { of: 'failed' as const, error };
          }
        )
        .finally(() => {
          stepSettled = true;
          stepViews.end();
        });
      const raced = await Promise.race([ran, outside.then((why) => ({ of: 'cut' as const, why }))]);
      if (raced.of === 'cut') return await afterTheCut(raced, ran);
      const over = await afterTheStep(raced);
      if (over !== null) return over;
    }
    /*
     * Seats are removed from the saved keys last. The page may not have kept that last copy of the keys, so nothing may
     * be sealed or sent after it.
     */
    await owedAfterTheSteps(outside).then(() => saved.seatsLetGo({ step: total, steps: total }, outside));
    return await finish(null, total);
  } catch (e) {
    log(`threw at step ${current} of ${total}: ${thrown(e)}`);
    return await finish('step-failed', current);
  } finally {
    if (beat !== undefined) clearInterval(beat);
    released = true;
    saved.letGo();
    cut.abort();
  }
}
