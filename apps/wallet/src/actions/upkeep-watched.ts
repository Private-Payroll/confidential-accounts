/** The step's view of the company, watched so a stop cannot be swallowed on the way. */
import type { CompanyView } from 'vaults-web-shared/company-view.js';

import type { CompanyReach } from './company-reach.js';
import type { StepContext } from './definition.js';
import { ActionStopped } from './run.js';

/** The step's view of the company, watched: a stop through it is kept past code that swallows errors. */
export function watchedSteps(ctx: StepContext) {
  const seen = { stopped: null as ActionStopped | null };
  const rethrow = (): void => {
    if (seen.stopped !== null) throw seen.stopped;
    if (ctx.signal.aborted) throw new ActionStopped('stopped');
  };
  const caught = (e: unknown): void => {
    if (e instanceof ActionStopped) seen.stopped ??= e;
  };
  const watchedView = <H>(view: CompanyView<H>): CompanyView<H> =>
    new Proxy(view, {
      get: (v, name) => {
        const got: unknown = Reflect.get(v, name);
        if (typeof got !== 'function') return got;
        return (...args: unknown[]): unknown => {
          const out: unknown = Reflect.apply(got, v, args);
          if (!(out instanceof Promise)) return out;
          return out.catch((e: unknown) => {
            caught(e);
            throw e;
          });
        };
      }
    });
  /* `r` with its view of the company watched: every door the step hands that view to is watched with it. */
  const watching = (r: CompanyReach): CompanyReach => {
    const held = r.stepView;
    return {
      ...r,
      stepView: { current: () => watchedView(held.current()), again: (reason) => watchedView(held.again(reason)) }
    };
  };
  return { seen, rethrow, watching };
}
