import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { COMPANY_FIELDS } from './act-ask.js';
import { ACT_INTENTS } from './act-intents.js';
import { appsAnsweredAt, listedApps, refuseUnlessAllowed } from './apps.js';
import { ASK_KINDS } from './ask-types.js';
import type { ChannelState, ChannelWindow } from './channel.js';
import { listen } from './channel.js';
import { SiteRefusal } from './origin.js';

/** What each app may ask of this wallet, and the one name its passkeys keep whichever apps are listed. */

const NOW = 1_755_000_000_000;
const PAYROLL = 'https://app.pay.example';
const CONVERTER = 'https://convert.pay.example';
const STRANGER = 'https://app.stranger.example';
const WALLET_HOST = 'identity.pay.example';
const REFUSED = 'not-for-this-app';

/** Every kind of ask but an action, every action payroll has, and the two that are the converter's. */
const KINDS = ASK_KINDS.filter((kind) => kind !== 'act');
const CONVERSIONS = ['wrap', 'unwrap'];
const ACTIONS = Object.keys(ACT_INTENTS).filter((action) => !CONVERSIONS.includes(action));

/** What became of an ask from `origin`: `allowed`, or the code it was refused with. */
const asked = (origin: string, kind: string, action?: string, sent: object = {}): string => {
  const intent = action === undefined ? {} : { intent: { name: action } };
  try {
    refuseUnlessAllowed({ kind, requester: { origin }, ...intent }, sent);
    return 'allowed';
  } catch (e) {
    return e instanceof Error && 'code' in e ? String(e.code) : 'another error';
  }
};

beforeEach(() => {
  vi.stubEnv('VITE_APP_ORIGIN', PAYROLL);
  vi.stubEnv('VITE_CONVERTER_ORIGIN', CONVERTER);
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe('what an app may ask', () => {
  it('lets payroll ask every kind and every action it has, its company fields among them', () => {
    /* RED WHEN: a kind of ask has no permission named for it, so payroll is refused what it could ask before. */
    for (const kind of KINDS) expect(asked(PAYROLL, kind), kind).toBe('allowed');
    expect(ACTIONS.length).toBeGreaterThan(0);
    for (const action of ACTIONS) expect(asked(PAYROLL, 'act', action), action).toBe('allowed');
    for (const field of COMPANY_FIELDS) {
      expect(asked(PAYROLL, 'act', ACTIONS[0], { [field]: 'x' }), field).toBe('allowed');
    }
  });

  it('refuses the converter every kind of ask but an action', () => {
    for (const kind of KINDS) {
      /* RED WHEN: its page may open a company, learn who holds one, or be told the private address beside the balances. */
      expect(asked(CONVERTER, kind), kind).toBe(REFUSED);
    }
  });

  it('lets the converter ask what a person holds, and never with the private address', () => {
    const balances = (origin: string, withoutAddress?: boolean): string => {
      const ask = {
        kind: 'addresses-and-balances',
        requester: { origin },
        ...(withoutAddress === undefined ? {} : { withoutAddress })
      };
      try {
        refuseUnlessAllowed(ask, {});
        return 'allowed';
      } catch (e) {
        return e instanceof Error && 'code' in e ? String(e.code) : 'another error';
      }
    };
    expect(balances(CONVERTER, true)).toBe('allowed');
    /* RED WHEN: the converter's page can be told where a wallet receives privately. */
    expect(balances(CONVERTER)).toBe(REFUSED);
    expect(balances(CONVERTER, false)).toBe(REFUSED);
    expect(balances(PAYROLL)).toBe('allowed');
    expect(balances(STRANGER, true)).toBe(REFUSED);
  });

  it('lets the converter ask to wrap and to unwrap, and no action payroll has', () => {
    for (const action of CONVERSIONS) {
      expect(asked(CONVERTER, 'act', action), action).toBe('allowed');
      /* RED WHEN: payroll's page may ask for the converter's actions. */
      expect(asked(PAYROLL, 'act', action), action).toBe(REFUSED);
    }
    /* RED WHEN: the converter's page may ask for a payment, a run or a change to a company. */
    for (const action of ACTIONS) expect(asked(CONVERTER, 'act', action), action).toBe(REFUSED);
    expect(asked(CONVERTER, 'act'), 'an action with no name').toBe(REFUSED);
  });

  it("refuses the converter any ask that carries a company's keys or records, whatever they hold", () => {
    for (const field of COMPANY_FIELDS) {
      for (const value of ['x', null, undefined]) {
        /* RED WHEN: an ask it may make can hand the wallet a company's sealed keys to open for the converter. */
        expect(asked(CONVERTER, 'act', 'wrap', { [field]: value }), field).toBe(REFUSED);
      }
    }
  });

  it('refuses everything to an address no setting names, and to every app a kind nobody has named a permission for', () => {
    for (const kind of KINDS) expect(asked(STRANGER, kind), kind).toBe(REFUSED);
    for (const action of [...ACTIONS, ...CONVERSIONS]) expect(asked(STRANGER, 'act', action), action).toBe(REFUSED);
    for (const kind of ['a-kind-added-later', 'constructor', 'toString']) {
      /* RED WHEN: a new kind of ask is let through before anybody said what it needs. */
      expect(asked(PAYROLL, kind), kind).toBe(REFUSED);
      expect(asked(CONVERTER, kind), kind).toBe(REFUSED);
    }
  });

  it('refuses the converter everything in a wallet built without its address', () => {
    vi.stubEnv('VITE_CONVERTER_ORIGIN', undefined);
    for (const kind of KINDS) {
      expect(asked(CONVERTER, kind), kind).toBe(REFUSED);
      expect(asked(PAYROLL, kind), kind).toBe('allowed');
    }
  });
});

describe('an ask its page may not make, as the window hears it', () => {
  const HOLDERS = { kind: 'holders', company: `co_${'7a'.repeat(32)}`, account: 'db'.repeat(32) };
  const isMessage = (e: Event): e is MessageEvent => 'data' in e;

  /** Opens a wallet window for `page` and hands it one ask: what the screen is told, and what the page is told. */
  const heard = (page: string, fields: object) => {
    const posted: unknown[] = [];
    const opener = { postMessage: (message: unknown) => void posted.push(message) };
    const handlers: ((e: MessageEvent) => void)[] = [];
    const view: ChannelWindow = {
      opener,
      addEventListener: (_type, handler) => void handlers.push(handler),
      removeEventListener: () => undefined
    };
    const states: ChannelState[] = [];
    const channel = listen(
      view,
      () => NOW,
      (state) => void states.push(state),
      page
    );
    const data = {
      schema: 'midnight-identity/disclosure-request/v1',
      requester: { name: 'A page', rdns: 'example.page' },
      purpose: 'To carry on.',
      nonce: 'n1',
      expiresAt: NOW + 60_000,
      ...fields
    };
    const message = Object.assign(new Event('message'), { data, origin: page, source: opener });
    for (const handler of handlers) if (isMessage(message)) handler(message);
    return { of: states.map((state) => state.of), last: states.at(-1), answers: posted.slice(1), over: channel.over() };
  };

  it('is told no at once and never reaches a screen as an ask, not even one that needs no press', () => {
    for (const fields of [HOLDERS, { kind: 'sign-in' }, { kind: 'addresses-and-balances' }]) {
      const { of, last, answers, over } = heard(CONVERTER, fields);
      /* RED WHEN: the converter's ask is given to a screen, which says who holds a company with nothing pressed. */
      expect(of).toEqual(['waiting', 'refused']);
      expect(last).toMatchObject({ error: { code: REFUSED } });
      /* RED WHEN: the page is left waiting for an answer that never comes. */
      expect(answers).toEqual([{ schema: 'midnight-identity/disclosure-refused/v1', reason: 'not-allowed' }]);
      expect(over).toBe(true);
    }
  });

  it('reaches the screen from payroll', () => {
    expect(heard(PAYROLL, HOLDERS).of).toEqual(['waiting', 'request']);
    expect(heard(PAYROLL, { kind: 'sign-in' }).of).toEqual(['waiting', 'request']);
    const balances = heard(PAYROLL, { kind: 'addresses-and-balances' });
    expect(balances.of).toEqual(['waiting', 'request']);
    expect(balances.answers).toEqual([]);
  });

  it('reaches the screen from the converter for what it may ask', () => {
    const fields = { token: '11'.repeat(32), amount: '1', payment: '22'.repeat(32), lookAgain: 'no' };
    for (const name of CONVERSIONS) {
      expect(heard(CONVERTER, { kind: 'act', intent: { name, ...fields } }).of).toEqual(['waiting', 'request']);
      /* RED WHEN: payroll's page can have this wallet convert a token. */
      expect(heard(PAYROLL, { kind: 'act', intent: { name, ...fields } }).last).toMatchObject({
        error: { code: REFUSED }
      });
    }
    expect(heard(CONVERTER, { kind: 'addresses-and-balances', withoutAddress: true }).of).toEqual([
      'waiting',
      'request'
    ]);
  });

  it('is refused from an address this build does not name', () => {
    const { last } = heard(STRANGER, { kind: 'addresses-and-balances' });
    expect(last).toMatchObject({ of: 'refused', error: { code: REFUSED } });
  });
});

describe('the apps a build lists, and the name of its passkeys', () => {
  it('lists payroll first, then the converter, and nobody for a wallet that stands alone', () => {
    expect(listedApps().map(({ origin }) => origin)).toEqual([PAYROLL, CONVERTER]);
    vi.stubEnv('VITE_CONVERTER_ORIGIN', '');
    expect(listedApps().map(({ origin }) => origin)).toEqual([PAYROLL]);
    vi.stubEnv('VITE_APP_ORIGIN', '');
    expect(listedApps()).toEqual([]);
  });

  /** The wallet as it loads on `host`: the passkeys' name, the addresses it answers, and what it says of one left out. */
  const loadedOn = (host: string) => {
    const said: string[] = [];
    const { passkeyName, apps } = appsAnsweredAt(host, (why) => void said.push(why));
    return { passkeyName, answered: apps.map(({ origin }) => origin), said };
  };

  it('keeps one name for the passkeys, with one app and with two', () => {
    const both = loadedOn(WALLET_HOST);
    expect(both).toEqual({ passkeyName: 'pay.example', answered: [PAYROLL, CONVERTER], said: [] });
    vi.stubEnv('VITE_CONVERTER_ORIGIN', undefined);
    /* RED WHEN: listing the converter moves the name, and passkeys made before no longer open their wallet. */
    expect(loadedOn(WALLET_HOST).passkeyName).toBe(both.passkeyName);
    vi.stubEnv('VITE_APP_ORIGIN', undefined);
    expect(loadedOn(WALLET_HOST)).toEqual({ passkeyName: WALLET_HOST, answered: [], said: [] });
  });

  it("goes on for payroll, under payroll's name, when the converter would share another one with the wallet", () => {
    vi.stubEnv('VITE_APP_ORIGIN', 'https://app.preprod.pay.example');
    const { passkeyName, answered, said } = loadedOn('wallet.preprod.pay.example');
    /* RED WHEN: a converter served one name too high empties the wallet's page for everybody, or widens the passkeys' name. */
    expect(passkeyName).toBe('preprod.pay.example');
    expect(answered).toEqual(['https://app.preprod.pay.example']);
    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(/VITE_CONVERTER_ORIGIN .* under preprod\.pay\.example\..* does not answer that page/u);
  });

  it('goes on for payroll whatever is wrong with the address of the converter', () => {
    for (const wrong of [
      'https://convert.elsewhere.test',
      PAYROLL,
      `${CONVERTER}/`,
      'http://convert.pay.example',
      '*'
    ]) {
      vi.stubEnv('VITE_CONVERTER_ORIGIN', wrong);
      const { passkeyName, answered, said } = loadedOn(WALLET_HOST);
      /* RED WHEN: a second app's bad address stops people opening the wallet they have. */
      expect(passkeyName, wrong).toBe('pay.example');
      expect(answered, wrong).toEqual([PAYROLL]);
      expect(said, wrong).toEqual([expect.stringContaining('VITE_CONVERTER_ORIGIN')]);
      expect(() => listedApps(), wrong).toThrow(SiteRefusal);
    }
  });

  it("stops as it loads on a bad address of payroll's own, or on none beside a converter", () => {
    for (const wrong of ['http://app.pay.example', '']) {
      vi.stubEnv('VITE_APP_ORIGIN', wrong);
      /* RED WHEN: the wallet goes on without payroll's address and makes passkeys under another name. */
      expect(() => loadedOn(WALLET_HOST), wrong).toThrow(SiteRefusal);
    }
  });

  it('takes no address whose host is no host name, for either app', () => {
    vi.stubEnv('VITE_ALLOW_LOCALHOST_ORIGIN', '1');
    vi.stubEnv('VITE_CONVERTER_ORIGIN', undefined);
    const good = [
      'http://localhost:5173',
      'http://app.pp.localhost:5173',
      'http://127.0.0.1:5173',
      'http://[::1]:5173'
    ];
    for (const origin of [
      ...good,
      'https://10.0.0.7:8443',
      'https://xn--bcher-kva.example',
      'https://a-b.example:444'
    ]) {
      vi.stubEnv('VITE_APP_ORIGIN', origin);
      expect(listedApps().map((app) => app.origin)).toEqual([origin]);
    }
    for (const host of [
      '*.pay.example',
      '*',
      'a*b.pay.example',
      'app_1.pay.example',
      "app'.pay.example",
      'a;b.example'
    ]) {
      vi.stubEnv('VITE_APP_ORIGIN', `https://${host}`);
      /* RED WHEN: a star is taken as an address, and every page under the name may hold the wallet inside itself. */
      expect(() => listedApps(), host).toThrow(SiteRefusal);
      vi.stubEnv('VITE_APP_ORIGIN', PAYROLL);
      vi.stubEnv('VITE_CONVERTER_ORIGIN', `https://${host}`);
      expect(() => listedApps(), host).toThrow(SiteRefusal);
      vi.stubEnv('VITE_CONVERTER_ORIGIN', undefined);
    }
  });

  it('refuses a converter that shares no site with payroll, has its address, or is listed without it', () => {
    vi.stubEnv('VITE_CONVERTER_ORIGIN', 'https://convert.elsewhere.test');
    expect(() => listedApps()).toThrow(/VITE_CONVERTER_ORIGIN is set to .* share no name/u);
    vi.stubEnv('VITE_CONVERTER_ORIGIN', PAYROLL);
    /* RED WHEN: two apps have one address, so one is given what only the other may ask. */
    expect(() => listedApps()).toThrow(/VITE_CONVERTER_ORIGIN and VITE_APP_ORIGIN are both set/u);
    vi.stubEnv('VITE_CONVERTER_ORIGIN', `${CONVERTER}/`);
    expect(() => listedApps()).toThrow(SiteRefusal);
    vi.stubEnv('VITE_CONVERTER_ORIGIN', CONVERTER);
    vi.stubEnv('VITE_APP_ORIGIN', '');
    /* RED WHEN: a build that lost payroll's address makes passkeys under another name. */
    expect(() => listedApps()).toThrow(/VITE_APP_ORIGIN is not\..*set it as well/u);
  });
});
