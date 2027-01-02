/** The settings section about losing the passkey or this device: what would bring the wallet back, and what would not. */
import type { Secret } from 'midnight-identity';
import type { PlacedPiece, PlacedSet, SecuredSetup } from 'midnight-identity/store';
import { enoughLeft, pieceIsLost, piecesLeft, walletIdOf } from 'midnight-identity/store';
import type { ReactNode } from 'react';
import { useState } from 'react';
import { Button, Card, CardContent, Section, useText } from 'vaults-ui';

import { canComeBack, useWaysBack } from '../accounts/can-come-back.js';
import { markPiece, usedPiecesAreGone } from '../accounts/pieces.js';
import { OldSets, PieceRows } from '../components/piece-map.js';
import { RecordsRow } from '../components/records-row.js';
import { RowItem, RowItems } from '../components/rows.js';
import { StatusAlert } from '../components/status.js';
import { ErrorNote } from '../components/ui.js';
import { NoWayBack, WaysBackRows } from '../components/ways-back.js';
import { GLYPH, Glyph } from '../glyphs.js';
import { day } from '../lib/day.js';
import { whyIn } from '../lib/storage-words.js';
import { hrefOf } from '../routes.js';

/** Whether this open wallet comes back, each way that would bring it, its records as a file, and where its pieces are. */
export function IfYouLoseIt({ secret }: { readonly secret: Secret }): ReactNode {
  const walletId = walletIdOf(secret);
  const say = useText();
  const ways = useWaysBack(walletId);
  return (
    <Section list={false} box={false} aria-label={say('way-back.title')} title={say('way-back.title')}>
      <WhetherItComesBack ways={ways} />
      <Card>
        <CardContent>
          <WaysBackRows walletId={walletId} ways={ways} leads>
            <RecordsRow secret={secret} />
          </WaysBackRows>
          {ways.words !== null && (
            <p className="m-0 mt-3 text-sm text-muted-foreground">{say('way-back.words-again')}</p>
          )}
          {ways.piecesUsed !== null && <PiecesThatBroughtIt walletId={walletId} at={ways.piecesUsed} />}
          <p className="m-0 mt-3 text-sm text-muted-foreground">{say('way-back.device-not')}</p>
        </CardContent>
      </Card>
      {ways.pieces !== null && <Pieces walletId={walletId} setup={ways.pieces} />}
    </Section>
  );
}

function WhetherItComesBack({ ways }: { readonly ways: ReturnType<typeof useWaysBack> }): ReactNode {
  const say = useText();
  const back = canComeBack(ways);
  if (back === 'no') return <NoWayBack />;
  const { words, pieces } = ways;
  const by = [
    ...(words === null ? [] : [say('way-back.yes-words')]),
    ...(pieces === null || !enoughLeft(pieces)
      ? []
      : [
          say(piecesLeft(pieces) < pieces.pieces.length ? 'way-back.yes-pieces-left' : 'way-back.yes-pieces', {
            need: pieces.threshold,
            all: pieces.pieces.length,
            left: piecesLeft(pieces)
          })
        ])
  ];
  return (
    <>
      {(by.length === 0 ? [say('way-back.yes-used')] : by).map((title) => (
        <StatusAlert key={title} tone="success" role={null} title={title} />
      ))}
    </>
  );
}

/** Pieces brought the wallet here and, as far as anyone here can know, are still where the person left them. */
function PiecesThatBroughtIt({ walletId, at }: { readonly walletId: string; readonly at: number }): ReactNode {
  const say = useText();
  const [why, setWhy] = useState<string | null>(null);
  const gone = async (): Promise<void> => {
    try {
      await usedPiecesAreGone(walletId);
    } catch (cause) {
      setWhy(whyIn(say, cause));
    }
  };
  return (
    <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
      <p className="m-0 text-sm">{say('way-back.pieces-used', { day: day(at) })}</p>
      <Button type="button" size="sm" variant="ghost" onClick={() => void gone()}>
        {say('way-back.pieces-gone')}
      </Button>
      <ErrorNote message={why} />
    </div>
  );
}

/** The full record of the recovery pieces, and what the person says of each. "Last proved" is a past fact, never a claim about today. */
function Pieces({ walletId, setup }: { readonly walletId: string; readonly setup: SecuredSetup }): ReactNode {
  const say = useText();
  return (
    <Card>
      <CardContent>
        <RowItems>
          <RowItem
            leading={<Glyph icon={GLYPH.secured} className="size-5 text-muted-foreground" />}
            title={say('way-back.need-title')}
            subtitle={say('way-back.need-what')}
            trailing={
              <span className="font-medium">
                {say('way-back.need', { need: setup.threshold, all: setup.pieces.length })}
              </span>
            }
          />
          <RowItem
            leading={<Glyph icon={GLYPH.success} className="size-5 text-muted-foreground" />}
            title={say('way-back.proved')}
            subtitle={say('way-back.proved-what')}
            trailing={<span className="font-medium">{day(setup.rebuiltAt)}</span>}
          />
        </RowItems>
        <p className="m-0 mt-3 text-xs text-muted-foreground">{say('way-back.proved-why')}</p>
        {setup.partial && (
          <StatusAlert tone="warning" role={null} className="mt-4" title={say('way-back.partial')}>
            {say('way-back.partial-why')}
          </StatusAlert>
        )}
        <EachPiece walletId={walletId} setup={setup} />
        <p className="m-0 mt-5">
          <Button asChild variant="outline">
            <a href={hrefOf('secure')}>{say('way-back.cut-again')}</a>
          </Button>
        </p>
      </CardContent>
    </Card>
  );
}

/** Each piece with the one thing to say of it. No passkey is asked: it changes nothing but what this browser warns of. */
function EachPiece({ walletId, setup }: { readonly walletId: string; readonly setup: SecuredSetup }): ReactNode {
  const say = useText();
  const [why, setWhy] = useState<string | null>(null);
  const turn = async (piece: PlacedPiece, set?: PlacedSet): Promise<void> => {
    setWhy(null);
    try {
      await markPiece(walletId, piece, !pieceIsLost(piece), set);
    } catch (cause) {
      setWhy(whyIn(say, cause));
    }
  };
  const turning = (piece: PlacedPiece, set?: PlacedSet): ReactNode => (
    <Button type="button" size="sm" variant="ghost" onClick={() => void turn(piece, set)}>
      {say(pieceIsLost(piece) ? 'way-back.piece-found' : 'way-back.piece-lost')}
    </Button>
  );
  return (
    <>
      <h3 className="mt-5 mb-2 text-sm font-semibold text-foreground">{say('way-back.where')}</h3>
      <PieceRows pieces={setup.pieces} action={(piece) => turning(piece)} />
      <ErrorNote message={why} />
      <p className="m-0 mt-3 text-sm text-muted-foreground">
        {say('way-back.lost-still-works', { need: setup.threshold })}
      </p>
      <p className="m-0 mt-3 text-xs text-muted-foreground">{say('way-back.states')}</p>
      <OldSets older={setup.superseded} found={turning} />
    </>
  );
}
