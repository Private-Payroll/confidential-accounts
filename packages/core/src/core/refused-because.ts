/** A refusal whose reason is kept apart from the sentence it ends on, so whoever passes it on ends on their own. */
import { messageOf } from './what-was-thrown.js';

/** Says `because`, then what was not done; a caller that stopped something else reads `because` and says its own. */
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

/** Why something was refused, without the sentence it ended on where that was kept apart, and all it said where not. */
export const becauseOf = (e: unknown): string => {
  const because = typeof e === 'object' && e !== null ? (Reflect.get(e, 'because') as unknown) : undefined;
  return typeof because === 'string' ? because : messageOf(e);
};
