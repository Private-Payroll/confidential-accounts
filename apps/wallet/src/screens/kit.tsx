import type { ReactNode } from 'react';
import { Button } from 'vaults-ui';

import { THEME_ENTRIES, useTheme } from '../shell/theme.js';
import { BadgesChapter, ButtonsChapter, CardsChapter, TokensChapter } from './kit-chapters-basics.js';
import { DialogChapter, SidebarChapter, SkeletonChapter, TableChapter, TooltipChapter } from './kit-chapters-data.js';
import {
  ActionTilesChapter,
  AlertsChapter,
  EmptyStatesChapter,
  FieldsChapter,
  ListRowsChapter,
  SectionChapter
} from './kit-chapters-inputs.js';

/**
 * Every component, variant and state on one page. It reads no wallet, no store and no network: every value is
 * written here but the name of the network this wallet is built for, so it opens on any machine.
 */
export function Kit(): ReactNode {
  const { choice, theme, setChoice } = useTheme();

  return (
    <>
      <h1>The kit</h1>
      <p className="lede">
        Every component, every variant, every state. Nothing on this page is real: no wallet is read and no number is a
        balance.
      </p>
      <p className="muted small">
        This page is not in the navigation. It is reached by typing <code>#/kit</code>, and it exists so a component is
        argued about once here rather than once per screen.
      </p>

      <div className="mb-10 flex flex-wrap items-center gap-2 rounded-xl border border-border bg-card p-3">
        <span className="text-sm font-medium text-muted-foreground">Theme</span>
        {THEME_ENTRIES.map((option) => (
          <Button
            type="button"
            key={option.value}
            size="sm"
            variant={choice === option.value ? 'default' : 'outline'}
            aria-pressed={choice === option.value}
            onClick={() => setChoice(option.value)}
          >
            {option.label}
          </Button>
        ))}
        <span className="ml-auto text-xs text-muted-foreground">
          showing: {theme}
          {choice === 'system' && ' (from this machine)'}
          {' · '}
          print always forces light
        </span>
      </div>

      <TokensChapter />
      <ButtonsChapter />
      <BadgesChapter />
      <CardsChapter />
      <FieldsChapter />
      <AlertsChapter />
      <EmptyStatesChapter />
      <ListRowsChapter />
      <SectionChapter />
      <ActionTilesChapter />
      <TableChapter />
      <SkeletonChapter />
      <TooltipChapter />
      <DialogChapter />
      <SidebarChapter />

      <p className="faint small">
        End of the kit. Everything a screen is built from is on this page; if a screen needs something that is not, that
        is a decision, not a class at the call site.
      </p>
    </>
  );
}
