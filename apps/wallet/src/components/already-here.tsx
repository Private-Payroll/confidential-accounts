// What this browser holds already, for a wallet that is about to arrive beside it, and how its arrival ended.
import type { ReactNode } from 'react';

import { hrefOf } from '../routes.js';
import { ErrorNote, Moon } from './ui.js';

/** Named rather than warned about: the wallet that comes is added beside these. */
export function AlreadyHere({
  wallets,
  coming
}: {
  readonly wallets: readonly { readonly name: string | null }[];
  /** How the one that comes is called, with its article: “The incoming wallet”. */
  readonly coming: string;
}): ReactNode {
  const names = wallets.map((wallet, i) => wallet.name ?? `an unnamed wallet (${i + 1})`);
  const one = names.length === 1;
  return (
    <p className="small">
      <strong>
        This browser already holds {one ? 'one wallet' : `${names.length} wallets`}: {names.join(', ')}.
      </strong>{' '}
      {coming} is added <em>beside</em> {one ? 'it' : 'them'}. Nothing stored here is replaced and nothing here is lost
      — this browser holds several wallets and opens one at a time, and after this the one that comes is the one that is
      open.
    </p>
  );
}

/** What is said where nothing is here yet. */
export const NothingHere = (): ReactNode => (
  <p className="faint small" style={{ marginTop: '0.5rem' }}>
    Nothing is stored in this browser, so nothing is replaced. A new passkey is made for this machine as part of
    finishing.
  </p>
);

/** The end of a pairing or a recovery: the wallet is kept, and either a passkey opens it or that step is still to do. */
export function KeptHere({
  title,
  how,
  what,
  opened,
  error,
  children
}: {
  readonly title: string;
  readonly how: string;
  /** What this arrival calls it. */
  readonly what: 'wallet' | 'account';
  readonly opened: boolean;
  /** Why its passkey was not made. */
  readonly error: string | null;
  /** What follows once it is open. */
  readonly children?: ReactNode;
}): ReactNode {
  return (
    <div className="hero">
      <Moon large />
      <h1>
        {opened && (
          <>
            <span className="ok" aria-hidden="true">
              ✓
            </span>{' '}
          </>
        )}
        {title}
        {opened ? '.' : ' — one step left.'}
      </h1>
      <p className="lede">{how}</p>
      {opened ? (
        <>
          <p className="muted">A new passkey opens it here.</p>
          {children}
        </>
      ) : (
        <>
          <p className="warn-text small">
            The passkey for this machine was <strong>not</strong> made — that step did not finish:
          </p>
          <ErrorNote message={error} />
          <p className="muted small">
            The {what} itself is safely sealed here. The wallet screen offers &ldquo;Make a new passkey for this
            wallet&rdquo; — that finishes the job.
          </p>
        </>
      )}
      <p>
        <a href={hrefOf('home')}>
          <button type="button" className="primary">
            Go to your wallet
          </button>
        </a>
      </p>
    </div>
  );
}
