// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import type * as keyringModule from 'vaults-web-shared/keyring.js';
import type * as serviceTransportModule from 'vaults-web-shared/service-transport.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type * as companyRecordsModule from './adapters/company-records.js';
import type * as creationStandingModule from './adapters/creation-standing.js';
import type * as filingJudgeModule from './adapters/filing-judge.js';
import type { PageView } from './adapters/filing-judge.js';
import type * as sessionModule from './adapters/session.js';
import { ENGLISH } from './english.test-support.js';
import { untilPageShown, untilShown } from './page-shown.test-support.js';
import { PAGE, PAGES } from './pages.js';
import { Root } from './root.js';
import { go } from './router.js';
import type * as sessionContextModule from './session.js';
import type { Session as SessionType } from './session.js';

/* The application from its root, for a person who signs for two companies: which company is shown after a reload, and
 * what becomes of a form when the company changes. The wallet and the service are stood in for. */
vi.hoisted(() => {
  vi.stubEnv('VITE_WALLET_ORIGIN', 'http://wallet.localhost:5180');
});
const kr = vi.hoisted(() => ({
  acts: [] as Record<string, string>[],
  hold: null as Promise<void> | null,
  person: 'u1',
  listed: ['c-1', 'c-2'] as string[],
  seats: null as { ids: string[]; all: boolean } | null,
  unreachable: false,
  session: null as SessionType | null
}));
const LABEL = vi.hoisted(() => `co_${'c1'.repeat(32)}`);
vi.mock('./adapters/session.js', async (real) => ({
  ...(await real<typeof sessionModule>()),
  whoIsSignedIn: async () =>
    kr.unreachable
      ? { of: 'unreachable' }
      : {
          of: 'signed-in',
          person: { id: kr.person, name: 'Priya' },
          companies: kr.listed.map((id) => ({ id, createdAt: '2026-09-01T00:00:00.000Z', signers: 2 }))
        },
  companyNamesFor: async () =>
    Object.assign(
      new Map([
        ['c-1', 'Northwind'],
        ['c-2', 'Contoso']
      ]),
      { whyNot: new Map() }
    ),
  approvalsNeededFor: async () => new Map()
}));
/* What the application hands its pages, kept for a test to tell it a company was created, as the setup wizard does. */
vi.mock('./session.js', async (real) => {
  const actual = await real<typeof sessionContextModule>();
  return {
    ...actual,
    SessionProvider: (given: Parameters<typeof actual.SessionProvider>[0]) => {
      kr.session = given.session;
      return actual.SessionProvider(given);
    }
  };
});
vi.mock('./adapters/filing-judge.js', async (real) => ({ ...(await real<typeof filingJudgeModule>()) }));
vi.mock('./adapters/approvers-on-page.js', () => ({ seatThresholdRefusedOnThePage: async () => null }));
vi.mock('vaults-web-shared/keyring.js', async (real) => ({
  ...(await real<typeof keyringModule>()),
  currentUser: () => ({ id: kr.person }),
  companiesWithASeatHere: () => kr.seats,
  forgetLocally: () => undefined,
  resumeSession: async () => null,
  actOnACompanyInTheWallet: async (intent: Record<string, string>) => {
    kr.acts.push(intent);
    if (kr.hold !== null) await kr.hold;
    return { of: 'done', steps: 1, outcome: { state: 'filed' } };
  }
}));
vi.mock('vaults-web-shared/service-transport.js', async (real) =>
  (await import('./adapters/service-in-memory.test-support.js')).withTheView({
    ...(await real<typeof serviceTransportModule>()),
    api: async () => ({ companyLabel: LABEL, contractAddress: 'c0'.repeat(32) })
  })
);
const nothing = { of: 'read', value: [] } as const;
vi.mock('./adapters/company-records.js', async (real) => ({
  ...(await real<typeof companyRecordsModule>()),
  readCompany: async (_person: string, view: PageView) => ({
    of: 'open',
    id: view.company,
    name: view.company === 'c-1' ? 'Northwind' : 'Contoso',
    signers: [],
    approvalsNeeded: { of: 'read', value: 2 },
    approvalsForSigners: {
      of: 'read',
      value: { count: 2, raisedAboveTheAccount: false, vaultsAtThatNumber: [], seated: 2 }
    },
    proposals: nothing,
    runs: nothing,
    people: nothing,
    vaults: nothing,
    invitations: nothing,
    vendorsBelief: { of: 'read', value: { vendors: [], notBelieved: [], notPayable: [], rows: [] } }
  })
}));
vi.mock('./adapters/creation-standing.js', async (real) => ({
  ...(await real<typeof creationStandingModule>()),
  creationOf: async (id: string | null) => ({
    company: id,
    standing: null,
    awaitingSecondPress: false,
    kept: false,
    confirmedFinished: false,
    mark: null
  })
}));

/* The pages the tests open load on demand; loaded here, once, so no test waits on that load. */
await Promise.all([import('./screens/landing.js'), import('./screens/invitations.js'), import('./screens/home.js')]);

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
Element.prototype.scrollIntoView ??= function scrollIntoView() {
  return undefined;
};
Element.prototype.hasPointerCapture ??= function hasPointerCapture() {
  return false;
};

const q = (s: string): HTMLElement | null => document.body.querySelector<HTMLElement>(s);
const shown = (s: string) => untilShown(() => q(s), s);
const settle = async () => {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 20));
  });
};
const click = async (s: string) => {
  fireEvent.click(await shown(s));
  await settle();
};
const type = (field: string, value: string) =>
  fireEvent.input(q(`[data-panel] [data-field=${field}]`)!, { target: { value } });
async function open(at: string) {
  window.history.replaceState(null, '', at);
  const view = render(<Root />);
  await untilPageShown(view.container);
  await settle();
  return view;
}
/** The shortcut that opens the list of companies, as a person holding Ctrl presses it. */
const switchShortcut = async () => {
  fireEvent.keyDown(document.activeElement ?? document.body, { key: '.', code: 'Period', ctrlKey: true });
  await settle();
};
const companyShown = () => q('[data-action=company-switcher] [data-shown-name]')?.textContent ?? null;

beforeEach(() => {
  kr.acts = [];
  kr.hold = null;
  kr.person = 'u1';
  kr.listed = ['c-1', 'c-2'];
  kr.seats = null;
  kr.unreachable = false;
  window.sessionStorage.clear();
});
afterEach(cleanup);

const inThePanel = (field: string) => document.querySelector<HTMLInputElement>(`[data-panel] [data-field=${field}]`);
const pressBeside = async () => {
  fireEvent.pointerDown(document.body);
  fireEvent.click(document.body);
  await settle();
};
/** An invitation typed for Northwind, on its Invitations page. */
const inviteInNorthwind = async () => {
  await open(PAGES.landing.path);
  await click('[data-companies] [data-company=c-1]');
  act(() => go(PAGE.invitations));
  await untilPageShown(document.body);
  await click('[data-action=invite]');
  type('name', 'Ada');
  type('start-date', '2026-11-01');
  type('amount', '12.5');
};

describe('a form typed for one company', () => {
  /* RED WHEN: what was typed for Northwind is sent in Contoso, the company changed to under the open form. */
  it('stays where it is when the shortcut asks for another company, and is sent in its own', async () => {
    await inviteInNorthwind();
    await switchShortcut();
    expect(q('[data-company-switcher]')).toBeNull();
    expect(companyShown()).toBe('Northwind');
    await click('[data-action=send-invite]');
    expect(kr.acts.map((a) => a['record'])).toEqual(['c-1']);
  });

  /* RED WHEN: a page or the other view, asked for from the command bar, takes the person away from what they typed. */
  it('stays open when the command bar asks for another page or view', async () => {
    await inviteInNorthwind();
    await click('[data-action=open-command-bar]');
    await click('[data-command-bar] [data-line=payroll]');
    await click('[data-action=open-command-bar]');
    await click('[data-command-bar] [data-line=switchView]');
    expect(window.location.pathname).toBe(PAGES.invitations.path);
    expect(inThePanel('name')?.value).toBe('Ada');
  });

  /* RED WHEN: an empty form holds the person in a company, or stays open over another. */
  it('is closed, and the company changed, when nothing is held in it', async () => {
    await open(PAGES.landing.path);
    await click('[data-companies] [data-company=c-1]');
    act(() => go(PAGE.invitations));
    await untilPageShown(document.body);
    await click('[data-action=invite]');
    await switchShortcut();
    await click('[data-company-switcher] [data-company=c-2]');
    expect(companyShown()).toBe('Contoso');
    expect(q('[data-panel]')).toBeNull();
  });

  /* RED WHEN: a press beside the panel, X or Esc closes it while the wallet runs what it asked, or a shortcut changes the company then. */
  it('cannot be closed while its action runs', async () => {
    let release = (): void => undefined;
    kr.hold = new Promise<void>((r) => {
      release = r;
    });
    await inviteInNorthwind();
    await click('[data-action=send-invite]');
    await pressBeside();
    await click('[data-panel] [data-slot=sheet-close]');
    fireEvent.keyDown(q('[data-panel]')!, { key: 'Escape' });
    await settle();
    await switchShortcut();
    expect(q('[data-panel] [data-invite-working]')).not.toBeNull();
    expect(q('[data-company-switcher]')).toBeNull();
    release();
    await settle();
    expect(q('[data-invite=sent]')).not.toBeNull();
  });

  /* RED WHEN: a press beside the panel loses the link that is shown only there, or the panel stays once the link was copied. */
  it('keeps the link of an invitation just sent until it is copied', async () => {
    vi.stubGlobal('navigator', Object.assign(navigator, { clipboard: { writeText: async () => undefined } }));
    await inviteInNorthwind();
    await click('[data-action=send-invite]');
    await pressBeside();
    await switchShortcut();
    expect(q('[data-company-switcher]')).toBeNull();
    expect(q('[data-invite=sent] input[readonly]')).not.toBeNull();
    await click('[data-invite=sent] button[data-size=sm]');
    await pressBeside();
    expect(q('[data-panel]')).toBeNull();
  });
});

describe('the link of an invitation just sent', () => {
  const sentThenPressedBeside = async (writes: () => Promise<void>) => {
    vi.stubGlobal('navigator', Object.assign(navigator, { clipboard: { writeText: writes } }));
    await inviteInNorthwind();
    await click('[data-action=send-invite]');
    await click('[data-invite=sent] button[data-size=sm]');
    await pressBeside();
  };

  /* RED WHEN: a browser that would not copy the link lets a press beside the panel lose it, or one copied by hand holds the panel open. */
  it('is still held when the browser would not copy it, until it is copied by hand', async () => {
    await sentThenPressedBeside(async () => {
      throw new Error('denied');
    });
    const link = q('[data-invite=sent] input[readonly]');
    expect(link).not.toBeNull();
    fireEvent.copy(link!);
    await settle();
    await pressBeside();
    expect(q('[data-panel]')).toBeNull();
  });
});

describe('the company a person picked', () => {
  /* RED WHEN: a reload shows the first company in the list in place of the one picked. */
  it('is the one shown again after a reload', async () => {
    await open(PAGES.landing.path);
    await click('[data-companies] [data-company=c-2]');
    expect(companyShown()).toBe('Contoso');
    cleanup();
    await open(PAGES.invitations.path);
    expect(companyShown()).toBe('Contoso');
  });

  /* RED WHEN: a list that leaves out the company picked opens another one in its place. */
  it('is never another when the list leaves it out', async () => {
    await open(PAGES.landing.path);
    await click('[data-companies] [data-company=c-2]');
    cleanup();
    kr.listed = ['c-1'];
    await open(PAGES.invitations.path);
    expect(q('[data-choose-a-company]')).not.toBeNull();
    expect(q('[data-action=invite]')).toBeNull();
    /* RED WHEN: picking a company from the list shown in place of a page does not open that page. */
    await click('[data-companies] [data-company=c-1]');
    await untilPageShown(document.body);
    expect(companyShown()).toBe('Northwind');
    expect(window.location.pathname).toBe(PAGES.invitations.path);
    expect(q('[data-action=invite]')).not.toBeNull();
  });

  /* RED WHEN: a company just created is forgotten when the service does not answer then, and the one held before opens in its place. */
  it('is the one just created, though the service did not answer when it was', async () => {
    kr.listed = ['c-1'];
    await open(PAGES.invitations.path);
    expect(companyShown()).toBe('Northwind');
    kr.unreachable = true;
    await act(() => kr.session!.companiesChanged('c-2'));
    expect(q('[data-screen=service-unreachable]')).not.toBeNull();
    kr.unreachable = false;
    kr.listed = ['c-1', 'c-2'];
    await click('[data-screen=service-unreachable] button');
    await untilPageShown(document.body);
    expect(companyShown()).toBe('Contoso');
  });

  /* RED WHEN: with several companies and none picked, one of them opens without a word. */
  it('is asked for when there are several and none is picked, and not when there is one', async () => {
    await open(PAGES.invitations.path);
    expect(q('[data-choose-a-company]')).not.toBeNull();
    cleanup();
    kr.listed = ['c-1'];
    await open(PAGES.invitations.path);
    expect(companyShown()).toBe('Northwind');
  });

  /* RED WHEN: one person's pick opens a company for the next person signed in from this tab. */
  it('is kept for that person alone', async () => {
    await open(PAGES.landing.path);
    await click('[data-companies] [data-company=c-2]');
    cleanup();
    kr.person = 'u2';
    await open(PAGES.invitations.path);
    expect(q('[data-choose-a-company]')).not.toBeNull();
  });

  /* RED WHEN: a company the saved keys hold a seat in is missing from the list with no word, or a full list is said to lack one. */
  it('is said to be missing when the saved keys hold a seat the list leaves out', async () => {
    kr.seats = { ids: ['c-1', 'c-2'], all: true };
    await open(PAGES.landing.path);
    expect(q('[data-company-not-listed]')).toBeNull();
    cleanup();
    kr.listed = ['c-1'];
    await open(PAGES.landing.path);
    expect(q('[data-company-not-listed]')?.textContent).toBe(ENGLISH['company.notListed']);
    await click('[data-companies] [data-company=c-1]');
    await switchShortcut();
    expect(q('[data-company-switcher] [data-company-not-listed]')).not.toBeNull();
    /* RED WHEN: the word is lost with the saved keys a reload lets go of, or once an action leaves its own company's alone, or is not said in a form that invites, in the one company there is. */
    for (const seats of [null, { ids: ['c-1'], all: false }]) {
      cleanup();
      kr.seats = seats;
      await open(PAGES.invitations.path);
      await click('[data-action=invite]');
      expect(q('[data-panel] [data-company-not-listed]')).not.toBeNull();
    }
  });
});
