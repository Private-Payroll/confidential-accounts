// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://identity.pay.example/"}
import type { ChannelState, ChannelWindow } from 'midnight-identity/profile/channel';
import { framingOf, listen } from 'midnight-identity/profile/channel';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { messageFrom } from './testing/a-message.js';

/** Which listed app a window answers, read off the page that opened it, and that the choice never moves the passkeys. */

const PAYROLL = 'https://app.pay.example';
const CONVERTER = 'https://convert.pay.example';
const STRANGER = 'https://evil.example';

/** The wallet's page loaded afresh: the pages the browser says are around it, and the page it says led here. */
const loaded = async (page: {
  readonly around?: readonly string[];
  readonly referrer?: string;
  readonly host?: string;
}) => {
  vi.resetModules();
  vi.stubGlobal('location', {
    hostname: page.host ?? window.location.hostname,
    origin: window.location.origin,
    ancestorOrigins: page.around
  });
  vi.spyOn(document, 'referrer', 'get').mockReturnValue(page.referrer ?? '');
  return { ...(await import('./page-origin.js')), ...(await import('./session/framed-by.js')) };
};

/** What reaches the screen of a listed app's own ask: payroll's is shown, and the converter's is heard and told no. */
const HEARD = { [PAYROLL]: ['waiting', 'request'], [CONVERTER]: ['waiting', 'refused'] };

/** What a window that chose `embedder` hears when `from` sends it a balances ask, framed by it or opened by it. */
const heard = (embedder: string | null, from: string, framed: boolean): ChannelState['of'][] => {
  const page = { postMessage: vi.fn() };
  const handlers: ((e: MessageEvent) => void)[] = [];
  const view: ChannelWindow = {
    opener: framed ? null : page,
    ...(framed ? { parent: page, location: { ancestorOrigins: [from] } } : {}),
    addEventListener: (_type, handler) => void handlers.push(handler),
    removeEventListener: () => undefined
  };
  const states: ChannelState['of'][] = [];
  listen(
    view,
    () => 0,
    ({ of }) => void states.push(of),
    embedder
  );
  const ask = {
    schema: 'midnight-identity/disclosure-request/v1',
    kind: 'addresses-and-balances',
    requester: { name: 'x', rdns: 'x.x' },
    purpose: 'x',
    nonce: 'n',
    expiresAt: 60_000
  };
  for (const handler of handlers) handler(messageFrom(page, from, ask));
  return states;
};

beforeEach(() => {
  vi.stubEnv('VITE_APP_ORIGIN', PAYROLL);
  vi.stubEnv('VITE_CONVERTER_ORIGIN', CONVERTER);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the one app a window answers', () => {
  it('is the page around it in a frame, and the page that led to it in a window of its own', async () => {
    for (const [app, told] of Object.entries(HEARD)) {
      const framed = await loaded({ around: [app] });
      /* RED WHEN: a wallet inside the converter's page goes on listening for payroll's. */
      expect(framed.EMBEDDER).toBe(app);
      expect(framed.FRAMED_BY).toEqual([app]);
      expect(heard(framed.EMBEDDER, app, true)).toEqual(told);
      for (const around of [undefined, [], ['null'], ['']]) {
        const popup = await loaded({ ...(around === undefined ? {} : { around }), referrer: `${app}/a/page?of=it` });
        /* RED WHEN: a browser that names no page around the window stops the converter being answered. */
        expect(popup.EMBEDDER).toBe(app);
        expect(heard(popup.EMBEDDER, app, false)).toEqual(told);
      }
    }
  });

  it('is the page around it when the referrer says another', async () => {
    expect((await loaded({ around: [CONVERTER], referrer: `${PAYROLL}/` })).EMBEDDER).toBe(CONVERTER);
  });

  it("is payroll's where nothing says, or a page not listed does", async () => {
    for (const page of [{}, { around: ['null'] }, { referrer: 'not an address' }, { referrer: `${STRANGER}/` }]) {
      expect((await loaded(page)).EMBEDDER).toBe(PAYROLL);
    }
    expect((await loaded({ around: [STRANGER], referrer: `${CONVERTER}/` })).EMBEDDER).toBe(PAYROLL);
  });

  it('hears nobody when the guess is wrong', async () => {
    const hidden = await loaded({});
    /* RED WHEN: a page that hid where it came from is answered as payroll. */
    for (const from of [CONVERTER, STRANGER]) expect(heard(hidden.EMBEDDER, from, false)).toEqual(['waiting']);
    const lied = await loaded({ referrer: `${CONVERTER}/` });
    for (const from of [PAYROLL, STRANGER]) expect(heard(lied.EMBEDDER, from, false)).toEqual(['waiting']);
    const framed = await loaded({ around: ['null'], referrer: `${CONVERTER}/` });
    for (const from of [PAYROLL, STRANGER]) expect(heard(framed.EMBEDDER, from, true)).toEqual(['waiting']);
  });

  it('is nobody for a wallet that stands alone, whatever led to it', async () => {
    vi.stubEnv('VITE_APP_ORIGIN', '');
    vi.stubEnv('VITE_CONVERTER_ORIGIN', '');
    const alone = await loaded({ around: [STRANGER], referrer: `${PAYROLL}/` });
    expect(alone.EMBEDDER).toBeNull();
    expect(alone.FRAMED_BY).toEqual([]);
    expect(alone.RP_ID).toBe('identity.pay.example');
  });
});

describe("the name the wallet's passkeys are made for", () => {
  it('is the same with one app listed and with two, whichever of them opened the window', async () => {
    vi.stubEnv('VITE_CONVERTER_ORIGIN', undefined);
    const before = (await loaded({ referrer: `${PAYROLL}/` })).RP_ID;
    expect(before).toBe('pay.example');
    vi.stubEnv('VITE_CONVERTER_ORIGIN', CONVERTER);
    const windows = [{}, { referrer: `${PAYROLL}/` }, { referrer: `${CONVERTER}/` }];
    for (const page of [...windows, { around: [PAYROLL] }, { around: [CONVERTER] }]) {
      /* RED WHEN: the name moves because an app was added or opened the window, and people's passkeys open nothing. */
      expect((await loaded(page)).RP_ID).toBe(before);
    }
  });

  it("stays payroll's, and the wallet goes on, when the converter would share another name with it", async () => {
    const said = vi.spyOn(console, 'warn').mockReturnValue(undefined);
    const payroll = 'https://app.preprod.pay.example';
    vi.stubEnv('VITE_APP_ORIGIN', payroll);
    const host = 'wallet.preprod.pay.example';
    const opened = await loaded({ host, referrer: `${payroll}/` });
    /* RED WHEN: a converter served one name too high leaves payroll's people with an empty page. */
    expect(opened.RP_ID).toBe('preprod.pay.example');
    expect(opened.EMBEDDER).toBe(payroll);
    expect(said).toHaveBeenCalledTimes(1);
    expect(said).toHaveBeenCalledWith(expect.stringMatching(/^VITE_CONVERTER_ORIGIN is set to /u));
    for (const page of [{ around: [CONVERTER] }, { referrer: `${CONVERTER}/` }]) {
      const { EMBEDDER, RP_ID } = await loaded({ host, ...page });
      /* RED WHEN: the page left out is answered after all. */
      expect(EMBEDDER).toBe(payroll);
      expect(RP_ID).toBe('preprod.pay.example');
      expect(heard(EMBEDDER, CONVERTER, false)).toEqual(['waiting']);
    }
    const parent = { postMessage: vi.fn() };
    const around = { opener: null, parent, location: { ancestorOrigins: [CONVERTER] } };
    const inside = { ...around, addEventListener: vi.fn(), removeEventListener: vi.fn() };
    /* RED WHEN: the served header, which still names that page, is enough for it to use the wallet inside itself. */
    expect(framingOf(inside, opened.EMBEDDER).of).toBe('refused');
  });

  it("stops the page when payroll's address is missing beside the converter's", async () => {
    vi.stubEnv('VITE_APP_ORIGIN', '');
    await expect(loaded({})).rejects.toThrow(/VITE_CONVERTER_ORIGIN is set and VITE_APP_ORIGIN is not/u);
  });
});
