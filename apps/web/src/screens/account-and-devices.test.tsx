// @vitest-environment jsdom
/** Account and devices over the real adapter and transport, with only the service's answers stood in for. */
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { KitProvider, languagesFrom } from 'vaults-ui';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ENGLISH } from '../english.test-support.js';
import { untilShown } from '../page-shown.test-support.js';
import { isBuilt, PAGES, VIEWS } from '../pages.js';
import { DEFAULT_PREFERENCES } from '../preferences.js';
import { CurrentPageProvider } from '../router.js';
import { type Session, SessionProvider } from '../session.js';

const LANGUAGES_HERE = languagesFrom({ './locales/en.json': ENGLISH });
const signInRow = (id: string, current = false, userAgent: string | null = `Browser ${id}`) => ({
  id,
  issuedAt: '2026-03-02T09:00:00.000Z',
  expiresAt: '2026-03-02T21:00:00.000Z',
  userAgent,
  current
});

let held: ReturnType<typeof signInRow>[] = [];
let asked: string[] = [];
/** What the service does with a request: answer as it would, refuse with a status, or not answer at all. */
let service: (method: string, path: string) => number | 'silent' | 'answer' = () => 'answer';
const signOut = vi.fn();

const answered = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const serve = async (path: string, init: RequestInit = {}): Promise<Response> => {
  const method = init.method ?? 'GET';
  asked.push(`${method} ${path}`);
  const does = service(method, path);
  if (does === 'silent') throw new TypeError('network');
  if (does !== 'answer') return answered(does, { error: 'no' });
  if (method === 'GET') return answered(200, { sessions: held });
  const one = /^\/api\/me\/sessions\/([^/]+)\/revoke$/.exec(path)![1]!;
  held = held.filter((s) => (one === 'others' ? s.current : s.id !== one));
  return answered(200, { ok: true });
};

const session: Session = {
  person: { id: 'u1', name: 'Asha' },
  companies: [],
  company: null,
  chooseCompany: () => undefined,
  viewer: { signedIn: true, view: VIEWS.company, signs: true, reads: [] },
  chooseView: () => undefined,
  preferences: DEFAULT_PREFERENCES,
  choose: () => undefined,
  signOut,
  companiesChanged: async () => undefined,
  mac: true
};

async function draw(): Promise<HTMLElement> {
  const { AccountAndDevices } = await import('./account-and-devices.js');
  const { container } = render(
    <KitProvider languages={LANGUAGES_HERE} pick="en">
      <SessionProvider session={session}>
        <CurrentPageProvider id="settingsAccount">
          <AccountAndDevices />
        </CurrentPageProvider>
      </SessionProvider>
    </KitProvider>
  );
  await untilShown(() => container.querySelector('[data-sign-ins]:not([data-reading])'), 'the sign-ins read');
  return container;
}

const rows = (c: HTMLElement) => [...c.querySelectorAll('[data-sign-in]')].map((r) => r.getAttribute('data-sign-in'));
const said = (c: HTMLElement) => c.querySelector('[data-sign-ins-said]')?.textContent ?? null;
async function press(c: HTMLElement, selector: string) {
  await act(async () => {
    fireEvent.click(c.querySelector(selector)!);
  });
  await untilShown(
    () => c.querySelector('[data-sign-ins]:not([data-reading]):not([data-busy])'),
    'the act finished and the list read again'
  );
}
const END_B = '[data-sign-in=bbb] [data-action=end-sign-in]';
const END_OTHERS = '[data-action=end-other-sign-ins]';

beforeEach(() => {
  held = [signInRow('aaa', true), signInRow('bbb'), signInRow('ccc')];
  asked = [];
  service = () => 'answer';
  signOut.mockClear();
  vi.stubGlobal('fetch', vi.fn(serve));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('account and devices', () => {
  /* RED WHEN: the page still says Coming soon, for a company or for a person paid. */
  it('is built, in both settings', () => {
    expect([PAGES.settingsAccount, PAGES.payAccount].map(isBuilt)).toEqual([true, true]);
  });

  /* RED WHEN: a sign-in is left out, this one is not marked or can be ended here, or a detail the service gave is not shown. */
  it('lists each sign-in as the service recorded it, this one marked', async () => {
    const c = await draw();
    expect(rows(c)).toEqual(['aaa', 'bbb', 'ccc']);
    expect(c.querySelector('[data-sign-in=aaa] [data-this-one]')).not.toBeNull();
    expect(c.querySelectorAll('[data-this-one]')).toHaveLength(1);
    expect(c.querySelector('[data-sign-in=aaa] [data-action=end-sign-in]')).toBeNull();
    expect(c.querySelector('[data-sign-in=bbb]')!.textContent).toContain('Browser bbb');
    expect(c.querySelector('[data-sign-in=bbb]')!.textContent).toContain('2026');
    expect(c.textContent).toContain(ENGLISH['accountAndDevices.listIsTheServices']);
    expect(c.textContent).toContain('Asha');
  });

  /* RED WHEN: ending the others ends this one too, or leaves one of the others. */
  it('ends all the others and leaves this one', async () => {
    const c = await draw();
    await press(c, END_OTHERS);
    expect(asked).toEqual(['GET /api/me/sessions', 'POST /api/me/sessions/others/revoke', 'GET /api/me/sessions']);
    expect(rows(c)).toEqual(['aaa']);
    expect(c.querySelector(END_OTHERS)).toBeNull();
    expect(said(c)).toBeNull();
  });

  /* RED WHEN: End on one sign-in ends another, or the list is not read again. */
  it('ends the one pressed', async () => {
    const c = await draw();
    await press(c, END_B);
    expect(asked[1]).toBe('POST /api/me/sessions/bbb/revoke');
    expect(rows(c)).toEqual(['aaa', 'ccc']);
  });

  /* RED WHEN: a sign-in already gone is said as a failure. */
  it('reads one already gone as ended', async () => {
    const c = await draw();
    service = (method) => {
      if (method !== 'POST') return 'answer';
      held = held.filter((s) => s.id !== 'bbb');
      return 404;
    };
    await press(c, END_B);
    expect(rows(c)).toEqual(['aaa', 'ccc']);
    expect(said(c)).toBeNull();
  });

  /* RED WHEN: a refused end takes the sign-in off the list, or is not said. */
  it.each([
    ['one', END_B],
    ['all the others', END_OTHERS]
  ])('does not show a refused end of %s as ended', async (_which, button) => {
    const c = await draw();
    service = (method) => (method === 'POST' ? 500 : 'answer');
    await press(c, button);
    expect(rows(c)).toEqual(['aaa', 'bbb', 'ccc']);
    expect(said(c)).toBe(ENGLISH['accountAndDevices.notEnded']);
  });

  /* RED WHEN: an end the service never answered is said as done, or as refused. */
  it('says when the service did not answer an end', async () => {
    const c = await draw();
    service = (method) => (method === 'POST' ? 'silent' : 'answer');
    await press(c, END_B);
    expect(rows(c)).toEqual(['aaa', 'bbb', 'ccc']);
    expect(said(c)).toBe(ENGLISH['accountAndDevices.notAnswered']);
  });

  /* RED WHEN: a list the service did not give is shown as empty or kept from before, or cannot be asked for again. */
  it('says when the service does not answer with the list, and asks again when pressed', async () => {
    service = () => 'silent';
    const c = await draw();
    expect(rows(c)).toEqual([]);
    expect(c.textContent).toContain(ENGLISH['accountAndDevices.unread']);
    service = () => 'answer';
    await press(c, '[data-action=read-sign-ins]');
    expect(rows(c)).toEqual(['aaa', 'bbb', 'ccc']);
  });

  /* RED WHEN: a row that cannot be read is dropped, so a sign-in is left out of a list that looks whole. */
  it('shows no list when a row of it cannot be read', async () => {
    held = [signInRow('aaa', true), { ...signInRow('bbb'), issuedAt: 'not a time' }];
    const c = await draw();
    expect(rows(c)).toEqual([]);
    expect(c.textContent).toContain(ENGLISH['accountAndDevices.unread']);
  });

  /* RED WHEN: Sign out on this page is not the application's own. */
  it("signs out by the application's own way", async () => {
    const c = await draw();
    fireEvent.click(c.querySelector('[data-action=sign-out]')!);
    expect(signOut).toHaveBeenCalledTimes(1);
  });
});

const MAC = 'Macintosh; Intel Mac OS X 10_15_7';
const WINDOWS = 'Windows NT 10.0; Win64; x64';
const ANDROID = 'Linux; Android 10; K';
const IPHONE = 'iPhone; CPU iPhone OS 18_1 like Mac OS X';
const webkit = (system: string, rest: string) =>
  `Mozilla/5.0 (${system}) AppleWebKit/537.36 (KHTML, like Gecko) ${rest}`;
const chrome = (system: string, more = '') => webkit(system, `Chrome/131.0.0.0 Safari/537.36${more}`);
const apple = (system: string, rest: string) => `Mozilla/5.0 (${system}) AppleWebKit/605 (KHTML, like Gecko) ${rest}`;

/** What each browser sends, and what the row calls it. */
const NAMED: readonly (readonly [string, string, string])[] = [
  ['Chrome on a Mac', chrome(MAC), 'Chrome on a Mac'],
  ['Edge on Windows', chrome(WINDOWS, ' Edg/131.0.0.0'), 'Edge on Windows'],
  ['Brave, which sends what Chrome sends', chrome(WINDOWS), 'Chrome on Windows'],
  ['Brave saying its own name', chrome(MAC, ' Brave/131'), 'Brave on a Mac'],
  ['Firefox', `Mozilla/5.0 (${WINDOWS}; rv:133.0) Gecko/20100101 Firefox/133.0`, 'Firefox on Windows'],
  ['Firefox on Android', 'Mozilla/5.0 (Android 14; Mobile; rv:133.0) Gecko/133.0 Firefox/133.0', 'Firefox on Android'],
  ['Safari', apple(MAC, 'Version/18.1 Safari/605'), 'Safari on a Mac'],
  ['Safari on an iPhone', apple(IPHONE, 'Version/18.1 Mobile/15E148 Safari/604.1'), 'Safari on an iPhone'],
  ['Chrome on an iPhone', apple(IPHONE, 'CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1'), 'Chrome on an iPhone'],
  ['Chrome on Android', webkit(ANDROID, 'Chrome/131.0.0.0 Mobile Safari/537.36'), 'Chrome on Android']
];

/** Strings no name can be told from: a browser built on another, a tool, and one cut where the service stops keeping it. */
const UNTOLD: readonly (readonly [string, string])[] = [
  ['Opera', chrome(WINDOWS, ' OPR/116.0.0.0')],
  ['Samsung’s browser', webkit(ANDROID, 'SamsungBrowser/27.0 Chrome/125.0.0.0 Mobile Safari/537.36')],
  ['a tool', 'curl/8'],
  ['a string cut short', chrome(`${MAC}; ${'x'.repeat(200)}`).slice(-200)],
  ['a string as long as the service keeps', chrome(MAC).padStart(200, ' ')]
];

describe('what each sign-in is called', () => {
  const drawOne = async (userAgent: string | null) => {
    held = [signInRow('aaa', true, userAgent)];
    return (await draw()).querySelector('[data-sign-in=aaa]')!;
  };

  /* RED WHEN: a browser or a system is named as another, or not named at all. */
  it.each(NAMED)('%s', async (_which, userAgent, called) => {
    const row = await drawOne(userAgent);
    expect(row.querySelector('[data-browser]')!.textContent).toBe(called);
    expect(row.querySelector('[data-recorded]')).toBeNull();
  });

  /* RED WHEN: a browser that cannot be told is given a name, or what was recorded of it is not shown. */
  it.each(UNTOLD)('does not name %s', async (_which, userAgent) => {
    const row = await drawOne(userAgent);
    expect(row.querySelector('[data-browser]')!.textContent).toBe(ENGLISH['accountAndDevices.unknownBrowser']);
    expect(row.querySelector('[data-recorded]')!.textContent).toContain(userAgent.trim());
  });

  /* RED WHEN: a system that cannot be told is guessed. */
  it('names the browser alone where the system cannot be told', async () => {
    const userAgent = chrome('FreeBSD amd64');
    const row = await drawOne(userAgent);
    expect(row.querySelector('[data-browser]')!.textContent).toBe('Chrome');
    expect(row.querySelector('[data-recorded]')!.textContent).toContain(userAgent);
  });

  /* RED WHEN: a sign-in with no recorded browser is given a name. */
  it('says so where the service recorded no browser', async () => {
    const row = await drawOne(null);
    expect(row.querySelector('[data-browser]')!.textContent).toBe(ENGLISH['accountAndDevices.noBrowser']);
  });

  /* RED WHEN: this browser is not marked as this browser, or the page does not say what to do about a stolen device. */
  it('marks this browser, and says ending is not enough for a stolen device', async () => {
    held = [signInRow('aaa', true)];
    const c = await draw();
    expect(c.querySelector('[data-this-one]')!.textContent).toBe('This browser');
    expect(c.textContent).toContain(
      'If a device is stolen, ending its sign-in is not enough: send your money to a new wallet and ask your company to remove this one.'
    );
  });
});
