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
  /** Closes it when the person asks to. Does nothing while an action runs in it. */
  dismiss: () => void;
  /** Whether it holds something the person would lose: typed text, a running action, or something not read yet. */
  holds: () => boolean;
}

type TypedIn = HTMLInputElement | HTMLTextAreaElement;

/**
 * What the open panel holds: the fields typed in, and the forms that hold something, each with whether it is running an
 * action.
 */
interface Held {
  readonly typedIn: Set<TypedIn>;
  readonly forms: Map<string, { readonly running: boolean }>;
}

/**
 * What the panel gives the browser by name: the events it listens for, a selector, and a scroll that moves no further
 * than it must.
 */
const HEARD = {
  focus: ['focusin', 'focusout'],
  resize: 'resize',
  fields: '[data-panel] input',
  near: { block: 'nearest' }
} as const;

/**
 * Whether closing would lose typed text. A date typed in part has an empty value, so it is found by its unreadable
 * input instead.
 */
const holdsWhatWasTyped = ({ typedIn }: Held): boolean =>
  [...typedIn].some((field) => field.isConnected && field.value !== '') ||
  [...document.querySelectorAll<HTMLInputElement>(HEARD.fields)].some((field) => field.validity.badInput);

const PanelContext = createContext<Panel | null>(null);
const HeldContext = createContext<RefObject<Held> | null>(null);

/** Where the panel's footer is: undefined outside a panel, null while the panel has not drawn it yet. */
const FooterContext = createContext<HTMLElement | null | undefined>(undefined);

/**
 * The part of a panel that stays in view while its body scrolls: the button that finishes what it asks, and the words
 * of a refusal. Outside a panel it is drawn where it is written.
 */
export function PanelFooter({ children }: { children?: ReactNode }) {
  const footer = useContext(FooterContext);
  if (footer === undefined) return <>{children}</>;
  return footer === null ? null : createPortal(children, footer);
}

/** Whether this is being drawn inside the panel. A form drawn in a page holds nothing open. */
const InPanelContext = createContext(false);

/**
 * For a form in the panel: keeps the panel open when the person presses beside it, and keeps the company, the view and
 * the page as they are.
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
 * Wraps a move to another company, view or page. It does nothing while the panel holds something or the person's wallet
 * is asking. Otherwise it closes the panel first.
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

/**
 * A press or Esc in the wallet's window, which opens over the panel, belongs to that window and leaves the panel open.
 */
const keepOpenForTheWalletWindow = (e: { target: EventTarget | null; preventDefault: () => void }): void => {
  if (inTheWalletWindow(e.target)) e.preventDefault();
};

/**
 * Lets focus move into the wallet's window over the panel. The panel's focus trap would send it back, so the event is
 * caught on the window and stopped before the panel hears it.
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

/**
 * Keeps the focused field in view when the page gets shorter, as when a phone's keyboard opens and the browser shrinks
 * the page. A browser that slides the page instead brings the field up itself.
 */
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
