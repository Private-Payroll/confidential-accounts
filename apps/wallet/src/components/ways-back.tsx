/** The ways a wallet comes back when its passkey or this device is lost, each with its door, and what is said where there is none. */
import { enoughLeft } from 'midnight-identity/store';
import type { ReactNode } from 'react';
import { Button, useText } from 'vaults-ui';

import type { WaysBack } from '../accounts/can-come-back.js';
import { GLYPH, Glyph } from '../glyphs.js';
import { day } from '../lib/day.js';
import { hrefOf, wordsHref } from '../routes.js';
import { planWords } from './piece-map.js';
import { RowItem, RowItems } from './rows.js';
import { StatusAlert, StatusBadge } from './status.js';

/** @param children the buttons, where the ways are not listed beside it. */
export function NoWayBack({ children }: { readonly children?: ReactNode }): ReactNode {
  const say = useText();
  return (
    <StatusAlert tone="warning" role={null} title={say('way-back.none')}>
      <p className="m-0">{say('way-back.none-why')}</p>
      {children !== undefined && <div className="mt-3 flex flex-wrap gap-2 [&_a]:no-underline!">{children}</div>}
    </StatusAlert>
  );
}

/** The notice of a wallet that would be lost with this browser. It cannot be closed: it goes once a way back is kept. */
export function NoWayBackNotice({ walletId, ways }: { readonly walletId: string; readonly ways: WaysBack }): ReactNode {
  const say = useText();
  return (
    <NoWayBack>
      <Button asChild>
        <a href={wordsHref(walletId)}>{say('way-back.write-words')}</a>
      </Button>
      <Button asChild variant="outline">
        <a href={hrefOf('secure')}>{say(ways.pieces === null ? 'way-back.make-pieces' : 'way-back.new-set')}</a>
      </Button>
    </NoWayBack>
  );
}

export function WaysBackRows({
  walletId,
  ways,
  leads = false,
  isSaid = false,
  children
}: {
  readonly walletId: string;
  readonly ways: WaysBack;
  /** Whether the words are offered as the thing to do next, where no notice above does it. */
  readonly leads?: boolean;
  /** Whether a notice on the same page has the two buttons that make a way back. */
  readonly isSaid?: boolean;
  /** What else is said of losing it, before another device. */
  readonly children?: ReactNode;
}): ReactNode {
  const say = useText();
  const { words, pieces } = ways;
  const isShort = pieces !== null && !enoughLeft(pieces);
  const door = (href: string, name: string, first = false): ReactNode => (
    <Button asChild size="sm" variant={first ? 'default' : 'outline'}>
      <a href={href}>{name}</a>
    </Button>
  );
  return (
    <RowItems>
      <RowItem
        leading={<Glyph icon={GLYPH.passkey} className="size-5 text-muted-foreground" />}
        title={say('way-back.words')}
        subtitle={words === null ? say('way-back.words-none') : say('way-back.words-day', { day: day(words) })}
        trailing={
          isSaid
            ? undefined
            : door(
                wordsHref(walletId),
                say(words === null ? 'way-back.write-words' : 'way-back.show-words'),
                leads && words === null
              )
        }
      />
      <RowItem
        leading={<Glyph icon={GLYPH.secured} className="size-5 text-muted-foreground" />}
        title={
          <>
            {say('way-back.pieces')} {isShort && <StatusBadge tone="warning">{say('way-back.not-enough')}</StatusBadge>}
          </>
        }
        subtitle={pieces === null ? say('way-back.pieces-none') : planWords(say, pieces)}
        trailing={
          isSaid
            ? undefined
            : door(
                hrefOf('secure'),
                say(isShort ? 'way-back.new-set' : pieces === null ? 'way-back.make-pieces' : 'way-back.see-pieces')
              )
        }
      />
      {children}
      <RowItem
        leading={<Glyph icon={GLYPH.wallet} className="size-5 text-muted-foreground" />}
        title={say('way-back.device')}
        subtitle={say('way-back.device-what')}
        trailing={door(hrefOf('offer-device'), say('way-back.device-add'))}
      />
    </RowItems>
  );
}
