// The screens of securing a wallet after its plan: the cards, the piece read back, the end, and the printed sheet.
import type { PieceSet } from 'midnight-identity';
import { toBase64Url } from 'midnight-identity';
import type { ReactNode } from 'react';

import { piecesOf } from '../accounts/pieces.js';
import { accountNamesOf } from '../accounts/wallet-names.js';
import { day, PieceMap } from '../components/piece-map.js';
import { ErrorNote } from '../components/ui.js';
import { hrefOf } from '../routes.js';
import type { Securing } from './secure-hooks.js';
import { normalise } from './secure-plan.js';

/** The sheet has a page of its own, so printing it prints nothing else. */
export function Sheet({ walletId, onBack }: { readonly walletId: string; readonly onBack: () => void }): ReactNode {
  const current = piecesOf(walletId);
  return (
    <>
      <h1>Your sheet: the pieces, and your wallet names.</h1>
      <p className="lede">
        Print it or save it with your records. It is a snapshot — after renaming a wallet, come back and print it again.
      </p>
      {current ? (
        <PieceMap setup={current} names={accountNamesOf(walletId)} />
      ) : (
        <p className="muted">Nothing is on record for this account yet.</p>
      )}
      <div className="actions" style={{ marginTop: '1rem' }}>
        <button type="button" className="primary" onClick={() => window.print()}>
          Print this sheet
        </button>
      </div>
      <p style={{ marginTop: '1.25rem' }}>
        <button type="button" className="quiet" onClick={onBack}>
          ← Back
        </button>
      </p>
    </>
  );
}

/** A wallet that is secured already: what is known of its pieces, and what cutting it again does and does not do. */
export function Secured({
  walletId,
  onSheet,
  onPlan
}: {
  readonly walletId: string;
  readonly onSheet: () => void;
  readonly onPlan: () => void;
}): ReactNode {
  const current = piecesOf(walletId);
  return (
    <>
      <h1>This account is secured.</h1>
      {current && (
        <p className="muted">
          On {day(current.rebuiltAt)} it was cut into {current.pieces.length} pieces and proved rebuildable from any{' '}
          {current.threshold}. One piece was read back from its card; you said the rest are placed.
        </p>
      )}
      <section className="card">
        <h2>The sheet</h2>
        <p className="muted small">
          Where each piece lives, and the names you have given your subwallets — the one part of this account that lives
          only in this browser. A printed copy ages: reprint it after renaming.
        </p>
        <button type="button" onClick={onSheet}>
          Print the sheet…
        </button>
      </section>
      <section className="card">
        <h2>Cut a new set</h2>
        <p className="muted small">Replaces the plan on record with a new one and new pieces.</p>
        <p className="warn-text small">
          Re-cutting adds a way in — it never removes one. The pieces of the set you are replacing
          {current && current.pieces.length > 0 ? ` — ${current.pieces.map((p) => p.label).join('; ')} — ` : ' '}still
          rebuild this account for as long as they exist, and nothing can switch them off. The record here will keep
          naming them.
        </p>
        <button type="button" onClick={onPlan}>
          Choose a new plan…
        </button>
      </section>
      <p>
        <a href={hrefOf('home')}>← Back to your wallet</a>
      </p>
    </>
  );
}

export function Done({ set, onSheet }: { readonly set: PieceSet; readonly onSheet: () => void }): ReactNode {
  return (
    <>
      <h1>
        <span className="ok" aria-hidden="true">
          ✓
        </span>{' '}
        Account secured.
      </h1>
      <p className="lede">
        Cut into {set.pieces.length} pieces, proved rebuildable from any {set.threshold}, and one piece read back from
        its card — so at least one demonstrably exists outside this page. You said the rest are placed.
      </p>
      <p className="muted">
        Each piece shows on your wallet as <em>not yet checked</em> — or, for paper,
        <em> can&rsquo;t be checked</em>, which is its honest, permanent answer.
      </p>
      <p className="muted small">
        One more thing worth paper:{' '}
        <button type="button" className="quiet inline" onClick={onSheet}>
          print the sheet
        </button>{' '}
        — where each piece lives, with your subwallet names on it. It is a snapshot; reprint it after renaming.
      </p>
      <p>
        <a href={hrefOf('home')}>
          <button type="button" className="primary">
            Back to your wallet
          </button>
        </a>
      </p>
    </>
  );
}

/** One piece typed back from its card, which shows that a card is somewhere else than on this screen. */
export function Prove({ securing, set }: { readonly securing: Securing; readonly set: PieceSet }): ReactNode {
  const { proveIndex, typed, setTyped, error, busy, finish, setView } = securing;
  const piece = set.pieces[proveIndex];
  return (
    <>
      <h1>Read one piece back from its card.</h1>
      <p className="lede">
        A tick can be pressed without moving from the chair; this cannot. Type the bytes of{' '}
        <strong>
          piece {proveIndex + 1} — {piece?.placement.label}
        </strong>{' '}
        from its printed or written card. The pieces are no longer on this screen.
      </p>
      <textarea
        rows={3}
        autoComplete="off"
        spellCheck={false}
        aria-label={`The bytes of piece ${proveIndex + 1}, from its card`}
        placeholder="the piece's letters, exactly as the card shows them — spaces don't matter"
        value={typed}
        onChange={(event) => setTyped(event.target.value)}
      />
      <ErrorNote message={error} />
      <div className="actions" style={{ marginTop: '1rem' }}>
        <button
          type="button"
          className="primary big"
          disabled={busy || normalise(typed).length === 0}
          onClick={() => {
            void finish();
          }}
        >
          This is piece {proveIndex + 1} — finish
        </button>
      </div>
      <p style={{ marginTop: '1.25rem' }}>
        <button
          type="button"
          className="quiet"
          onClick={() => {
            setView('cards');
          }}
        >
          ← Back to the cards
        </button>
      </p>
    </>
  );
}

function PieceCard({
  piece,
  index,
  of,
  printed,
  placed,
  onPrint,
  onPlaced
}: {
  readonly piece: PieceSet['pieces'][number];
  readonly index: number;
  readonly of: number;
  /** While the browser prints, this card alone is on the page. */
  readonly printed: boolean;
  readonly placed: boolean;
  readonly onPrint: () => void;
  readonly onPlaced: () => void;
}): ReactNode {
  return (
    <div className={printed ? 'piece-card print-target' : 'piece-card'}>
      <div className="piece-card-head">
        <span className="faint small">
          piece {index + 1} of {of}
        </span>
        <span className="small">keep apart from the others</span>
      </div>
      <h2>{piece.placement.label}</h2>
      <div className="piece-bytes mono" data-testid={`piece-bytes-${index}`}>
        {(toBase64Url(piece.bytes).match(/.{1,4}/g) ?? []).join(' ')}
      </div>
      <p className="small piece-card-note">
        Midnight Identity recovery piece {index + 1} of {of}. On its own it reveals nothing. It must not be kept beside
        the others — never in one file, one drawer, or one print job. Its place: {piece.placement.label}.
      </p>
      <div className="piece-card-actions">
        <button type="button" onClick={onPrint}>
          Print this card
        </button>
        <label className="place-check">
          <input type="checkbox" checked={placed} onChange={onPlaced} /> This piece is where the card says
        </label>
      </div>
    </div>
  );
}

export function Cards({ securing, set }: { readonly securing: Securing; readonly set: PieceSet }): ReactNode {
  const { placed, togglePlaced, printing, print, busy, error, startProof, setView } = securing;
  const allPlaced = placed.size === set.pieces.length;
  return (
    <>
      <h1>Put each piece where its card says.</h1>
      <p className="lede">
        {set.pieces.length} pieces. Every combination of {set.threshold} of them was actually rebuilt and checked before
        you were shown this. Fewer than {set.threshold} tell whoever holds them nothing at all.
      </p>
      <p className="warn-text small">
        Print each card on its own — the button on the card does exactly that. Pieces kept together are one piece: never
        the same file, the same drawer, or the same print job.
      </p>

      <div className="print-cards">
        {set.pieces.map((piece, index) => (
          <PieceCard
            key={piece.placement.holder}
            piece={piece}
            index={index}
            of={set.pieces.length}
            printed={printing === index}
            placed={placed.has(index)}
            onPrint={() => {
              print(index);
            }}
            onPlaced={() => {
              togglePlaced(index);
            }}
          />
        ))}
      </div>

      <ErrorNote message={error} />
      <div className="actions" style={{ marginTop: '1.25rem' }}>
        <button type="button" className="primary big" disabled={!allPlaced || busy} onClick={startProof}>
          All {set.pieces.length} are placed — continue
        </button>
        {!allPlaced && (
          <p className="faint small" style={{ marginTop: '0.6rem' }}>
            Tick each card once its piece is really there. Before anything is recorded, one piece — the wallet picks
            which — is read back from its card, off this screen.
          </p>
        )}
      </div>
      <p style={{ marginTop: '1.5rem' }}>
        <button
          type="button"
          className="quiet"
          onClick={() => {
            setView('plan');
          }}
        >
          ← Back to the plan (these pieces are discarded if none were placed)
        </button>
      </p>
    </>
  );
}
