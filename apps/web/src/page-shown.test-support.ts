import { act } from '@testing-library/react';

// Waits a turn at a time until what a test is about to read is on screen, and fails naming what it waited for;
// never after a fixed number of turns, since how many a page takes to appear is not a number a test can know.

/** How long a test waits for something to be on screen before it fails. */
export const WAIT_MS = 5_000;

/** Wait until `find` finds something, and hand it back; fail, naming `what`, if it has not appeared within `ms`. */
export async function untilShown<T extends Element>(find: () => T | null, what: string, ms = WAIT_MS): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const found = find();
    if (found !== null) return found;
    if (Date.now() >= end) throw new Error(`not on screen after ${ms} ms: ${what}`);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 5));
    });
  }
}

/** What a page or part of one carries while it is still loading or reading. */
export const STILL_READING = '[data-loading], [data-reading]';

/**
 * Wait until the page drawn in `container` is on screen: its screen drawn,
 * and nothing in it still loading or being read. Hands back the screen.
 */
export function untilPageShown(container: ParentNode, ms = WAIT_MS): Promise<HTMLElement> {
  return untilShown(
    () =>
      container.querySelector(STILL_READING) === null ? container.querySelector<HTMLElement>('[data-screen]') : null,
    'a page with its screen drawn and nothing still loading or being read',
    ms
  );
}
