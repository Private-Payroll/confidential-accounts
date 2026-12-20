/** The step's view of the company, watched so a stop or an unconfirmed send cannot be swallowed on the way. */
import { intentShapeOf, routeOf, sendsIn } from 'midnight-identity/profile/request';

import type { CompanyView } from '../../../../packages/web-shared/src/company-view.js';
import { type RecordWrite, serviceSource } from '../../../../packages/web-shared/src/records-source.js';
import type { CompanyReach } from './company-reach.js';
import type { StepContext } from './definition.js';
import { ActionStopped } from './run.js';

/** The method, path and body a write goes out with, as the company's source sends it. */
const sentAs = async (
  company: string,
  w: RecordWrite
): Promise<{ readonly method: string; readonly path: string; readonly body: string | undefined }> => {
  let out = { method: 'GET', path: '', body: undefined as string | undefined };
  await serviceSource(async (path, init) => {
    out = { method: init?.method ?? 'GET', path, body: typeof init?.body === 'string' ? init.body : undefined };
    return {};
  }, company).write(w);
  return out;
};

/** What a refused write carries: its status, whether the batch was held back, and the write that failed. */
interface Failure {
  readonly status?: unknown;
  readonly thisSendNotSent?: unknown;
  readonly failedWrite?: RecordWrite;
}

const failureOf = (e: unknown): Failure | null => (typeof e === 'object' ? e : null);

/**
 * The step's view of the company, watched: a stop through it is kept past code that swallows errors, and a sent
 * transaction the service did not confirm is counted.
 */
export function watchedSteps(ctx: StepContext) {
  const shape = intentShapeOf(ctx.intent.name);
  const seen = { stopped: null as ActionStopped | null, unconfirmed: 0 };
  const sends = (method: string, path: string, body: string | undefined): boolean => {
    const route = shape === undefined ? null : routeOf(shape, method, path);
    return route !== null && sendsIn(route, body);
  };
  const rethrow = (): void => {
    if (seen.stopped !== null) throw seen.stopped;
    if (ctx.signal.aborted) throw new ActionStopped('stopped');
  };
  /* Counts a refused write only when it sends a transaction itself: a refusal before the batch left sent nothing. */
  const unsent = async (company: string, e: unknown): Promise<void> => {
    const failed = failureOf(e);
    if (typeof failed?.status !== 'number' || failed.thisSendNotSent === true || failed.failedWrite === undefined)
      return;
    const out = await sentAs(company, failed.failedWrite);
    if (sends(out.method, out.path, out.body)) seen.unconfirmed += 1;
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
          return out.catch(async (e: unknown) => {
            caught(e);
            if (name === 'write') await unsent(v.company, e);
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
