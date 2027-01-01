/** How the last action in this window ended, kept for the locked window to show once the screen that ran it is gone. */
import type { RunEnded } from './action-run-shapes.js';
import type { OwnWords, Said } from './definition.js';

/** An action's end: counts and words, never a key, held only as long as the window. */
export type EndedHere = Omit<RunEnded, 'more'> &
  Partial<Pick<RunEnded, 'more'>> & {
    /** The action's own words for this end, in place of the common ones. */
    readonly own?: Said & Pick<OwnWords, 'more' | 'parts'>;
  };

let last: EndedHere | null = null;

export function keepTheEnd(end: EndedHere): void {
  last = end;
}
export function theEndHere(): EndedHere | null {
  return last;
}
export function forgetTheEnd(): void {
  last = null;
}
