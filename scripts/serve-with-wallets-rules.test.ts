/**
 * **WHAT THE STAGENET LAUNCHER REFUSES BEFORE IT BRINGS ANY WALLET UP, AND
 * THE ORDER IT DOES THINGS IN.**
 */
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { PAIR_NETWORK } from 'vaults-core/midnight/network.js';
import { describe, expect, it } from 'vitest';

import { servedCircuits } from '../src/server/proving-parameters-needed.js';
import {
  PAGES_START_WITHIN_MS,
  type PagesSoFar,
  pagesVerdict,
  parametersBeforeServing,
  POSTURE_NOT_CARRIED,
  POSTURE_REQUIRED,
  postureFrom,
  refuseToServe,
  seedsAreOneParty,
  showNoTokenInTheConsole,
  somethingAlreadyServes,
  waitForThePages
} from './serve-with-wallets-rules.js';

const ROOT = join(import.meta.dirname, '..');
const ALL_PRESENT = {
  fundedSeed: true,
  compiledContract: true,
  proofServer: true
};
const DEV = String(JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).scripts.dev);

describe('the posture is read off the development script', () => {
  /*
   * RED WHEN: `ALLOW_SIMULATED_COMPANY_ADDRESS` is carried - a server that can
   * spend would accept a company whose address this machine invented.
   */
  it('carries the origins and leaves the simulated-address allowance behind', () => {
    const p = postureFrom(DEV);
    for (const name of POSTURE_REQUIRED) expect(p[name], `${name} not read`).toBeTruthy();
    expect(p).not.toHaveProperty('ALLOW_SIMULATED_COMPANY_ADDRESS');
    expect(postureFrom('ALLOW_SIMULATED_COMPANY_ADDRESS=1 A=b sh -c x')).toEqual({ A: 'b' });
  });

  // RED WHEN the script stops declaring the page's error sink and the server's report route, or the launcher stops carrying them.
  it('carries the page error sink and the report route into what it starts', () => {
    const p = postureFrom(DEV);
    expect(p['VITE_DEV_ERROR_SINK']).toBe('1');
    expect(p['ALLOW_WEB_CONSOLE_SINK']).toBe('1');
    const launcher = readFileSync(join(ROOT, 'scripts', 'serve-with-wallets.ts'), 'utf8').replace(
      /\/\*[\s\S]*?\*\//g,
      ''
    );
    const setForServer = launcher.indexOf('for (const [k, v] of Object.entries(posture)) process.env[k] = v;');
    expect(setForServer, 'the server does not get them').toBeGreaterThan(-1);
    expect(setForServer).toBeLessThan(launcher.indexOf('await startTheServer(ROOT)'));
    expect(launcher).toMatch(/startThePages\(ROOT, plan\.starts, \{ \.\.\.process\.env, \.\.\.posture \}\)/);
    expect(POSTURE_NOT_CARRIED).not.toContain('VITE_DEV_ERROR_SINK');
    expect(POSTURE_NOT_CARRIED).not.toContain('ALLOW_WEB_CONSOLE_SINK');
  });

  /* RED WHEN: an empty assignment is carried as a value, or the command is read as posture. */
  it('reads only leading assignments with a value', () => {
    expect(postureFrom('A= B=2 tsx x.ts C=3')).toEqual({ B: '2' });
  });
});

describe('refusals before anything is brought up', () => {
  /* RED WHEN: the network check is removed. */
  it('refuses any network but the one this build is compiled for', () => {
    const r = refuseToServe({ network: 'preview', present: ALL_PRESENT, posture: postureFrom(DEV) });
    expect(r).toContain(`serves ${PAIR_NETWORK} and nothing else`);
    expect(r).toMatch(/nothing has been spent/i);
  });

  /* RED WHEN: the posture check is removed. */
  it('refuses a development script that no longer declares the origins', () => {
    const r = refuseToServe({ network: PAIR_NETWORK, present: ALL_PRESENT, posture: { APP_ORIGIN: 'x' } });
    expect(r).toMatch(/WALLET_ORIGIN, VITE_WALLET_ORIGIN/);
  });

  /* RED WHEN: machine preconditions stop being asked, or only the first refusal is named. */
  it("names every missing piece at once, its own and the machine's", () => {
    const r = refuseToServe({
      network: 'preview',
      posture: {},
      present: { ...ALL_PRESENT, proofServer: false, fundedSeed: false }
    })!;
    expect(r).toContain(`serves ${PAIR_NETWORK}`);
    expect(r).toMatch(/no longer declares/);
    expect(r).toMatch(/no proof server is reachable/);
    expect(r).toMatch(/no funded wallet/);
  });

  /* RED WHEN: a complete machine is refused. */
  it('answers null when everything is in place', () => {
    expect(refuseToServe({ network: PAIR_NETWORK, present: ALL_PRESENT, posture: postureFrom(DEV) })).toBeNull();
  });

  /* RED WHEN: the launcher asks this machine for a company's wallet, or for a key that can change a contract. */
  it('needs nothing of any company, and no key to a contract', () => {
    const launcher = readFileSync(join(ROOT, 'scripts', 'serve-with-wallets.ts'), 'utf8');
    expect(launcher).not.toContain('maintenance-authority');
    expect(Object.keys(ALL_PRESENT).sort()).toEqual(['compiledContract', 'fundedSeed', 'proofServer']);
  });

  /* RED WHEN: a copy that differs only in space, case or a leading 0x is taken for a second wallet. */
  it('counts two seeds as one wallet when only their spelling differs', () => {
    const one = 'not-a-secret: a test literal ab12';
    expect(seedsAreOneParty(one, `  ${one.toUpperCase()}\n`)).toBe(true);
    expect(seedsAreOneParty('0xab12', 'AB12')).toBe(true);
    expect(seedsAreOneParty('ab12', 'ab13')).toBe(false);
  });

  // RED WHEN origins the product cannot start on reach the slow part, refused only after the paying wallet synced.
  it('refuses origins it cannot start before anything is brought up', () => {
    const onePort = {
      ...postureFrom(DEV),
      WALLET_ORIGIN: 'http://localhost:5173',
      VITE_WALLET_ORIGIN: 'http://localhost:5173'
    };
    const r = refuseToServe({ network: PAIR_NETWORK, present: ALL_PRESENT, posture: onePort });
    expect(r).toMatch(/origins cannot be started as they are: .*are on one port/);
  });
});

describe('the launcher hands the pair over before the server exists', () => {
  const launcher = readFileSync(join(ROOT, 'scripts', 'serve-with-wallets.ts'), 'utf8').replace(
    /\/\*[\s\S]*?\*\//g,
    ''
  );

  // RED WHEN the server is not handed the local database's URL, is handed it before `.env` is read, or the database is not stopped with the launcher.
  it('hands the server its own local database, after `.env` is read, and stops that database on every exit', () => {
    const env = launcher.indexOf('loadEnvFile();');
    /* RED WHEN: a setting is read before `.env` is, so the prover's port written there is not the one asked. */
    expect(env).toBeLessThan(launcher.indexOf('settingsFrom()'));
    const start = launcher.indexOf('await startTheLocalDatabase(localDatabaseDir(NETWORK)');
    const stop = launcher.indexOf('stopOnExit(() => void local.stop());');
    const set = launcher.indexOf('process.env.DATABASE_URL = local.url;');
    const serve = launcher.indexOf('await startTheServer(ROOT)');
    expect(env).toBeGreaterThan(-1);
    expect(env).toBeLessThan(start);
    expect(start).toBeLessThan(stop);
    expect(stop).toBeLessThan(set);
    expect(set).toBeLessThan(serve);
    const refused = launcher.slice(launcher.indexOf('main().catch('));
    expect(refused.indexOf('await database?.stop();')).toBeGreaterThan(-1);
    expect(refused.indexOf('await database?.stop();')).toBeLessThan(refused.indexOf('process.exit(1)'));
  });

  // RED WHEN the server is imported before the hand-in: it reads the pair once while it loads, and serves read-only.
  it('hands in, then starts the server', () => {
    const handIn = launcher.indexOf('handInFundedParties(');
    const serve = launcher.indexOf('await startTheServer(ROOT)');
    expect(handIn).toBeGreaterThan(-1);
    expect(serve).toBeGreaterThan(-1);
    expect(handIn, 'the server is started before the pair is handed in').toBeLessThan(serve);
  });

  /*
   * RED WHEN: the launcher says it is ready without reading the wallet that pays against the network once more, or
   * says so when that reading did not reach it.
   */
  it('reads the wallet that pays against the network just before it says it is ready, and stops if it is behind', () => {
    const check = launcher.indexOf('await dustViewAtTip(payerLive');
    const pages = launcher.indexOf('await waitForThePages(');
    const ready = launcher.indexOf('READY.');
    expect(check, 'no last reading before READY').toBeGreaterThan(-1);
    expect(pages).toBeLessThan(check);
    expect(check).toBeLessThan(ready);
    expect(launcher.slice(check, ready)).toMatch(/if \('why' in atReady\) \{\s*throw new Error\(/);
    /* RED WHEN: the refusal says what happened without saying what resolves it. */
    expect(launcher.slice(check, ready)).toMatch(/Start again\. If it stops here again, look at the indexer/);
    expect(launcher.slice(check, ready)).toMatch(/the server and the pages are stopped/);
  });

  /*
   * RED WHEN: the launcher builds its fee payer by hand instead of through the
   * one construction that requires a fee record and uses the dust-only payer.
   */
  it('builds the fee payer through the one construction and nothing else', () => {
    expect(launcher).toMatch(/sponsor: feePayerHeldOver\(/);
    expect(launcher).not.toMatch(/new WalletFeeSponsor|customerWalletOver|sponsorWalletOver/);
  });

  /*
   * RED WHEN: the launcher brings a wallet up before it has read its ceiling,
   * or builds its pair without passing the ceiling on.
   */
  it('the launcher reads the fee ceiling before any wallet, and hands it to the pair', () => {
    const ceiling = launcher.indexOf('feeCeilingFrom(settingsFrom()[FEE_CEILING_SETTING])');
    const bringUp = launcher.indexOf('bringUpWallet(');
    expect(ceiling, 'the launcher does not read the ceiling').toBeGreaterThan(-1);
    expect(ceiling, 'the launcher brings a wallet up before reading the ceiling').toBeLessThan(bringUp);
    expect(launcher, 'the launcher does not pass the ceiling to the fee payer').toMatch(
      /(feePayerOver|feePayerHeldOver)\([\s\S]*?\bceiling,?\s*\)/
    );
  });

  // RED WHEN an allowance the launcher leaves behind is still in the environment when the server is imported.
  it('removes the settings it does not carry before the server is imported', () => {
    const removed = launcher.indexOf('for (const n of POSTURE_NOT_CARRIED) delete process.env[n];');
    const serve = launcher.indexOf('await startTheServer(ROOT)');
    expect(removed, 'the launcher does not remove them').toBeGreaterThan(-1);
    expect(removed).toBeLessThan(serve);
  });

  /* RED WHEN: the launcher stops checking the server's own account of what it can do. */
  it('refuses to report ready unless the server says it can write', () => {
    const check = launcher.indexOf("refuseWhatTheServerSaid('can write', said, port)");
    expect(check).toBeGreaterThan(-1);
    expect(check, 'the pages are started before the server is checked').toBeLessThan(
      launcher.indexOf('startThePages(')
    );
  });

  /* RED WHEN: the wallet is opened before the indexer is asked, or its long read is not kept before a fee is paid. */
  it('asks the indexer before it opens the wallet, and keeps what the wallet read', () => {
    const ask = launcher.indexOf('await refuseAnIndexerThatDoesNotAnswer(');
    const opened = launcher.indexOf('await bringUpPayer()');
    expect(ask).toBeGreaterThan(-1);
    expect(ask).toBeLessThan(opened);
    expect(launcher.indexOf('await saveWalletState(')).toBeGreaterThan(opened);
  });

  /*
   * RED WHEN: the launcher brings up a company wallet again, or hands the
   * product a company side that holds keys.
   */
  it('brings up one wallet, the one that pays, and hands in nothing of any company', () => {
    expect(launcher.match(/bringUpWallet\(/g) ?? []).toHaveLength(1);
    expect(launcher).not.toContain('company.seed');
    expect(launcher).not.toMatch(/customer/);
    expect(launcher.indexOf('handInFundedParties(')).toBeLessThan(launcher.indexOf('await startTheServer(ROOT)'));
  });
});

describe("the new application's proving files, before it is served", () => {
  const none = { present: [], fetched: [], setAside: [], missing: [], unread: [] };
  const launcher = readFileSync(join(ROOT, 'scripts', 'serve-with-wallets.ts'), 'utf8').replace(
    /\/\*[\s\S]*?\*\//g,
    ''
  );

  /* RED WHEN: a complete outcome is reported as incomplete, or a fetch is not said. */
  it('says they are in place when they are, and what it fetched', () => {
    const r = parametersBeforeServing(
      {
        ...none,
        present: ['bls_midnight_2p10'],
        fetched: [{ name: 'bls_midnight_2p9', from: 'https://srs.midnight.network', bytes: 98692 }],
        setAside: [{ from: '/p/bls_midnight_2p9', to: '/p/bls_midnight_2p9.not-genuine-1' }]
      },
      '/p'
    );
    expect(r.inPlace).toBe(true);
    expect(r.lines).toEqual([
      'fetched bls_midnight_2p9 (98692 bytes) from https://srs.midnight.network, checked against its published digest',
      '/p/bls_midnight_2p9 was not the published file; it was renamed to /p/bls_midnight_2p9.not-genuine-1 and replaced',
      'every circuit the page proves has its proving parameters here, checked'
    ]);
  });

  /* RED WHEN: a file that could not be fetched is not said, or not said with what it breaks and what fixes it. */
  it('says plainly what could not be fetched, what fails, and what fixes it', () => {
    const r = parametersBeforeServing(
      {
        ...none,
        missing: [
          {
            name: 'bls_midnight_2p9',
            circuits: ['depositUnshielded (vault)'],
            why: 'https://srs.midnight.network answered 404'
          }
        ]
      },
      '/p'
    );
    expect(r.inPlace).toBe(false);
    const said = r.lines.join('\n');
    expect(said).toMatch(/THE PAGE WILL BE SERVED, BUT NOT EVERYTHING IT PROVES WITH IS IN PLACE/);
    expect(said).toMatch(
      /bls_midnight_2p9 is not here and could not be fetched: https:\/\/srs.midnight.network answered 404/
    );
    expect(said).toMatch(/These will fail when the page proves them: depositUnshielded \(vault\)/);
    expect(said).toMatch(/MIDNIGHT_PARAM_SOURCE/);
  });

  /*
   * RED WHEN: the network's own circuits being absent is reported as a damaged
   * build, or not reported - every private deposit would fail with nothing said.
   */
  it("names the network's own circuits apart, because nothing fetches them", () => {
    /* The network's label as the server's own list writes it, so a renamed label is caught here and not only there. */
    const network = servedCircuits({ compiled: '/c', account: '/a', params: '/p' }).filter((c) =>
      c.label.endsWith('(network)')
    );
    expect(network.length).toBeGreaterThan(0);
    const r = parametersBeforeServing(
      {
        ...none,
        unread: [
          `${network[0]!.label}: its compiled circuit is not here`,
          'deposit (vault): its compiled circuit is not here'
        ]
      },
      '/elsewhere/params'
    );
    expect(r.inPlace).toBe(false);
    const said = r.lines.join('\n');
    expect(said).toMatch(
      /network's own shielded circuits could not be read from \/elsewhere\/params\/zswap\/9, so every private deposit/
    );
    expect(said).toMatch(/deposit \(vault\): its compiled circuit is not here, so the page cannot prove this circuit/);
    expect(said).not.toContain(`${network[0]!.label}: its compiled circuit is not here, so the page`);
  });

  // RED WHEN the new application is served before its proving files are in place, or the check runs after a wallet.
  it('puts them in place for the new application only, before any wallet and before any page', () => {
    const ensure = launcher.indexOf('await ensureProvingParameters(');
    expect(ensure).toBeGreaterThan(-1);
    expect(launcher.slice(launcher.lastIndexOf('if (', ensure), ensure)).toMatch(/if \(chosen\.page === 'web'\) \{/);
    expect(ensure).toBeLessThan(launcher.indexOf('bringUpWallet('));
    expect(ensure).toBeLessThan(launcher.indexOf('startThePages('));
    expect(launcher).toMatch(/if \(!parametersInPlace\)\s*line\(/);
    /* RED WHEN: the warning's trigger is never set from what was found, so it can never print. */
    const block = launcher.slice(launcher.indexOf("if (chosen.page === 'web') {"), launcher.indexOf('bringUpWallet('));
    expect(block).toMatch(/parametersInPlace = said\.inPlace;/);
  });
});

describe('ready means every page answers', () => {
  const labels = ['the application', 'the wallet'];
  const so = (over: Partial<PagesSoFar>) => ({
    labels,
    answered: [],
    ended: [],
    waitedMs: 0,
    ...over
  });

  /* RED WHEN: the launcher can be ready while a page it started has not answered. */
  it('is ready only when every page answered, and waits while one has not', () => {
    expect(pagesVerdict(so({ answered: labels }))).toEqual({ ready: true });
    expect(pagesVerdict(so({ answered: ['the application'], waitedMs: 5_000 }))).toEqual({ wait: true });
  });

  /* RED WHEN: a page whose process ended is waited on, or reported ready because it had answered once, or not named. */
  it('refuses the moment a page ends, naming it and how, even one that had answered', () => {
    const v = pagesVerdict(so({ answered: labels, ended: [{ label: 'the wallet', code: 1, signal: null }] }));
    expect(v).toEqual({
      refusal: expect.stringMatching(
        /^the wallet stopped \(exit 1\), so nothing was offered as ready\. What resolves it: /
      )
    });
    expect(pagesVerdict(so({ ended: [{ label: 'the application', code: null, signal: 'SIGKILL' }] }))).toEqual({
      refusal: expect.stringContaining('the application stopped (signal SIGKILL)')
    });
  });

  /* RED WHEN: the wait never ends, or ends without naming the page that never answered. */
  it('gives up at the limit, naming what never answered', () => {
    const v = pagesVerdict(so({ answered: ['the application'], waitedMs: PAGES_START_WITHIN_MS }));
    expect(v).toEqual({
      refusal: expect.stringMatching(/^the wallet did not answer within 180 seconds of being started/)
    });
  });

  /* RED WHEN: the launcher starts its pages without first asking whether something already serves there, or prints READY before it has waited for them. */
  it('the launcher asks what already serves, starts its pages, waits for them, and only then says READY', () => {
    const launcher = readFileSync(join(ROOT, 'scripts', 'serve-with-wallets.ts'), 'utf8');
    const asked = launcher.indexOf(
      'const taken = await somethingAlreadyServes(plan.starts, answersAt);\n  if (taken) throw new Error(taken);'
    );
    const start = launcher.indexOf('const started = startThePages(ROOT, plan.starts, ');
    const wait = launcher.indexOf('await waitForThePages({ starts: plan.starts, started, answersAt });');
    expect(asked).toBeGreaterThan(-1);
    expect(start).toBeGreaterThan(asked);
    expect(wait).toBeGreaterThan(start);
    expect(launcher.indexOf('READY.')).toBeGreaterThan(wait);
    /* A page counts as answering only on a success status. */
    expect(launcher).toMatch(
      /async function answersAt\(origin: string\): Promise<boolean> \{\n {2}try \{\n {4}const r = await fetch\(`\$\{origin\}\/`, \{ signal: AbortSignal\.timeout\(2000\) \}\);\n {4}await r\.body\?\.cancel\(\);\n {4}return r\.ok;/
    );
  });
});

describe('the wait itself, driven', () => {
  const STARTS = [
    { label: 'the application', origin: 'http://a' },
    { label: 'the wallet', origin: 'http://w' }
  ];
  /** A clock the wait moves forward itself, one second per pause, and a pause that takes no time. */
  const clock = () => {
    let t = 0;
    return {
      now: () => t,
      pause: async (ms: number) => {
        t += ms;
      }
    };
  };
  const kids = () => [new EventEmitter(), new EventEmitter()];

  /* RED WHEN: something answering where a page is about to be served is not refused, or is not named. */
  it("refuses before starting anything when something already answers at a page's origin", async () => {
    expect(await somethingAlreadyServes(STARTS, async () => false)).toBeNull();
    const r = await somethingAlreadyServes(STARTS, async (o) => o === 'http://w');
    expect(r).toMatch(
      /^something is already serving at http:\/\/w \(the wallet\), before this script started its own page there/
    );
  });

  /* RED WHEN: the wait returns before every origin has answered, or returns on the first pass it saw them all. */
  it('returns only once every origin has answered on two passes running', async () => {
    const c = clock();
    const asked: string[] = [];
    let passes = 0;
    await waitForThePages({
      starts: STARTS,
      started: kids(),
      ...c,
      answersAt: async (o) => {
        asked.push(o);
        if (o === 'http://w') passes += 1;
        return o === 'http://a' || passes >= 3;
      }
    });
    expect(passes).toBe(3);
    expect(c.now()).toBe(3000);
  });

  /* RED WHEN: a response that is not a success is counted as the page serving. */
  it('keeps waiting while an origin answers only with a failure, then refuses at the limit naming it', async () => {
    const c = clock();
    await expect(
      waitForThePages({
        starts: STARTS,
        started: kids(),
        ...c,
        limitMs: 5000,
        answersAt: async (o) => o === 'http://a'
      })
    ).rejects.toThrow(/^the wallet did not answer within 5 seconds/);
  });

  /* RED WHEN: a page that ends is waited on, or the wrong page is named as the one that ended. */
  it('refuses as soon as a started page ends, naming that page', async () => {
    const c = clock();
    const started = kids();
    let n = 0;
    await expect(
      waitForThePages({
        starts: STARTS,
        started,
        ...c,
        answersAt: async () => {
          n += 1;
          if (n === 3) started[1]!.emit('exit', 1, null);
          return false;
        }
      })
    ).rejects.toThrow(/^the wallet stopped \(exit 1\)/);
  });

  /* RED WHEN: a page that answers and then dies straight away - between the pass that saw every page and the next - is reported ready. */
  it('does not report ready a page that answered and then ended', async () => {
    const c = clock();
    const started = kids();
    let ended = false;
    const pause = async (ms: number) => {
      await c.pause(ms);
      if (!ended) {
        ended = true;
        started[0]!.emit('exit', null, 'SIGTERM');
      }
    };
    await expect(
      waitForThePages({ starts: STARTS, started, now: c.now, pause, answersAt: async () => true })
    ).rejects.toThrow(/^the application stopped \(signal SIGTERM\)/);
  });
});

describe("the launcher's console shows no project token", () => {
  const TOKEN = 'SECRET123';
  const LEVELS = ['log', 'info', 'warn', 'error', 'debug'] as const;
  const fake = () => {
    const seen: unknown[][] = [];
    const seenAt =
      (level: (typeof LEVELS)[number]) =>
      (...parts: unknown[]): void => {
        seen.push([level, ...parts]);
      };
    const target: Pick<Console, (typeof LEVELS)[number]> = {
      log: seenAt('log'),
      info: seenAt('info'),
      warn: seenAt('warn'),
      error: seenAt('error'),
      debug: seenAt('debug')
    };
    return { seen, target };
  };

  it('rewrites every address in a string or an error stack at every level, and passes other values on as they are', () => {
    const { seen, target } = fake();
    showNoTokenInTheConsole(target);
    const object = { says: 'an object is printed as it is' };
    for (const level of LEVELS)
      target[level](`disconnected from wss://node.example.org/ws?project_id=${TOKEN}.`, 7, object);
    const e = new Error(`could not reach https://idx.example.org/api?project_id=${TOKEN}`);
    target.error(e);
    /* RED WHEN: the node library's own disconnect line prints the node address with its query on the service's console. */
    expect(JSON.stringify(seen)).not.toContain(TOKEN);
    expect(seen[0]).toEqual(['log', 'disconnected from wss://node.example.org/ws.', 7, object]);
    expect(seen.map((one) => one[0])).toEqual([...LEVELS, 'error']);
    expect(String(seen[5]![1])).toContain('https://idx.example.org/api');
  });

  // RED WHEN: a caller's own rule for a token outside any address is not run on what the console prints.
  it("runs a caller's own rule after the addresses are shown, for a token outside any address", () => {
    const { seen, target } = fake();
    showNoTokenInTheConsole(target, (text) => text.split(TOKEN).join('<project token>'));
    target.warn(`the library said ${TOKEN} on its own`);
    expect(seen[0]).toEqual(['warn', 'the library said <project token> on its own']);
  });

  it('is done by the launcher before it prints or starts anything', () => {
    const launcher = readFileSync(join(ROOT, 'scripts', 'serve-with-wallets.ts'), 'utf8').replace(
      /\/\*[\s\S]*?\*\//g,
      ''
    );
    const at = launcher.indexOf('showNoTokenInTheConsole(console);');
    /* RED WHEN: the launcher never wraps its console, or wraps it after it has started something that prints. */
    expect(at, 'the launcher does not wrap its console').toBeGreaterThan(-1);
    expect(at).toBeLessThan(launcher.indexOf('stopEverythingOnExit();'));
  });
});
