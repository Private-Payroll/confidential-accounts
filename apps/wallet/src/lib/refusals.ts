/** Why a pairing of two devices was refused or ended, in this wallet's words, for either side to say. */
import { PairingError, type PairingFailure } from 'midnight-identity';
import { useEffect, useRef, useState } from 'react';
import { useText } from 'vaults-ui';

import { whyIn } from './storage-words.js';

/** The words for each refusal. Running out of time has a page of its own. */
export const WHY_REFUSED: Readonly<Record<Exclude<PairingFailure, 'expired'>, string>> = {
  'not-an-offer': 'pair.why.wrong-code',
  'lives-too-long': 'pair.why.clocks',
  'commitment-broken': 'pair.why.no-match',
  'digits-do-not-match': 'pair.why.no-match',
  'will-not-open': 'pair.why.will-not-open',
  'already-used': 'pair.why.no-further',
  'out-of-order': 'pair.why.no-further',
  'secret-wrong-length': 'pair.why.no-further'
};

export const isOutOfTime = (cause: unknown): boolean => cause instanceof PairingError && cause.code === 'expired';

/** What a person is told of a failure while a device is added. */
export const whyNotAdded = (say: ReturnType<typeof useText>, cause: unknown): string =>
  cause instanceof PairingError && cause.code !== 'expired' ? say(WHY_REFUSED[cause.code]) : whyIn(say, cause);

/** Runs what may refuse a part the other device showed, and keeps why where it does. @param outOfTime where its time is out. */
export function useRefusals(
  outOfTime: () => void
): readonly [why: string | null, tried: (act: () => void) => void, setWhy: (why: string | null) => void] {
  const say = useText();
  const [why, setWhy] = useState<string | null>(null);
  const tried = (act: () => void): void => {
    setWhy(null);
    try {
      act();
    } catch (cause) {
      if (isOutOfTime(cause)) outOfTime();
      else setWhy(whyNotAdded(say, cause));
    }
  };
  return [why, tried, setWhy];
}

/**
 * Tells once when a pairing's time has run out. The end moves later when the numbers are said to match, so it is read
 * again each time.
 */
export function useTimeOut(of: { readonly expiresAt: number } | null, outOfTime: () => void): void {
  const tell = useRef(outOfTime);
  useEffect(() => {
    tell.current = outOfTime;
  });
  useEffect(() => {
    if (of === null) return undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const look = (): void => {
      const left = of.expiresAt - Date.now();
      if (left > 0) timer = setTimeout(look, left);
      else tell.current();
    };
    look();
    return () => {
      clearTimeout(timer);
    };
  }, [of]);
}
