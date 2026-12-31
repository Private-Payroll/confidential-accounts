// @vitest-environment jsdom
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { shieldedToken } from '@midnightntwrk/ledger-v9';
import { TEST_MNEMONIC } from '@midnightntwrk/testkit-js';
import { DefaultForkSchedule, NoOpTransactionHistoryStorage } from '@midnightntwrk/wallet-sdk';
import { ShieldedWallet } from '@midnightntwrk/wallet-sdk/shielded';
import { MidnightBech32m } from '@midnightntwrk/wallet-sdk-address-format';
import { Buffer as PolyfillBuffer } from 'buffer/';
import type { Identity, Secret } from 'midnight-identity';
import { addressFor, identityFromSecret, identityFromWords, newSecret, secretFromWords } from 'midnight-identity';
import { networkRecord } from 'vaults-core/core/networks.js';
import { beforeEach, describe, expect, it } from 'vitest';

import { mentionsViewingKey, VIEWING_KEY_FIELD } from '../../scripts/viewing-key-tripwire.mjs';
import { WALLET_ACCOUNTS } from '../accounts/subwallets.js';
import { INDEXER_HOST, INDEXER_HTTP_URL, INDEXER_WS_URL, NETWORK } from '../config.js';
import { Home } from '../screens/home.js';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '../testing/render.js';
import { aFreshBrowser } from '../testing/wallets-here.js';
import { dustFromSpecks, exactSpecks, exactStars, nightFromStars } from './amount.js';
import { walletFor, walletRestoredFrom } from './balance.js';
import type { BalanceEngines } from './balance-context.js';
import { BalanceEnginesContext, SavedFigureContext } from './balance-context.js';
import { syncedFrom } from './balance-engines.js';
import type { BalanceEngine, BalanceState } from './balance-state.js';
import { shortColour, smallestUnits } from './shielded-tokens.js';

(globalThis as { Buffer?: unknown }).Buffer = PolyfillBuffer;

const bech32Of = async (wallet: Awaited<ReturnType<typeof walletFor>>): Promise<string> => {
  const address = await wallet.getAddress();
  return MidnightBech32m.encode(NETWORK, address).asString();
};

describe('the right door, the address-agreement test', () => {
  const ours: Identity = identityFromWords(TEST_MNEMONIC);

  it('the synced wallet IS the displayed wallet, for the main wallet and the slots', async () => {
    for (const account of [0, 1, 10]) {
      const wallet = await walletFor(ours, account);
      const fromWallet = await bech32Of(wallet);
      await wallet.stop().catch(() => undefined);
      expect(fromWallet).toBe(addressFor(ours.moneyAt(account).zswap, NETWORK).bech32);
    }
  }, 60_000);

  it('the wrong door is a DIFFERENT wallet — demonstrated, not described', async () => {
    /* The secret itself, with no derivation, makes a working wallet that no screen here has ever shown. */
    const secret: Secret = secretFromWords(TEST_MNEMONIC);
    const wrong = ShieldedWallet({
      networkId: NETWORK,
      indexerClientConnection: {
        indexerHttpUrl: INDEXER_HTTP_URL,
        indexerWsUrl: INDEXER_WS_URL
      },
      txHistoryStorage: new NoOpTransactionHistoryStorage(),
      forks: DefaultForkSchedule
    }).startWithSeed(secret);
    const fromWrongDoor = await bech32Of(await wrong);
    await (await wrong).stop().catch(() => undefined);
    for (const account of WALLET_ACCOUNTS) {
      expect(fromWrongDoor).not.toBe(addressFor(ours.moneyAt(account).zswap, NETWORK).bech32);
    }
  }, 60_000);

  it('refuses a slot the picker does not offer', async () => {
    await expect(walletFor(ours, 11)).rejects.toThrow(/not a wallet/);
  });
});

describe("the wallet reads the indexer of the network it is built for, from that network's record", () => {
  it('one named constant, and the indexer answers for exactly that network', () => {
    /* RED WHEN the wallet's indexer is written anywhere but the network's
     * record, or is another network's. */
    const recorded = networkRecord(NETWORK).endpoints!;
    expect(new URL(INDEXER_HTTP_URL).protocol).toBe('https:');
    expect(new URL(INDEXER_HTTP_URL).host).toBe(new URL(recorded.indexer).host);
    expect(new URL(INDEXER_HTTP_URL).pathname).toBe(new URL(recorded.indexer).pathname);
    expect(new URL(INDEXER_WS_URL).protocol).toBe('wss:');
    expect(new URL(INDEXER_WS_URL).host).toBe(new URL(recorded.indexerWs).host);
    expect(new URL(INDEXER_WS_URL).pathname).toBe(new URL(recorded.indexerWs).pathname);
    expect(INDEXER_HOST).toBe(new URL(recorded.indexer).host);
  });

  it('every address the wallet shows carries the network in the string', () => {
    const secret = newSecret();
    expect(addressFor(identityFromSecret(secret).money.zswap, NETWORK).bech32).toMatch(
      new RegExp(`^mn_shield-addr_${NETWORK}1`)
    );
  });
});

describe('the viewing key never enters this repository’s CODE', () => {
  /* The browser drive records every request a real browser sends. This is for the other way in: somebody writing the call here. */

  /* Line comments only where no ':' or quote stands before them, so an address inside a string survives. */
  const stripComments = (source: string): string =>
    source.replace(/\/\*[\s\S]*?\*\//gu, '').replace(/(^|[^:'"`\\])\/\/.*$/gmu, '$1');

  const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');

  /* The trees this product's source is in. Naming them needs no list of folders to skip, and such a list hides what it names. */
  const SOURCE_TREES = ['packages/identity/src', 'packages/identity/scripts', 'apps/wallet'] as const;

  /* Every extension source is written in. `.d.mts` ends in `.mts` and not in `.ts`. */
  const SOURCE_EXTENSIONS = /\.(ts|tsx|mts|mjs)$/;

  /* The one path outside the scan, resolved once, compared as a whole. */
  const TRIPWIRE_TRIGGER = path.join(REPO, 'apps', 'wallet', 'scripts', 'viewing-key-tripwire.mjs');

  /** Every source file under the named trees, as paths relative to `root`. */
  const sourceFilesUnder = (root: string, trees: readonly string[]): string[] => {
    const found: string[] = [];
    const walk = (dir: string): void => {
      let names: string[];
      try {
        names = readdirSync(dir);
      } catch {
        return;
      }
      for (const name of names) {
        const full = path.join(dir, name);
        if (statSync(full).isDirectory()) {
          walk(full);
          continue;
        }
        if (!SOURCE_EXTENSIONS.test(name)) continue;
        found.push(path.relative(root, full));
      }
    };
    for (const tree of trees) walk(path.join(root, tree));
    return found.sort();
  };

  const offendersUnder = (root: string, trees: readonly string[], skip: string): string[] =>
    sourceFilesUnder(root, trees).filter(
      (rel) =>
        path.join(root, rel) !== skip && mentionsViewingKey(stripComments(readFileSync(path.join(root, rel), 'utf8')))
    );

  it('stripped of comments, NO source file spells the field — the one that holds it is skipped by path', () => {
    expect(offendersUnder(REPO, SOURCE_TREES, TRIPWIRE_TRIGGER)).toEqual([]);
  });

  it('AND THE SCAN IS ALIVE: it reaches every tree and every extension source is written in', () => {
    /* A scan that opened nothing also finds nobody, so what it must have opened is checked first. */
    const seen = sourceFilesUnder(REPO, SOURCE_TREES);
    /* Every tree and every extension, and not a list of files, which another copy of the repository need not have. */
    expect(seen).toContain(path.join('apps', 'wallet', 'src', 'chain', 'balance.ts'));
    expect(seen).toContain(path.join('apps', 'wallet', 'src', 'chain', 'balance.test.tsx'));
    for (const ext of ['.ts', '.tsx', '.mjs', '.d.mts']) {
      expect(seen.filter((f) => f.endsWith(ext)).length, `no ${ext} source was scanned`).toBeGreaterThan(0);
    }
    for (const tree of SOURCE_TREES) {
      expect(seen.filter((f) => f.startsWith(tree)).length, `the scan did not reach ${tree}`).toBeGreaterThan(0);
    }
    /* One named file inside a subfolder: a walk that never went down would still find enough files in each tree. */
    expect(seen).toContain(path.join('apps', 'wallet', 'scripts', 'viewing-key-tripwire.mjs'));
  });

  it('AND IT STILL CATCHES ONE: a decoy file naming the field is found, in either tree', () => {
    /* Built outside the repository: without it, all of the above passes on a scan that has stopped looking. */
    /* The decoys go in through `SOURCE_TREES`, so that the control follows the scan when a tree moves. */
    const root = mkdtempSync(path.join(tmpdir(), 'tripwire-'));
    const [LIB_SRC, , APP] = SOURCE_TREES;
    for (const tree of SOURCE_TREES) mkdirSync(path.join(root, tree), { recursive: true });
    mkdirSync(path.join(root, APP, 'scripts'), { recursive: true });
    writeFileSync(path.join(root, APP, 'clean.ts'), 'export const a = 1;\n');
    writeFileSync(
      path.join(root, APP, 'documented.ts'),
      `/* ${VIEWING_KEY_FIELD} is what this must never send */\nexport const b = 2;\n`
    );
    writeFileSync(path.join(root, APP, 'leaks.ts'), `export const q = { ${VIEWING_KEY_FIELD}: 'x' };\n`);
    writeFileSync(path.join(root, APP, 'scripts', 'leaks.mjs'), `export const q = { ${VIEWING_KEY_FIELD}: 'x' };\n`);
    writeFileSync(
      path.join(root, APP, 'scripts', 'leaks.d.mts'),
      `export declare const q: { ${VIEWING_KEY_FIELD}: string };\n`
    );
    /* And one in the library half, so a control that only ever reaches the
     * application would be red rather than quietly narrower. */
    writeFileSync(path.join(root, LIB_SRC, 'leaks.ts'), `export const q = { ${VIEWING_KEY_FIELD}: 'x' };\n`);

    expect(offendersUnder(root, SOURCE_TREES, path.join(root, 'nothing-is-skipped'))).toEqual([
      path.join(APP, 'leaks.ts'),
      path.join(APP, 'scripts', 'leaks.d.mts'),
      path.join(APP, 'scripts', 'leaks.mjs'),
      path.join(LIB_SRC, 'leaks.ts')
    ]);
  });

  it('the skip is one exact path, so a second file of the same NAME is still caught', () => {
    /* The one file is skipped by its whole path: by name alone, another file so called would be sheltered anywhere. */
    const root = mkdtempSync(path.join(tmpdir(), 'tripwire-'));
    const APP = SOURCE_TREES[2];
    mkdirSync(path.join(root, APP, 'scripts', 'nested'), { recursive: true });
    const real = path.join(root, APP, 'scripts', 'viewing-key-tripwire.mjs');
    const impostor = path.join(root, APP, 'scripts', 'nested', 'viewing-key-tripwire.mjs');
    writeFileSync(real, `export const F = '${VIEWING_KEY_FIELD}';\n`);
    writeFileSync(impostor, `export const F = '${VIEWING_KEY_FIELD}';\n`);

    expect(offendersUnder(root, SOURCE_TREES, real)).toEqual([
      path.join(APP, 'scripts', 'nested', 'viewing-key-tripwire.mjs')
    ]);
  });

  it('THE FIELD IS THE INDEXER’S OWN — measured against its schema, not against itself', () => {
    /* The name is read from the SDK's own code: compared with our own constant, a renamed constant would still pass. */
    const connect = path.join(
      REPO,
      'node_modules',
      '@midnightntwrk',
      'wallet-sdk-indexer-client',
      'dist',
      'graphql',
      'queries',
      'Connect.js'
    );
    expect(
      existsSync(connect),
      'the indexer client is not installed, so whether the tripwire ' + 'names the real field is unknown'
    ).toBe(true);
    const schema = readFileSync(connect, 'utf8');
    expect(schema).toContain(`${VIEWING_KEY_FIELD}: ViewingKey!`);
    expect(schema).toContain(`connect(${VIEWING_KEY_FIELD}:`);

    expect(typeof VIEWING_KEY_FIELD).toBe('string');
    expect(VIEWING_KEY_FIELD.length).toBeGreaterThan(6);
    /* And the file that holds it holds it ONCE as a value, so the two ends
     * cannot drift against each other either. */
    const trigger = readFileSync(TRIPWIRE_TRIGGER, 'utf8');
    expect(trigger).toContain(`'${VIEWING_KEY_FIELD}'`);
    expect(stripComments(trigger).split(VIEWING_KEY_FIELD).length - 1).toBe(1);
  });

  it('AND THE SKIPPED FILE CANNOT ITSELF BE WHERE THE CALL IS WRITTEN', () => {
    /* The one file outside the scan is where the call could be written, so what it holds is checked by itself. */
    const trigger = readFileSync(TRIPWIRE_TRIGGER, 'utf8');
    const code = stripComments(trigger);
    expect(code).not.toMatch(/\bimport\b/u);
    expect(code).not.toMatch(/\brequire\b/u);
    for (const reach of [
      'fetch',
      'XMLHttpRequest',
      'WebSocket',
      'http',
      'https',
      'URL',
      'axios',
      'process',
      'eval',
      'Function('
    ]) {
      expect(code.includes(reach), `the skipped file names \`${reach}\``).toBe(false);
    }
    /* And it exports exactly the two things both ends read from it. */
    expect([...code.matchAll(/export\s+(?:const|function)\s+(\w+)/gu)].map((m) => m[1]).sort()).toEqual([
      'VIEWING_KEY_FIELD',
      'mentionsViewingKey'
    ]);
  });

  it('mentions are a string question: absent bodies are not hits', () => {
    /* A request often has no body, and a scanner that took none for a mention would fail every run. */
    expect(mentionsViewingKey(`{"${VIEWING_KEY_FIELD}":"x"}`)).toBe(true);
    expect(mentionsViewingKey('{"address":"x"}')).toBe(false);
    expect(mentionsViewingKey(undefined)).toBe(false);
    expect(mentionsViewingKey(null)).toBe(false);
    expect(mentionsViewingKey('')).toBe(false);
  });

  it('the stripper keeps code and drops commentary — proved on the shapes that matter', () => {
    expect(stripComments(`/* ${VIEWING_KEY_FIELD} documented */ const a = 1;`)).not.toContain(VIEWING_KEY_FIELD);
    expect(stripComments(`// ${VIEWING_KEY_FIELD} noted\nconst a = 1;`)).not.toContain(VIEWING_KEY_FIELD);
    expect(stripComments(`const leak = '${VIEWING_KEY_FIELD}';`)).toContain(VIEWING_KEY_FIELD);
    /* A URL is not a comment. */
    expect(stripComments(`const u = 'https://x/${VIEWING_KEY_FIELD}';`)).toContain(VIEWING_KEY_FIELD);
  });
});

interface FakeEngine {
  readonly engine: BalanceEngine;
  readonly calls: { account: number }[];
  readonly stops: number[];
  emit(state: BalanceState): void;
}

function fakeEngine(): FakeEngine {
  const calls: { account: number }[] = [];
  const stops: number[] = [];
  let onState: ((s: BalanceState) => void) | null = null;
  return {
    calls,
    stops,
    engine: (_identity, account, tell) => {
      calls.push({ account });
      onState = tell;
      const mine = calls.length;
      return () => stops.push(mine);
    },
    emit: (state) => {
      act(() => {
        onState?.(state);
      });
    }
  };
}

/* An engine that never answers — the truthful stand-in for the side a test
 * is not exercising, since the real ones say nothing until asked either. */
const inert: BalanceEngine = () => () => undefined;

function renderHome(secret: Secret, engines: Partial<BalanceEngines>): ReturnType<typeof render> {
  return render(
    <BalanceEnginesContext.Provider value={{ shielded: inert, unshielded: inert, dust: inert, ...engines }}>
      <Home identity={identityFromSecret(secret)} secret={secret} />
    </BalanceEnginesContext.Provider>
  );
}

/* ANY number on the card — for the "never show a number" assertions, which
 * must hold across both lines, not just the one under test. */
const bigBalance = (container: HTMLElement): string | null =>
  container.querySelector('.balance-big')?.textContent ?? null;

const bigBalanceOf = (container: HTMLElement, kind: 'shielded' | 'unshielded'): string | null =>
  container.querySelector(`[data-kind="${kind}"] .balance-big`)?.textContent ?? null;

beforeEach(async () => {
  cleanup();
  await aFreshBrowser();
});

describe('zero and “I do not know” are different sentences', () => {
  it('nothing is asked and nothing leaves until the button is pressed', () => {
    const shielded = fakeEngine();
    const unshielded = fakeEngine();
    const { container } = renderHome(newSecret(), {
      shielded: shielded.engine,
      unshielded: unshielded.engine
    });
    expect(screen.getByText(/Not asked yet/)).toBeTruthy();
    expect(screen.getByText(/Nothing is sent until you press/)).toBeTruthy();
    expect(shielded.calls).toHaveLength(0);
    expect(unshielded.calls).toHaveLength(0);
    expect(bigBalance(container)).toBeNull();
  });

  it('the press starts ALL THREE engines, on the OPEN wallet, not account 0 by habit', () => {
    const shielded = fakeEngine();
    const unshielded = fakeEngine();
    const dust = fakeEngine();
    renderHome(newSecret(), {
      shielded: shielded.engine,
      unshielded: unshielded.engine,
      dust: dust.engine
    });
    /* Switch to subwallet 2, then check. */
    fireEvent.click(screen.getByText('Switch wallet'));
    fireEvent.click(document.querySelector('[data-wallet-row][data-account="2"]')!);
    fireEvent.click(screen.getByText('Check the balance'));
    /* One press, three engines, the SAME account — a sync of a
     * different slot would read a different wallet's money onto this card. */
    expect(shielded.calls).toEqual([{ account: 2 }]);
    expect(unshielded.calls).toEqual([{ account: 2 }]);
    expect(dust.calls).toEqual([{ account: 2 }]);
  });

  it('connecting and syncing never show a number', () => {
    const fake = fakeEngine();
    const { container } = renderHome(newSecret(), { shielded: fake.engine });
    fireEvent.click(screen.getByText('Check the balance'));

    fake.emit({ name: 'connecting' });
    expect(screen.getByText(/this is a wait, not a zero/)).toBeTruthy();
    expect(bigBalance(container)).toBeNull();

    fake.emit({ name: 'syncing', applied: 5n, highest: 9n });
    expect(screen.getByText(/No number until the wallet has seen them all/)).toBeTruthy();
    expect(bigBalance(container)).toBeNull();
  });

  it('a failure says it is NOT a zero, and offers the retry', () => {
    const fake = fakeEngine();
    const { container } = renderHome(newSecret(), { shielded: fake.engine });
    fireEvent.click(screen.getByText('Check the balance'));
    fake.emit({ name: 'failed', message: 'socket refused' });

    expect(screen.getByText(/socket refused/)).toBeTruthy();
    expect(screen.getByText(/not a zero/)).toBeTruthy();
    expect(bigBalance(container)).toBeNull();

    fireEvent.click(screen.getByText('Try again'));
    expect(fake.calls).toHaveLength(2);
    /* The retry stopped the first run before starting the second. */
    expect(fake.stops).toContain(1);
  });

  it('the number appears only when synced — in NIGHT, with the exact STARs beside it', () => {
    const fake = fakeEngine();
    const { container } = renderHome(newSecret(), { shielded: fake.engine });
    fireEvent.click(screen.getByText('Check the balance'));
    fake.emit({ name: 'synced', night: 1234567n, asOf: Date.now(), others: {} });

    /* divide by the atomic unit, say which token, keep the exact
     * figure available — never round. */
    expect(bigBalance(container)).toContain('1.234567');
    expect(bigBalance(container)).toContain('tNIGHT');
    expect(screen.getByText(/Exactly 1,234,567 STARs/)).toBeTruthy();
    expect(screen.getByText(/as of/)).toBeTruthy();
    expect(screen.getByText(/1 NIGHT = 1,000,000 STARs/)).toBeTruthy();
    /* RED WHEN: the note dates its figure or names one network, which would be false on any other. */
    expect(screen.getByText(/1 NIGHT = 1,000,000 STARs/).textContent).not.toMatch(/measured|stagenet|19 Aug/i);
    expect(screen.queryByText(/assumption still riding/)).toBeNull();
    /* The number sits under the wallet's own name. */
    const card = container.querySelector('.balance-big')?.closest('[data-hero]');
    expect(card?.querySelector('.wallet-owner strong')?.textContent).toBe('Main wallet');
  });

  it('each side has its own line, and one side answering never invents the other', () => {
    const shielded = fakeEngine();
    const unshielded = fakeEngine();
    const { container } = renderHome(newSecret(), {
      shielded: shielded.engine,
      unshielded: unshielded.engine
    });
    fireEvent.click(screen.getByText('Check the balance'));
    /* The faucet's 5000 tNIGHT arriving unshielded: 5,000,000,000 STARs. */
    unshielded.emit({ name: 'synced', night: 5_000_000_000n, asOf: Date.now(), others: {} });
    expect(bigBalanceOf(container, 'unshielded')).toContain('5000');
    expect(bigBalanceOf(container, 'unshielded')).toContain('tNIGHT');
    expect(screen.getByText(/Exactly 5,000,000,000 STARs/)).toBeTruthy();
    /* The shielded side has NOT answered — no number may appear there. */
    expect(bigBalanceOf(container, 'shielded')).toBeNull();
    shielded.emit({ name: 'synced', night: 1_000_000n, asOf: Date.now(), others: {} });
    expect(bigBalanceOf(container, 'shielded')).toContain('1');
    /* And the lines say which is which, on the card itself. */
    expect(screen.getByText(/Unshielded NIGHT: ordinary transfers, the faucet/)).toBeTruthy();
    expect(screen.getByText(/Shielded: private payments/)).toBeTruthy();
  });

  it('the DUST line renders in its OWN unit, and its zero says what it is', () => {
    const dust = fakeEngine();
    const { container } = renderHome(newSecret(), { dust: dust.engine });
    fireEvent.click(screen.getByText('Check the balance'));

    /* Half a DUST. SPECKs sent through NIGHT's divider would print a nonsense number. */
    dust.emit({ name: 'synced', night: 500_000_000_000_000n, asOf: Date.now(), others: {} });
    const line = container.querySelector('[data-kind="dust"] .balance-big');
    expect(line?.textContent).toContain('0.5');
    expect(line?.textContent).toContain('tDUST');
    expect(screen.getByText(/Exactly 500,000,000,000,000 SPECKs/)).toBeTruthy();

    /* A real zero says why: DUST is made by registered NIGHT, and none is registered. */
    dust.emit({ name: 'synced', night: 0n, asOf: Date.now(), others: {} });
    expect(container.querySelector('[data-kind="dust"] .balance-big')?.textContent).toContain('0');
    expect(screen.getByText(/A real zero, not an unknown/)).toBeTruthy();
    expect(screen.getByText(/registered none yet/)).toBeTruthy();
    expect(screen.getByText(/Without DUST no fee can be paid/)).toBeTruthy();
  });

  it('switching wallets stops BOTH syncs and returns to the honest idle state', () => {
    const fake = fakeEngine();
    const unshielded = fakeEngine();
    const { container } = renderHome(newSecret(), {
      shielded: fake.engine,
      unshielded: unshielded.engine
    });
    fireEvent.click(screen.getByText('Check the balance'));
    fake.emit({ name: 'synced', night: 42n, asOf: Date.now(), others: {} });
    expect(bigBalance(container)).toContain('0.000042');

    fireEvent.click(screen.getByText('Switch wallet'));
    fireEvent.click(document.querySelector('[data-wallet-row][data-account="2"]')!);

    /* Both of the old wallet's engines are stopped, and no number survives
     * onto the new wallet's card. */
    expect(fake.stops).toContain(1);
    expect(unshielded.stops).toContain(1);
    expect(bigBalance(container)).toBeNull();
    expect(screen.getByText(/Not asked yet/)).toBeTruthy();
  });
});

describe('a NIGHT figure is exact or it is not shown', () => {
  it('divides by the atomic unit and never rounds', () => {
    expect(nightFromStars(0n)).toBe('0');
    expect(nightFromStars(1n)).toBe('0.000001');
    expect(nightFromStars(1_000_000n)).toBe('1');
    expect(nightFromStars(1_234_567n)).toBe('1.234567');
    expect(nightFromStars(2_500_000n)).toBe('2.5');
    expect(nightFromStars(1_234_567_890_123n)).toBe('1234567.890123');
  });

  it('keeps the exact smallest-unit figure available — the both-ends habit for amounts', () => {
    expect(exactStars(1_234_567n)).toBe('1,234,567 STARs');
    expect(exactStars(0n)).toBe('0 STARs');
  });

  it('divides DUST by ITS atomic unit — fifteen decimals, never six — measured', () => {
    /* The millionfold trap, squared: DUST has fifteen decimals, and running
     * SPECKs through the NIGHT divider would overstate a balance by 10^9. */
    expect(dustFromSpecks(0n)).toBe('0');
    expect(dustFromSpecks(1n)).toBe('0.000000000000001');
    expect(dustFromSpecks(1_000_000_000_000_000n)).toBe('1');
    expect(dustFromSpecks(500_000_000_000_000n)).toBe('0.5');
    expect(dustFromSpecks(1_234_500_000_000_000_000n)).toBe('1234.5');
    expect(exactSpecks(1_234_567n)).toBe('1,234,567 SPECKs');
    expect(exactSpecks(0n)).toBe('0 SPECKs');
  });
});

describe('a private part opened from what was saved', () => {
  it('is the wallet the address card shows', async () => {
    const ours = identityFromWords(TEST_MNEMONIC);
    const cold = await walletFor(ours, 2);
    const serialized = await cold.serializeState();
    await cold.stop().catch(() => undefined);
    const restored = walletRestoredFrom(serialized);
    const fromRestored = await bech32Of(restored);
    await restored.stop().catch(() => undefined);
    expect(fromRestored).toBe(addressFor(ours.moneyAt(2).zswap, NETWORK).bech32);
  }, 60_000);
});

/** Home over figures saved for these accounts, and over nothing for the rest. */
function homeOver(saved: Readonly<Record<number, { night: bigint; asOf?: number; others?: Record<string, bigint> }>>) {
  const secret = newSecret();
  const savedFigure = async (_: Identity, account: number) => {
    const figure = saved[account];
    return figure === undefined
      ? null
      : {
          shielded: { night: figure.night, asOf: figure.asOf ?? Date.now(), others: figure.others ?? {} },
          unshielded: null
        };
  };
  return render(
    <SavedFigureContext.Provider value={savedFigure}>
      <BalanceEnginesContext.Provider value={{ shielded: inert, unshielded: inert, dust: inert }}>
        <Home identity={identityFromSecret(secret)} secret={secret} />
      </BalanceEnginesContext.Provider>
    </SavedFigureContext.Provider>
  );
}

/** Home's every-wallet card -> the switcher, through the chevron. */
function openEveryWallet(): void {
  fireEvent.click(screen.getByLabelText('See every wallet'));
}

/** The switcher offers six up front; the rest are one press away, as they
 * were before this list carried balances. */
function revealEverySlot(): void {
  fireEvent.click(screen.getByText('Show every slot'));
}

describe('every wallet, honestly — decided, and the invisible-money answer', () => {
  it('all eleven are always listed; unknown wallets say so in warning words', async () => {
    const fake = fakeEngine();
    renderHome(newSecret(), { shielded: fake.engine });
    /* Home's own claim first: the sentence that says an unchecked slot can be
     * holding money is on the screen a person lands on, not behind a press. */
    await waitFor(() => expect(screen.getByText(/can be holding money nobody was told about/)).toBeTruthy());
    openEveryWallet();
    revealEverySlot();
    const listed = (): NodeListOf<Element> => document.querySelectorAll('[data-wallet-balance-row]');
    await waitFor(() => expect(listed()).toHaveLength(11));
    /* Only the dialog's rows: the preview behind it says the same of the wallets it shows. */
    const panel = document.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(within(panel).getAllByText('never checked')).toHaveLength(11);
    const accounts = [...listed()].map((row) => row.getAttribute('data-account'));
    expect(accounts).toEqual(['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', '10']);
  });

  it('a wallet with a saved figure shows its last number WITH ITS AGE, not as a fresh fact', async () => {
    homeOver({ 3: { night: 2_500_000n, asOf: new Date(2026, 7, 18, 9, 30).getTime() } });
    await waitFor(() => expect(screen.getByText(/2\.5 tNIGHT/)).toBeTruthy());
    /* A locale may write the date either way round, so its parts are checked. */
    const row = screen.getByText(/2\.5 tNIGHT, private ·/);
    expect(row.textContent).toContain('Aug');
    expect(row.textContent).toMatch(/9:30/);
  });

  it('the sweep checks every slot in turn through the engine — none skipped, none invented', async () => {
    /* An auto-engine that answers instantly: each wallet "holds" its
     * account number in Stars, so the rows can be told apart. */
    const calls: number[] = [];
    const auto: BalanceEngine = (_identity, account, tell) => {
      calls.push(account);
      tell({ name: 'synced', night: BigInt(account) * 1_000_000n, asOf: Date.now(), others: {} });
      return () => undefined;
    };
    const nothing: BalanceEngine = (_identity, _account, tell) => {
      tell({ name: 'synced', night: 0n, asOf: Date.now(), others: {} });
      return () => undefined;
    };
    renderHome(newSecret(), { shielded: nothing, unshielded: auto });
    openEveryWallet();
    revealEverySlot();
    await waitFor(() => expect(document.querySelectorAll('[data-wallet-balance-row]')).toHaveLength(11));
    fireEvent.click(screen.getByText('Check all 11 wallets'));
    await waitFor(() => expect(calls).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]));
    /* Neither the dialog nor the preview behind it. */
    await waitFor(() => expect(screen.queryAllByText('never checked')).toHaveLength(0));
    /* Subwallet 10's own number. The preview behind the dialog lists it too, so only the dialog is read. */
    const swept = document.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(within(swept).getByText(/10 tNIGHT/)).toBeTruthy();
    expect(screen.getByText(/for its public and its private money/)).toBeTruthy();

    /* RED WHEN: the preview is not told of the sweep's answers, and says it is checking for ever. */
    const preview = [...document.querySelectorAll('[data-wallet-preview-row]')];
    expect(preview.length).toBeGreaterThan(0);
    for (const row of preview) {
      expect(row.textContent, row.getAttribute('data-account') ?? '').toMatch(/tNIGHT(, public)? ·/);
    }
  });

  it('a funded slot outranks an empty one for a place in the preview', async () => {
    /* Account 9 holds money and is past the first three. Account 10 was checked and holds nothing. */
    homeOver({ 9: { night: 4_000_000n }, 10: { night: 0n } });
    const previewed = (): string[] =>
      [...document.querySelectorAll('[data-wallet-preview-row]')].map((row) => row.getAttribute('data-account') ?? '');
    /* The funded slot is IN, the checked-empty one is not, and the preview is
     * still three rows long. */
    await waitFor(() => expect(previewed()).toEqual(['0', '1', '9']));
  });

  it('and the preview GROWS rather than hiding money — five funded slots are five rows', async () => {
    homeOver(Object.fromEntries([2, 4, 6, 8, 10].map((account) => [account, { night: BigInt(account) * 1_000_000n }])));
    /* Three is a FLOOR. Ranking alone would still have hidden two of these
     * five, which is the rule happening through a layout decision. */
    await waitFor(() =>
      expect(
        [...document.querySelectorAll('[data-wallet-preview-row]')].map((row) => row.getAttribute('data-account'))
      ).toEqual(['2', '4', '6', '8', '10'])
    );
  });
});

describe('every private token the wallet holds, from the SDK to the screen', () => {
  /* A colour invented for the test. The wallet has no registry of token
   * names, so the only thing a screen can know about it is what is here. */
  const TOKEN = '7e'.repeat(32);
  const SECOND = '3c'.repeat(32);
  const NIGHT_RAW = shieldedToken().raw;

  const tokenLine = (container: HTMLElement, colour: string): Element | null =>
    container.querySelector(`[data-kind="shielded"] [data-token="${colour}"]`);

  it('the state a completed sync makes carries the whole map, NIGHT as itself', () => {
    const balances = { [NIGHT_RAW]: 1_234_567n, [TOKEN]: 5_000n, [SECOND]: 0n };
    const synced = syncedFrom('shielded', { balances, asOf: 42 });
    /* RED WHEN NIGHT is read from anything but its own key. */
    expect(synced.night).toBe(1_234_567n);
    /* RED WHEN the state goes back to one key and drops the rest, or keeps a
     * zero, or lists NIGHT a second time as "another token". */
    expect(synced.others).toEqual({ [TOKEN]: 5_000n });
    expect(synced.asOf).toBe(42);
  });

  it('1. a wallet holding NIGHT and another token shows both, each with its own amount', () => {
    const fake = fakeEngine();
    const { container } = renderHome(newSecret(), { shielded: fake.engine });
    fireEvent.click(screen.getByText('Check the balance'));
    fake.emit({ name: 'synced', night: 1_234_567n, asOf: Date.now(), others: { [TOKEN]: 5_000n } });
    /* RED WHEN NIGHT's figure is lost or taken from the other token. */
    expect(bigBalanceOf(container, 'shielded')).toContain('1.234567');
    expect(bigBalanceOf(container, 'shielded')).toContain('tNIGHT');
    /* RED WHEN the other token has no line, or its amount is divided, or it is
     * not named by its colour, short and whole. */
    const line = tokenLine(container, TOKEN);
    expect(line?.textContent).toContain(`${smallestUnits(5_000n)} of token`);
    /* Read as digits, so the check holds in every locale's grouping. */
    expect(line?.textContent?.split(' of token')[0]?.replace(/\D/gu, '')).toBe('5000');
    expect(line?.textContent).toContain(shortColour(TOKEN));
    expect(line?.textContent).toContain(TOKEN);
    expect(line?.textContent).not.toMatch(/tNIGHT|STARs/);
  });

  it("6. NIGHT's line is unchanged by other tokens beside it: same unit, same exact figure", () => {
    const lineOf = (others: Record<string, bigint> = {}): [string | null, string | null] => {
      cleanup();
      const fake = fakeEngine();
      const { container } = renderHome(newSecret(), { shielded: fake.engine });
      fireEvent.click(screen.getByText('Check the balance'));
      fake.emit({ name: 'synced', night: 1_234_567n, asOf: 1_700_000_000_000, others });
      const exact = [...container.querySelectorAll('[data-kind="shielded"] p')].find((p) =>
        /^Exactly /.test(p.textContent ?? '')
      );
      return [bigBalanceOf(container, 'shielded'), exact?.textContent ?? null];
    };
    const alone = lineOf();
    /* RED WHEN another token's amount changes NIGHT's big figure or its exact
     * line in any way. */
    expect(lineOf({ [TOKEN]: 5_000n, [SECOND]: 9n })).toEqual(alone);
    expect(alone[0]).toMatch(/^1\.234567 tNIGHT$/);
    expect(alone[1]).toMatch(/^Exactly 1,234,567 STARs, as of /);
  });

  it('2. a wallet holding only another token shows it, and the list counts it as holding money', async () => {
    const fake = fakeEngine();
    const { container } = renderHome(newSecret(), { shielded: fake.engine });
    fireEvent.click(screen.getByText('Check the balance'));
    fake.emit({ name: 'synced', night: 0n, asOf: Date.now(), others: { [TOKEN]: 5_000n } });
    /* RED WHEN a wallet with no NIGHT shows none of what it does hold. */
    expect(tokenLine(container, TOKEN)?.textContent).toContain(`${smallestUnits(5_000n)} of token`);
    cleanup();

    /* The list. Account 9 holds only the other token and cannot reach the
     * first three by slot order; account 10 is checked and holds nothing. */
    homeOver({ 9: { night: 0n, others: { [TOKEN]: 5_000n } }, 10: { night: 0n } });
    const previewed = (): string[] =>
      [...document.querySelectorAll('[data-wallet-preview-row]')].map((row) => row.getAttribute('data-account') ?? '');
    /* RED WHEN `holdsMoney` asks about NIGHT alone: 9 ranks as empty and the
     * preview is 0, 1, 2. */
    await waitFor(() => expect(previewed()).toEqual(['0', '1', '9']));
    const row9 = document.querySelector('[data-wallet-preview-row][data-account="9"]');
    /* RED WHEN the row drops the token it holds. */
    expect(row9?.querySelector(`[data-token="${TOKEN}"]`)?.textContent).toContain(
      `${smallestUnits(5_000n)} of token ${shortColour(TOKEN)}`
    );
  });

  it('2, live. a slot checked from the list shows the token it holds and ranks as holding money', async () => {
    /* The list's own check, not a saved checkpoint: each slot answers at
     * once, and only account 9 holds anything, and only the other token. */
    const auto: BalanceEngine = (_identity, account, tell) => {
      tell(
        account === 9
          ? { name: 'synced', night: 0n, asOf: Date.now(), others: { [TOKEN]: 5_000n } }
          : { name: 'synced', night: 0n, asOf: Date.now(), others: {} }
      );
      return () => undefined;
    };
    const nothing: BalanceEngine = (_identity, _account, tell) => {
      tell({ name: 'synced', night: 0n, asOf: Date.now(), others: {} });
      return () => undefined;
    };
    renderHome(newSecret(), { shielded: auto, unshielded: nothing });
    openEveryWallet();
    revealEverySlot();
    await waitFor(() => expect(document.querySelectorAll('[data-wallet-balance-row]')).toHaveLength(11));
    fireEvent.click(screen.getByText('Check all 11 wallets'));
    const panel = document.querySelector<HTMLElement>('[role="dialog"]')!;
    /* RED WHEN the live answer drops the other tokens on the way to the row. */
    await waitFor(() =>
      expect(
        panel.querySelector(`[data-wallet-balance-row][data-account="9"] [data-token="${TOKEN}"]`)?.textContent
      ).toContain(`${smallestUnits(5_000n)} of token`)
    );
    /* RED WHEN a live answer holding only another token ranks as empty. */
    await waitFor(() =>
      expect(
        [...document.querySelectorAll('[data-wallet-preview-row]')].map((row) => row.getAttribute('data-account'))
      ).toContain('9')
    );
  });

  it('3. a token the wallet holds none of is not shown as a zero line', () => {
    const fake = fakeEngine();
    const { container } = renderHome(newSecret(), { shielded: fake.engine });
    fireEvent.click(screen.getByText('Check the balance'));
    /* A recorded map with a zero in it, as a careless producer might hand over. */
    fake.emit({ name: 'synced', night: 3n, asOf: Date.now(), others: { [TOKEN]: 0n } });
    /* RED WHEN a zero amount earns a line. */
    expect(tokenLine(container, TOKEN)).toBeNull();
    expect(container.querySelectorAll('[data-kind="shielded"] [data-token]')).toHaveLength(0);
  });
});
