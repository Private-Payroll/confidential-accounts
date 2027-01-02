/** The window our wallet is shown in, over the page. Its frame's place is drawn once and never moved, since moving a frame reloads it. */
import { Cancel01Icon } from '@hugeicons/core-free-icons';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Button } from 'vaults-ui/components/button';
import { useText } from 'vaults-ui/i18n/provider';
import { framesIn, mountWalletFrame, onWalletFrame, walletFrameState } from 'vaults-web-shared/wallet-frame.js';

import { Icon } from './parts.js';

/** @param onClose what the person's press on the close button does */
export function WalletWindow({ onClose }: { onClose: () => void }) {
  const t = useText();
  const [state, setState] = useState(walletFrameState);
  const shown = state !== 'away';
  /* The action has ended and the window stays open to be read. Nothing more can be approved in it. */
  const over = state === 'over';
  const place = useRef<HTMLDivElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const start = useRef<HTMLSpanElement>(null);
  const end = useRef<HTMLSpanElement>(null);
  const title = useId();
  const name = t('window.title');
  useEffect(() => onWalletFrame(setState), []);
  useLayoutEffect(() => {
    mountWalletFrame(place.current && framesIn(place.current));
    return () => mountWalletFrame(null);
  }, []);
  /* Focus goes into the wallet when it opens, and back where it was when it is put away. */
  useEffect(() => {
    if (!shown) return undefined;
    const was = document.activeElement;
    const inside = place.current?.firstElementChild;
    if (inside instanceof HTMLElement) inside.focus();
    return () => {
      if (was instanceof HTMLElement && was !== document.body) was.focus();
      /*
       * What opened the window may be gone or disabled by now. Then the focus goes to the heading of what the page
       * shows.
       */
      if (document.activeElement !== was || was === document.body)
        document.querySelector<HTMLElement>('main h1')?.focus();
    };
  }, [shown]);
  /* Tab goes round inside the window and never on to the page behind it. */
  useEffect(() => {
    const ends: [HTMLElement | null, () => void][] = [
      [
        start.current,
        () => {
          const inside = place.current?.firstElementChild;
          if (inside instanceof HTMLElement) inside.focus();
        }
      ],
      [end.current, () => close.current?.focus()]
    ];
    for (const [guard, go] of ends) guard?.addEventListener('focus', go);
    return () => {
      for (const [guard, go] of ends) guard?.removeEventListener('focus', go);
    };
  }, []);
  return createPortal(
    <div
      className="pointer-events-auto fixed inset-0 z-[60] flex items-end justify-center bg-foreground/20 backdrop-blur-xs sm:items-center sm:p-4"
      hidden={!shown}
    >
      <div
        className="flex h-[92svh] max-h-[47rem] w-full flex-col gap-3 rounded-t-2xl bg-popover p-4 text-sm ring-1 ring-foreground/10 sm:max-w-md sm:rounded-2xl"
        role="dialog"
        aria-modal
        aria-labelledby={title}
      >
        <span ref={start} className="sr-only" tabIndex={0} />
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="font-medium" id={title}>
              {over ? t('window.over') : name}
            </h2>
            <p className="text-xs text-muted-foreground">{t(over ? 'window.over.note' : 'window.note')}</p>
          </div>
          <Button ref={close} variant="ghost" size="icon" aria-label={t('window.close')} onClick={onClose}>
            <Icon icon={Cancel01Icon} />
          </Button>
        </div>
        <div ref={place} data-frame-title={name} className="min-h-0 w-full flex-1 overflow-hidden rounded-xl border" />
        <span ref={end} className="sr-only" tabIndex={0} />
      </div>
    </div>,
    document.body
  );
}
