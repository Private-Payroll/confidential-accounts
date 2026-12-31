/** Gathering the recovery pieces of a wallet. They live in memory alone: together they are the whole wallet. */
import { progress } from 'midnight-identity';
import type { ReactNode } from 'react';
import { useState } from 'react';
import { Button, Card, CardContent, Input, Label, Textarea, useText } from 'vaults-ui';

import { TYPED_SECRET } from '../components/typed-secret.js';
import { ErrorNote } from '../components/ui.js';
import { describeFailure } from '../lib/failure-text.js';
import { hrefOf } from '../routes.js';
import { useSession } from '../session.js';
import { arrivingFromPieces } from '../session/arriving.js';

export function RecoverFromPieces(): ReactNode {
  const say = useText();
  const { recovery, withdrawRecoveryPiece, dropPieces, arrives, error } = useSession();
  const [replaced, setReplaced] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const gathered = recovery === null ? null : progress(recovery);

  const getItBack = async (): Promise<void> => {
    if (recovery === null) return;
    setProblem(null);
    try {
      const root = await arrivingFromPieces(recovery);
      dropPieces();
      arrives(root);
    } catch (cause) {
      setProblem(describeFailure(cause));
    }
  };
  return (
    <div className="flex flex-col gap-4">
      <p className="m-0 text-muted-foreground">{say('recover.pieces.how')}</p>
      <PieceEntry replaced={replaced} setReplaced={setReplaced} />
      <ErrorNote message={problem ?? error} />
      {gathered !== null && recovery !== null && (
        <Card aria-label={say('recover.pieces.progress')}>
          <CardContent className="flex flex-col gap-3">
            <h2 className="m-0">
              {say(gathered.state === 'ready' ? 'recover.pieces.enough' : 'recover.pieces.so-far', {
                have: gathered.have,
                need: gathered.need
              })}
            </h2>
            {recovery.gathered.map(({ holder }) => (
              <div className="flex items-center justify-between gap-2" key={holder}>
                <span>{holder}</span>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    setReplaced(null);
                    withdrawRecoveryPiece(holder);
                  }}
                >
                  {say('recover.pieces.take-out')}
                </Button>
              </div>
            ))}
          </CardContent>
        </Card>
      )}
      <p className="m-0 text-sm text-muted-foreground">{say('recover.pieces.only-here')}</p>
      <div className="flex flex-wrap gap-2">
        <Button type="button" disabled={gathered?.state !== 'ready'} onClick={() => void getItBack()}>
          {say('recover.get-it-back')}
        </Button>
        {recovery !== null && (
          <Button type="button" variant="outline" onClick={dropPieces}>
            {say('recover.pieces.drop')}
          </Button>
        )}
        <Button asChild variant="ghost">
          <a href={hrefOf('home')}>{say('recover.back')}</a>
        </Button>
      </div>
    </div>
  );
}

/** One piece from its card, and where it came from. */
function PieceEntry({
  replaced,
  setReplaced
}: {
  /** The place whose piece the last one took the place of. */
  readonly replaced: string | null;
  readonly setReplaced: (place: string | null) => void;
}): ReactNode {
  const say = useText();
  const { offerRecoveryPiece } = useSession();
  const [text, setText] = useState('');
  const [holder, setHolder] = useState('');
  const add = (): void => {
    const taken = offerRecoveryPiece(text, holder);
    if (!taken.ok) return;
    setText('');
    setHolder('');
    setReplaced(taken.replaced);
  };
  return (
    <Card>
      <CardContent className="flex flex-col gap-3">
        <Label htmlFor="a-piece">{say('recover.pieces.letters')}</Label>
        <Textarea id="a-piece" rows={3} value={text} onChange={(e) => setText(e.target.value)} {...TYPED_SECRET} />
        <Label htmlFor="a-place">{say('recover.pieces.from')}</Label>
        <Input
          id="a-place"
          placeholder={say('recover.pieces.from-such-as')}
          value={holder}
          onChange={(e) => setHolder(e.target.value)}
        />
        <div>
          <Button type="button" variant="outline" disabled={text.trim() === ''} onClick={add}>
            {say('recover.pieces.add')}
          </Button>
        </div>
        {replaced !== null && (
          <p className="m-0 text-sm text-muted-foreground" role="status">
            {say('recover.pieces.replaced', { place: replaced })}
          </p>
        )}
      </CardContent>
    </Card>
  );
}
