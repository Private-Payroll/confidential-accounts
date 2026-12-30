// @vitest-environment jsdom
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { cleanup, render } from '@testing-library/react';
import { KitProvider, languagesFrom } from 'vaults-ui';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type * as companyRecordsModule from './adapters/company-records.js';
import { ENGLISH } from './english.test-support.js';
import { untilPageShown, untilShown } from './page-shown.test-support.js';

/* A test waits for a page through the one shared helper, since a page read after a fixed number of turns passes on one machine and
 * fails on another. Its own file, so that no test before it has loaded the page drawn here. */
vi.mock('./adapters/company-records.js', async (real) => ({
  ...(await real<typeof companyRecordsModule>()),
  readCompany: async () => ({ of: 'locked' })
}));

const { PageView } = await import('./app.js');
const { Shell } = await import('./shell/shell.js');
const { SessionProvider } = await import('./session.js');
const { DEFAULT_PREFERENCES } = await import('./preferences.js');
const { VIEWS } = await import('./pages.js');

(globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class {
  observe() {
    return undefined;
  }
  unobserve() {
    return undefined;
  }
  disconnect() {
    return undefined;
  }
};
const SRC = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(SRC, '../../..');
const EN = ENGLISH;
const LANGUAGES = languagesFrom({ './locales/en.json': EN });
const walk = (dir: string): { path: string; text: string }[] =>
  readdirSync(`${ROOT}/${dir}`, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? walk(`${dir}/${e.name}`)
      : /\.test\.tsx?$/.test(e.name)
        ? [{ path: `${dir}/${e.name}`, text: readFileSync(`${ROOT}/${dir}/${e.name}`, 'utf8') }]
        : []
  );
const TESTS = walk('apps/web/src');
const HERE = 'apps/web/src/page-shown.test.tsx';

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('a test waits for a page through the one helper', () => {
  /* RED WHEN: a page loaded on demand can be read the moment it is drawn, or the helper hands back before it is loaded and read. */
  it('finds a page on screen only once it has loaded and been read', async () => {
    const session = {
      person: { id: 'u1', name: 'Priya' },
      companies: [{ id: 'c-1', createdAt: '2026-09-01T00:00:00.000Z', signers: 1 }],
      company: 'c-1',
      chooseCompany: vi.fn(),
      viewer: { signedIn: true, view: VIEWS.company, signs: true },
      chooseView: vi.fn(),
      preferences: DEFAULT_PREFERENCES,
      choose: vi.fn(),
      signOut: vi.fn(),
      mac: true,
      companiesChanged: vi.fn(async () => undefined)
    };
    const { container } = render(
      <KitProvider languages={LANGUAGES} pick="en">
        <SessionProvider session={session}>
          <Shell current="payroll">
            <PageView id="payroll" />
          </Shell>
        </SessionProvider>
      </KitProvider>
    );
    expect(container.querySelector('[data-screen]')).toBeNull();
    expect(container.querySelector('[data-loading]')).not.toBeNull();
    const screen = await untilPageShown(container);
    expect(screen.getAttribute('data-screen')).toBe('payroll');
    expect(container.querySelector('[data-loading], [data-reading]')).toBeNull();
  });

  /* RED WHEN: a read of a page that never comes on screen, or never finishes reading, passes, silently or with nothing said about what was waited for. */
  it('fails, naming what it waited for, when it does not come', async () => {
    await expect(untilShown(() => null, 'a thing never drawn', 50)).rejects.toThrow(
      'not on screen after 50 ms: a thing never drawn'
    );
    const view = render(<div data-screen="x" data-reading="" />);
    await expect(untilPageShown(view.container, 50)).rejects.toThrow(/not on screen/);
  });

  /* RED WHEN: a test that opens a page reads it without the shared helper, or keeps a wait of its own. The loading placeholder's own test
   * reads the page before it loads, on purpose, and is named here. */
  it('is the only way a test waits for a page', () => {
    const OPENS =
      /<(PageView|Root|Setup)\b|^import\b[^;]*from '(?:\.\.?\/)+screens\/|\bawait import\('(?:\.\.?\/)+screens\//m;
    const NAMED = ['apps/web/src/records/page-loading.test.tsx', HERE];
    const opening = TESTS.filter((f) => OPENS.test(f.text) && !NAMED.includes(f.path));
    expect(opening.map((f) => f.path).sort()).toEqual([
      'apps/web/src/a-form-stays-in-its-company.test.tsx',
      'apps/web/src/a-run-not-read-is-said.test.tsx',
      'apps/web/src/actions/one-off.test.tsx',
      'apps/web/src/actions/person-panel.test.tsx',
      'apps/web/src/actions/raise-run.test.tsx',
      'apps/web/src/actions/vendor-panel.test.tsx',
      'apps/web/src/actions/what-was-chosen-is-what-is-paid.test.tsx',
      'apps/web/src/app.test.tsx',
      'apps/web/src/foundation-look.test.tsx',
      'apps/web/src/join-link.test.tsx',
      'apps/web/src/one-menu.test.tsx',
      'apps/web/src/records/company-prover.test.tsx',
      'apps/web/src/records/pages-that-read.test.tsx',
      'apps/web/src/screens/landing-not-opened.test.tsx',
      'apps/web/src/screens/vault-deposit.test.tsx',
      'apps/web/src/screens/vault-retire.test.tsx',
      'apps/web/src/screens/waiting-admit.test.tsx',
      'apps/web/src/setup/wizard.test.tsx',
      'apps/web/src/shell/shell.test.tsx'
    ]);
    for (const f of opening) {
      expect(f.text, f.path).toMatch(/from '(\.\.?\/)+page-shown\.test-support\.js'/);
      expect(f.text, f.path).toMatch(/\buntilPageShown\(/);
    }
    const OWN_WAIT = [
      /\b(const|function|let)\s+until[A-Z]\w*/,
      /for\s*\(\s*let\b[^;]*;[^;]*;[^)]*\)[^\n]*\bawait\b/,
      /\bsettle\b[^\n;]*;\s*(?:await\s+)?(?:act\()?settle\b/
    ];
    const waits = (text: string) => OWN_WAIT.some((r) => r.test(text));
    for (const probe of [
      'const untilShown = async',
      'function untilLoaded(',
      'for (let i = 0; i < 50 && x; i += 1) await act(async () => {});',
      'for (let i = 0; i < 5; i += 1) await act(async () => {});',
      'await settle(); await settle();',
      'await act(settle);\n  await act(settle);'
    ])
      expect(waits(probe), probe).toBe(true);
    for (const probe of [
      'for (let i = 0; i < 3; i += 1) expect(x[i]).toBe(1);',
      'await act(settle);\n  expect(a).toBe(1);',
      'const until = 3;'
    ])
      expect(waits(probe), probe).toBe(false);
    expect(TESTS.filter((f) => f.path !== HERE && waits(f.text)).map((f) => f.path)).toEqual([]);
  });
});
