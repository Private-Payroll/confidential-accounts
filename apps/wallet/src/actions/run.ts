import type { ActEnded, ActStop, CalledOver, RelayLabel, StepAt } from 'midnight-identity/profile/channel';
import {
  ACT_ENDED_SCHEMA,
  ACT_REFUSED_CODE,
  ACT_REFUSED_KEY,
  MOST_ACT_RELAYS,
  MOST_ACT_STEPS,
  readOutcome
} from 'midnight-identity/profile/channel';
import type { ReadKeysReleased } from 'midnight-identity/profile/read-keys-release';
import { intentShapeOf, routeOf, sendsIn } from 'midnight-identity/profile/request';

import { actionConfirms } from './action-confirms.js';
import {
  actionLog,
  ActionStopped,
  cutAtStop,
  DEADLINE_MARGIN_MS,
  HEARTBEAT_MS,
  heldThrough,
  MOST_ACT_MS,
  type Raced,
  REGISTRY_WRITE_MS,
  RELAY_PATIENCE_MS,
  type RunEnded,
  type RunOf,
  thrown
} from './action-run-shapes.js';
import { actionSavedKeys } from './action-saved-keys.js';
import { keysAtTheEnd, readKeysAtTheEnd } from './keys-at-the-end.js';
export {
  ActionStopped,
  DEADLINE_MARGIN_MS,
  HEARTBEAT_MS,
  REGISTRY_WRITE_MS,
  RELAY_PATIENCE_MS,
  type RunState
} from './action-run-shapes.js';
import { CompanyChangedMeanwhile } from '../../../../packages/web-shared/src/company-view-probe.js';
import { ServiceNotReached, serviceNotReached } from '../../../../packages/web-shared/src/hand-over.js';
import { type AnsweredCall, feeSource, invitationSource } from '../../../../packages/web-shared/src/records-source.js';
import { checkedChannel, SecretWouldCross } from '../keyring/nothing-secret-crosses.js';
import { type ActionDefinition, type Held, type StepContext, StepRefused, type Words } from './definition.js';
import {
  answeredNothingSent,
  gateRefusal,
  type MovingSend,
  serviceCallOver,
  StepViews,
  type StraightDoor
} from './step-views.js';

/**
 * Runs one action step by step over its ask's one channel, within the wallet's own deadline and limits, and always ends
 * with exactly one terminal answer; transactions go to the page one at a time, and none after Stop.
 */
export async function runAction(run: RunOf): Promise<RunEnded> {
  const { request, definition, now = Date.now } = run;
  /* Every message to the page is checked for a secret of the saved keys first (`nothing-secret-crosses.ts`). */
  const channel = checkedChannel(run.channel);
  const log = actionLog(run.log, request.intent.name);
  const deadline = Math.min(request.expiresAt - DEADLINE_MARGIN_MS, now() + MOST_ACT_MS);
  let total = 1;
  let relayed = 0;
  let unconfirmed = 0;
  /* Transactions and writes handed over so far, answered or not: every relay, every call but a GET or a read, and every send this wallet made itself. */
  let handedOver = 0;
  /* Transactions this wallet handed to the chain or the company's own service itself; the page never sees them. */
  let sentStraight = 0;
  /* Calls carrying a transaction the page did not answer in time, counted in `unconfirmed` until the chain shows them. */
  let lateUnconfirmed = 0;
  let current = 1;
  let says: Words | null = null;
  /* The kind of refusal the step that refused named, if it named one. */
  let refusedCode: string | undefined;
  const shownAtTheEnd: Words[] = [];
  const told: Record<string, string | number> = {};
  /* The read keys a reader's action hands over, sent only when it ends done (`releaseReadKeys`). */
  let readKeys: ReadKeysReleased | null = null;
  /* Set once the action is ending: nothing is handed over after it. */
  let closed = false;
  /* Set by a transaction or call the page refused, or a transaction it did not answer: the action stops at that step, whatever the step does. */
  let latched: ActStop | null = null;
  /* Every transaction handed over, in turn: the next waits for the page's answer to the one before. */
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
  const watch = (): void => {
    run.watch?.({ step: current, steps: total, relayed, unconfirmed, told: { ...told } });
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

  const relayOne = async (at: StepAt, transaction: string, label?: RelayLabel): Promise<void> => {
    if (latched !== null) throw new ActionStopped(latched);
    if (closed || run.stop.aborted) throw new ActionStopped('stopped');
    if (now() >= deadline) throw new ActionStopped('out-of-time');
    handedOver += 1;
    const answered = sending(() => channel.relay(at, transaction, label));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const patience = new Promise<'late'>((resolve) => {
      timer = setTimeout(() => resolve('late'), Math.max(0, Math.min(RELAY_PATIENCE_MS, deadline - now())));
    });
    const outcome = await Promise.race([answered, patience]).finally(() => clearTimeout(timer));
    if (outcome === 'relayed') {
      relayed += 1;
      watch();
      return;
    }
    if (outcome === 'gone') throw new ActionStopped('stopped');
    /* Handed over and not confirmed: the page holds it and may still send it. */
    unconfirmed += 1;
    latched = outcome === 'refused' ? 'relay-refused' : 'no-relay-answer';
    closed = true;
    watch();
    throw new ActionStopped(latched);
  };
  const inTurn = <T>(next: () => Promise<T>): Promise<T> => {
    const mine = queue.then(next);
    queue = mine.catch(() => undefined);
    return mine;
  };
  const shape = intentShapeOf(request.intent.name);
  /* The views the step running now opened, the one gate every send of it passes (step-views.ts), and whether it spoke. */
  let views: StepViews | null = null,
    saidByTheGate = false;
  /* Before anything was handed over the gate's words stand; after, the step's own words for what it sent do. */
  const latchedAtTheGate = (words: Words): ActStop => {
    says = words;
    saidByTheGate = handedOver === 0;
    latched = 'check-failed';
    closed = true;
    watch();
    return latched;
  };
  const gate = async (
    into: readonly { readonly vault: string }[] = [],
    calls: readonly MovingSend[] = []
  ): Promise<void> => {
    if (latched !== null) throw new ActionStopped(latched);
    if (closed || run.stop.aborted) throw new ActionStopped('stopped');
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
  /* A send in its turn: the gate first, its reads made in the same turn, then the send; a send handed over is marked. */
  const gated = async <T>(send: () => Promise<T>, path?: string): Promise<T> => {
    await gate();
    const before = handedOver;
    let handed = true;
    try {
      const out = await send();
      handed = !answeredNothingSent(out);
      return out;
    } finally {
      if (handed && handedOver > before) views?.sent(path === undefined ? [] : [{ path }]);
      else views?.notSent(path === undefined ? [] : [{ path }]);
    }
  };
  const relay = (at: StepAt, transaction: string, label?: RelayLabel): Promise<void> =>
    inTurn(() => gated(() => relayOne(at, transaction, label)));

  /* A transaction this wallet sends itself: the gate in its turn first, again when the send asks, and marked once handed over. */
  const sendStraight = async <T>(
    send: (door: StraightDoor) => Promise<T>,
    into: readonly { readonly vault: string }[] = [],
    calls: readonly { readonly circuit: string; readonly contract: string }[] = []
  ): Promise<T> => {
    await inTurn(() => gate(into, calls));
    let handed = false;
    try {
      return await send({
        ready: () => inTurn(() => gate(into, calls)),
        handedOver: () => {
          handed = true;
          handedOver += 1;
          sentStraight += 1;
        }
      });
    } finally {
      if (handed) views?.sent(calls);
      else views?.notSent(calls);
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
    const carries = sendsIn(route, body) || (method !== 'GET' && route.reads !== true);
    if (carries) handedOver += 1;
    const answered = sending(() => channel.call(at, method, path, body));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const patience = new Promise<'late'>((resolve) => {
      timer = setTimeout(() => resolve('late'), Math.max(0, Math.min(RELAY_PATIENCE_MS, deadline - now())));
    });
    const outcome: CalledOver | 'late' = await Promise.race([answered, patience]).finally(() => clearTimeout(timer));
    if (typeof outcome === 'object') {
      if (sendsIn(route, body)) {
        if (outcome.status >= 200 && outcome.status < 300) relayed += 1;
        else unconfirmed += 1;
        watch();
      }
      return { status: outcome.status, body: outcome.body };
    }
    if (outcome === 'gone') throw new ActionStopped('stopped');
    if (outcome === 'unreached' || outcome === 'late') {
      /* No answer from the service does not stop the action: a step may go straight to the chain, and one that may have
       * reached the service reads the chain before it sends again. */
      if (outcome === 'late' && sendsIn(route, body)) {
        unconfirmed += 1;
        lateUnconfirmed += 1;
        watch();
      }
      /* Once anything of this action was handed over, no unanswered call says nothing was sent. */
      throw new ServiceNotReached(
        outcome === 'late'
          ? "the company's service did not answer in time"
          : "the company's service could not be reached",
        !carries && handedOver === 0
      );
    }
    if (sendsIn(route, body)) unconfirmed += 1;
    latched = outcome === 'refused' ? 'call-refused' : 'no-call-answer';
    closed = true;
    watch();
    throw new ActionStopped(latched);
  };
  const callInTurn = (at: StepAt, method: 'GET' | 'PUT' | 'POST', path: string, body?: string, viaAView = false) => {
    const route = shape === undefined ? null : routeOf(shape, method, path);
    const sends = !viaAView && route !== null && sendsIn(route, body);
    return inTurn(() => (sends ? gated(() => callOne(at, method, path, body), path) : callOne(at, method, path, body)));
  };
  const callsAt = (at: StepAt) => ({
    inTurn: serviceCallOver((method, path, body) => callInTurn(at, method, path, body, true)),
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
  /* The chain shows the call the page did not answer in time for: it is on the chain, no longer unconfirmed. */
  const seenOnTheChain = (): void => {
    if (lateUnconfirmed === 0) return;
    lateUnconfirmed -= 1;
    unconfirmed -= 1;
    watch();
  };
  const show = (words: Words): void => {
    shownAtTheEnd.push(words);
  };
  const { confirm, confirmFee, confirmItsOwnFee } = actionConfirms({
    run,
    cut: cut.signal,
    now,
    deadline,
    latched: () => latched,
    closed: () => closed,
    handedOver: () => handedOver,
    where: () => `step ${current} of ${total}`,
    log
  });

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
    sending,
    inTurn,
    keep: (at, sealed, ifVersion) => channel.keep(at, sealed, ifVersion)
  });

  const finish = (why: ActStop | null, step: number): RunEnded => {
    if (ended !== null) return ended;
    closed = true;
    released = true;
    cut.abort();
    /* A stop counts a transaction this wallet sent itself as not confirmed, since it may be on the chain; an action that
     * ran to its end read back what it sent, so it ends with nothing unconfirmed. */
    const mayLandOnAStop = Math.max(unconfirmed, Math.min(unconfirmed + sentStraight, MOST_ACT_RELAYS - relayed));
    const mayLand = why === null ? 0 : mayLandOnAStop;
    const answer: ActEnded = Object.freeze({
      schema: ACT_ENDED_SCHEMA,
      nonce: request.nonce,
      intent: request.intent.name,
      ended: why === null ? ('done' as const) : ('stopped' as const),
      step,
      steps: total,
      relayed,
      unconfirmed: mayLand,
      ...(why === null ? {} : { why }),
      ...refusalOf(why),
      ...((): { outcome?: Readonly<Record<string, string | number>> } => {
        const outcome = Object.keys(told).length === 0 ? undefined : readOutcome({ ...told }, request.intent.name);
        return outcome === undefined || outcome === null ? {} : { outcome };
      })(),
      ...keysAtTheEnd(saved.opened(), request, run.held.identity, saved.ownCompanyOf),
      ...readKeysAtTheEnd(request.intent.name, why, readKeys)
    });
    let sent: ActEnded = answer;
    try {
      channel.answer(answer);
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
        relayed,
        unconfirmed: mayLandOnAStop,
        why: 'step-failed' as const
      });
      channel.answer(sent);
    }
    const done = sent.ended === 'done';
    ended = Object.freeze({
      ended: sent,
      says: done ? (shownAtTheEnd[0] ?? null) : says,
      more: done ? shownAtTheEnd.slice(1) : [],
      abandoned: !stepSettled
    });
    log(
      sent.ended === 'done'
        ? `done, ${sent.steps} of ${sent.steps} steps (relayed ${relayed})`
        : `stopped at step ${sent.step} of ${sent.steps}: ${sent.why ?? 'step-failed'} (relayed ${relayed}, unconfirmed ${sent.unconfirmed})` +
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
    const bound = Math.max(0, Math.min(RELAY_PATIENCE_MS, deadline - now()));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const after = await Promise.race([
      ran,
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), bound);
      })
    ]).finally(() => clearTimeout(timer));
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
    if (raced.of === 'failed') {
      if (raced.error instanceof StepRefused) {
        says = raced.error.words;
        refusedCode = raced.error.code;
        return finish('check-failed', current);
      }
      /* A step that could not go around a service giving no answer stops as that, so the page says it may have been sent. */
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
    const answeredAt: AnsweredCall = (method, path, body) => callInTurn(at, method, path, body);
    return {
      intent: request.intent,
      asker: request.requester,
      person: request.person ?? null,
      held,
      at,
      signal: cut.signal,
      relay: (transaction, label) => relay(at, transaction, label),
      keyring: saved.savedKeysAt(at),
      tell,
      show,
      confirm,
      confirmFee: feeOfItsOwn ? confirmItsOwnFee : confirmFee,
      sentByTheWallet,
      seenOnTheChain,
      releaseReadKeys,
      viewFor: stepViews.viewFor,
      sendStraight,
      movesWhoHolds: stepViews.movesWhoHolds,
      invitations: invitationSource(answeredAt),
      fees: feeSource(answeredAt),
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
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise<string>((resolve) => {
      timer = setTimeout(() => resolve('its time ran out'), Math.max(0, Math.min(REGISTRY_WRITE_MS, deadline - now())));
    });
    const said = await Promise.race([
      write(contextAt(at, stepViews, true)).then(
        () => null,
        (e: unknown) => `it threw: ${thrown(e)}`
      ),
      limit,
      outside.then((why) => `the action was cut short (${why})`)
    ]).finally(() => {
      clearTimeout(timer);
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

    /* Resolves when the action is cut short from outside a step: Stop, or the deadline. */
    const outside = new Promise<ActStop>((resolve) => {
      const late = setTimeout(() => resolve('out-of-time'), Math.max(0, deadline - now()));
      const stopped = (): void => {
        clearTimeout(late);
        resolve('stopped');
      };
      if (run.stop.aborted) stopped();
      else run.stop.addEventListener('abort', stopped, { once: true });
      cut.signal.addEventListener('abort', () => clearTimeout(late), { once: true });
    });

    for (let i = 0; i < steps.length; i += 1) {
      current = i + 1;
      if (latched !== null) return finish(latched, i);
      if (run.stop.aborted) return finish('stopped', current);
      if (now() >= deadline) return finish('out-of-time', current);
      const at: StepAt = { step: current, steps: total };
      channel.step(at);
      watch();
      const step = steps[i]!;
      log(`step ${current} of ${total} started: ${step.title.key}`);
      stepSettled = false;
      const stepViews = (views = new StepViews(callsAt(at)));
      const ran: Promise<Raced> = Promise.resolve()
        .then(() => step.run(contextAt(at, stepViews)))
        .then(
          () => ({ of: 'ran' as const }),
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
    await owedAfterTheSteps(outside);
    return finish(null, total);
  } catch (e) {
    log(`threw at step ${current} of ${total}: ${thrown(e)}`);
    return finish('step-failed', current);
  } finally {
    if (beat !== undefined) clearInterval(beat);
    released = true;
    saved.letGo();
    cut.abort();
  }
}
