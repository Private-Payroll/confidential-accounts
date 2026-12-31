/** The 24 words, typed back from paper. They are in this field alone, and go with it. */
import { DerivationError, firstUnknownWord, WORD_COUNT } from 'midnight-identity';
import type { ReactNode } from 'react';
import { useState } from 'react';
import { Button, Label, Textarea, useText } from 'vaults-ui';

import { StatusAlert } from '../components/status.js';
import { TYPED_SECRET } from '../components/typed-secret.js';
import { ErrorNote } from '../components/ui.js';
import { describeFailure } from '../lib/failure-text.js';
import { hrefOf } from '../routes.js';
import { useSession } from '../session.js';
import { arrivingFromWords } from '../session/arriving.js';
import { useIdleClock } from '../session/idle-clock.js';

const countOf = (typed: string): number => (typed.trim() === '' ? 0 : typed.trim().split(/\s+/u).length);

const BackHome = (): ReactNode => {
  const say = useText();
  return (
    <Button asChild variant="ghost">
      <a href={hrefOf('home')}>{say('recover.back')}</a>
    </Button>
  );
};

export function RecoverFromWords(): ReactNode {
  const say = useText();
  const { arrives } = useSession();
  const [typed, setTyped] = useState('');
  const [fits, setFits] = useState(true);
  const [problem, setProblem] = useState<string | null>(null);
  useIdleClock(typed === '' ? null : 'typed', () => {
    setTyped('');
    setFits(true);
    setProblem(say('arriving.dropped'));
  });

  const getItBack = (): void => {
    try {
      arrives(arrivingFromWords(typed));
    } catch (cause) {
      if (cause instanceof DerivationError) setFits(false);
      else setProblem(describeFailure(cause));
    }
  };
  return (
    <WordsField
      typed={typed}
      fits={fits}
      problem={problem}
      onType={(next) => {
        setProblem(null);
        setFits(true);
        setTyped(next);
      }}
      onDone={getItBack}
    />
  );
}

function WordsField({
  typed,
  fits,
  problem,
  onType,
  onDone
}: {
  readonly typed: string;
  /** Whether they are no known mistake: they were not tried yet, or were changed since. */
  readonly fits: boolean;
  readonly problem: string | null;
  readonly onType: (typed: string) => void;
  readonly onDone: () => void;
}): ReactNode {
  const say = useText();
  const count = countOf(typed);
  const unknown = firstUnknownWord(typed);
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-2">
        <Label htmlFor="the-words">{say('recover.words.field')}</Label>
        <Textarea id="the-words" rows={6} value={typed} onChange={(e) => onType(e.target.value)} {...TYPED_SECRET} />
        {unknown !== null && (
          <p className="m-0 text-sm text-destructive" role="status" translate="no">
            {say('recover.words.unknown', { n: unknown.at, word: unknown.typed })}
            {unknown.nearest !== null && <> {say('recover.words.nearest', { word: unknown.nearest })}</>}
          </p>
        )}
        <p className="m-0 text-sm text-muted-foreground">{say('recover.words.count', { count, all: WORD_COUNT })}</p>
      </div>
      {!fits && (
        <StatusAlert tone="danger" title={say('recover.words.misfit')}>
          {say('recover.words.misfit-why')}
        </StatusAlert>
      )}
      <ErrorNote message={problem} />
      <p className="m-0 text-sm text-muted-foreground">{say('recover.words.where')}</p>
      <div className="flex flex-wrap gap-2">
        <Button type="button" disabled={count !== WORD_COUNT || unknown !== null} onClick={onDone}>
          {say('recover.get-it-back')}
        </Button>
        <BackHome />
      </div>
    </div>
  );
}
