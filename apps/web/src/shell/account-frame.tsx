import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Button, useText } from 'vaults-ui';

import { accountFrame, onWaiting, stopWaiting } from '../adapters/session.js';

/** What the browser itself reads: the marks an open panel's library hides the rest of the page with, and the event a guard of the window hears. */
const BROWSER = {
  hiddenMarks: ['aria-hidden', 'data-aria-hidden'],
  focus: 'focus',
  /* Where focus goes when the button that opened the window can take it no more. */
  behind: '[data-panel], [data-page-body]'
} as const;

/*
 * The frame is drawn once and never moved, since moving it reloads what is in it, and in the page's body, above the
 * right-hand panel, since an open panel hides the rest of the application's root from assistive tools and from presses.
 */

/** The person's account, shown in this page, what the page waits for in it, and the way to put it away. */
export function AccountFrame() {
  const t = useText();
  const [state, setState] = useState(accountFrame.state());
  const shown = state !== 'away';
  /* The account has ended what it was asked and is left open for the person to read: nothing is waited for any more. */
  const over = state === 'over';
  const [waiting, setWaiting] = useState(false);
  useEffect(() => accountFrame.onState(setState), []);
  useEffect(() => onWaiting(setWaiting), []);
  const card = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement | null>(null);
  const stop = useRef<HTMLButtonElement>(null);
  const start = useRef<HTMLSpanElement>(null);
  const end = useRef<HTMLSpanElement>(null);
  const title = useId();
  /* Handed to the shared code once and kept, not made again at each draw: a frame handed over again is a frame taken away. */
  const mountFrame = useCallback((element: HTMLIFrameElement | null) => {
    frame.current = element;
    accountFrame.mount(element);
  }, []);
  /* Seen by assistive tools while shown: an open panel marks every other part of the body hidden, this one too, and is told otherwise each time it does. */
  useEffect(() => {
    const node = card.current;
    if (node === null || !shown) return undefined;
    const show = (): void => {
      for (const mark of BROWSER.hiddenMarks) node.removeAttribute(mark);
    };
    show();
    const watch = new MutationObserver(show);
    watch.observe(node, { attributes: true, attributeFilter: [...BROWSER.hiddenMarks] });
    return () => watch.disconnect();
  }, [shown]);
  /* Focus goes into the account when it opens, and back to where it was when it is put away. */
  useEffect(() => {
    const node = card.current;
    if (node === null || !shown) return undefined;
    const was = node.ownerDocument.activeElement;
    frame.current?.focus();
    return () => {
      const now = node.ownerDocument.activeElement;
      if (now !== null && now !== node.ownerDocument.body && !node.contains(now)) return;
      if (was instanceof HTMLElement && was !== node.ownerDocument.body && !node.contains(was)) {
        was.focus();
        if (node.ownerDocument.activeElement === was) return;
      }
      /* The action is over, so its button may be gone or switched off: on to what the page now shows. */
      const behind = [...node.ownerDocument.querySelectorAll<HTMLElement>(BROWSER.behind)].at(-1);
      if (behind === undefined) return;
      behind.tabIndex = -1;
      behind.focus();
    };
  }, [shown]);
  /* Tab goes round inside the window and never on to the page behind it. Heard as the guards' own `focus`, not React's
   * `onFocus`, which the panel does not let through (`useLeaveTheWalletWindowItsOwn`). */
  useEffect(() => {
    const ends: [HTMLElement | null, () => void][] = [
      [start.current, () => frame.current?.focus()],
      [end.current, () => stop.current?.focus()]
    ];
    for (const [guard, go] of ends) guard?.addEventListener(BROWSER.focus, go);
    return () => {
      for (const [guard, go] of ends) guard?.removeEventListener(BROWSER.focus, go);
    };
  }, []);
  return createPortal(
    <div
      ref={card}
      className="pointer-events-auto fixed inset-0 z-[60] flex items-center-safe justify-center overflow-y-auto bg-foreground/20 p-4 backdrop-blur-xs max-[22rem]:px-0"
      hidden={!shown}
      data-account-frame
    >
      <div
        className="flex max-h-full min-h-[29rem] w-full max-w-md flex-col gap-3 rounded-xl bg-background p-4 shadow-lg ring-1 ring-foreground/10 max-[22rem]:rounded-none"
        role="dialog"
        aria-modal={true}
        aria-labelledby={title}
      >
        <span ref={start} className="sr-only" tabIndex={0} data-focus-guard="start" />
        <div className="flex items-start justify-between gap-3" role="status">
          <div className="flex flex-col gap-1">
            <strong className="text-sm font-medium" id={title}>
              {over ? t('accountFrame.over') : t('accountFrame.waiting')}
            </strong>
            <p className="text-xs text-muted-foreground">
              {over
                ? t('accountFrame.readThenClose')
                : waiting
                  ? t('accountFrame.nothingSignedYet')
                  : t('accountFrame.open')}
            </p>
          </div>
          <Button ref={stop} variant="outline" size="sm" onClick={stopWaiting} data-action="stop-waiting">
            {over ? t('accountFrame.close') : t('accountFrame.stop')}
          </Button>
        </div>
        <iframe
          ref={mountFrame}
          title={t('accountFrame.title')}
          allow={accountFrame.allow}
          className="h-[36rem] min-h-[23rem] w-full shrink rounded-lg border"
        />
        <span ref={end} className="sr-only" tabIndex={0} data-focus-guard="end" />
      </div>
    </div>,
    document.body
  );
}
