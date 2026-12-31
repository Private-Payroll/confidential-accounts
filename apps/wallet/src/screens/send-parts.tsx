import type { ReactNode } from 'react';

import type { Recipient, SendFacts } from '../chain/send.js';

/**
 * How long a proof usually takes, measured for a plain transfer in a browser on a laptop. A phone was never
 * measured, and every sentence that uses this says so.
 */
export const PROVING_USUALLY_MS = 74_000;

export const asClock = (forMs: number): string => {
  const seconds = Math.floor(forMs / 1000);
  const minutes = Math.floor(seconds / 60);
  return minutes > 0 ? `${minutes}m ${String(seconds % 60).padStart(2, '0')}s` : `${seconds}s`;
};

export const kindWords = (recipient: Recipient): string =>
  recipient.kind === 'shielded'
    ? 'a SHIELDED address: a private payment; the amount and the parties stay ' + 'hidden on the chain'
    : 'an UNSHIELDED address: an ordinary NIGHT transfer, visible on the chain';

/**
 * A refusal, word for word: the element with `role="alert"` holds the message and nothing else, neither icon nor
 * title.
 */
export function Refusal({ children }: { readonly children: ReactNode }): ReactNode {
  return (
    <div
      role="alert"
      className={[
        'mt-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2',
        'text-sm break-words text-destructive'
      ].join(' ')}
    >
      {children}
    </div>
  );
}

/** Bytes somebody may have to compare or paste. One click selects the whole. */
export function Bytes({ children }: { readonly children: ReactNode }): ReactNode {
  return (
    <div
      className={[
        'my-2 rounded-md border border-border bg-muted px-3 py-2',
        'font-mono text-xs leading-relaxed break-all text-muted-foreground select-all'
      ].join(' ')}
    >
      {children}
    </div>
  );
}

export const shortUnshieldedOrPayee = (facts: SendFacts): string => {
  const at = facts.recipientBech32.lastIndexOf('1');
  const payload = at > 0 ? facts.recipientBech32.slice(at + 1) : facts.recipientBech32;
  const network = at > 0 ? facts.recipientBech32.slice(0, at + 1) : '';
  return `${network}${payload.slice(0, 8)}…${payload.slice(-8)}`;
};
