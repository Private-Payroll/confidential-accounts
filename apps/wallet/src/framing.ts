/** Where this wallet is, whether a press on it can have been seen, and the one press carried across the passkey. A window of its own is drawn by the
 * operating system; a framed one's size, cover and place are its page's to choose, and only its size, its tab and how long it was shown can be seen. */
import type { Framing } from 'midnight-identity/profile/channel';
import { framingOf } from 'midnight-identity/profile/channel';
import { useEffect, useRef, useState } from 'react';

import { EMBEDDER } from './page-origin.js';
import { thisWindow } from './screens/this-window.js';

/** Decided once per document: a frame does not move between pages. */
export const FRAMING: Framing = framingOf(thisWindow(), EMBEDDER);

/** Smaller than this and the approval screen cannot show what is being approved. */
export const MIN_FRAME_WIDTH = 280;
export const MIN_FRAME_HEIGHT = 360;
/** How long a request must have been on screen before a press counts, so that a page cannot put a button under a click already on its way.
 * It starts again when a request arrives, the frame was too small or its tab was hidden; a frame moved, faded or covered goes unseen. */
export const DWELL_MS = 700;

export interface WhatCanBeSeen {
  readonly framing: Framing;
  readonly width: number;
  readonly height: number;
  readonly documentVisible: boolean;
  /** How long it has been continuously seen, by every measure above. */
  readonly seenForMs: number;
}

export type Consent = { readonly ok: true } | { readonly ok: false; readonly says: string };
const IN_ITS_OWN_WINDOW: Consent = Object.freeze({ ok: true });

/** Whether a press on Approve, or on the Confirm an action asks after it, may count: always in a window of its own, and in a frame only while each measure holds.
 * A frame being covered goes unseen, as browsers report a scrolled frame covered too; what stands against it is that only a listed app may hold this wallet. */
export function consentFor(seen: WhatCanBeSeen): Consent {
  if (seen.framing.of === 'top') return IN_ITS_OWN_WINDOW;
  if (seen.framing.of === 'refused') return { ok: false, says: seen.framing.why };
  if (!seen.documentVisible) {
    return { ok: false, says: 'this wallet is not on screen, so nothing on it can be approved.' };
  }
  if (seen.width < MIN_FRAME_WIDTH || seen.height < MIN_FRAME_HEIGHT) {
    return {
      ok: false,
      says:
        'this wallet is being shown too small to read what you would be approving. Make the ' +
        'window larger, or open your wallet in its own tab.'
    };
  }
  if (seen.seenForMs < DWELL_MS) {
    return { ok: false, says: 'this wallet has only just appeared. Read it, then press.' };
  }
  return { ok: true };
}

/** The guard for an ask with nothing to press, about facts public on the chain: a hidden or small frame may be answered,
 * and a frame the wallet was not built for is answered nothing. */
export function quietConsentFor(framing: Framing): Consent {
  return framing.of === 'refused' ? { ok: false, says: framing.why } : { ok: true };
}

/** The guard measured again on every resize and change of tab. `framing` is the one the screen's channel answers by, so the
 * guard and the check of who asks cannot disagree about where the wallet is. */
export function useConsent(framing: Framing = FRAMING, request: unknown = null): Consent {
  const [consent, setConsent] = useState<Consent>(() => ({
    ok: false,
    says: 'this wallet has only just appeared. Read it, then press.'
  }));

  useEffect(() => {
    if (framing.of === 'top') return undefined;
    let since: number | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const measure = (): void => {
      const base = {
        framing,
        width: window.innerWidth,
        height: window.innerHeight,
        documentVisible: document.visibilityState === 'visible'
      };
      const holds = consentFor({ ...base, seenForMs: Number.POSITIVE_INFINITY }).ok;
      const now = performance.now();
      if (!holds) since = null;
      else if (since === null) since = now;
      const verdict = consentFor({ ...base, seenForMs: since === null ? 0 : now - since });
      setConsent(verdict);
      if (timer !== null) clearTimeout(timer);
      timer = null;
      if (holds && !verdict.ok) timer = setTimeout(measure, DWELL_MS - (now - (since ?? now)) + 10);
    };

    window.addEventListener('resize', measure);
    document.addEventListener('visibilitychange', measure);
    measure();
    return () => {
      window.removeEventListener('resize', measure);
      document.removeEventListener('visibilitychange', measure);
      if (timer !== null) clearTimeout(timer);
    };
  }, [framing, request]);

  return framing.of === 'top' ? IN_ITS_OWN_WINDOW : consent;
}

/** The whole ask approved in a locked wallet's window, word for word, so the opened wallet answers at once only that ask.
 * It serves one ask, in this document only, and is gone when the wallet is loaded again. */
let approvedAsk: string | null = null;

/** Called by the Approve of a locked wallet's window, just before the passkey is asked. */
export function approveBeforeThePasskey(ask: unknown): void {
  approvedAsk = JSON.stringify(ask);
}

/** What the opened wallet may do with `ask`: answer the one approved before the passkey, refuse another the page swapped in after it (`other`),
 * or wait for a press (`none`). An approval is used once. */
export function takeApprovalBeforeThePasskey(ask: unknown): 'approved' | 'other' | 'none' {
  if (approvedAsk === null) return 'none';
  const same = approvedAsk === JSON.stringify(ask);
  approvedAsk = null;
  return same ? 'approved' : 'other';
}

/** Forgets an approval given before the passkey: called when the window is declined, so it can never answer later. */
export function forgetApprovalBeforeThePasskey(): void {
  approvedAsk = null;
}

/** True while an approval given before the passkey is waiting for the opened wallet. */
export function anAskIsApproved(): boolean {
  return approvedAsk !== null;
}

/** Answers an ask approved before the passkey once, when `ready`: everything the screen's own Approve waits for agrees, and no
 * warning stands that the window before the passkey could not have shown. */
export function useAnswerAtOnce(atOnce: boolean, ready: boolean, answer: () => void): void {
  const fired = useRef(false);
  useEffect(() => {
    if (!atOnce || !ready || fired.current) return;
    fired.current = true;
    answer();
  }, [atOnce, ready, answer]);
}
