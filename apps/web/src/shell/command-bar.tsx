import { Search01Icon } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { type KeyboardEvent, type ReactNode, useId, useState } from 'react';
import { ComingSoon, Dialog, DialogContent, DialogDescription, DialogTitle, Input, useText } from 'vaults-ui';

import { LANGUAGES } from '../languages.js';
import { EVERY_PAGE, mayOpen, type Page, type PageId, reachedByName, type Text, VIEWS } from '../pages.js';
import { computerIsDark, MODES, themeFor } from '../preferences.js';
import { go } from '../router.js';
import { useSession } from '../session.js';
import { SHORTCUT, type ShortcutId } from '../shortcuts.js';
import { useLeaving } from './right-panel.js';
import { ShortcutKeys } from './shortcut-keys.js';

/** A thing the command bar can run that is not a page. */
interface Command {
  id: string;
  name: (t: Text) => string;
  words?: (t: Text) => string;
  shortcut?: ShortcutId;
  run: () => void;
}

const SHORTCUT_IDS = Object.values(SHORTCUT);

/** One line of the command bar. */
interface Line {
  key: string;
  name: string;
  /** What it is found by: its name and words, in the language shown and in English. */
  found: readonly string[];
  shortcut?: ShortcutId;
  soon: string | null;
  run: () => void;
}

/** What stands in a phrase's gap for the keys, so the phrase is one whole string in every language and the keys are drawn where it puts them. */
const GAP = '\u0000';

/** A phrase with the keys drawn in its gap, wherever the language puts it. */
function WithKeys({ phrase, children }: { phrase: string; children: ReactNode }) {
  const [before, after] = phrase.split(GAP);
  return (
    <>
      {before}
      {children}
      {after}
    </>
  );
}

/** The form text is compared in, so a search finds a word however its accents are written. */
const COMPARED = { form: 'NFKD' } as const;
const comparable = (s: string): string => s.normalize(COMPARED.form).replace(/\p{M}/gu, '').toLowerCase();

/** The first download's English phrase for a key, whatever language is shown, so a page is also found by its English name. Page names and their other words are in that file, which the first download carries. */
const ENGLISH = LANGUAGES[0]!.messages;
const english: Text = (key) => ENGLISH[key] ?? key;

/** Every line, for a viewer: the pages they may open, then the commands. */
export function linesFor(
  t: Text,
  pages: readonly (Page & { id: PageId })[],
  commands: readonly Command[],
  close: () => void,
  leaving: (to: () => void) => () => void
): Line[] {
  const lines: Line[] = [];
  for (const p of pages) {
    const soon = p.shows.screen === undefined ? p.shows.comingSoon(t) : null;
    lines.push({
      key: p.id,
      name: p.name(t),
      soon,
      shortcut: SHORTCUT_IDS.find((id) => id === p.shortcut),
      found: [p.name(t), p.words?.(t) ?? '', p.name(english), p.words?.(english) ?? ''].map(comparable),
      run: () => {
        close();
        leaving(() => go(p.id))();
      }
    });
  }
  for (const c of commands) {
    lines.push({
      key: c.id,
      name: c.name(t),
      soon: null,
      shortcut: c.shortcut,
      found: [c.name(t), c.words?.(t) ?? '', c.name(english), c.words?.(english) ?? ''].map(comparable),
      run: () => {
        close();
        c.run();
      }
    });
  }
  return lines;
}

/** The lines a search finds: every word typed is in the line's name or words. */
export function found(lines: readonly Line[], search: string): Line[] {
  const words = comparable(search)
    .split(/\s+/)
    .filter((w) => w.length > 0);
  return lines.filter((l) => words.every((w) => l.found.some((f) => f.includes(w))));
}

/** What opens beside the command bar from a line of it. */
interface OpensBeside {
  readonly openSwitcher: () => void;
  readonly openHelp: () => void;
}

/** The commands a person has, for the view they are in. */
function useCommands({ openSwitcher, openHelp }: OpensBeside): readonly Command[] {
  const { viewer, preferences, choose, chooseView, signOut } = useSession();
  const leaving = useLeaving();
  const shownDark = themeFor(preferences.mode, computerIsDark()) === MODES[1];
  const toggle =
    viewer.view === VIEWS.company
      ? { name: (t: Text) => t('view.toEmployee'), run: leaving(() => chooseView(VIEWS.employee)) }
      : { name: (t: Text) => t('view.toCompany'), run: leaving(() => chooseView(VIEWS.company)) };
  const table: Record<string, Omit<Command, 'id'> | null> = {
    light: {
      name: (t) => t('command.light'),
      words: (t) => t('command.appearance.words'),
      shortcut: shownDark ? SHORTCUT.lightOrDark : undefined,
      run: () => choose({ mode: MODES[0] })
    },
    dark: {
      name: (t) => t('command.dark'),
      words: (t) => t('command.appearance.words'),
      shortcut: shownDark ? undefined : SHORTCUT.lightOrDark,
      run: () => choose({ mode: MODES[1] })
    },
    system: {
      name: (t) => t('command.system'),
      words: (t) => t('command.appearance.words'),
      run: () => choose({ mode: MODES[2] })
    },
    switchView: viewer.signs ? toggle : null,
    switchCompany: {
      name: (t) => t('command.switchCompany'),
      shortcut: SHORTCUT.switchCompany,
      run: leaving(openSwitcher)
    },
    everyShortcut: {
      name: (t) => t('shortcuts.title'),
      words: (t) => t('command.shortcuts.words'),
      shortcut: SHORTCUT.everyShortcut,
      run: openHelp
    },
    signOut: { name: (t) => t('account.signOut'), run: signOut }
  };
  return Object.entries(table).flatMap(([id, c]) => (c === null ? [] : [{ id, ...c }]));
}

/** The command bar: every page the person may open, found by its name in the language shown or in English, and every command
 * with its shortcut. Its button opens it too, for a browser that keeps the shortcut for itself. */
export function CommandBar({
  open,
  onOpenChange,
  ...beside
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
} & OpensBeside) {
  const t = useText();
  const commands = useCommands(beside);
  const { viewer } = useSession();
  const [search, setSearch] = useState('');
  const [at, setAt] = useState(0);
  const listId = useId();
  const leaving = useLeaving();
  const close = (): void => {
    onOpenChange(false);
    setSearch('');
    setAt(0);
  };
  /* A page that stands for a value, such as one run's page, is opened from its row and not by name. */
  const pages = EVERY_PAGE.filter((p) => mayOpen(p, viewer) && reachedByName(p));
  const lines = found(linesFor(t, pages, commands, close, leaving), search);
  const chosen = Math.min(at, Math.max(lines.length - 1, 0));

  /* Moving through the list and choosing from it, while the search box has the focus. These keys belong to the list, not to the application's shortcuts. */
  const onKey = (e: KeyboardEvent<HTMLInputElement>): void => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setAt((chosen + 1) % Math.max(lines.length, 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setAt((chosen - 1 + lines.length) % Math.max(lines.length, 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      lines[chosen]?.run();
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o) close();
        else onOpenChange(true);
      }}
    >
      <DialogContent className="gap-0 p-0 sm:max-w-lg" showCloseButton={false} data-command-bar>
        <DialogTitle className="sr-only">{t('commandBar.title')}</DialogTitle>
        <DialogDescription className="sr-only">{t('commandBar.description')}</DialogDescription>
        <div className="flex items-center gap-2 border-b px-3">
          <HugeiconsIcon icon={Search01Icon} strokeWidth={2} className="size-4 text-muted-foreground" />
          <Input
            autoFocus
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setAt(0);
            }}
            onKeyDown={onKey}
            placeholder={t('commandBar.placeholder')}
            aria-label={t('commandBar.title')}
            role="combobox"
            aria-expanded={true}
            aria-controls={listId}
            aria-activedescendant={lines[chosen]?.key}
            className="h-11 border-0 bg-transparent shadow-none focus-visible:ring-0 dark:bg-transparent"
          />
        </div>
        <ul id={listId} role="listbox" aria-label={t('commandBar.title')} className="max-h-80 overflow-auto p-1">
          {lines.length === 0 ? (
            <li className="p-3 text-sm text-muted-foreground" data-nothing-found>
              {t('commandBar.nothingFound')}
            </li>
          ) : null}
          {lines.map((l, i) => (
            <li
              key={l.key}
              id={l.key}
              role="option"
              aria-selected={i === chosen}
              data-line={l.key}
              className="flex cursor-default items-center gap-2 rounded-md px-2 py-1.5 text-sm aria-selected:bg-accent aria-selected:text-accent-foreground"
              onMouseMove={() => setAt(i)}
              onClick={() => l.run()}
            >
              <span className="min-w-0 flex-1 truncate">{l.name}</span>
              {l.soon === null ? null : <ComingSoon explanation={l.soon} />}
              {l.shortcut === undefined ? null : <ShortcutKeys id={l.shortcut} />}
            </li>
          ))}
        </ul>
        <p className="border-t px-3 py-2 text-xs text-muted-foreground" data-command-bar-way-in>
          <WithKeys phrase={t('commandBar.wayIn', { keys: GAP })}>
            <ShortcutKeys id={SHORTCUT.commandBar} />
          </WithKeys>
        </p>
      </DialogContent>
    </Dialog>
  );
}
