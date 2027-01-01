/** What a wallet leaves on this device when it goes to another: a line for each thing, only where there is something. */
import { type Behind, staysBehind } from 'midnight-identity/store';
import type { ReactNode } from 'react';
import { useEffect, useState } from 'react';
import { useText } from 'vaults-ui';
import { LINES_OF_WHAT_STAYS } from 'vaults-web-shared/kinds-in-the-wallets-store.js';
import { walletStore } from 'vaults-web-shared/the-wallets-store.js';

import { day } from '../lib/day.js';
import { StatusAlert } from './status.js';

function linesOf(say: ReturnType<typeof useText>, behind: readonly Behind[]): readonly string[] {
  const told = [...LINES_OF_WHAT_STAYS].flatMap(([line, kinds]) => {
    const its = behind.filter(({ kind }) => kinds.includes(kind));
    const count = its.reduce((sum, one) => sum + one.count, 0);
    if (count === 0) return [];
    const until = Math.max(...its.map((one) => one.until ?? 0));
    return [say(`stays.${line}`, { count, day: day(until) })];
  });
  const known = [...LINES_OF_WHAT_STAYS.values()].flat();
  return behind.some(({ kind }) => !known.includes(kind)) ? [...told, say('stays.other')] : told;
}

/** Read again each time it is drawn afresh, so that its last word is of now. */
export function StaysHere({ walletId }: { readonly walletId: string }): ReactNode {
  const say = useText();
  const [behind, setBehind] = useState<readonly Behind[] | 'reading' | 'unread'>('reading');
  useEffect(() => {
    let stale = false;
    staysBehind(walletStore(), walletId).then(
      (found) => {
        if (!stale) setBehind(found);
      },
      (cause: unknown) => {
        console.warn('What stays on this device could not be read.', cause);
        if (!stale) setBehind('unread');
      }
    );
    return () => {
      stale = true;
    };
  }, [walletId]);
  if (behind === 'reading')
    return (
      <p className="m-0 text-sm text-muted-foreground" role="status">
        {say('stays.looking')}
      </p>
    );
  const lines = behind === 'unread' ? [say('stays.unread')] : linesOf(say, behind);
  if (lines.length === 0) return null;
  return (
    <StatusAlert tone="warning" role={null} title={say('stays.title')}>
      {lines.map((line) => (
        <p key={line} className="m-0 mt-1">
          {line}
        </p>
      ))}
    </StatusAlert>
  );
}
