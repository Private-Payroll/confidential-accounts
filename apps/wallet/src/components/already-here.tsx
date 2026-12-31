// What this browser holds already, for a wallet that is about to arrive beside it.
import type { ReactNode } from 'react';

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
      {coming} is added <em>beside</em> {one ? 'it' : 'them'}. Nothing stored here is replaced and nothing here is lost:
      this browser holds several wallets and opens one at a time, and after this the one that comes is the one that is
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
