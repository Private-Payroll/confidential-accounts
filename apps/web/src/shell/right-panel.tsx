import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle, useIsMobile } from 'vaults-ui';

import { FAULT, Fault } from '../faults.js';

/** The frame's one place for a detail or an action over the page: at the end of the line, or from the bottom on a phone. */
export interface PanelContent {
  title: string;
  description?: string;
  body: ReactNode;
}

interface Panel {
  shown: PanelContent | null;
  open: (content: PanelContent) => void;
  close: () => void;
}

const PanelContext = createContext<Panel | null>(null);

/** Where the panel's footer is: undefined outside a panel, null while the panel has not drawn it yet. */
const FooterContext = createContext<HTMLElement | null | undefined>(undefined);

/**
 * What a panel keeps in view while its body scrolls: the press that finishes what it asks, and the words that refuse it.
 * Drawn outside a panel, it is where it is written.
 */
export function PanelFooter({ children }: { children?: ReactNode }) {
  const footer = useContext(FooterContext);
  if (footer === undefined) return <>{children}</>;
  return footer === null ? null : createPortal(children, footer);
}

export function PanelProvider({ children }: { children?: ReactNode }) {
  const [shown, setShown] = useState<PanelContent | null>(null);
  const close = useCallback(() => setShown(null), []);
  const value = useMemo<Panel>(() => ({ shown, open: setShown, close }), [shown, close]);
  return <PanelContext.Provider value={value}>{children}</PanelContext.Provider>;
}

/** The panel, for a page that opens it. */
export function usePanel(): Panel {
  const panel = useContext(PanelContext);
  /* The frame always provides it. */
  if (panel === null) throw new Fault(FAULT.noRightPanel);
  return panel;
}

/** The browser's own names the panel uses: the events it hears, the fields it reads, and a scroll no further than it needs. */
const HEARD = {
  focus: ['focusin', 'focusout'],
  resize: 'resize',
  fields: 'input',
  near: { block: 'nearest' }
} as const;

const inTheWalletWindow = (where: EventTarget | null): boolean =>
  where instanceof Element && where.closest('[data-account-frame]') !== null;

/** A press or Esc in the wallet's window, which opens over the panel, is that window's own and leaves the panel open. */
const keepOpenForTheWalletWindow = (e: { target: EventTarget | null; preventDefault: () => void }): void => {
  if (inTheWalletWindow(e.target)) e.preventDefault();
};

/**
 * Lets focus into the wallet's window over the panel, whose trap would send it back: focus going there is heard on the
 * window before the panel hears it, and stopped.
 */
function useLeaveTheWalletWindowItsOwn(): void {
  useEffect(() => {
    const own = (e: Event): void => {
      const where = e instanceof FocusEvent && e.type === 'focusout' ? e.relatedTarget : e.target;
      if (inTheWalletWindow(where)) e.stopPropagation();
    };
    for (const type of HEARD.focus) window.addEventListener(type, own, true);
    return () => {
      for (const type of HEARD.focus) window.removeEventListener(type, own, true);
    };
  }, []);
}

/** Keeps the field being typed in on the screen when the page gets shorter, as when a keyboard opens over it on a phone
 * whose browser gives the page less room; one that slides the page instead brings the field up itself. */
function useKeepTheFieldInView(): void {
  useEffect(() => {
    const keep = (): void => {
      const field = document.activeElement;
      if (field?.closest('[data-panel]') != null) field.scrollIntoView(HEARD.near);
    };
    window.addEventListener(HEARD.resize, keep);
    return () => window.removeEventListener(HEARD.resize, keep);
  }, []);
}

type TypedIn = HTMLInputElement | HTMLTextAreaElement;

/** Whether closing would lose something typed; a date typed in part says nothing of itself but that it cannot be read. */
const holdsWhatWasTyped = (panel: HTMLElement | null, typedIn: ReadonlySet<TypedIn>): boolean =>
  [...typedIn].some((field) => field.isConnected && field.value !== '') ||
  [...(panel?.querySelectorAll(HEARD.fields) ?? [])].some((field) => field.validity.badInput);

/** The panel itself, drawn by the frame once. */
export function RightPanel() {
  const { shown, close } = usePanel();
  const onAPhone = useIsMobile();
  const [footer, setFooter] = useState<HTMLElement | null>(null);
  /* The fields typed in since the panel opened: a press beside the panel never throws away what one still holds. */
  const typedIn = useRef(new Set<TypedIn>());
  const panel = useRef<HTMLDivElement>(null);
  useLeaveTheWalletWindowItsOwn();
  useKeepTheFieldInView();
  return (
    <Sheet
      open={shown !== null}
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <SheetContent
        side={onAPhone ? 'bottom' : 'end'}
        data-panel
        ref={panel}
        onInput={({ target }) => {
          if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) typedIn.current.add(target);
        }}
        onInteractOutside={(e) => {
          keepOpenForTheWalletWindow(e);
          if (holdsWhatWasTyped(panel.current, typedIn.current)) e.preventDefault();
        }}
        onEscapeKeyDown={keepOpenForTheWalletWindow}
      >
        {shown === null ? null : (
          <>
            <SheetHeader>
              <SheetTitle>{shown.title}</SheetTitle>
              {shown.description === undefined ? null : <SheetDescription>{shown.description}</SheetDescription>}
            </SheetHeader>
            <FooterContext.Provider value={footer}>
              <div className="min-h-0 flex-1 overflow-auto p-4">{shown.body}</div>
              <SheetFooter ref={setFooter} />
            </FooterContext.Provider>
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}
