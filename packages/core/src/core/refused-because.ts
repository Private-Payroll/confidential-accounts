/**
 * A refusal that keeps its reason apart from its last sentence, so that a caller passing it on can write its own
 * ending.
 */
import { messageOf } from './what-was-thrown.js';

/**
 * Says `because`, then `ending`, which tells what was not done. A caller that stopped something else reads `because`
 * and adds its own ending.
 */
export class RefusedBecause extends Error {
  constructor(
    readonly because: string,
    ending: string,
    options?: ErrorOptions
  ) {
    super(`${because} ${ending}`, options);
    this.name = 'RefusedBecause';
  }
}

/** Why something was refused: the reason alone where the error kept it apart, otherwise the whole message. */
export const becauseOf = (e: unknown): string => {
  const because = typeof e === 'object' && e !== null ? (Reflect.get(e, 'because') as unknown) : undefined;
  return typeof because === 'string' ? because : messageOf(e);
};
