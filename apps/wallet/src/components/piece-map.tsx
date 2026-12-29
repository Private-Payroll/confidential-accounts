// Where a wallet's pieces are, for the screens where the wallet itself may not open. It says nothing of being safe.
import type { ReactNode } from 'react';

import type { PlacedPiece, SecuredSetup } from '../accounts/pieces.js';
import { defaultNameOf } from '../accounts/subwallets.js';
import { CopyButton } from './ui.js';

export const day = (ms: number): string =>
  new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

export const verifiedWords = (lastVerified: number | 'never' | null): string => {
  if (lastVerified === null) return 'unknown — can\u2019t be checked';
  if (lastVerified === 'never') return 'not yet checked';
  return `checked ${day(lastVerified)}`;
};

/** The accounts somebody named; the others need no sheet to come back. */
const namedWallets = (
  names: Readonly<Record<string, string>>
): readonly { readonly account: number; readonly name: string }[] =>
  Object.entries(names)
    .map(([account, name]) => ({ account: Number(account), name: name.trim() }))
    .filter((entry) => entry.name !== '')
    .sort((a, b) => a.account - b.account);

const FILE_NAME = 'where-my-pieces-are';
const SNAPSHOT_CAVEAT =
  'This sheet is a snapshot: names given or changed after it was made are not on ' +
  'it. After renaming a wallet, print it again.';

export const mapAsText = (setup: SecuredSetup, names: Readonly<Record<string, string>> = {}): string =>
  [
    `Where the pieces of this account are (any ${setup.threshold} of ${setup.pieces.length} recover it):`,
    ...(setup.partial ? ['  (a partial list — these are the pieces used to recover; there may be others)'] : []),
    ...setup.pieces.map((p) => `  - ${p.label} (${p.holder})`),
    ...setup.superseded.flatMap((old, i) => [
      `Earlier set ${i + 1} — replaced, but its pieces still work (any ${old.threshold} of ${old.pieces.length}):`,
      ...old.pieces.map((p) => `  - ${p.label} (${p.holder})`)
    ]),
    ...(namedWallets(names).length > 0
      ? [
          `Wallet names on this account, as of ${day(Date.now())} (the wallets themselves ` +
            'always come back with the account; only these labels live nowhere else):',
          ...namedWallets(names).map((entry) => `  - ${defaultNameOf(entry.account)}: “${entry.name}”`),
          SNAPSHOT_CAVEAT
        ]
      : [])
  ].join('\n');

/** Each piece: where it is, and when its place was last asked for it. */
export function PieceRows({ pieces }: { readonly pieces: readonly PlacedPiece[] }): ReactNode {
  return (
    <div>
      {pieces.map((piece) => (
        <div className="piece-row" key={`${piece.holder}:${piece.label}`}>
          <span className="who">{piece.label}</span>
          {piece.holder !== piece.label && <span className="faint small">{piece.holder}</span>}
          <span className={typeof piece.lastVerified === 'number' ? 'verified' : 'verified never'}>
            {verifiedWords(piece.lastVerified)}
          </span>
        </div>
      ))}
    </div>
  );
}

export function PieceMap({
  setup,
  names = {}
}: {
  readonly setup: SecuredSetup;
  /** The accounts' names, for the sheet that is printed: they live nowhere else. */
  readonly names?: Readonly<Record<string, string>>;
}): ReactNode {
  return (
    <section className="card" aria-label="Where your pieces are">
      <h2>Where your pieces are</h2>
      <p className="muted small">
        {setup.partial
          ? `This account was put back from these ${setup.pieces.length} pieces, and any ` +
            `${setup.threshold} of them do it again. It is a partial list — these are ` +
            'the pieces that were used; there may be others this browser does not know ' +
            'about. Take a copy — this browser is the only place it is written.'
          : `This account was secured. Any ${setup.threshold} of these ${setup.pieces.length} pieces ` +
            'put it back. Take a copy of this list — this browser is the only place it is written.'}
      </p>
      <PieceRows pieces={setup.pieces} />
      {setup.superseded.length > 0 && (
        <p className="warn-text small" style={{ marginTop: '0.75rem' }}>
          {setup.superseded.length === 1
            ? 'An earlier, replaced set also still works: '
            : 'Earlier, replaced sets also still work, including: '}
          {setup.superseded.flatMap((old) => old.pieces.map((p) => p.label)).join('; ')}. Replaced pieces cannot be
          switched off.
        </p>
      )}
      {namedWallets(names).length > 0 && (
        <div style={{ marginTop: '0.75rem' }}>
          <h2 style={{ fontSize: '0.95rem' }}>Wallet names on this account</h2>
          <p className="faint small" style={{ margin: '0.15rem 0 0.35rem' }}>
            The wallets themselves always come back with the account; only these labels live nowhere else.{' '}
            {SNAPSHOT_CAVEAT}
          </p>
          {namedWallets(names).map((entry) => (
            <div className="piece-row" key={entry.account}>
              <span className="who">{defaultNameOf(entry.account)}</span>
              <span className="faint small">“{entry.name}”</span>
            </div>
          ))}
        </div>
      )}
      <div style={{ marginTop: '0.75rem' }}>
        <CopyButton text={mapAsText(setup, names)} label="Copy this list" />{' '}
        <button
          type="button"
          onClick={() => {
            const url = URL.createObjectURL(new Blob([mapAsText(setup, names)], { type: 'text/plain' }));
            const a = document.createElement('a');
            a.href = url;
            a.download = `${FILE_NAME}.txt`;
            a.click();
            URL.revokeObjectURL(url);
          }}
        >
          Download it
        </button>
      </div>
    </section>
  );
}
