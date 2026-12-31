// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://identity.payroll.example/"}
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { messageFrom } from '../testing/a-message.js';
import { act, cleanup, fireEvent, render, screen, waitFor } from '../testing/render.js';

/* The payroll page keeps a page of the wallet loaded, locked and hidden. Here it waits, the browser changes under it, and
 * then its ask comes. */

vi.hoisted(() => {
  process.env['VITE_APP_ORIGIN'] = 'https://app.payroll.example';
});
vi.mock('midnight-identity/browser', () => ({
  ensureBuffer: (): void => undefined,
  passkeysAvailable: (): boolean => true,
  createPasskey: vi.fn(),
  usePasskey: vi.fn()
}));

import { Buffer as PolyfillBuffer } from 'buffer/';

(globalThis as { Buffer?: unknown }).Buffer = PolyfillBuffer;

import type * as Browser from 'midnight-identity/browser';
import { createPasskey, usePasskey } from 'midnight-identity/browser';
import type { ChannelWindow } from 'midnight-identity/profile/channel';
import { READY_PING } from 'midnight-identity/profile/channel';
import type { TestBrowser } from 'midnight-identity/store/browser-store.test-support';
import { standIn } from 'vaults-web-shared/vault-operation.test-support.js';

import { DWELL_MS } from '../framing.js';
import { SessionProvider, useSession } from '../session.js';
import { aPasskeyThatAnswers, type PasskeyThatAnswers } from '../testing/a-passkey-that-answers.js';
import { aFreshBrowser, anotherTab, aWalletHere } from '../testing/wallets-here.js';
import { ApproveEntry } from './approve-entry.js';

const PAGE = 'https://app.payroll.example';
const SIGN_IN = {
  schema: 'midnight-identity/disclosure-request/v1',
  kind: 'sign-in',
  requester: { name: 'Payroll', rdns: 'example.payroll' },
  purpose: 'to sign you in',
  nonce: 'nonce-1',
  expiresAt: Date.now() + 60_000
};

const parent = { postMessage: vi.fn() };
const heard = new Set<(e: MessageEvent) => void>();
const view = standIn<ChannelWindow>({
  opener: null,
  parent,
  location: { ancestorOrigins: [PAGE] },
  addEventListener: (_t: 'message', h: (e: MessageEvent) => void) => void heard.add(h),
  removeEventListener: (_t: 'message', h: (e: MessageEvent) => void) => void heard.delete(h)
});
const asks = (message: unknown = SIGN_IN): void => {
  act(() => {
    for (const h of [...heard]) h(messageFrom(parent, PAGE, message));
  });
};
/** What the page around it does: the frame is shown at a size, or not drawn at all. */
const drawnAt = (width: number, height: number): void => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: height });
  act(() => {
    window.dispatchEvent(new Event('resize'));
  });
};
const loadAgain = vi.fn();
const worker = vi.fn();
const network = vi.fn<(at?: unknown, init?: RequestInit) => Promise<Response>>();

/** The approval screen as the wallet draws it for whatever its store says. */
function Waiting() {
  const { phase } = useSession();
  return (
    <>
      <output data-phase={phase.name} />
      <ApproveEntry phase={phase} entry={null} view={view} embedder={PAGE} loadAgain={loadAgain} />
    </>
  );
}
const phaseIs = (name: string) =>
  waitFor(() => {
    expect(document.querySelector(`[data-phase="${name}"]`)).not.toBeNull();
  });
const waits = async (phase = 'locked') => {
  render(
    <SessionProvider>
      <Waiting />
    </SessionProvider>
  );
  await phaseIs(phase);
};
const approve = () => document.querySelector<HTMLButtonElement>('[data-approve]')!;

let browser: TestBrowser;
beforeEach(async () => {
  vi.clearAllMocks();
  vi.stubGlobal('Worker', worker);
  network.mockReset().mockRejectedValue(new TypeError('no network here'));
  vi.stubGlobal('fetch', network);
  browser = await aFreshBrowser();
  drawnAt(0, 0);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('a page of the wallet that waits, hidden, for its ask', () => {
  it('says it listens, and does nothing else', async () => {
    await aWalletHere();
    await waits();
    expect(parent.postMessage.mock.calls).toEqual([[{ schema: READY_PING }, PAGE]]);
    expect(screen.getByText('Waiting for the request')).toBeTruthy();
    /* RED WHEN: a wallet nobody asked for anything asks for a passkey, starts its worker, reads the network, or shows a control. */
    expect(vi.mocked(usePasskey)).not.toHaveBeenCalled();
    expect(vi.mocked(createPasskey)).not.toHaveBeenCalled();
    expect(worker).not.toHaveBeenCalled();
    expect(network).not.toHaveBeenCalled();
    expect(document.querySelectorAll('button, input, a')).toHaveLength(0);
  });

  it('offers the wallets there are when the ask comes, not those there were when it loaded', async () => {
    const first = await aWalletHere({ name: 'Groceries' });
    await aWalletHere({ name: 'Salary' });
    await waits();
    const other = anotherTab(browser);
    await other.ready();
    await other.forgetWallet(first);
    await waitFor(() => {
      expect(other.wallets()).toHaveLength(1);
    });
    asks();
    /* RED WHEN: a wallet forgotten in another tab while this page waited is offered to answer the ask. */
    await waitFor(() => {
      expect(document.querySelector('[data-ask-window]')).not.toBeNull();
      expect(document.body.textContent).not.toContain('Groceries');
      expect(document.querySelector('[data-wallets-to-choose]')).toBeNull();
    });
  });

  it('begins the time to look before Approve only once it is shown', async () => {
    await aWalletHere();
    await waits();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    try {
      asks();
      await act(async () => void (await vi.advanceTimersByTimeAsync(DWELL_MS * 5)));
      /* RED WHEN: the time a page waited out of sight counts as time the person had to read what they approve. */
      expect(approve().disabled).toBe(true);
      drawnAt(400, 600);
      act(() => void vi.advanceTimersByTime(DWELL_MS - 50));
      expect(approve().disabled).toBe(true);
      act(() => void vi.advanceTimersByTime(100));
      expect(approve().disabled).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('the five minutes of a page that waited', () => {
  const MINUTE = 60_000;
  const passes = (ms: number) => act(() => void vi.advanceTimersByTime(ms));
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    vi.stubGlobal('PublicKeyCredential', class {});
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  /** One turn at a time of the machine's own, since the clock is the test's. */
  const phaseTurns = async (name: string): Promise<void> => {
    for (let turn = 0; document.querySelector(`[data-phase="${name}"]`) === null; turn += 1) {
      if (turn === 400) throw new Error(`the page never came to be ${name}`);
      await act(() => new Promise<void>((resolve) => void setTimeout(resolve, 10)));
    }
  };
  /** Approve, answered by a passkey that signs. */
  const opened = async (passkey: PasskeyThatAnswers): Promise<void> => {
    const { usePasskey: real } = await vi.importActual<typeof Browser>('midnight-identity/browser');
    vi.mocked(usePasskey).mockImplementation(real);
    expect(passkey.prompt).not.toHaveBeenCalled();
    drawnAt(400, 600);
    await act(() => new Promise<void>((resolve) => void setTimeout(resolve, DWELL_MS * 2)));
    act(() => approve().click());
    await phaseTurns('unlocked');
  };

  it('begin when a passkey opens a wallet in it, and never run, hold or count a touch before', async () => {
    const passkey = await aPasskeyThatAnswers();
    await aWalletHere({ passkeys: [passkey.passkey] });
    await waits();
    const listened = vi.spyOn(window, 'addEventListener');
    passes(60 * MINUTE);
    fireEvent.pointerDown(document.body);
    /* RED WHEN: a page nobody opened a wallet in runs a clock, or says that it locked itself. */
    expect(listened).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    expect(document.querySelector('[data-phase="locked"]')).not.toBeNull();
    asks({ ...SIGN_IN, expiresAt: Date.now() + 60 * MINUTE });
    await opened(passkey);
    passes(5 * MINUTE - 10_000);
    /* RED WHEN: the time it waited is taken from the person's five minutes. */
    expect(document.querySelector('[data-phase="unlocked"]')).not.toBeNull();
    passes(10_000);
    await phaseTurns('locked');
  });
});

describe('a page that waited while another wallet was put in its place', () => {
  const served = (script: string) =>
    `<!doctype html><script type="module" src="${script}"></script><div id="app"></div>`;
  let mine: HTMLScriptElement;
  beforeEach(async () => {
    mine = document.createElement('script');
    mine.setAttribute('type', 'module');
    mine.setAttribute('src', '/assets/index-old.js');
    document.head.append(mine);
    await aWalletHere();
    drawnAt(400, 600);
  });
  afterEach(() => {
    mine.remove();
  });
  const pastTheDwell = () => act(() => new Promise<void>((resolve) => void setTimeout(resolve, DWELL_MS + 100)));

  it('is loaded again at the ask, before anything can be approved in it', async () => {
    network.mockResolvedValueOnce(new Response(served('/assets/index-new.js')));
    await waits();
    expect(network).not.toHaveBeenCalled();
    asks();
    /* RED WHEN: a yes is taken in a page whose other parts are no longer served, and fails after the passkey. */
    await waitFor(() => {
      expect(loadAgain).toHaveBeenCalledTimes(1);
    });
    await pastTheDwell();
    expect(approve().disabled).toBe(true);
    expect(network).toHaveBeenCalledWith('/', expect.objectContaining({ cache: 'no-store' }));
  });

  it.each([
    ['the same wallet is served', () => Promise.resolve(new Response(served('./assets/index-old.js?t=1')))],
    ['the server answers with a fault', () => Promise.resolve(new Response(served('/other.js'), { status: 503 }))],
    ['something that is no wallet answers', () => Promise.resolve(new Response('<p>Sign in to this network</p>'))]
  ])('takes the ask when %s', async (_what, answers) => {
    network.mockImplementationOnce(answers);
    await waits();
    asks();
    await pastTheDwell();
    expect(approve().disabled).toBe(false);
    expect(loadAgain).not.toHaveBeenCalled();
  });

  it('takes the ask after two seconds when nothing answers', async () => {
    let stop: AbortSignal | null | undefined;
    network.mockImplementationOnce(
      (_at?: unknown, init?: RequestInit) =>
        new Promise((_answered, failed) => {
          stop = init?.signal;
          stop?.addEventListener('abort', () => failed(new Error('no answer in time')));
        })
    );
    await waits();
    asks();
    await pastTheDwell();
    /* RED WHEN: Approve is offered before it is known whether this page can still do what is approved. */
    expect(approve().disabled).toBe(true);
    await waitFor(() => expect(approve().disabled).toBe(false), { timeout: 3_000 });
    expect(stop?.aborted).toBe(true);
    expect(loadAgain).not.toHaveBeenCalled();
  });

  it('is not loaded again when it has only just been', async () => {
    network.mockResolvedValueOnce(new Response(served('/assets/index-new.js')));
    const entries = vi
      .spyOn(performance, 'getEntriesByType')
      .mockReturnValue([standIn<PerformanceNavigationTiming>({ type: 'reload' })]);
    const age = vi.spyOn(performance, 'now').mockReturnValue(9_000);
    try {
      await waits();
      asks();
      /* RED WHEN: a server that answers two ways has the wallet load over and over under the person. */
      await act(() => Promise.resolve());
      expect(loadAgain).not.toHaveBeenCalled();
    } finally {
      entries.mockRestore();
      age.mockRestore();
    }
  });
});

describe('a page whose wallets can no longer be read when its ask comes', () => {
  /** A newer wallet opens the same store in another tab, which closes it for every page loaded before. */
  const updatedElsewhere = () =>
    new Promise<void>((resolve) => {
      const opening = browser.factory.open('midnight-wallet', 999);
      opening.addEventListener('success', () => {
        opening.result.close();
        resolve();
      });
    });

  it('is loaded again at the ask, and not before it', async () => {
    await aWalletHere();
    await waits();
    await act(updatedElsewhere);
    await phaseIs('closed');
    expect(loadAgain).not.toHaveBeenCalled();
    asks();
    /* RED WHEN: the person's press is answered with an error that a fresh load of the wallet would not show. */
    expect(loadAgain).toHaveBeenCalledTimes(1);
  });

  it('says why when it never could read them, and is not loaded over and over', async () => {
    await updatedElsewhere();
    const { openTheStore } = await import('vaults-web-shared/the-wallets-store.js');
    openTheStore(() => browser.factory);
    await waits('closed');
    asks();
    expect(loadAgain).not.toHaveBeenCalled();
  });
});
