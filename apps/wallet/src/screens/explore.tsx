/** Six things that are planned, each named with one line and a badge, and nothing else: no number, no date, and no way in. */
import type { ReactNode } from 'react';

import { ShortcutTile, ShortcutTiles } from '../components/rows.js';
import { StatusBadge } from '../components/status.js';
import type { IconSvgElement } from '../glyphs.js';
import { GLYPH } from '../glyphs.js';

interface Coming {
  readonly glyph: IconSvgElement;
  readonly name: string;
  /** One line, and it must survive a year of being read. */
  readonly says: string;
}

/* None wears a glyph that the menu beside it wears, and Earn says of custody what Home says, never of privacy. */
const SIX: readonly Coming[] = [
  {
    /* The document you would otherwise have handed over. */
    glyph: GLYPH.details,
    name: 'ZK KYC',
    says: 'Prove you passed a check without handing over the documents you passed it with.'
  },
  {
    /* Checked, and still covered. */
    glyph: GLYPH.secured,
    name: 'Proof of Personhood',
    says: 'Prove there is one person behind this wallet, without proving which person.'
  },
  {
    /* Money arriving, which is the whole of what winning is. */
    glyph: GLYPH.receive,
    name: 'Private Lottery',
    says: 'Buy a ticket and be paid if you win, without a list of who played.'
  },
  {
    /* Something delivered to an organisation. */
    glyph: GLYPH.inbox,
    name: 'Whistleblow',
    says: 'Say something to an organisation that cannot work out who said it.'
  },
  {
    glyph: GLYPH.earn,
    name: 'Earn',
    says: 'Put NIGHT to work without handing it to anybody.'
  },
  {
    /* The mark a ballot carries. */
    glyph: GLYPH.chosen,
    name: 'Vote',
    says: 'Cast a vote that counts once and names nobody.'
  }
];

export function Explore(): ReactNode {
  return (
    <div className="flex flex-col gap-8">
      {/* The page's name, which a screen reader is told on the way in. */}
      <h1 className="m-0">Explore</h1>
      <ShortcutTiles className="md:grid-cols-3">
        {SIX.map((one) => (
          <ShortcutTile
            key={one.name}
            glyph={one.glyph}
            label={one.name}
            says={one.says}
            trailing={<StatusBadge>Coming soon</StatusBadge>}
          />
        ))}
      </ShortcutTiles>
    </div>
  );
}
