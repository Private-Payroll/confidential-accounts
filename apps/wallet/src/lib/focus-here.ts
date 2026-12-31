/** Moves the focus to what a step begins with, for the keyboard and a screen reader, when the step takes the place of another. */
import type { RefObject } from 'react';
import { useEffect, useRef } from 'react';

export function useFocusHere<T extends HTMLElement>(): { readonly ref: RefObject<T | null>; readonly tabIndex: -1 } {
  const ref = useRef<T>(null);
  useEffect(() => {
    ref.current?.focus();
  }, []);
  return { ref, tabIndex: -1 };
}
