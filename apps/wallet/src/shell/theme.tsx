import type { ReactNode } from 'react';
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger
} from 'vaults-ui';

import { Glyph, glyphFor } from '../glyphs.js';
import { readPref, writePref } from './prefs.js';
import type { Theme, ThemeChoice } from './themes.js';
import { FALLBACK_THEME, isTheme, THEMES } from './themes.js';

/**
 * Which theme is on, and how a person changes it. The themes are a list in `themes.ts`. With no choice kept, no
 * attribute is written and the stylesheet follows the machine.
 */

const KEY = 'theme';

/** What the machine itself is set to. Dark — the product's default — in any
 * environment without `matchMedia`, which is jsdom under the test runner. */
function systemTheme(): Theme {
  if (typeof window.matchMedia !== 'function') return FALLBACK_THEME;
  return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
}

function storedChoice(): ThemeChoice {
  const raw = readPref(KEY);
  return isTheme(raw) ? raw : 'system';
}

/**
 * Every picker reads the one kept choice and hears of a change to it, so two pickers never disagree. The snapshot
 * is a string, so it needs no cache.
 */
const listeners = new Set<() => void>();

function subscribeToChoice(onChange: () => void): () => void {
  listeners.add(onChange);
  return () => {
    listeners.delete(onChange);
  };
}

export interface ThemeControl {
  /** What is stored: a theme from the list, or `system`. */
  readonly choice: ThemeChoice;
  /** What is actually on screen right now. Never `system`. */
  readonly theme: Theme;
  setChoice(next: ThemeChoice): void;
}

export function useTheme(): ThemeControl {
  /* The third argument is for a server, which this never runs on, and the hook asks for it. */
  const choice = useSyncExternalStore(subscribeToChoice, storedChoice, storedChoice);
  const [fromSystem, setFromSystem] = useState<Theme>(systemTheme);

  /* The machine's own setting can change while the app is open — a laptop
   * flipping at sunset — and with no stored choice that IS the theme. */
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return undefined;
    const query = window.matchMedia('(prefers-color-scheme: light)');
    const onChange = (): void => setFromSystem(query.matches ? 'light' : 'dark');
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, []);

  /* The root carries the theme that is ON, the machine's when the person
   * follows it, because the kit's theme is chosen by that attribute alone. */
  const shown: Theme = choice === 'system' ? fromSystem : choice;
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', shown);
  }, [shown]);

  const setChoice = useCallback((next: ThemeChoice): void => {
    writePref(KEY, next === 'system' ? null : next);
    /* Every picker in the app re-reads the one record, at the same moment. */
    for (const listener of [...listeners]) listener();
  }, []);

  return { choice, theme: shown, setChoice };
}

/** `dark` -> `themeDark`. One rule, so a third theme brings its glyph by
 * naming convention rather than by being added to a switch here. */
const glyphNameOf = (id: string): string => `theme${id.charAt(0).toUpperCase()}${id.slice(1)}`;

const glyphNameFor = (theme: Theme, choice: ThemeChoice, chosen: string): string =>
  choice === 'system' ? glyphNameOf(theme) : chosen;

/** The machine comes last: it is the default, and at the top it would read as the recommended choice. */
const SYSTEM_ENTRY = { value: 'system', label: 'Follow this machine', glyph: 'themeSystem' } as const;

interface Entry {
  readonly value: ThemeChoice;
  readonly label: string;
  readonly glyph: string;
}

export const THEME_ENTRIES: readonly Entry[] = [
  ...THEMES.map((theme) => ({
    value: theme.id,
    label: theme.label,
    /* A theme whose glyph is missing shows the machine's. */
    glyph: glyphNameOf(theme.id)
  })),
  SYSTEM_ENTRY
];

/** Shows the theme that is on, never what a press would do; the menu names the choices. */
export function ThemePicker({
  choice,
  theme,
  onChoose,
  wide
}: {
  readonly choice: ThemeChoice;
  readonly theme: Theme;
  readonly onChoose: (next: ThemeChoice) => void;
  /** In the rail, where labels are shown, the trigger carries its words. */
  readonly wide?: boolean;
}): ReactNode {
  const current = THEME_ENTRIES.find((entry) => entry.value === choice) ?? SYSTEM_ENTRY;
  const resolvedLabel = THEMES.find((entry) => entry.id === theme)?.label ?? theme;
  /* Named for what it IS and what it DOES, because the trigger's glyph shows
   * the resolved theme and a screen reader gets neither for free. */
  const label =
    choice === 'system' ? `Theme: following this machine (${theme}) - change` : `Theme: ${current.label} - change`;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size={wide === true ? 'default' : 'icon'}
          data-theme-choice={choice}
          aria-label={label}
          title={label}
          className={wide === true ? 'flex-1 justify-start font-normal text-muted-foreground' : 'text-muted-foreground'}
        >
          {/* The theme that is on: following the machine is one choice and two different screens. */}
          <Glyph icon={glyphFor(glyphNameFor(theme, choice, current.glyph))} />
          {/* The word is the theme that is on. The label for a screen reader says the choice as well, and the menu
           * ticks it. */}
          {wide === true && <span className="truncate">{resolvedLabel}</span>}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start" sideOffset={8} className="w-auto min-w-52">
        {/* The choices are one set and one is on, so they are a radio group:
            a screen reader hears which is chosen, and the kit draws the tick. */}
        <DropdownMenuRadioGroup
          value={choice}
          onValueChange={(next) => {
            const chosen = THEME_ENTRIES.find((entry) => entry.value === next);
            if (chosen !== undefined) onChoose(chosen.value);
          }}
        >
          {THEME_ENTRIES.map((entry) => (
            <DropdownMenuRadioItem key={entry.value} value={entry.value} data-theme-option={entry.value}>
              <Glyph icon={glyphFor(entry.glyph)} className="text-muted-foreground" />
              <span className="flex-1">{entry.label}</span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
