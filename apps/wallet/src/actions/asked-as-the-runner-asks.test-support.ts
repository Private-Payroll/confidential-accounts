/* A step's calls and its one question as the real runner takes them, for the tests that hand a step its context themselves. */
import { entersOnly, routeOf, writesIn } from 'midnight-identity/profile/act-intents';
import { intentShapeOf } from 'midnight-identity/profile/act-shape';
import type { ActIntent } from 'midnight-identity/profile/request';
import type { AnsweredCall } from 'vaults-web-shared/service-asks.js';

import { actionConfirms } from './action-confirms.js';
import type { StepContext } from './definition.js';

/** The calls and the question of one action's run. */
export interface AskedAsTheRunnerAsks {
  /** `call` with each write counted by the action's own list, and a route the list does not hold refused. */
  readonly counted: (call: AnsweredCall) => AnsweredCall;
  readonly confirm: StepContext['confirm'];
}

/** One run's asks: `confirm` by the runner's own rule, refused after a write and asked once. `answer` is the person at the
 * window; throwing is their Stop. */
export const askedAsTheRunnerAsks = (
  intent: Pick<ActIntent, 'name'>,
  answer: StepContext['confirm'] = async () => undefined
): AskedAsTheRunnerAsks => {
  let handedOver = 0;
  /* Kept once met, as the runner's own stop is: a step that catches it goes no further either. */
  let offTheList: Error | null = null;
  const shape = intentShapeOf(intent.name);
  const { confirm } = actionConfirms({
    run: {
      definition: {},
      stop: new AbortController().signal,
      confirm: async (lines) => {
        await answer(lines);
        return true;
      }
    },
    cut: new AbortController().signal,
    now: () => 0,
    deadline: 1,
    latched: () => null,
    closed: () => false,
    close: () => undefined,
    handedOver: () => handedOver,
    where: () => 'a step under test',
    log: () => undefined
  });
  return {
    counted: (call) => async (method, path, body) => {
      const route = shape === undefined ? null : routeOf(shape, method, path);
      /* The runner stops the action there with no words: `call-refused`. */
      if (shape !== undefined && route === null)
        offTheList ??= new Error(`${intent.name} calls a route its own list does not hold: ${method} ${path}`);
      if (offTheList !== null) throw offTheList;
      if (route === null ? method !== 'GET' : writesIn(route) && !entersOnly(route)) handedOver += 1;
      return call(method, path, body);
    },
    confirm
  };
};
