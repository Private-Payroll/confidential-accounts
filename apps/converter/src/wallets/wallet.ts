/** The one shape both wallets have for the page: what each holds, what it is asked to convert, and how that ended. */
import { CONVERSION_STATES, type ConversionStop } from 'midnight-identity/profile/act-intents-converter';

export type WalletName = 'ours' | 'lace';

/** `in` makes a public token private, `back` turns it into the public one again. */
export type Way = 'in' | 'back';

/** One token on one side. On the private side `id` is the private token's own id, not that of the public token behind it. */
export interface HeldToken {
  readonly id: string;
  /** In the token's smallest unit. */
  readonly amount: bigint;
}

/** One side of a wallet. A side that could not be read is said, and is never the same as an empty one. */
export type SideHeld = { readonly of: 'read'; readonly tokens: readonly HeldToken[] } | { readonly of: 'not-read' };

export interface Holdings {
  readonly public: SideHeld;
  readonly private: SideHeld;
  /** Whether there is DUST for a fee, where the wallet tells it. */
  readonly dust: 'some' | 'none' | 'not-told';
}

/** The side of a wallet that a token is put in from. */
export const sideOf = (holdings: Holdings, way: Way): SideHeld => (way === 'in' ? holdings.public : holdings.private);

/** Why a wallet's holdings are not here. */
export const CONNECT_STOPS = [
  'declined',
  'no-window',
  'busy',
  'not-allowed',
  'not-understood',
  'too-late',
  'no-answer',
  'answer-not-believed',
  'not-set-up',
  'not-in-this-browser',
  'cannot-convert',
  'other-network',
  'network-not-reached',
  'no-converter-there',
  'failed'
] as const;
export type ConnectStop = (typeof CONNECT_STOPS)[number];

export type Connected =
  { readonly of: 'connected'; readonly holdings: Holdings } | { readonly of: 'stopped'; readonly why: ConnectStop };

/** One conversion the page keeps, under the number that makes it one payment however often it is asked about. */
export interface Conversion {
  readonly id: string;
  readonly wallet: WalletName;
  readonly way: Way;
  /** The public token's id, both ways. */
  readonly token: string;
  /** In the token's smallest unit. */
  readonly amount: bigint;
  /** When the person started it, in milliseconds since the epoch. */
  readonly startedAt: number;
}

/** Where a conversion that runs now has got to. `asking`: the wallet is open and nobody has said yes. */
export type RunStep = 'asking' | 'reading' | 'proving' | 'paying' | 'waiting' | 'looking';

/** How a conversion may stand. Only `landed`, `refused`, `never-landed` and `not-sent` are certain; `not-known` is never "not sent". */
export const END_STATES = [...CONVERSION_STATES, 'another-open', 'not-known'] as const;
export type EndState = (typeof END_STATES)[number];

/** Why one ended as it did, beyond what our wallet's own `ConversionStop` says. */
export const PAGE_STOPS = [
  'no-window',
  'busy',
  'not-allowed',
  'not-understood',
  'too-late',
  'window-lost',
  'answer-not-read',
  'stopped-by-you',
  'stopped-waiting',
  'other-network',
  'network-not-reached',
  'not-connected',
  'other-account',
  'account-not-read',
  'keys-missing',
  'keys-changed',
  'not-saved',
  'record-not-read',
  'unfinished-here'
] as const;
export type PageStop = (typeof PAGE_STOPS)[number];

/**
 * What may be offered next. `new`: a new payment. `same`: this very payment again, which can be paid only once. `look`: ask
 * what became of it, which sends nothing. `clear`: the person says it did not arrive, and the page stops keeping it open.
 */
export type Next = 'new' | 'same' | 'look' | 'clear';

export interface ConversionEnd {
  readonly state: EndState;
  readonly why: ConversionStop | PageStop | null;
  /** The transaction it landed in, where the network showed it. */
  readonly landed: string | null;
  /** The converter library's own sentence for the person, with Lace alone; it may be shown as it is. */
  readonly says: string | null;
  readonly next: readonly Next[];
}

/** What a wallet is told while it works. */
export interface Running {
  readonly step: (step: RunStep) => void;
  /** Told once a new conversion is kept, right before anything is asked of the wallet. */
  readonly begun: (conversion: Conversion) => void;
}

/** One wallet, as the page drives it. Only `conversion.ts` calls `convert`, `again`, `look` and `clear`. */
export interface PageWallet {
  readonly name: WalletName;
  /** Opens the wallet and reads what it holds. Call it straight from a press, before anything is awaited. */
  connect(): Promise<Connected>;
  /** Reads what it holds again. Our wallet asks the person each time, so this too is called straight from a press. */
  holdings(): Promise<Connected>;
  /** Keeps the conversion in this browser and then asks for it, once. It answers with the end, and never throws. */
  convert(wanted: Wanted, running: Running): Promise<Asked>;
  /** Sends the very same payment again; null in a wallet that never does. */
  readonly again: ((conversion: Conversion, running: Running) => Promise<ConversionEnd>) | null;
  /** Asks what became of it, and sends nothing. */
  look(conversion: Conversion, running: Running): Promise<ConversionEnd>;
  /** Lets go of one the person says did not arrive. False where it may not be let go yet. */
  clear(conversion: Conversion): Promise<boolean>;
}

/** What the person settled on the form. */
export interface Wanted {
  readonly way: Way;
  readonly token: string;
  readonly amount: bigint;
}

/** Whether it was kept, and so may have been asked for. */
export const isKept = (what: Wanted | Conversion): what is Conversion => 'id' in what;

/** `conversion` is null for one that was never kept, and so never asked for. */
export interface Asked {
  readonly conversion: Conversion | null;
  readonly end: ConversionEnd;
}
