// The screens of securing a wallet after its plan: the cards, the piece read back, the end, and the printed sheet.
import type { PieceSet } from 'midnight-identity';
import { toBase64Url } from 'midnight-identity';
import type { ReactNode } from 'react';
import { useText } from 'vaults-ui';

import { piecesOf } from '../accounts/pieces.js';
import { accountNamesOf } from '../accounts/wallet-names.js';
import { CoveredWhenHidden } from '../components/covered-when-hidden.js';
import { PieceMap } from '../components/piece-map.js';
import { TYPED_SECRET } from '../components/typed-secret.js';
import { ErrorNote } from '../components/ui.js';
import { day } from '../lib/day.js';
import { hrefOf } from '../routes.js';
import type { Securing } from './secure-hooks.js';
import { normalise } from './secure-plan.js';

/** The sheet has a page of its own, so printing it prints nothing else. */
export function Sheet({ walletId, onBack }: { readonly walletId: string; readonly onBack: () => void }): ReactNode {
  const say = useText();
  const current = piecesOf(walletId);
  return (
    <>
      <h1>{say('secure.sheet.title')}</h1>
      <p className="lede">{say('secure.sheet.lede')}</p>
      {current ? (
        <PieceMap setup={current} names={accountNamesOf(walletId)} />
      ) : (
        <p className="muted">{say('secure.sheet.nothing')}</p>
      )}
      <div className="actions" style={{ marginTop: '1rem' }}>
        <button type="button" className="primary" onClick={() => window.print()}>
          {say('secure.sheet.print')}
        </button>
      </div>
      <p style={{ marginTop: '1.25rem' }}>
        <button type="button" className="quiet" onClick={onBack}>
          {say('secure.back')}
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
  const say = useText();
  const current = piecesOf(walletId);
  const labels = (current?.pieces ?? []).map((p) => p.label).join('; ');
  return (
    <>
      <h1>{say('secure.secured.title')}</h1>
      {current && (
        <p className="muted">
          {say(current.partial ? 'secure.secured.when-partial' : 'secure.secured.when', {
            day: day(current.rebuiltAt),
            count: current.pieces.length,
            needed: current.threshold
          })}
        </p>
      )}
      <section className="card">
        <h2>{say('secure.secured.sheet')}</h2>
        <p className="muted small">{say('secure.secured.sheet-why')}</p>
        <button type="button" onClick={onSheet}>
          {say('secure.secured.sheet-print')}
        </button>
      </section>
      <section className="card">
        <h2>{say('secure.secured.again')}</h2>
        <p className="muted small">{say('secure.secured.again-what')}</p>
        <p className="warn-text small">
          {say(labels === '' ? 'secure.secured.again-warn' : 'secure.secured.again-warn-named', { labels })}
        </p>
        <button type="button" onClick={onPlan}>
          {say('secure.secured.again-plan')}
        </button>
      </section>
      <p>
        <a href={hrefOf('home')}>{say('secure.back-to-wallet')}</a>
      </p>
    </>
  );
}

export function Done({ set, onSheet }: { readonly set: PieceSet; readonly onSheet: () => void }): ReactNode {
  const say = useText();
  return (
    <>
      <h1>
        <span className="ok" aria-hidden="true">
          ✓
        </span>{' '}
        {say('secure.done.title')}
      </h1>
      <p className="lede">{say('secure.done.lede', { count: set.pieces.length, needed: set.threshold })}</p>
      <p className="muted">{say('secure.done.shows')}</p>
      <p className="muted small">
        {say('secure.done.more')}{' '}
        <button type="button" className="quiet inline" onClick={onSheet}>
          {say('secure.done.sheet')}
        </button>{' '}
        {say('secure.done.sheet-why')}
      </p>
      <p>
        <a href={hrefOf('home')}>
          <button type="button" className="primary">
            {say('secure.done.back')}
          </button>
        </a>
      </p>
    </>
  );
}

/** One piece typed back from its card, which shows that a card is somewhere else than on this screen. */
export function Prove({ securing, set }: { readonly securing: Securing; readonly set: PieceSet }): ReactNode {
  const say = useText();
  const { proveIndex, typed, setTyped, error, busy, finish, setView } = securing;
  const piece = set.pieces[proveIndex];
  return (
    <>
      <h1>{say('secure.prove.title')}</h1>
      <p className="lede">
        {say('secure.prove.why')}{' '}
        <strong>{say('secure.prove.piece', { n: proveIndex + 1, place: piece?.placement.label ?? '' })}</strong>{' '}
        {say('secure.prove.from')}
      </p>
      <textarea
        rows={3}
        {...TYPED_SECRET}
        aria-label={say('secure.prove.field', { n: proveIndex + 1 })}
        placeholder={say('secure.prove.hint')}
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
          {say('secure.prove.finish', { n: proveIndex + 1 })}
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
          {say('secure.prove.back')}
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
  const say = useText();
  return (
    <div className={printed ? 'piece-card print-target' : 'piece-card'}>
      <div className="piece-card-head">
        <span className="faint small">{say('secure.card.number', { n: index + 1, count: of })}</span>
        <span className="small">{say('secure.card.apart')}</span>
      </div>
      <h2>{piece.placement.label}</h2>
      <CoveredWhenHidden>
        <div className="piece-bytes mono" data-testid={`piece-bytes-${index}`}>
          {(toBase64Url(piece.bytes).match(/.{1,4}/g) ?? []).join(' ')}
        </div>
      </CoveredWhenHidden>
      <p className="small piece-card-note">
        {say('secure.card.note', { n: index + 1, count: of, place: piece.placement.label })}
      </p>
      <div className="piece-card-actions">
        <button type="button" onClick={onPrint}>
          {say('secure.card.print')}
        </button>
        <label className="place-check">
          <input type="checkbox" checked={placed} onChange={onPlaced} /> {say('secure.card.placed')}
        </label>
      </div>
    </div>
  );
}

export function Cards({ securing, set }: { readonly securing: Securing; readonly set: PieceSet }): ReactNode {
  const say = useText();
  const { placed, togglePlaced, printing, print, busy, error, startProof, setView } = securing;
  const allPlaced = placed.size === set.pieces.length;
  return (
    <>
      <h1>{say('secure.cards.title')}</h1>
      <p className="lede">{say('secure.cards.lede', { count: set.pieces.length, needed: set.threshold })}</p>
      <p className="warn-text small">{say('secure.cards.print')}</p>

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
          {say('secure.cards.all-placed', { count: set.pieces.length })}
        </button>
        {!allPlaced && (
          <p className="faint small" style={{ marginTop: '0.6rem' }}>
            {say('secure.cards.tick')}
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
          {say('secure.cards.back')}
        </button>
      </p>
    </>
  );
}
