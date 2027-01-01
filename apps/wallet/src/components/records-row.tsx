/** The row in Settings for the wallet's records as a file: offered for saving, and the way to open one again. */
import type { Secret } from 'midnight-identity';
import { walletIdOf } from 'midnight-identity/store';
import type { ReactNode } from 'react';
import { useState } from 'react';
import { Button, useText } from 'vaults-ui';

import { useDrawn } from '../accounts/drawn.js';
import { madeAt } from '../accounts/record-checks.js';
import { type Offered, offerRecords } from '../accounts/records-file.js';
import { GLYPH, Glyph } from '../glyphs.js';
import { day } from '../lib/day.js';
import { whyIn } from '../lib/storage-words.js';
import { hrefOf } from '../routes.js';
import { RowItem } from './rows.js';
import { ErrorNote } from './ui.js';

/** The day a file was last offered, or null. */
function useLastOffered(walletId: string): number | null {
  const row = useDrawn(walletId, 'recordsOffered')?.[0];
  return row?.whole === true ? madeAt(row.value) : null;
}

export function RecordsRow({ secret }: { readonly secret: Secret }): ReactNode {
  const say = useText();
  const last = useLastOffered(walletIdOf(secret));
  const [offered, setOffered] = useState<Offered | null>(null);
  const [why, setWhy] = useState<string | null>(null);
  const offer = async (): Promise<void> => {
    setWhy(null);
    setOffered(null);
    try {
      setOffered(await offerRecords(secret));
    } catch (cause) {
      setWhy(whyIn(say, cause));
    }
  };
  return (
    <div>
      <RowItem
        leading={<Glyph icon={GLYPH.details} className="size-5 text-muted-foreground" />}
        title={say('records.title')}
        subtitle={
          <>
            {say('records.what')}
            {last !== null && <span className="block">{say('records.last', { day: day(last) })}</span>}
          </>
        }
        trailing={
          <span className="flex flex-wrap justify-end gap-2">
            <Button type="button" size="sm" variant="outline" onClick={() => void offer()}>
              {say('records.save')}
            </Button>
            <Button asChild size="sm" variant="outline">
              <a href={hrefOf('saved-records')}>{say('records.open')}</a>
            </Button>
          </span>
        }
      />
      {offered !== null && (
        <p className="m-0 pb-3 text-sm text-muted-foreground" role="status">
          {say('records.offered', { name: offered.name })}
          {offered.unread > 0 && ` ${say('records.unread', { count: offered.unread })}`}
        </p>
      )}
      <ErrorNote message={why} />
    </div>
  );
}
