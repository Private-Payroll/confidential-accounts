/** The rules both ways of starting the product follow, in a file that starts nothing. The wallet is never started on the
 * application's origin: its keys are made for the origin it is served from. */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** The command the development script runs to start the product. */
export const LAUNCHER_COMMAND = 'tsx --conditions=midnight-accounts-source scripts/serve.ts';

/** The one address the pages listen on: this machine's own loopback. */
export const LOOPBACK_HOST = 'localhost';

/** One page the product serves, and how it is started. */
export interface PageStart {
  readonly label: string;
  /** The setting that names this page's origin. */
  readonly setting: string;
  /** The origin it is served on, normalised. */
  readonly origin: string;
  /** The executable and its arguments, relative to the repository root. */
  readonly command: readonly string[];
}

/** The setting that names which application is served on `APP_ORIGIN`. */
export const PAGE_SETTING = 'PAYROLL_PAGE';

/** The applications that can be served on `APP_ORIGIN`, with the arguments that name each one's configuration. */
export const APPLICATION_PAGES = {
  web: { label: 'the payroll application', config: ['--config', 'apps/web/vite.config.ts'] as readonly string[] }
} as const;

export type ApplicationPage = keyof typeof APPLICATION_PAGES;

const isApplicationPage = (name: string): name is ApplicationPage => Object.hasOwn(APPLICATION_PAGES, name);

/** Which application to serve: the web application where the setting is empty, or why the one it names cannot be. */
export function applicationPageFrom(
  settings: Record<string, string | undefined>
): { page: ApplicationPage } | { refusal: string } {
  const value = settings[PAGE_SETTING];
  if (value === undefined || value === '') return { page: 'web' };
  if (isApplicationPage(value)) return { page: value };
  return {
    refusal:
      `${PAGE_SETTING} is "${value}", which names no application. It is one of ` +
      `${Object.keys(APPLICATION_PAGES).join(', ')}, or unset for the application in apps/web`
  };
}

/** The setting that says whether the pages are served built, for whoever only uses them, or from their source. */
export const SERVE_SETTING = 'PAYROLL_SERVE';

/** From their source, with every change seen at once, or as `scripts/build-pages.ts` last built them. */
type ServedFrom = 'source' | 'built';

/** What the pages are served from: their source where the setting is empty, or why the value it holds is no answer. */
export function servedFrom(settings: Record<string, string | undefined>): { from: ServedFrom } | { refusal: string } {
  const value = settings[SERVE_SETTING];
  if (value === undefined || value === '' || value === 'source') return { from: 'source' };
  if (value === 'built') return { from: 'built' };
  return { refusal: `${SERVE_SETTING} is "${value}". It is "built", or "source", or unset for "source"` };
}

/** How the bundler is run for the application: `verb` is `build`, `preview` for what was built, or nothing for the source. */
export const applicationCommand = (page: ApplicationPage, verb: readonly string[]): readonly string[] => [
  'node_modules/.bin/vite',
  ...verb,
  ...APPLICATION_PAGES[page].config
];

/** The same for the wallet, by its own script, which says what it is built to answer. */
export const walletCommand = (verb: readonly string[]): readonly string[] => ['npm', 'run', 'wallet', '--', ...verb];

/** Every leading `NAME=VALUE` of a script, including ones assigned nothing. */
export function leadingAssignments(script: string): { name: string; value: string }[] {
  const lead = /^(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)*/.exec(script)?.[0] ?? '';
  return lead
    .split(/\s+/)
    .filter(Boolean)
    .map((a) => {
      const eq = a.indexOf('=');
      return { name: a.slice(0, eq), value: a.slice(eq + 1) };
    });
}

/** What a script runs once its leading settings are taken off. */
export function commandOf(script: string): string {
  const lead = /^(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)*/.exec(script)?.[0] ?? '';
  return script.slice(lead.length).trim();
}

/** An origin this machine can serve on its loopback, normalised, or the reason it cannot be. */
export function servableOrigin(
  setting: string,
  value: string | undefined
): { origin: string; port: string } | { refusal: string } {
  if (!value) return { refusal: `${setting} is not set` };
  let u: URL;
  try {
    u = new URL(value);
  } catch {
    return { refusal: `${setting} is "${value}", which is not an origin` };
  }
  if (u.protocol !== 'http:') {
    return { refusal: `${setting} is "${value}"; a page started on this machine is served over http` };
  }
  const host = u.hostname;
  if (host !== 'localhost' && !host.endsWith('.localhost')) {
    return {
      refusal:
        `${setting} is "${value}", and a page started here listens only on this machine, ` +
        'so it would be served somewhere that origin does not reach'
    };
  }
  if (!u.port) return { refusal: `${setting} is "${value}", which names no port to start it on` };
  if (u.pathname !== '/' || u.search || u.hash || u.username || u.password) {
    return { refusal: `${setting} is "${value}", which is more than an origin` };
  }
  return { origin: u.origin, port: u.port };
}

/** The converter's page is started only where this setting names its origin. */
export const CONVERTER_SETTING = 'CONVERTER_ORIGIN';

const CONVERTER_CONFIG = ['--config', 'apps/converter/vite.config.ts'];

/** How the bundler is run for the converter's page. */
export const converterCommand = (verb: readonly string[]): readonly string[] => [
  'node_modules/.bin/vite',
  ...verb,
  ...CONVERTER_CONFIG
];

/**
 * The converter's origin where it is set, or why it cannot be started. The wallet reads the same address under a
 * setting of its own, so the two must agree, and the converter needs a port no other page uses.
 */
function converterFrom(
  settings: Record<string, string | undefined>,
  taken: readonly string[]
): { origin: string; port: string } | { refusals: string[] } | null {
  if (!settings[CONVERTER_SETTING]) return null;
  const converter = servableOrigin(CONVERTER_SETTING, settings[CONVERTER_SETTING]);
  const answered = servableOrigin('VITE_CONVERTER_ORIGIN', settings.VITE_CONVERTER_ORIGIN);
  const refusals = [converter, answered].flatMap((r) => ('refusal' in r ? [r.refusal] : []));
  if (!('origin' in converter) || !('origin' in answered)) return { refusals };
  if (converter.origin !== answered.origin)
    refusals.push(
      `the converter would be started at ${converter.origin} (CONVERTER_ORIGIN) and the wallet would answer the page ` +
        `at ${answered.origin} (VITE_CONVERTER_ORIGIN), so the converter would ask a wallet that never answers it`
    );
  if (taken.includes(converter.port))
    refusals.push(`the converter (${converter.origin}) is on the port of another page, and each page has its own`);
  return refusals.length > 0 ? { refusals } : converter;
}

/** The application and the wallet, each on the origin its setting names, or every reason they cannot be started. The page
 * opens the wallet at `VITE_WALLET_ORIGIN` and the wallet is started at `WALLET_ORIGIN`, so the two must agree. */
export function pageStartsFor(
  settings: Record<string, string | undefined>,
  page: ApplicationPage = 'web',
  walletAnswers: string | null = theWalletsBuiltPageOrigin(),
  from: ServedFrom = 'source'
): { starts: PageStart[] } | { refusals: string[] } {
  const refusals: string[] = [];
  const app = servableOrigin('APP_ORIGIN', settings.APP_ORIGIN);
  if ('origin' in app) {
    let answered: string | null;
    try {
      answered = walletAnswers === null ? null : new URL(walletAnswers).origin;
    } catch {
      answered = null;
    }
    if (answered !== app.origin) {
      refusals.push(
        `the application would be started at ${app.origin} (APP_ORIGIN), and the wallet is built to answer only the page at ` +
          `${walletAnswers ?? 'no origin'} (VITE_APP_ORIGIN in the "wallet" script), so the application would ask a wallet that never answers it`
      );
    }
  }
  const wallet = servableOrigin('WALLET_ORIGIN', settings.WALLET_ORIGIN);
  const opened = servableOrigin('VITE_WALLET_ORIGIN', settings.VITE_WALLET_ORIGIN);
  for (const r of [app, wallet, opened]) if ('refusal' in r) refusals.push(r.refusal);
  if ('origin' in wallet && 'origin' in opened && wallet.origin !== opened.origin) {
    refusals.push(
      `the page opens the wallet at ${opened.origin} (VITE_WALLET_ORIGIN) and the wallet would be ` +
        `started at ${wallet.origin} (WALLET_ORIGIN), so the page would open a wallet where nothing is listening`
    );
  }
  if ('origin' in app && 'origin' in wallet && app.port === wallet.port) {
    refusals.push(
      `the application (${app.origin}) and the wallet (${wallet.origin}) are on one port. The wallet ` +
        'is served on an origin of its own, because its keys are made for the origin it is served from'
    );
  }
  const converter = converterFrom(
    settings,
    [app, wallet].flatMap((r) => ('port' in r ? [r.port] : []))
  );
  if (converter !== null && 'refusals' in converter) refusals.push(...converter.refusals);
  if (refusals.length > 0 || !('origin' in app) || !('origin' in wallet)) return { refusals };
  const verb = from === 'built' ? ['preview'] : [];
  const pinned = (port: string) => ['--host', LOOPBACK_HOST, '--port', port, '--strictPort'];
  return {
    starts: [
      {
        label: APPLICATION_PAGES[page].label,
        setting: 'APP_ORIGIN',
        origin: app.origin,
        command: [...applicationCommand(page, verb), ...pinned(app.port)]
      },
      {
        label: 'the wallet',
        setting: 'WALLET_ORIGIN',
        origin: wallet.origin,
        command: [...walletCommand(verb), ...pinned(wallet.port)]
      },
      ...(converter === null || 'refusals' in converter
        ? []
        : [
            {
              label: 'the token converter',
              setting: CONVERTER_SETTING,
              origin: converter.origin,
              command: [...converterCommand(verb), ...pinned(converter.port)]
            }
          ])
    ]
  };
}

/** Every origin a script names that the development script does not start, where a person would meet nothing. */
export function originsNotStarted(scripts: Record<string, string>): string[] {
  const dev = scripts.dev ?? '';
  const devSettings = Object.fromEntries(leadingAssignments(dev).map((a) => [a.name, a.value]));
  const started = new Set<string>();
  if (commandOf(dev) === LAUNCHER_COMMAND) {
    const plan = pageStartsFor(devSettings);
    if ('starts' in plan) for (const s of plan.starts) started.add(s.origin);
  }
  const out: string[] = [];
  for (const [name, script] of Object.entries(scripts)) {
    for (const a of leadingAssignments(script)) {
      /* A setting whose value is not a web address is a switch, not an origin. */
      if (!a.name.endsWith('_ORIGIN') || !/^https?:\/\//.test(a.value)) continue;
      let origin: string;
      try {
        origin = new URL(a.value).origin;
      } catch {
        origin = a.value;
      }
      if (!started.has(origin)) {
        out.push(`"${name}" names ${a.name}=${a.value}, and "dev" starts nothing there`);
      }
    }
  }
  return out;
}

/** What the server said of itself, held to what the command that started it promised: the read-only command stops when the
 * server says it can write, before a page is offered to anybody. */
export function refuseWhatTheServerSaid(
  promised: 'can write' | 'cannot write',
  said: string,
  port: number
): string | null {
  if (promised === 'can write') {
    return said.includes('reading and writing')
      ? null
      : `the server did not say it can write. It said: "${said || 'nothing, on port ' + port}". ` +
          'No company can be created from the screen in this state. Nothing has been spent.';
  }
  if (said === '') {
    return `the server did not answer on port ${port}, so the page and the wallet were not started.`;
  }
  return said.includes('reading and writing')
    ? `the server says it can write: "${said}". This command starts the product read-only, ` +
        'so nothing was started beside it and it has been stopped. Nothing has been spent.'
    : null;
}

/** The one page origin the wallet is built to answer, from the `wallet` script's own settings, or null when it names none. */
export function theWalletsBuiltPageOrigin(
  packageJson: string = fileURLToPath(new URL('../package.json', import.meta.url))
): string | null {
  let scripts: Record<string, string>;
  try {
    const manifest: { scripts?: Record<string, string> } = JSON.parse(readFileSync(packageJson, 'utf8'));
    scripts = manifest.scripts ?? {};
  } catch {
    return null;
  }
  return leadingAssignments(scripts.wallet ?? '').find((a) => a.name === 'VITE_APP_ORIGIN')?.value ?? null;
}
