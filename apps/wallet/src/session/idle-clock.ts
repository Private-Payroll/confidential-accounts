// The five minutes that open keys stay without use. They are told by the clock, since a timer stops while the device
// sleeps.
import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';

const LEFT_OPEN_FOR_MS = 5 * 60_000;
/** How long before the end it is said. */
const SAID_BEFORE_MS = 60_000;
const LOOKS_EVERY_MS = 10_000;
/** A clock set back by more than this no longer tells how long ago the last use was. */
const CLOCK_MAY_SLIP_MS = 60_000;

/** What counts as use. A click or an edit can come alone, from a screen reader or a menu. */
const USES = ['pointerdown', 'keydown', 'wheel', 'touchmove', 'click', 'input'] as const;

/** One sitting: when it was last used, and what holds it open. */
class IdleClock {
  #usedAt = Date.now();
  #holds = 0;

  /** Where the time stands now. */
  stands(): 'open' | 'soon' | 'past' {
    if (this.#holds > 0) return 'open';
    const idle = Date.now() - this.#usedAt;
    if (idle >= LEFT_OPEN_FOR_MS || idle < -CLOCK_MAY_SLIP_MS) return 'past';
    return idle >= LEFT_OPEN_FOR_MS - SAID_BEFORE_MS ? 'soon' : 'open';
  }

  used(): void {
    this.#usedAt = Date.now();
  }

  /** Holds the time until what it returns is called; the five minutes then start again. */
  hold(): () => void {
    this.#holds += 1;
    return () => {
      this.#holds -= 1;
      this.used();
    };
  }
}

export interface IdleLock {
  /** Whether less than a minute is left. */
  readonly soon: boolean;
  readonly stayOpen: () => void;
  /** Holds the time for exactly as long as this promise takes, and answers as it does. */
  readonly whileWorking: <T>(work: Promise<T>) => Promise<T>;
}

/**
 * Runs the five minutes over open keys, or over a root that is arriving.
 *
 * @param of the keys the time runs over, or null while there are none; other keys have a time of their own.
 * @param past called when the time is past, before the touch that found it out reaches any control.
 */
export function useIdleClock(of: unknown, past: () => void): IdleLock {
  const [soon, setSoon] = useState(false);
  const clock = useRef<IdleClock | null>(null);
  const whenPast = useRef(past);
  useLayoutEffect(() => {
    whenPast.current = past;
  });

  useLayoutEffect(() => {
    if (of === null) return undefined;
    const mine = new IdleClock();
    clock.current = mine;
    /** Whether there is time left; when there is none the keys go before anything else happens. */
    const look = (): boolean => {
      const stands = mine.stands();
      if (stands === 'past') flushSync(() => whenPast.current());
      else setSoon(stands === 'soon');
      return stands !== 'past';
    };
    const onUse = (event: Event): void => {
      if (look()) {
        mine.used();
        setSoon(false);
        return;
      }
      event.stopImmediatePropagation();
      if (event.type === 'keydown' || event.type === 'click') event.preventDefault();
    };
    for (const use of USES) window.addEventListener(use, onUse, { capture: true });
    window.addEventListener('focus', look);
    window.addEventListener('pageshow', look);
    document.addEventListener('visibilitychange', look);
    const looking = setInterval(look, LOOKS_EVERY_MS);
    return () => {
      for (const use of USES) window.removeEventListener(use, onUse, { capture: true });
      window.removeEventListener('focus', look);
      window.removeEventListener('pageshow', look);
      document.removeEventListener('visibilitychange', look);
      clearInterval(looking);
      if (clock.current === mine) clock.current = null;
      setSoon(false);
    };
  }, [of]);

  const stayOpen = useCallback(() => {
    clock.current?.used();
    setSoon(false);
  }, []);
  const whileWorking = useCallback(async <T>(work: Promise<T>): Promise<T> => {
    const letGo = clock.current?.hold();
    setSoon(false);
    try {
      return await work;
    } finally {
      letGo?.();
    }
  }, []);
  return { soon, stayOpen, whileWorking };
}
