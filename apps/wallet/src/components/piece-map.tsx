/** Where a wallet's pieces are, for the screens where the wallet itself may not open. It says nothing of being safe. */
import type { PlacedPiece, PlacedSet, SecuredSetup } from 'midnight-identity/store';
import { pieceIsLost, piecesLeft } from 'midnight-identity/store';
import type { ReactNode } from 'react';
import { useText } from 'vaults-ui';
import { saveFile } from 'vaults-web-shared/save-file.js';

import { defaultNameOf } from '../accounts/subwallets.js';
import { day } from '../lib/day.js';
import { RowItem, RowItems } from './rows.js';
import { StatusAlert } from './status.js';
import { CopyButton } from './ui.js';

/** The accounts somebody named; the others need no sheet to come back. */
const namedWallets = (
  names: Readonly<Record<string, string>>
): readonly { readonly account: number; readonly name: string }[] =>
  Object.entries(names)
    .map(([account, name]) => ({ account: Number(account), name: name.trim() }))
    .filter((entry) => entry.name !== '')
    .sort((a, b) => a.account - b.account);

const FILE_NAME = 'where-my-pieces-are';

type Say = ReturnType<typeof useText>;

/** What the person last said of a piece, or when its place was last asked for it. */
function markWords(say: Say, piece: PlacedPiece): string {
  const { mark, lastVerified } = piece;
  if (mark !== undefined && pieceIsLost(piece)) return say('way-back.lost-on', { day: day(mark.at) });
  if (mark !== undefined && !mark.lost) return say('way-back.found-on', { day: day(mark.at) });
  if (lastVerified === null) return say('piece.unknown');
  return lastVerified === 'never' ? say('piece.not-yet') : say('piece.checked', { day: day(lastVerified) });
}

/** What a person is told of a plan: how many bring the wallet back, and how many are left once some are lost. */
export const planWords = (say: Say, set: PlacedSet): string => {
  const [need, all, left] = [set.threshold, set.pieces.length, piecesLeft(set)];
  return left < all ? say('way-back.pieces-left', { need, all, left }) : say('way-back.pieces-some', { need, all });
};

/** The list as text, for a copy that outlives this browser. */
const mapAsText = (say: Say, setup: SecuredSetup): string => {
  const line = (piece: PlacedPiece): string =>
    `  - ${piece.label} (${piece.holder})${pieceIsLost(piece) ? `, ${markWords(say, piece)}` : ''}`;
  return [
    `${say('map.title')}. ${planWords(say, setup)}`,
    ...(setup.partial ? [`  ${say('way-back.partial')}`] : []),
    ...setup.pieces.map(line),
    ...setup.superseded.flatMap((old) => [planWords(say, old), ...old.pieces.map(line)])
  ].join('\n');
};

/** Whether the name of the place says who keeps it, so that it is not said twice. */
const namesItsHolder = ({ label, holder }: PlacedPiece): boolean => label.toLowerCase().includes(holder.toLowerCase());

/** Each piece: where it is, and what is known of it. @param action what may be done about one, where anything may. */
export function PieceRows({
  pieces,
  action
}: {
  readonly pieces: readonly PlacedPiece[];
  readonly action?: (piece: PlacedPiece) => ReactNode;
}): ReactNode {
  const say = useText();
  return (
    <RowItems>
      {pieces.map((piece) => (
        <div key={piece.which ?? `${piece.holder}:${piece.label}`} data-piece>
          <RowItem
            className="px-0"
            title={piece.label}
            subtitle={
              <>
                {!namesItsHolder(piece) && <span className="block">{piece.holder}</span>}
                <span
                  className={typeof piece.lastVerified === 'number' && !pieceIsLost(piece) ? undefined : 'text-warn'}
                >
                  {markWords(say, piece)}
                </span>
              </>
            }
            trailing={action?.(piece)}
          />
        </div>
      ))}
    </RowItems>
  );
}

export function PieceMap({
  setup,
  names = {},
  children
}: {
  readonly setup: SecuredSetup;
  /** What may be done with the list. */
  readonly children?: ReactNode;
  /** The accounts' names, for the sheet that is printed: they live nowhere else. */
  readonly names?: Readonly<Record<string, string>>;
}): ReactNode {
  const say = useText();
  const older = setup.superseded.flatMap((old) => old.pieces.map((p) => p.label)).join('; ');
  return (
    <section className="card" aria-label={say('map.title')}>
      <h2>{say('map.title')}</h2>
      <p className="muted small">
        {piecesLeft(setup) < setup.pieces.length
          ? planWords(say, setup)
          : say(setup.partial ? 'map.partial' : 'map.whole', { need: setup.threshold, all: setup.pieces.length })}
      </p>
      <PieceRows pieces={setup.pieces} />
      {setup.superseded.length > 0 && (
        <p className="warn-text small" style={{ marginTop: '0.75rem' }}>
          {say('map.older', { count: setup.superseded.length, places: older })}
        </p>
      )}
      {namedWallets(names).length > 0 && (
        <div style={{ marginTop: '0.75rem' }}>
          <h2 style={{ fontSize: '0.95rem' }}>{say('map.names')}</h2>
          <p className="faint small" style={{ margin: '0.15rem 0 0.35rem' }}>
            {say('map.names-why')} {say('map.snapshot')}
          </p>
          <RowItems>
            {namedWallets(names).map((entry) => (
              <RowItem
                key={entry.account}
                className="px-0"
                title={defaultNameOf(entry.account)}
                subtitle={`“${entry.name}”`}
              />
            ))}
          </RowItems>
        </div>
      )}
      {children}
    </section>
  );
}

/** Takes the list out of this browser, for a wallet that no longer opens and so cannot seal its records in a file. */
export function TakeTheMap({ setup }: { readonly setup: SecuredSetup }): ReactNode {
  const say = useText();
  const text = mapAsText(say, setup);
  return (
    <div style={{ marginTop: '0.75rem' }}>
      <CopyButton text={text} label={say('map.copy')} />{' '}
      <button type="button" onClick={() => saveFile(`${FILE_NAME}.txt`, text)}>
        {say('map.download')}
      </button>
    </div>
  );
}

/** The sets put away: cutting a fresh one adds a way in and never removes one. @param found says that a lost piece turned up. */
export function OldSets({
  older,
  found
}: {
  readonly older: SecuredSetup['superseded'];
  readonly found?: (piece: PlacedPiece, set: PlacedSet) => ReactNode;
}): ReactNode {
  const say = useText();
  if (older.length === 0) return null;
  return (
    <StatusAlert tone="warning" role={null} className="mt-4" title={say('way-back.older', { count: older.length })}>
      <p className="m-0">{say('way-back.older-why')}</p>
      {older.map((old) => {
        const lost = found === undefined ? [] : old.pieces.filter((piece) => pieceIsLost(piece));
        return (
          <div key={`${old.supersededAt} ${old.setId ?? old.rebuiltAt}`}>
            <p className="mt-2 mb-0 text-xs text-muted-foreground">
              {say('way-back.older-set', {
                day: day(old.supersededAt),
                need: old.threshold,
                all: old.pieces.length,
                places: old.pieces.map((piece) => piece.label).join('; ')
              })}
            </p>
            {lost.length > 0 && <PieceRows pieces={lost} action={(piece) => found?.(piece, old)} />}
          </div>
        );
      })}
    </StatusAlert>
  );
}
