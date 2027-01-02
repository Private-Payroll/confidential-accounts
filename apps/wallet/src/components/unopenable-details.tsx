/** What a screen shows when a wallet cannot read its saved details, and how the person starts them afresh. */
import type { StorageFailure } from 'midnight-identity/store';
import type { ReactNode } from 'react';
import { useState } from 'react';
import { Button, useText } from 'vaults-ui';

import { whyIn } from '../lib/storage-words.js';
import { StatusAlert } from './status.js';
import { StatusNote } from './ui.js';

/** A wallet that cannot read its own saved details: why, and for good damage the way to go on. */
export function UnopenableDetails({
  code,
  startAfresh,
  children
}: {
  readonly code: StorageFailure;
  /** Deletes them, on the person's yes. @throws StorageError with nothing deleted */
  readonly startAfresh: () => Promise<void>;
  /** What was not done because of it. */
  readonly children: string;
}): ReactNode {
  const say = useText();
  // Any other refusal passes by itself or with a reload, and details that a newer wallet wrote are whole.
  const forGood = code === 'damaged' || code === 'unopenable';
  return (
    <StatusAlert tone="danger" title={say('details.unopenable.title')}>
      <p className="m-0" data-unopenable-why>
        {say(forGood ? 'details.unopenable.why' : `store.${code}.says`)}
      </p>
      <p className="m-0">{children}</p>
      {forGood && <StartAfresh startAfresh={startAfresh} />}
    </StatusAlert>
  );
}

/** Starts the details afresh after one yes, given beside what is lost by it. */
function StartAfresh({ startAfresh }: { readonly startAfresh: () => Promise<void> }): ReactNode {
  const say = useText();
  const [at, setAt] = useState<'offered' | 'asked' | 'starting'>('offered');
  const [failed, setFailed] = useState<string | null>(null);
  const start = async (): Promise<void> => {
    setAt('starting');
    setFailed(null);
    try {
      await startAfresh();
    } catch (cause) {
      setFailed(say('details.unopenable.not-started', { says: whyIn(say, cause) }));
    }
    setAt('offered');
  };
  if (at === 'offered')
    return (
      <>
        {failed !== null && (
          <p className="m-0" data-details-not-started>
            {failed}
          </p>
        )}
        <p className="m-0">{say('details.unopenable.way-on')}</p>
        <div>
          <Button type="button" variant="outline" onClick={() => setAt('asked')} data-start-details-afresh>
            {say('details.unopenable.start')}
          </Button>
        </div>
      </>
    );
  return (
    <>
      <p className="m-0" data-details-lost>
        {say('details.unopenable.lost')}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="destructive"
          disabled={at === 'starting'}
          onClick={() => void start()}
          data-start-details-yes
        >
          {say('details.unopenable.yes')}
        </Button>
        <Button
          type="button"
          variant="ghost"
          disabled={at === 'starting'}
          onClick={() => setAt('offered')}
          data-start-details-no
        >
          {say('details.unopenable.no')}
        </Button>
      </div>
      <StatusNote message={at === 'starting' ? say('details.unopenable.starting') : null} />
    </>
  );
}
