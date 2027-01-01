/** One command starts the product, and every origin a script names is one it starts. The two commands are read as text,
 * because starting either would start servers. */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

import { SERVICE_PORT } from 'vaults-core/core/service-address.js';
import { describe, expect, it } from 'vitest';

import {
  APPLICATION_PAGES,
  applicationPageFrom,
  commandOf,
  LAUNCHER_COMMAND,
  leadingAssignments,
  originsNotStarted,
  PAGE_SETTING,
  pageStartsFor,
  refuseWhatTheServerSaid,
  SERVE_SETTING,
  servedFrom,
  theWalletsBuiltPageOrigin
} from './serve-rules.js';

const ROOT = join(import.meta.dirname, '..');
const SCRIPTS: Record<string, string> = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).scripts;
const DEV = SCRIPTS.dev;
const devSettings = () => Object.fromEntries(leadingAssignments(DEV).map((a) => [a.name, a.value]));
const DEV_APP = 'http://localhost:5173';
const code = (file: string) =>
  readFileSync(join(ROOT, file), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');

describe('every origin a script names is an origin the development script starts', () => {
  /* RED WHEN: the development script stops running the launcher, or a script names an origin nothing starts. */
  it('holds for the scripts as they are', () => {
    expect(originsNotStarted(SCRIPTS)).toEqual([]);
  });

  /* RED WHEN: a script that runs something other than the launcher is taken to start the origins it names. */
  it('refuses the development script that named a wallet it never started', () => {
    const before = {
      ...SCRIPTS,
      dev: DEV.replace(LAUNCHER_COMMAND, "sh -c 'tsx src/server/index.ts & vite'")
    };
    const out = originsNotStarted(before);
    expect(out).toContain('"dev" names WALLET_ORIGIN=http://localhost:5180, and "dev" starts nothing there');
    expect(out).toContain('"dev" names VITE_WALLET_ORIGIN=http://localhost:5180, and "dev" starts nothing there');
  });

  /* RED WHEN: an origin the page opens the wallet at is not compared with where the wallet starts. */
  it('refuses a page that opens the wallet on a port nothing serves', () => {
    const moved = {
      ...SCRIPTS,
      dev: DEV.replace('VITE_WALLET_ORIGIN=http://localhost:5180', 'VITE_WALLET_ORIGIN=http://localhost:5181')
    };
    expect(originsNotStarted(moved).join('\n')).toMatch(/VITE_WALLET_ORIGIN=http:\/\/localhost:5181/);
  });

  /* RED WHEN: the wallet's own script is left out of the check. */
  it('refuses a wallet told to sit inside an application nothing starts', () => {
    const moved = {
      ...SCRIPTS,
      wallet: SCRIPTS.wallet.replace('VITE_APP_ORIGIN=http://localhost:5173', 'VITE_APP_ORIGIN=http://localhost:5174')
    };
    expect(originsNotStarted(moved)).toEqual([
      '"wallet" names VITE_APP_ORIGIN=http://localhost:5174, and "dev" starts nothing there'
    ]);
  });

  /* RED WHEN: a switch named like an origin (`VITE_ALLOW_LOCALHOST_ORIGIN=1`) is read as one. */
  it('reads only web addresses as origins', () => {
    expect(originsNotStarted({ dev: 'VITE_ALLOW_LOCALHOST_ORIGIN=1 tsx x.ts' })).toEqual([]);
  });

  /* RED WHEN: the development script runs anything but the read-only launcher, or it is not there. */
  it('the development script runs the launcher, and the launcher exists', () => {
    expect(commandOf(DEV)).toBe(LAUNCHER_COMMAND);
    expect(existsSync(join(ROOT, LAUNCHER_COMMAND.split(' ').at(-1)!))).toBe(true);
  });
});

describe('where each page is started', () => {
  /* RED WHEN: a page is started on another port than its origin's, may take another, listens beyond this machine, or the wallet is not started by its own script. */
  it('starts the application, the wallet and the converter on their own origins, pinned, on loopback', () => {
    const plan = pageStartsFor(devSettings());
    if (!('starts' in plan)) throw new Error(plan.refusals.join('; '));
    expect(plan.starts.map((s) => [s.setting, s.origin])).toEqual([
      ['APP_ORIGIN', 'http://localhost:5173'],
      ['WALLET_ORIGIN', 'http://localhost:5180'],
      ['CONVERTER_ORIGIN', 'http://localhost:5190']
    ]);
    expect(plan.starts[0].command).toEqual([
      'node_modules/.bin/vite',
      '--config',
      'apps/web/vite.config.ts',
      '--host',
      'localhost',
      '--port',
      '5173',
      '--strictPort'
    ]);
    expect(plan.starts[1].command).toEqual([
      'npm',
      'run',
      'wallet',
      '--',
      '--host',
      'localhost',
      '--port',
      '5180',
      '--strictPort'
    ]);
    expect(plan.starts[2]?.command).toEqual([
      'node_modules/.bin/vite',
      '--config',
      'apps/converter/vite.config.ts',
      '--host',
      'localhost',
      '--port',
      '5190',
      '--strictPort'
    ]);
  });

  /* RED WHEN: the converter's page is started where nothing asks for it, where the wallet would not answer it, or on another page's port. */
  it('starts the converter only where its origin is set, and only as the wallet will answer it', () => {
    const without = pageStartsFor({ ...devSettings(), CONVERTER_ORIGIN: undefined, VITE_CONVERTER_ORIGIN: undefined });
    expect('starts' in without && without.starts.map((s) => s.setting)).toEqual(['APP_ORIGIN', 'WALLET_ORIGIN']);
    for (const [more, why] of [
      [{ VITE_CONVERTER_ORIGIN: undefined }, /VITE_CONVERTER_ORIGIN is not set/],
      [{ VITE_CONVERTER_ORIGIN: 'http://localhost:5191' }, /never answers it/],
      [{ CONVERTER_ORIGIN: DEV_APP, VITE_CONVERTER_ORIGIN: DEV_APP }, /on the port of another page/],
      [{ CONVERTER_ORIGIN: 'https://convert.example' }, /served over http/]
    ] as const)
      expect(pageStartsFor({ ...devSettings(), ...more })).toEqual({
        refusals: expect.arrayContaining([expect.stringMatching(why)])
      });
  });

  /* RED WHEN: the wallet can be planned onto the application's origin, which would bind every wallet to wherever that is hosted. */
  it("refuses to serve the wallet from the application's origin", () => {
    const one = {
      APP_ORIGIN: 'http://localhost:5173',
      WALLET_ORIGIN: 'http://localhost:5173',
      VITE_WALLET_ORIGIN: 'http://localhost:5173'
    };
    const plan = pageStartsFor(one);
    expect('refusals' in plan && plan.refusals.join('\n')).toMatch(
      /are on one port. The wallet is served on an origin of its own/
    );
  });

  /* RED WHEN: the two declarations of the wallet's origin are not held to each other. */
  it('refuses a page that would open the wallet somewhere else', () => {
    const plan = pageStartsFor({ ...devSettings(), VITE_WALLET_ORIGIN: 'http://localhost:5181' });
    expect('refusals' in plan && plan.refusals.join('\n')).toMatch(/where nothing is listening/);
  });

  /* RED WHEN: a missing, remote, secure or portless origin is accepted, or only the first is named. */
  it('names every origin it cannot start, at once', () => {
    const plan = pageStartsFor({ APP_ORIGIN: 'https://payroll.example', WALLET_ORIGIN: 'http://localhost' });
    const said = 'refusals' in plan ? plan.refusals.join('\n') : '';
    expect(said).toMatch(
      /APP_ORIGIN is "https:\/\/payroll.example"; a page started on this machine is served over http/
    );
    expect(said).toMatch(/WALLET_ORIGIN is "http:\/\/localhost", which names no port/);
    expect(said).toMatch(/VITE_WALLET_ORIGIN is not set/);
    expect(
      pageStartsFor({
        APP_ORIGIN: 'http://payroll.example:80',
        WALLET_ORIGIN: 'http://localhost:5180',
        VITE_WALLET_ORIGIN: 'http://localhost:5180'
      })
    ).toEqual({ refusals: [expect.stringMatching(/listens only on this machine/)] });
  });

  /* RED WHEN: a development subdomain of localhost is refused. */
  it('accepts a subdomain of localhost, still pinned to loopback', () => {
    const plan = pageStartsFor(
      {
        APP_ORIGIN: 'http://app.pp.localhost:5173',
        WALLET_ORIGIN: 'http://identity.pp.localhost:5180',
        VITE_WALLET_ORIGIN: 'http://identity.pp.localhost:5180'
      },
      'web',
      'http://app.pp.localhost:5173'
    );
    expect('starts' in plan && plan.starts[1].command).toContain('localhost');
  });
});

describe('the application is started only where the wallet answers it', () => {
  /* RED WHEN: the application can be started at an origin the wallet's own script does not build it to answer, so it
   * asks a wallet that never answers and waits in silence until its deadline. */
  it('refuses an application origin the wallet is not built to answer, and starts the one it is', () => {
    const elsewhere = pageStartsFor({ ...devSettings(), APP_ORIGIN: 'http://localhost:5174' });
    expect('refusals' in elsewhere && elsewhere.refusals.join('\n')).toMatch(
      /built to answer only the page at http:\/\/localhost:5173/
    );
    expect('starts' in pageStartsFor(devSettings())).toBe(true);
    expect(pageStartsFor(devSettings(), 'web', null)).toEqual({ refusals: [expect.stringMatching(/no origin/)] });
  });

  /* RED WHEN: the wallet's page origin is read from anywhere but its own script in package.json. */
  it("reads the wallet's page origin from the wallet's own script", () => {
    expect(theWalletsBuiltPageOrigin()).toBe('http://localhost:5173');
  });
});

describe("which application is served on the application's origin", () => {
  /* RED WHEN: an unset or empty setting serves anything but the application in `apps/web`. */
  it('serves the application in apps/web when nothing chooses', () => {
    expect(applicationPageFrom({})).toEqual({ page: 'web' });
    expect(applicationPageFrom({ [PAGE_SETTING]: '' })).toEqual({ page: 'web' });
    expect(PAGE_SETTING).toBe('PAYROLL_PAGE');
  });

  /* RED WHEN: a value naming no application is taken as one, or silently as the default -
   * the application that was deleted among them. */
  it('serves the application when chosen, and refuses a value that names none', () => {
    expect(applicationPageFrom({ PAYROLL_PAGE: 'web' })).toEqual({ page: 'web' });
    for (const v of ['legacy', 'v2', 'WEB', 'toString', 'constructor', '__proto__']) {
      const r = applicationPageFrom({ PAYROLL_PAGE: v });
      expect(r, v).toEqual({
        refusal: expect.stringMatching(/which names no application. It is one of web, or unset/)
      });
    }
  });

  /* RED WHEN: the application is started on another origin, with another configuration, unpinned, or not as the default start does. */
  it("starts the application on the application's origin, with its own configuration, and the wallet beside it", () => {
    const byDefault = pageStartsFor(devSettings());
    const web = pageStartsFor(devSettings(), 'web');
    if (!('starts' in web) || !('starts' in byDefault)) throw new Error('refused');
    expect(byDefault).toEqual(web);
    expect(web.starts[0]).toEqual({
      label: 'the payroll application',
      setting: 'APP_ORIGIN',
      origin: 'http://localhost:5173',
      command: [
        'node_modules/.bin/vite',
        '--config',
        'apps/web/vite.config.ts',
        '--host',
        'localhost',
        '--port',
        '5173',
        '--strictPort'
      ]
    });
    expect(web.starts[1]!.setting).toBe('WALLET_ORIGIN');
    expect(existsSync(join(ROOT, 'apps/web/vite.config.ts'))).toBe(true);
    expect(Object.keys(APPLICATION_PAGES)).toEqual(['web']);
  });

  /* RED WHEN: the launcher that can spend reads the choice in any way but through this rule, or starts pages from a plan that ignored it. */
  it('the launcher that can spend reads the choice from the setting, never from an argument', () => {
    const text = code('scripts/serve-with-wallets.ts');
    expect(text).toMatch(/const chosen = applicationPageFrom\(process\.env\);/);
    /* RED WHEN: a value naming neither application is let through, and so served as the default. */
    expect(text).toMatch(
      /const chosen = applicationPageFrom\(process\.env\);\s*if \('refusal' in chosen\) throw new Error\(chosen\.refusal\);/
    );
    expect(text).toMatch(/const plan = pageStartsFor\(posture, chosen\.page, undefined, served\.from\);/);
    expect(text).not.toMatch(/process\.argv/);
    /* And the read-only command reads no choice at all: it serves the default. */
    expect(code('scripts/serve.ts')).toMatch(/const plan = pageStartsFor\(process\.env\);/);
  });
});

describe('what the pages are served from', () => {
  /* RED WHEN: whoever writes code is served an old build, or a word that means nothing is taken as an answer. */
  it('is their source unless the setting says they are built', () => {
    expect(SERVE_SETTING).toBe('PAYROLL_SERVE');
    for (const v of [undefined, '', 'source']) expect(servedFrom({ PAYROLL_SERVE: v })).toEqual({ from: 'source' });
    expect(servedFrom({ PAYROLL_SERVE: 'built' })).toEqual({ from: 'built' });
    for (const v of ['1', 'BUILT', 'dist'])
      expect(servedFrom({ PAYROLL_SERVE: v })).toEqual({ refusal: expect.stringMatching(/^PAYROLL_SERVE is /) });
  });

  /* RED WHEN: a built page is served by the development server, on another origin or port, or without its own configuration, which carries who may frame it. */
  it('starts the same pages on the same origins, from what was built', () => {
    const [source, built] = (['source', 'built'] as const).map((from) => {
      const plan = pageStartsFor(devSettings(), 'web', undefined, from);
      if (!('starts' in plan)) throw new Error(plan.refusals.join('; '));
      return plan.starts;
    });
    expect(built!.map((s) => s.origin)).toEqual(source!.map((s) => s.origin));
    const pinned = (port: string) => ['--host', 'localhost', '--port', port, '--strictPort'];
    expect(built!.map(({ command }) => command)).toEqual([
      ['node_modules/.bin/vite', 'preview', '--config', 'apps/web/vite.config.ts', ...pinned('5173')],
      ['npm', 'run', 'wallet', '--', 'preview', ...pinned('5180')],
      ['node_modules/.bin/vite', 'preview', '--config', 'apps/converter/vite.config.ts', ...pinned('5190')]
    ]);
  });
});

describe('what the server says, held to what the command promised', () => {
  const WRITES =
    'Midnight stagenet via https://i.example, reading and writing (a wallet is wired, so this deployment can open companies and raise rounds)';
  const READS =
    'Midnight stagenet via https://i.example, read-only (no wallet is wired, so nothing can be written to the chain)';

  /* RED WHEN: the read-only command accepts a server that says it can write, or one that never answered. */
  it('the read-only command refuses a server that can write, and a server that said nothing', () => {
    expect(refuseWhatTheServerSaid('cannot write', WRITES, 8787)).toMatch(/says it can write.*read-only/);
    expect(refuseWhatTheServerSaid('cannot write', '', 8787)).toMatch(/did not answer on port 8787/);
    expect(refuseWhatTheServerSaid('cannot write', READS, 8787)).toBeNull();
    expect(refuseWhatTheServerSaid('cannot write', 'SimulatedLedger (local, no consensus)', 8787)).toBeNull();
  });

  /* RED WHEN: the wallet-holding command accepts a server that cannot write. */
  it('the wallet-holding command refuses a server that cannot write', () => {
    expect(refuseWhatTheServerSaid('can write', READS, 8787)).toMatch(/did not say it can write/);
    expect(refuseWhatTheServerSaid('can write', '', 8787)).toMatch(/nothing, on port 8787/);
    expect(refuseWhatTheServerSaid('can write', WRITES, 8787)).toBeNull();
  });
});

describe('the read-only command cannot come to hold a wallet', () => {
  /** Every file under `scripts/` or `src/` the entry reaches by a static relative import. */
  const reach = (entry: string): string[] => {
    const seen = new Set<string>();
    const walk = (file: string) => {
      if (seen.has(file)) return;
      seen.add(file);
      const text = readFileSync(join(ROOT, file), 'utf8');
      for (const m of text.matchAll(/^\s*import\s[^'"]*?from\s+['"](\.[^'"]+)['"]/gm)) {
        const target = relative(ROOT, resolve(dirname(join(ROOT, file)), m[1])).replace(/\.js$/, '.ts');
        if (existsSync(join(ROOT, target))) walk(target);
      }
    };
    walk(entry);
    return [...seen].sort();
  };

  /* RED WHEN: anything the read-only command loads names a wallet, a seed file, or the call that hands the server a wallet. */
  it('reaches nothing that hands over, builds or brings up a wallet', () => {
    const files = reach('scripts/serve.ts');
    expect(files, 'the walk read nothing, so its absence means nothing').toEqual([
      'scripts/serve-product.ts',
      'scripts/serve-rules.ts',
      'scripts/serve.ts',
      'src/settings.ts'
    ]);
    for (const f of files) {
      const text = code(f);
      expect(text, `${f} names a wallet hand-over`).not.toMatch(/handInFundedParties|handed-in-wallets/);
      expect(text, `${f} names a wallet construction`).not.toMatch(/funded-wallets|WalletFeeSponsor/);
      expect(text, `${f} brings a wallet up`).not.toMatch(/bringUpWallet|wallet-bringup/);
      expect(text, `${f} names a seed`).not.toMatch(/\.seed\b/);
    }
  });

  /* RED WHEN: the read-only command offers the pages before checking the server cannot write. */
  it('checks that the server cannot write before it starts a page', () => {
    const text = code('scripts/serve.ts');
    const check = text.indexOf("refuseWhatTheServerSaid('cannot write'");
    const pages = text.indexOf('startThePages(');
    expect(check).toBeGreaterThan(-1);
    expect(pages).toBeGreaterThan(check);
  });
});

describe('both commands start the product the same way', () => {
  /* RED WHEN: either command starts the server or a page by a route of its own, not through the shared machinery. */
  it.each(['scripts/serve.ts', 'scripts/serve-with-wallets.ts'])(
    '%s uses the shared start and nothing else',
    (file) => {
      const text = code(file);
      expect(text).toMatch(/await startTheServer\(ROOT\)/);
      expect(text).toMatch(/startThePages\(ROOT, plan\.starts, /);
      expect(text).toMatch(/pageStartsFor\(/);
      expect(text, 'it spawns a process of its own').not.toMatch(/\bspawn\(/);
      expect(text, 'it loads the server by a route of its own').not.toMatch(/import\(pathToFileURL/);
    }
  );
});

describe('the application passes on to the service what the service answers', () => {
  /* RED WHEN: the page's calls stop reaching the service in development. */
  it.each(['apps/web/vite.config.ts'])(
    '%s passes on exactly that, to the port the service listens on when none is named',
    async (config) => {
      const { default: loaded } = await import(/* @vite-ignore */ join(ROOT, config));
      expect(loaded.server?.proxy).toEqual({
        '/api': `http://localhost:${SERVICE_PORT}`
      });
    }
  );
});
