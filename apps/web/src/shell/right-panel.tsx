import {
  createContext,
  type ReactNode,
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState
} from 'react';
import { createPortal } from 'react-dom';
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle, useIsMobile } from 'vaults-ui';

import { accountFrame } from '../adapters/session.js';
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
  /** Close it as the person asks to, which nothing does while an action runs in it. */
  dismiss: () => void;
  /** Whether it holds something a person would lose: typed, running, or not read yet. */
  holds: () => boolean;
}

type TypedIn = HTMLInputElement | HTMLTextAreaElement;

/** What the open panel holds: the fields typed in, and its forms that say they hold something and which of them run an action. */
interface Held {
  readonly typedIn: Set<TypedIn>;
  readonly forms: Map<string, { readonly running: boolean }>;
}

/** The browser's own names the panel uses: the events it hears, and a scroll no further than it needs. */
const HEARD = {
  focus: ['focusin', 'focusout'],
  resize: 'resize',
  fields: '[data-panel] input',
  near: { block: 'nearest' }
} as const;

/** Whether closing would lose something typed; a date typed in part has no value and shows only as one that cannot be read. */
const holdsWhatWasTyped = ({ typedIn }: Held): boolean =>
  [...typedIn].some((field) => field.isConnected && field.value !== '') ||
  [...document.querySelectorAll<HTMLInputElement>(HEARD.fields)].some((field) => field.validity.badInput);

const PanelContext = createContext<Panel | null>(null);
const HeldContext = createContext<RefObject<Held> | null>(null);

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

/** Whether the body being drawn is the panel's, so a form drawn in a page holds nothing open. */
const InPanelContext = createContext(false);

/**
 * Keeps the panel open on a press beside it, and the company, the view and the page as they are, for a form in it.
 * @param held whether closing would lose something: typed, its field shown or not, or an answer or a link not taken yet
 * @param running whether an action runs, which nothing closes the panel over
 */
export function useHolds(held: boolean, running = false): void {
  const inside = useContext(InPanelContext);
  const holding = useContext(HeldContext);
  const form = useId();
  useEffect(() => {
    if (!inside || holding === null || !(held || running)) return undefined;
    const { forms } = holding.current;
    forms.set(form, { running });
    return () => {
      forms.delete(form);
    };
  }, [inside, holding, form, held, running]);
}

export function PanelProvider({ children }: { children?: ReactNode }) {
  const [shown, setShown] = useState<PanelContent | null>(null);
  const held = useRef<Held>({ typedIn: new Set(), forms: new Map() });
  const close = useCallback(() => {
    held.current.typedIn.clear();
    setShown(null);
  }, []);
  const value = useMemo<Panel>(
    () => ({
      shown,
      open: setShown,
      close,
      dismiss: () => {
        if (![...held.current.forms.values()].some((form) => form.running)) close();
      },
      holds: () => held.current.forms.size > 0 || holdsWhatWasTyped(held.current)
    }),
    [shown, close]
  );
  return (
    <PanelContext.Provider value={value}>
      <HeldContext.Provider value={held}>{children}</HeldContext.Provider>
    </PanelContext.Provider>
  );
}

/** The panel, for a page that opens it. */
export function usePanel(): Panel {
  const panel = useContext(PanelContext);
  /* The frame always provides it. */
  if (panel === null) throw new Fault(FAULT.noRightPanel);
  return panel;
}

/**
 * What takes the person to another company, view or page, made to wait as a press beside the panel does: it does nothing
 * while the panel holds something or their wallet is asked, and closes the panel otherwise.
 */
export function useLeaving(): (leave: () => void) => () => void {
  const panel = useContext(PanelContext);
  return (leave) => () => {
    if (accountFrame.state() === 'asking' || panel?.holds() === true) return;
    panel?.close();
    leave();
  };
}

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

/** The panel itself, drawn by the frame once. */
export function RightPanel() {
  const { shown, dismiss, holds } = usePanel();
  const held = useContext(HeldContext);
  const onAPhone = useIsMobile();
  const [footer, setFooter] = useState<HTMLElement | null>(null);
  useLeaveTheWalletWindowItsOwn();
  useKeepTheFieldInView();
  return (
    <Sheet
      open={shown !== null}
      onOpenChange={(open) => {
        if (!open) dismiss();
      }}
    >
      <SheetContent
        side={onAPhone ? 'bottom' : 'end'}
        data-panel
        onInput={({ target }) => {
          if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement)
            held?.current.typedIn.add(target);
        }}
        onInteractOutside={(e) => {
          keepOpenForTheWalletWindow(e);
          if (holds()) e.preventDefault();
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
              <InPanelContext.Provider value>
                <div className="min-h-0 flex-1 overflow-auto p-4">{shown.body}</div>
              </InPanelContext.Provider>
              <SheetFooter ref={setFooter} />
            </FooterContext.Provider>
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}
