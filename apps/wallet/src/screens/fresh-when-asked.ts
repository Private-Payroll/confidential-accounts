/** Whether the page an ask has come to is still the wallet being served, and can still read its wallets. */
import { useEffect, useRef, useState } from 'react';

import type { Phase } from '../session.js';

/** How long the look at the wallet being served may take. With no answer in that time the ask goes on in this page. */
const LOOKS_FOR_MS = 2_000;
/** A page loaded again this lately is not loaded again for the same reason, so no fault can reload it for ever. */
const JUST_LOADED_MS = 10_000;

/** The scripts a document of the wallet starts from. A built wallet names each after what it holds. */
const startsFrom = (doc: ParentNode): string =>
  [...doc.querySelectorAll('script[type="module"][src]')]
    .map((script) => new URL(script.getAttribute('src') ?? '', window.location.href).pathname)
    .sort()
    .join(' ');

const justLoadedAgain = (): boolean => {
  const [load] = performance.getEntriesByType('navigation');
  return load !== undefined && 'type' in load && load.type === 'reload' && performance.now() < JUST_LOADED_MS;
};

/**
 * Whether another wallet is served now than the one this page was loaded from, as after an update while it waited: the
 * parts it has not fetched yet are then gone. A look that fails says no, and the ask goes on.
 */
async function anotherIsServed(): Promise<boolean> {
  const mine = startsFrom(document);
  if (mine === '' || justLoadedAgain()) return false;
  try {
    const answer = await fetch(window.location.pathname, {
      cache: 'no-store',
      signal: AbortSignal.timeout(LOOKS_FOR_MS)
    });
    if (!answer.ok) return false;
    const served = startsFrom(new DOMParser().parseFromString(await answer.text(), 'text/html'));
    return served !== '' && served !== mine;
  } catch (cause) {
    console.warn('Whether another wallet is served now could not be read, so the ask goes on in this page.', cause);
    return false;
  }
}

/** Loads a framed page again when the ask named by `asked` finds another wallet served since, or wallets it can read no more: loaded
 * afresh it is asked again. True while it looks. A page that never could read its wallets says why instead. */
export function useFreshWhenAsked(phase: Phase['name'], asked: string | null, loadAgain: () => void): boolean {
  const [lookedFor, setLookedFor] = useState<string | null>(null);
  useEffect(() => {
    if (asked === null) return undefined;
    let over = false;
    void anotherIsServed().then((another) => {
      if (over) return;
      if (another) loadAgain();
      else setLookedFor(asked);
    });
    return () => {
      over = true;
    };
  }, [asked, loadAgain]);

  const couldRead = useRef(false);
  useEffect(() => {
    if (phase === 'opening') return;
    if (phase !== 'closed') couldRead.current = true;
    else if (couldRead.current && asked !== null) loadAgain();
  }, [phase, asked, loadAgain]);

  return asked !== null && asked !== lookedFor;
}
