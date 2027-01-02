import {
  Alert02Icon,
  AlertDiamondIcon,
  ArrowDownLeft01Icon,
  ArrowRight01Icon,
  ArrowUpRight01Icon,
  Cancel01Icon,
  ChartUpIcon,
  CheckmarkCircle02Icon,
  CircleIcon,
  Clock01Icon,
  CompassIcon,
  ContactBookIcon,
  GlobeIcon,
  HelpCircleIcon,
  Home01Icon,
  IdCardIcon,
  InboxIcon,
  InformationCircleIcon,
  Key01Icon,
  LockIcon,
  MinusSignIcon,
  MonitorIcon,
  Moon02Icon,
  PencilEdit02Icon,
  PlusSignIcon,
  PrinterIcon,
  QrCode01Icon,
  ReceiptIcon,
  Settings02Icon,
  ShieldCheckIcon,
  StopCircleIcon,
  Sun03Icon,
  Tick02Icon,
  UnfoldMoreIcon,
  Wallet01Icon
} from '@hugeicons/core-free-icons';
import type { IconSvgElement } from '@hugeicons/react';
import { HugeiconsIcon } from '@hugeicons/react';

/** Which picture means what in the wallet: each of the kit's icons named by what it stands for, not by what it shows. */
export type { IconSvgElement };

export const GLYPH = {
  /* places */
  home: Home01Icon,
  activity: ReceiptIcon,
  explore: CompassIcon,
  settings: Settings02Icon,

  /* actions and chrome */
  newAction: PlusSignIcon,
  send: ArrowUpRight01Icon,
  /* `receive` is `send` turned round, so the pair is read as one. */
  receive: ArrowDownLeft01Icon,
  rename: PencilEdit02Icon,
  qr: QrCode01Icon,
  earn: ChartUpIcon,
  contacts: ContactBookIcon,
  /* The person's own details. Not `contacts`, which is other people, and not `passkey`, which opens something. */
  details: IdCardIcon,
  /*
   * Goes to the place a card previews. A plain chevron, because an arrow with a shaft would read as going elsewhere.
   */
  next: ArrowRight01Icon,
  lock: LockIcon,
  chosen: Tick02Icon,
  switcher: UnfoldMoreIcon,

  /* Themes: one for each entry in `shell/themes.ts`, and one for the device's own setting. */
  themeDark: Moon02Icon,
  themeLight: Sun03Icon,
  themeSystem: MonitorIcon,

  /* what a step of an action has come to */
  check: Tick02Icon,
  empty: CircleIcon,
  none: MinusSignIcon,
  clock: Clock01Icon,
  question: HelpCircleIcon,
  close: Cancel01Icon,
  stop: StopCircleIcon,

  /* the four severities of `StatusAlert` */
  info: InformationCircleIcon,
  success: CheckmarkCircle02Icon,
  warning: Alert02Icon,
  danger: AlertDiamondIcon,

  /* A passkey is a key, not a fingerprint: it also opens by a face, a PIN or a hardware key. */
  passkey: Key01Icon,
  network: GlobeIcon,

  /* things the gallery draws, and screens will */
  inbox: InboxIcon,
  printer: PrinterIcon,
  secured: ShieldCheckIcon,
  wallet: Wallet01Icon
} satisfies Record<string, IconSvgElement>;

/** The icon for a name read from data. An unknown name gets the device-theme icon, and never an error. */
export function glyphFor(name: string): IconSvgElement {
  const found = (GLYPH as Record<string, IconSvgElement | undefined>)[name];
  return found ?? GLYPH.themeSystem;
}

/** A glyph beside words, which say what it means, so a screen reader skips it; it takes its size from where it sits. */
export function Glyph({ icon, className }: { readonly icon: IconSvgElement; readonly className?: string }) {
  return (
    <HugeiconsIcon
      icon={icon}
      strokeWidth={2}
      className={className === undefined ? 'shrink-0' : `shrink-0 ${className}`}
      aria-hidden="true"
      focusable="false"
    />
  );
}
