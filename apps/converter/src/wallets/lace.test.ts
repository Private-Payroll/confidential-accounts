/**
 * A conversion through Lace's connector: every way it can stop, and that it is paid once whatever the person presses
 * afterwards.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { ErrorCodes } from '@midnightntwrk/dapp-connector-api';
import { ZkArtifactFetchError } from '@midnightntwrk/midnight-js-types';
import { ZkArtifactIntegrityError } from '@midnightntwrk/midnight-js-utils';
import { NETWORK } from 'midnight-identity/network';
import { type TestBrowser, testBrowser } from 'midnight-identity/store/browser-store.test-support';
import type * as Library from 'native-token-converter';
import { converterOn, OpenRequests, send } from 'native-token-converter';
import { NIGHT } from 'vaults-core/core/assets.js';
import { INTENT_LIFETIME_MS, LANDS_BY_MARGIN_MS } from 'vaults-core/midnight/intent-lifetime.js';
import { servedPathsOf } from 'vaults-wallet/scripts/vendor-contract-keys.mjs';
import { converterFiles } from 'vaults-wallet/scripts/vendor-converter-keys.mjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { allKept, requestsAt } from '../kept.js';
import { laceError, LaceOnAChain, TOKEN } from '../testing/lace-on-a-chain.js';
import { converterKeysAt } from './lace.js';
import type { Conversion, PageWallet, Running, RunStep } from './wallet.js';

/* The library's own `send`. One test makes it fail in a way the library never should. */
vi.mock('native-token-converter', async (original) => {
  const library = await original<typeof Library>();
  return { ...library, send: vi.fn(library.send) };
});

const wanted = { way: 'in', token: TOKEN, amount: 60n } as const;
/** How long after its last try a payment may still land, by the wallet's own rule. */
const LIFE = INTENT_LIFETIME_MS + LANDS_BY_MARGIN_MS;

let lace: LaceOnAChain;
let browser: TestBrowser;
let steps: RunStep[];
const running: Running = { step: (step) => void steps.push(step), begun: () => undefined };
beforeEach(() => {
  browser = testBrowser();
  vi.stubGlobal('indexedDB', browser.factory);
  lace = new LaceOnAChain();
  steps = [];
});

async function connected(): Promise<PageWallet> {
  const tab = lace.tab();
  expect(await tab.connect()).toMatchObject({ of: 'connected' });
  return tab;
}
/** Starts one payment, which this browser then keeps. */
async function started(tab: PageWallet) {
  const { conversion, end } = await tab.convert(wanted, running);
  if (conversion === null) throw new Error(`nothing was kept: ${end.why ?? end.state}`);
  return { conversion, end };
}
const again = (tab: PageWallet, conversion: Conversion) => {
  if (tab.again === null) throw new Error('this wallet sends nothing again');
  return tab.again(conversion, running);
};
const unfinished = async (): Promise<number> => (await allKept()).unfinished.length;

describe('connecting', () => {
  it('tells what Lace holds, and whether there is DUST', async () => {
    expect(await lace.tab().connect()).toEqual({
      of: 'connected',
      holdings: {
        public: { of: 'read', tokens: [{ id: TOKEN, amount: 100n }] },
        private: { of: 'read', tokens: [] },
        dust: 'some'
      }
    });
    /* RED WHEN: this page asks Lace for a hint, which throws where it is missing. */
    expect(lace.called).not.toContain('hintUsage');
  });

  it('says that Lace is on another network, and asks nothing more of it', async () => {
    lace.networkId = 'preview';
    expect(await lace.tab().connect()).toEqual({ of: 'stopped', why: 'other-network' });
    expect(lace.called).toEqual(['connect']);
  });

  it.each([
    [ErrorCodes.Rejected, 'declined'],
    [ErrorCodes.PermissionRejected, 'declined'],
    [ErrorCodes.InternalError, 'failed']
  ])('told %s says %s', async (code, why) => {
    lace.first['connect'] = () => {
      throw laceError(code);
    };
    expect(await lace.tab().connect()).toEqual({ of: 'stopped', why });
  });

  it('does not take a side that Lace could not read for an empty one, or an indexer that is down for no converter', async () => {
    lace.first['getShieldedBalances'] = () => {
      throw laceError(ErrorCodes.InternalError);
    };
    expect(await lace.tab().connect()).toMatchObject({ holdings: { private: { of: 'not-read' } } });
    lace.isConverterThere = false;
    /* RED WHEN: a person converts on a network whose converter is not there. */
    expect(await lace.tab().connect()).toEqual({ of: 'stopped', why: 'no-converter-there' });
    lace.isIndexerUp = false;
    expect(await lace.tab().connect()).toEqual({ of: 'stopped', why: 'network-not-reached' });
  });
});

describe('a payment that goes well', () => {
  it.each(['in', 'back'] as const)('%s lands once, to the address Lace gave for that side', async (way) => {
    lace.direction = way;
    const tab = await connected();
    const { conversion, end } = await tab.convert({ ...wanted, way }, running);
    expect(end).toMatchObject({ state: 'landed', next: ['new'], landed: expect.stringMatching(/^[0-9a-f]{64}$/u) });
    expect(conversion).toMatchObject({ wallet: 'lace', way, token: TOKEN, amount: 60n });
    expect(steps).toEqual(['reading', 'proving', 'paying', 'waiting']);
    expect(lace.landed).toBe(1);
    expect(await unfinished()).toBe(0);
    /* RED WHEN: the private side's money is sent to the public address, or the other way round. */
    const asked = way === 'in' ? 'getShieldedAddresses' : 'getUnshieldedAddress';
    expect(lace.called.slice(lace.called.lastIndexOf('getProvingProvider'))).toContain(asked);
  });
});

describe('a payment that Lace would not make', () => {
  it.each([
    [ErrorCodes.Rejected, 'declined'],
    [ErrorCodes.InsufficientFunds, 'not-enough']
  ])('told %s was not sent, and is over', async (code, why) => {
    lace.first['balance'] = () => {
      throw laceError(code);
    };
    const { end } = await started(await connected());
    expect(end).toMatchObject({ state: 'not-sent', why, next: ['new'] });
    /* RED WHEN: a person's no holds up the next payment. */
    expect(await unfinished()).toBe(0);
    expect(lace.landed).toBe(0);
  });

  it('is not told as unsent where this browser could not write that it is over', async () => {
    lace.first['balance'] = () => {
      browser.fill('for-good');
      throw laceError(ErrorCodes.Rejected);
    };
    const { end } = await started(await connected());
    /* RED WHEN: a payment that is still kept as open is told as over, and the next one is refused for it. */
    expect(end).toMatchObject({ state: 'not-known', why: 'declined' });
    expect(end.next).not.toContain('new');
  });

  it('is not known where the converter’s library fails in a way of its own', async () => {
    const tab = await connected();
    vi.mocked(send).mockRejectedValueOnce(new Error('a fault nobody expected'));
    /* RED WHEN: a fault nobody planned for is told as nothing sent. */
    expect((await started(tab)).end).toMatchObject({ state: 'not-known', why: null, next: ['same', 'look'] });
  });

  it('with no code of the connector is not told as anything this page does not know', async () => {
    lace.first['balance'] = () => {
      throw laceError(null, 'Insufficient funds');
    };
    const { end } = await started(await connected());
    /* RED WHEN: a reason is guessed from Lace's words, or a payment with no known end is let go of. */
    expect(end).toMatchObject({ state: 'not-known', why: null, next: ['same', 'look'] });
    expect(end.says).toContain('Insufficient funds');
    expect(await unfinished()).toBe(1);
  });
});

describe('a payment whose answer was lost', () => {
  let lastTry = 0;
  const lost = async () => {
    lace.facade.lands = false;
    lace.first['submit'] = () => {
      throw laceError(ErrorCodes.Disconnected);
    };
    const tab = await connected();
    lastTry = lace.now;
    const { conversion, end } = await started(tab);
    lace.first = {};
    lace.facade.lands = true;
    return { tab, conversion, end };
  };

  it('may still land, and is never offered as a new one', async () => {
    const { conversion, end } = await lost();
    expect(end).toMatchObject({ state: 'may-still-land', next: ['same', 'look'] });
    expect(end.says).toContain('may have been paid');
    /* RED WHEN: another payment starts beside one that may still arrive. */
    const another = await (await connected()).convert(wanted, running);
    expect(another).toMatchObject({
      conversion: { id: conversion.id },
      end: { state: 'another-open', next: ['look'] }
    });
    expect(lace.landed).toBe(0);
  });

  it('is found where it landed after all, and the same payment again sends nothing', async () => {
    const { tab, conversion } = await lost();
    lace.landTheLast();
    lace.called.length = 0;
    /* RED WHEN: a payment that landed is sent a second time. */
    expect(await again(tab, conversion)).toMatchObject({ state: 'landed' });
    expect(lace.called).not.toContain('balance');
    expect(lace.landed).toBe(0);
    expect(await unfinished()).toBe(0);
  });

  it('is sent again as the same payment, which the chain takes once', async () => {
    const { tab, conversion } = await lost();
    expect(await again(tab, conversion)).toMatchObject({ state: 'landed' });
    expect(lace.landed).toBe(1);
  });

  it.each(['in', 'back'] as const)('is not paid %s by another account than the one it pays back', async (way) => {
    lace.direction = way;
    lace.first['submit'] = () => {
      throw laceError(ErrorCodes.Disconnected);
    };
    const tab = await connected();
    const { conversion } = await tab.convert({ ...wanted, way }, running);
    if (conversion === null) throw new Error('nothing was kept');
    lace.first = {};
    lace.switchAccount();
    lace.called.length = 0;
    /* RED WHEN: whoever is connected now pays to the address of the account that started it. */
    expect(await again(tab, conversion)).toEqual({
      state: 'not-known',
      why: 'other-account',
      landed: null,
      says: null,
      next: ['look']
    });
    expect(lace.called.filter((name) => ['prove', 'balance', 'submit'].includes(name))).toEqual([]);
    expect(await unfinished()).toBe(1);
    lace.another = null;
    expect(await again(tab, conversion)).toMatchObject({ state: 'landed' });
    expect(lace.landed).toBe(1);
  });

  it('asks for a look alone where the account changes while it is proved again', async () => {
    const { tab, conversion } = await lost();
    lace.first['prove'] = () => {
      lace.switchAccount();
    };
    /* RED WHEN: a person on another account is told to send again a payment that may still arrive. */
    expect(await again(tab, conversion)).toMatchObject({
      state: 'may-still-land',
      why: 'other-account',
      says: null,
      next: ['look']
    });
  });

  it('is not let go of where it landed, however late the network shows it', async () => {
    const { tab, conversion } = await lost();
    lace.blockTime = lastTry + LIFE + 1;
    expect((await tab.look(conversion, running)).next).toContain('clear');
    lace.landTheLast();
    /* RED WHEN: a payment that landed is put away as not arrived, and is made a second time. */
    expect(await tab.clear(conversion)).toBe(false);
    expect(await tab.look(conversion, running)).toMatchObject({ state: 'landed' });
  });

  it('is not told as unsent where another tab has closed it with its tries', async () => {
    const { tab, conversion } = await lost();
    const database = requestsAt({ wallet: 'lace', way: 'in', token: TOKEN });
    const kept = await database.get(conversion.id);
    if (kept === undefined) throw new Error('nothing was kept');
    await new OpenRequests(database).closePaid(kept.request);
    /* RED WHEN: a payment another tab saw land is told as not sent because this indexer is behind. */
    expect(await tab.look(conversion, running)).toMatchObject({ state: 'may-still-land', next: ['look'] });
  });

  it('is not known where what is kept of it cannot be read', async () => {
    const { tab, conversion } = await lost();
    const key = [NETWORK, 'lace', 'in', TOKEN, conversion.id];
    await browser.raw('token-converter', 'payments', 'readwrite', (rows) => rows.put({}, key));
    for (const end of [await again(tab, conversion), await tab.look(conversion, running)])
      /* RED WHEN: a record that cannot be read is told as a payment that was never sent. */
      expect(end).toMatchObject({ state: 'not-known', why: 'record-not-read', next: ['look'] });
  });

  it('is not sent again where Lace will not say which account is connected', async () => {
    const { tab, conversion } = await lost();
    let asked = 0;
    lace.first['getShieldedAddresses'] = () => {
      asked += 1;
      throw laceError(ErrorCodes.InternalError);
    };
    expect(await again(tab, conversion)).toMatchObject({ state: 'not-known', why: 'account-not-read', next: ['look'] });
    expect([asked > 0, lace.landed]).toEqual([true, 0]);
  });

  it('is let go of only once a block is past its life, whatever this device says the time is', async () => {
    const { tab, conversion } = await lost();
    /* RED WHEN: a clock put forward, or an indexer that answers and is behind, lets a payment go that may still land. */
    lace.now += 24 * 60 * 60_000;
    lace.blockTime = lastTry + LIFE;
    expect(await tab.look(conversion, running)).toMatchObject({ state: 'may-still-land', next: ['same', 'look'] });
    expect(await tab.clear(conversion)).toBe(false);
    lace.blockTime = null;
    /* RED WHEN: an indexer that names no block is taken for one that shows the payment never arrived. */
    expect(await tab.look(conversion, running)).toMatchObject({ state: 'not-known', why: 'network-not-reached' });
    lace.blockTime = lastTry + LIFE + 1;
    lace.isIndexerUp = false;
    expect(await tab.look(conversion, running)).toMatchObject({
      state: 'not-known',
      why: 'network-not-reached',
      next: ['look']
    });
    expect(await tab.clear(conversion)).toBe(false);
    lace.isIndexerUp = true;
    expect((await tab.look(conversion, running)).next).toEqual(['same', 'look', 'clear']);
    expect(await tab.clear(conversion)).toBe(true);
    /* RED WHEN: one that was given up can still be sent, beside the one that took its place. */
    expect(await again(tab, conversion)).toMatchObject({ next: ['look'] });
    expect(lace.landed).toBe(0);
  });
});

describe('an account that changes while the proof is made', () => {
  it('is not asked to pay, and nothing was sent', async () => {
    lace.first['prove'] = () => {
      lace.switchAccount();
    };
    const { end } = await started(await connected());
    /* RED WHEN: the account given to the page during the proof pays to the one that was there before. */
    expect(end).toMatchObject({ state: 'not-sent', why: 'other-account', next: ['new'] });
    expect(lace.called).not.toContain('balance');
    expect(await unfinished()).toBe(0);
  });
});

describe('a page that is closed or open twice', () => {
  it('finds a payment that was approved in a page closed right after', async () => {
    let approved!: () => void;
    const isApproved = new Promise<void>((resolve) => {
      approved = resolve;
    });
    lace.first['submit'] = () => {
      approved();
      return new Promise(() => undefined);
    };
    const closed = await connected();
    void closed.convert(wanted, running);
    await isApproved;
    lace.landTheLast();
    lace.first = {};
    const [found] = (await allKept()).unfinished;
    if (found === undefined) throw new Error('nothing was kept');
    /* RED WHEN: a page opened again does not know of a payment made before it was closed. */
    expect(await (await connected()).look(found, running)).toMatchObject({ state: 'landed', next: ['new'] });
  });

  it('sends one payment where two tabs start one at the same moment', async () => {
    const [one, two] = [await connected(), await connected()];
    const ends = await Promise.all([one.convert(wanted, running), two.convert(wanted, running)]);
    /* RED WHEN: two tabs each pay. */
    expect(ends.map(({ end }) => end.state).sort()).toEqual(['another-open', 'landed']);
    expect(lace.landed).toBe(1);
  });

  it('never sends one that was looked for before Lace was asked', async () => {
    let goOn!: () => void;
    const held = new Promise<void>((resolve) => {
      goOn = resolve;
    });
    let proving!: () => void;
    const isProving = new Promise<void>((resolve) => {
      proving = resolve;
    });
    lace.first['prove'] = () => {
      proving();
      return held;
    };
    const [one, two] = [await connected(), await connected()];
    const running1 = one.convert(wanted, running);
    await isProving;
    const [found] = (await allKept()).unfinished;
    if (found === undefined) throw new Error('nothing was kept');
    expect(await two.look(found, running)).toMatchObject({ state: 'not-sent', next: ['new'] });
    goOn();
    /* RED WHEN: a payment told as not sent is sent after all. */
    expect((await running1).end).toMatchObject({ next: ['look'] });
    expect(lace.called).not.toContain('balance');
  });
});

describe('what stops a payment before Lace is asked to pay', () => {
  const asked = async () => {
    const tab = await connected();
    lace.called.length = 0;
    return tab;
  };
  const nothingPaid = () => {
    expect(lace.called.filter((name) => ['prove', 'balance', 'submit'].includes(name))).toEqual([]);
  };

  it.each([
    ['keys-changed', new ZkArtifactIntegrityError('changed')],
    ['keys-missing', new ZkArtifactFetchError('not there', 404)]
  ] as const)('%s, in this page’s own words', async (why, cause) => {
    const tab = await asked();
    const { zkConfigProvider } = lace.chain.doors;
    lace.keys = () => Object.assign(Object.create(zkConfigProvider), { get: () => Promise.reject(cause) });
    const { conversion, end } = await tab.convert(wanted, running);
    /* RED WHEN: a key file that is not the converter's reaches Lace, which hides why it could not prove. */
    expect([conversion, end]).toEqual([null, expect.objectContaining({ state: 'not-sent', why, next: ['new'] })]);
    nothingPaid();
    expect(await unfinished()).toBe(0);
  });

  it('Lace moved to another network since', async () => {
    const tab = await asked();
    lace.networkId = 'preview';
    expect((await tab.convert(wanted, running)).end).toMatchObject({ state: 'not-sent', why: 'other-network' });
    nothingPaid();
  });

  it('NIGHT, which would stop paying the fees', async () => {
    const tab = await asked();
    expect((await tab.convert({ ...wanted, token: NIGHT }, running)).end).toMatchObject({
      state: 'not-sent',
      why: 'not-allowed'
    });
    expect(lace.called).toEqual([]);
  });

  it('an amount no conversion can take', async () => {
    const tab = await asked();
    expect((await tab.convert({ ...wanted, amount: 2n ** 64n }, running)).end).toMatchObject({ why: 'cannot-be-made' });
    nothingPaid();
  });

  it('a browser that keeps nothing', async () => {
    const tab = await asked();
    await allKept();
    browser.fill('for-good');
    expect((await tab.convert(wanted, running)).end).toMatchObject({ state: 'not-sent', why: 'not-saved' });
    /* RED WHEN: Lace is asked to pay for something this browser could forget. */
    nothingPaid();
  });
});

describe("the converter's own key files, as this page serves them", () => {
  const { address } = converterOn(NETWORK);
  const folder = dirname(fileURLToPath(import.meta.resolve(`native-token-converter/converter/${address}/deploy`)));
  /** Serves the package's files, `changed` in place of what is in one of them. */
  const serving =
    (changed: Readonly<Record<string, Uint8Array<ArrayBuffer> | null>>): typeof fetch =>
    async (asked) => {
      const file = new URL(String(asked)).pathname.replace('/keys/converter/', '');
      const bytes = file in changed ? changed[file] : Uint8Array.from(readFileSync(join(folder, file)));
      return bytes == null ? new Response(null, { status: 404 }) : new Response(bytes);
    };
  const convertedWith = async (changed: Parameters<typeof serving>[0]) => {
    const tab = await connected();
    const keys = converterKeysAt('https://convert.pay.example', serving(changed));
    /* The chain of this test proves with none of them, so only their reading is real. */
    lace.keys = () =>
      Object.assign(Object.create(lace.chain.doors.zkConfigProvider), { get: (circuit: 'wrap') => keys.get(circuit) });
    return (await tab.convert(wanted, running)).end;
  };

  it('are asked for where the one script that copies them puts them', async () => {
    const asked: string[] = [];
    const keys = converterKeysAt('https://convert.pay.example', async (file) => {
      asked.push(new URL(String(file)).pathname);
      return serving({})(file);
    });
    await keys.get('wrap');
    const served = servedPathsOf(converterFiles()).map((path) => `/keys/${path}`);
    /* RED WHEN: the folder is renamed on one side, and Lace can prove nothing. */
    expect(asked.filter((path) => !served.includes(path))).toEqual([]);
  });

  it('let a payment through when they are whole', async () => {
    expect(await convertedWith({})).toMatchObject({ state: 'landed' });
  });

  it.each(['keys/wrap.prover', 'keys/wrap.verifier', 'zkir/wrap.bzkir', 'compiler/contract-manifest.json'])(
    'stop it, in words of our own, where %s was changed',
    async (file) => {
      const bytes = Uint8Array.from(readFileSync(join(folder, file)));
      bytes[bytes.length - 2] = (bytes.at(-2) ?? 0) ^ 1;
      /* RED WHEN: a changed key file is told as Lace failing, or is proved with. */
      expect(await convertedWith({ [file]: bytes })).toMatchObject({ state: 'not-sent', why: 'keys-changed' });
      expect(lace.called).not.toContain('prove');
    }
  );

  it('stop it where one is not there', async () => {
    expect(await convertedWith({ 'keys/wrap.prover': null })).toMatchObject({ state: 'not-sent', why: 'keys-missing' });
  });
});

it('keeps the private address nowhere a report could show it', async () => {
  const said = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  lace.first['balance'] = () => {
    throw laceError(null);
  };
  const { conversion, end } = await started(await connected());
  /* RED WHEN: where a person is paid in private leaves this browser's own record. */
  const shown = JSON.stringify([conversion, end, said.mock.calls, errors.mock.calls], (_key, value: unknown) =>
    typeof value === 'bigint' ? String(value) : value
  );
  expect(shown).not.toContain('mn_');
  expect(NETWORK).toBe('preprod');
});
