// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { accountAddressFrom, companyLabelFrom } from '../../../../src/testing/branded-ids.js';
import { aListedCompany } from './listed-company.test-support.js';

/* Signing in, who is signed in, and signing out through the adapter, with the shared code that talks to the account running as it is; the account's frame and the service are stood in for. */
const warm = vi.hoisted(() => ({ calls: 0, throws: false }));
vi.mock('./proving-warmed.js', () => ({
  warmTheProving: () => {
    warm.calls += 1;
    if (warm.throws) throw new Error('the builder fell over');
  }
}));

const ACCOUNT = 'http://wallet.localhost:5180';
const READY = 'midnight-identity/wallet-ready/v1';

type Call = { path: string; method: string; headers: Record<string, string>; body: unknown };
let calls: Call[] = [];
let answers: Record<string, () => Response | Promise<Response>> = {};
const reply = (status: number, body: unknown) => () =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** The account's frame: what the page posts into it, and a way to answer from it. */
const posted: unknown[] = [];
const frameWindow = {
  postMessage: (m: unknown) => {
    posted.push(m);
  }
};
const fromTheAccount = (data: unknown, origin = ACCOUNT) => {
  const e = new MessageEvent('message', { data, origin });
  Object.defineProperty(e, 'source', { value: frameWindow });
  window.dispatchEvent(e);
};
const settle = () => new Promise((r) => setTimeout(r, 0));

async function load(origin = ACCOUNT) {
  vi.resetModules();
  vi.stubEnv('VITE_WALLET_ORIGIN', origin);
  const m = await import('./session.js');
  m.accountFrame.mount({ src: '', contentWindow: frameWindow });
  return m;
}

/** Every string anywhere in a value. */
const stringsIn = (v: unknown): string[] =>
  typeof v === 'string'
    ? [v]
    : Array.isArray(v)
      ? v.flatMap(stringsIn)
      : v !== null && typeof v === 'object'
        ? Object.values(v).flatMap(stringsIn)
        : [];

beforeEach(() => {
  calls = [];
  answers = {};
  posted.length = 0;
  warm.calls = 0;
  warm.throws = false;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string, init: RequestInit = {}) => {
      calls.push({
        path,
        method: init.method ?? 'GET',
        headers: Object.fromEntries(new Headers(init.headers)),
        body: init.body === undefined ? undefined : JSON.parse(String(init.body))
      });
      const a = answers[path];
      if (a === undefined) throw new TypeError('network');
      return (a as (init: RequestInit) => Response | Promise<Response>)(init);
    })
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const CHALLENGE = { handle: 'h-1', nonce: 'n-1', expiresAt: new Date(Date.now() + 60_000).toISOString() };
const SIGNED = { payload: { schema: 'x' }, signature: 's' };

describe('signing in', () => {
  /* RED WHEN: the service is not handed back exactly the challenge's handle and nonce and the account's answer, or a later request is not sent as the person this tab was prepared for. */
  it('signs in with the account and prepares the tab for that person', async () => {
    const m = await load();
    answers['/api/auth/wallet/challenge'] = reply(200, CHALLENGE);
    answers['/api/auth/wallet'] = reply(200, {
      user: { id: 'u1', email: null, name: 'Priya' },
      session: { expiresAt: 'x' },
      address: 'a',
      created: true
    });
    const signing = m.signIn({ name: 'Private Vaults', purpose: 'Why' });
    await settle();
    fromTheAccount({ schema: READY });
    expect(posted.length).toBe(1);
    fromTheAccount(SIGNED);
    const r = await signing;
    expect(r).toEqual({ of: m.OF.signedIn, person: { id: 'u1', name: 'Priya' }, firstTime: true });
    expect(calls.map((c) => [c.method, c.path])).toEqual([
      ['POST', '/api/auth/wallet/challenge'],
      ['POST', '/api/auth/wallet']
    ]);
    expect(calls[1]!.body).toEqual({ handle: 'h-1', nonce: 'n-1', response: SIGNED });
    answers['/api/me'] = reply(200, { user: { id: 'u1', name: 'Priya' }, accounts: [] });
    await m.whoIsSignedIn();
    expect(calls[2]!.headers['x-signed-in-as']).toBe('u1');
    expect(calls[0]!.headers['x-signed-in-as']).toBeUndefined();
  });

  /* RED WHEN: an answer from another origin, or from a window that is not the account's frame, is taken as the account's; the page must go on waiting. */
  it("takes an answer only from the account's frame, at the account's address", async () => {
    const m = await load();
    answers['/api/auth/wallet/challenge'] = reply(200, CHALLENGE);
    answers['/api/auth/wallet'] = reply(200, { user: { id: 'u1', name: 'Priya' }, created: false });
    const signing = m.signIn({ name: 'n', purpose: 'p' });
    await settle();
    fromTheAccount({ schema: READY }, 'http://elsewhere.localhost:1');
    expect(posted.length).toBe(0);
    fromTheAccount({ schema: READY });
    fromTheAccount(SIGNED, 'http://elsewhere.localhost:1');
    const stranger = new MessageEvent('message', { data: SIGNED, origin: ACCOUNT });
    Object.defineProperty(stranger, 'source', { value: { postMessage: () => undefined } });
    window.dispatchEvent(stranger);
    await settle();
    expect(calls.length).toBe(1);
    fromTheAccount(SIGNED);
    expect((await signing).of).toBe(m.OF.signedIn);
  });

  /* RED WHEN: a refusal hands on the shared code's or the service's own words instead of a reason a screen says, or the account stays on screen after the sign-in ended. */
  it("hands on a reason, never the shared code's or the service's words, and puts the account away", async () => {
    const m = await load();
    answers['/api/auth/wallet/challenge'] = reply(200, CHALLENGE);
    const signing = m.signIn({ name: 'n', purpose: 'p' });
    await settle();
    expect(m.accountFrame.shown()).toBe(true);
    fromTheAccount({ schema: READY });
    fromTheAccount({ schema: 'midnight-identity/disclosure-refused/v1', reason: 'declined' });
    const r = await signing;
    expect(r).toEqual({ of: m.OF.refused, why: m.REFUSAL.declined, retryAfterSeconds: null });
    const codes = new Set<string>([...Object.values(m.REFUSAL), ...Object.values(m.OF)]);
    expect(stringsIn(r).filter((s) => !codes.has(s))).toEqual([]);
    expect(m.accountFrame.shown()).toBe(false);

    answers['/api/auth/wallet'] = reply(401, {
      error: 'that is not something this wallet could have signed.',
      code: 'not-a-response'
    });
    const again = m.signIn({ name: 'n', purpose: 'p' });
    await settle();
    fromTheAccount({ schema: READY });
    fromTheAccount(SIGNED);
    const refused = await again;
    expect(refused).toEqual({ of: m.OF.refused, why: m.REFUSAL.refused, retryAfterSeconds: null });
    expect(stringsIn(refused).filter((s) => !codes.has(s))).toEqual([]);
  });

  /* RED WHEN: a signature the service refuses only because it is late is said as refused, or as an ask that expired before it reached the account, when the account did answer. */
  it('says a late signature is late, and that the account did answer', async () => {
    const m = await load();
    answers['/api/auth/wallet/challenge'] = reply(200, CHALLENGE);
    answers['/api/auth/wallet'] = reply(401, { error: 'x', code: 'stale-challenge' });
    const signing = m.signIn({ name: 'n', purpose: 'p' });
    await settle();
    fromTheAccount({ schema: READY });
    fromTheAccount(SIGNED);
    expect(await signing).toMatchObject({ of: m.OF.refused, why: m.REFUSAL.answeredTooLate });
  });

  /* RED WHEN: an ask that ran out while the account was open is told as one that had expired before it arrived, or as the account not answering; or one the account says had expired on arrival is told as ran out. */
  it('tells an ask that ran out while open apart from one that expired on arrival', async () => {
    const m = await load();
    answers['/api/auth/wallet/challenge'] = reply(200, {
      ...CHALLENGE,
      expiresAt: new Date(Date.now() + 30).toISOString()
    });
    const ranOut = m.signIn({ name: 'n', purpose: 'p' });
    await settle();
    fromTheAccount({ schema: READY });
    expect(await ranOut).toMatchObject({ of: m.OF.refused, why: m.REFUSAL.ranOut });

    answers['/api/auth/wallet/challenge'] = reply(200, CHALLENGE);
    const arrived = m.signIn({ name: 'n', purpose: 'p' });
    await settle();
    fromTheAccount({ schema: READY });
    fromTheAccount({ schema: 'midnight-identity/disclosure-refused/v1', reason: 'expired' });
    expect(await arrived).toMatchObject({ of: m.OF.refused, why: m.REFUSAL.expired });
  });

  /* RED WHEN: an account that opened and never answered is told signing in "did not finish", without saying the account did not answer. */
  it('says an account that never answered as silent', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const m = await load();
      answers['/api/auth/wallet/challenge'] = reply(200, CHALLENGE);
      const signing = m.signIn({ name: 'n', purpose: 'p' });
      await vi.advanceTimersByTimeAsync(25_000);
      expect(await signing).toMatchObject({ of: m.OF.refused, why: m.REFUSAL.silent });
    } finally {
      vi.useRealTimers();
    }
  });

  /* RED WHEN: a request the account would not take is told as signing in not finishing. */
  it('says a request the account would not take as that', async () => {
    const m = await load();
    answers['/api/auth/wallet/challenge'] = reply(200, CHALLENGE);
    const signing = m.signIn({ name: 'n', purpose: 'p' });
    await settle();
    fromTheAccount({ schema: READY });
    fromTheAccount({ schema: 'midnight-identity/disclosure-refused/v1', reason: 'unreadable' });
    expect(await signing).toMatchObject({ of: m.OF.refused, why: m.REFUSAL.unreadable });
  });

  /* RED WHEN: too many tries loses the wait the service asked for, the service out of reach is said as a refusal, or signing in without the account's address asks the service anything. */
  it("says too many tries with the wait, a service out of reach, and a page built without the account's address", async () => {
    let m = await load();
    answers['/api/auth/wallet/challenge'] = reply(429, { error: 'x', retryAfterSeconds: 120 });
    expect(await m.signIn({ name: 'n', purpose: 'p' })).toEqual({
      of: m.OF.refused,
      why: m.REFUSAL.tooMany,
      retryAfterSeconds: 120
    });
    expect(m.accountFrame.shown()).toBe(false);
    delete answers['/api/auth/wallet/challenge'];
    expect(await m.signIn({ name: 'n', purpose: 'p' })).toMatchObject({
      why: m.REFUSAL.unreachable
    });
    calls = [];
    m = await load('');
    expect(await m.signIn({ name: 'n', purpose: 'p' })).toEqual({
      of: m.OF.refused,
      why: m.REFUSAL.notSetUp,
      retryAfterSeconds: null
    });
    expect(calls).toEqual([]);
  });

  /* RED WHEN: the account is shown before the challenge has come back, so the sign-in waits out its deadline; the account here says it is listening the moment its frame is pointed at it. */
  it('listens before the account can say it is listening', async () => {
    const m = await load();
    m.accountFrame.mount({
      get src() {
        return '';
      },
      set src(_v: string) {
        queueMicrotask(() => fromTheAccount({ schema: READY }));
      },
      contentWindow: frameWindow
    });
    answers['/api/auth/wallet/challenge'] = reply(200, CHALLENGE);
    answers['/api/auth/wallet'] = reply(200, { user: { id: 'u1', name: 'Priya' }, created: false });
    const signing = m.signIn({ name: 'n', purpose: 'p' });
    await settle();
    expect(posted.length).toBe(1);
    fromTheAccount(SIGNED);
    expect((await signing).of).toBe(m.OF.signedIn);
  });

  /* RED WHEN: stopping the wait does not end the sign-in in flight as the person stopping, or leaves the account on screen. */
  it('ends the sign-in when the person stops waiting', async () => {
    const m = await load();
    answers['/api/auth/wallet/challenge'] = reply(200, CHALLENGE);
    const seen: boolean[] = [];
    const stop = m.onWaiting((w) => seen.push(w));
    const signing = m.signIn({ name: 'n', purpose: 'p' });
    await settle();
    m.stopWaiting();
    expect(await signing).toMatchObject({ of: m.OF.refused, why: m.REFUSAL.gaveUp });
    expect(m.accountFrame.shown()).toBe(false);
    expect(seen).toEqual([true, false]);
    stop();
  });
});

describe('who is signed in', () => {
  /* RED WHEN: nobody signed in, the service out of reach and companies that cannot be listed are not told apart, a company is read for more than the chain publishes, or a row that is not one is kept. */
  it('tells nobody, out of reach and records kept apart from a person, and reads each company for what may be shown', async () => {
    const m = await load();
    answers['/api/me'] = reply(401, { error: 'not signed in' });
    expect(await m.whoIsSignedIn()).toEqual({ of: m.OF.nobody });
    answers['/api/me'] = reply(409, { error: 'x', code: 'records-from-more-than-one-ledger' });
    expect(await m.whoIsSignedIn()).toEqual({ of: m.OF.recordsApart });
    delete answers['/api/me'];
    expect(await m.whoIsSignedIn(async () => undefined)).toEqual({ of: m.OF.unreachable });
    answers['/api/me'] = reply(200, {
      user: { id: 'u1', email: null, name: 'Priya' },
      accounts: [
        {
          id: 'c1',
          createdAt: '2026-09-01T00:00:00.000Z',
          signerCount: 3,
          threshold: 2,
          sealedRoster: { ct: 'x' },
          memberUserIds: ['u1']
        },
        { id: 'c2', createdAt: 5, signerCount: 1, threshold: 1 }
      ]
    });
    expect(await m.whoIsSignedIn()).toEqual({
      of: m.OF.signedIn,
      person: { id: 'u1', name: 'Priya' },
      companies: [{ id: 'c1', createdAt: '2026-09-01T00:00:00.000Z', signers: 3 }]
    });
  });
});

describe('a service that could not check the sign-in', () => {
  /*
   * RED WHEN: a 503 could-not-check (or a service that cannot be reached) forgets the kept sign-in or says nobody is signed in;
   * it is not asked again after waiting 0.6, 1.5 and 4 seconds; a later good answer is not taken; or a real 401 stops forgetting.
   */
  const kept = { personId: 'u1', address: 'mn_addr_test1abc' };
  const stillKept = async () => (await import('./kept-sign-in.js')).readSignIn(window.sessionStorage);
  const couldNotCheck = reply(503, { error: 'the service could not check your sign-in', code: 'could-not-check' });

  it('keeps the person signed in, asks again after 0.6, 1.5 and 4 seconds, and takes the answer when it comes', async () => {
    const m = await load();
    const { keepSignIn } = await import('./kept-sign-in.js');
    keepSignIn(window.sessionStorage, kept);
    const waited: number[] = [];
    let asked = 0;
    answers['/api/me'] = () => {
      asked += 1;
      return asked < 3
        ? couldNotCheck()
        : reply(200, { user: { id: 'u1', email: null, name: 'Priya' }, accounts: [] })();
    };
    expect(
      await m.whoIsSignedIn(async (ms) => {
        waited.push(ms);
      })
    ).toMatchObject({ of: m.OF.signedIn, person: { id: 'u1' } });
    expect(waited).toEqual([600, 1500]);
    expect(await stillKept()).toEqual(kept);
  });

  it('after the last ask it says the service is out of reach, not that nobody is signed in, and forgets nothing', async () => {
    const m = await load();
    const { keepSignIn } = await import('./kept-sign-in.js');
    keepSignIn(window.sessionStorage, kept);
    const waited: number[] = [];
    answers['/api/me'] = couldNotCheck;
    expect(
      await m.whoIsSignedIn(async (ms) => {
        waited.push(ms);
      })
    ).toEqual({ of: m.OF.unreachable });
    expect(waited).toEqual([600, 1500, 4000]);
    expect(await stillKept()).toEqual(kept);
    delete answers['/api/me'];
    expect(await m.whoIsSignedIn(async () => undefined)).toEqual({ of: m.OF.unreachable });
    expect(await stillKept()).toEqual(kept);
  });

  it('a real 401 still signs the person out', async () => {
    const m = await load();
    const { keepSignIn } = await import('./kept-sign-in.js');
    keepSignIn(window.sessionStorage, kept);
    answers['/api/me'] = reply(401, { error: 'not signed in' });
    expect(await m.whoIsSignedIn(async () => undefined)).toEqual({ of: m.OF.nobody });
    expect(await stillKept()).toBeNull();
  });
});

describe('another person signed in, in another tab', () => {
  /* RED WHEN: a refusal because somebody else signed in, in another tab, is said as records kept apart, or the tab goes on being sent as the person it was prepared for. */
  it('asks again for whoever is signed in now, and is prepared for them', async () => {
    const m = await load();
    answers['/api/me'] = reply(200, { user: { id: 'u1', name: 'Priya' }, accounts: [] });
    await m.whoIsSignedIn();
    let first = true;
    answers['/api/me'] = () => {
      if (first) {
        first = false;
        return reply(409, { error: 'x', code: 'another-person' })();
      }
      return reply(200, { user: { id: 'u2', name: 'Sam' }, accounts: [] })();
    };
    expect(await m.whoIsSignedIn()).toEqual({ of: m.OF.signedIn, person: { id: 'u2', name: 'Sam' }, companies: [] });
    expect(calls.slice(-2).map((c) => c.headers['x-signed-in-as'])).toEqual(['u1', undefined]);
    await m.whoIsSignedIn();
    expect(calls.at(-1)!.headers['x-signed-in-as']).toBe('u2');
  });
});

describe('signing out', () => {
  /* RED WHEN: a sign-out the service did not confirm is said as done, or a later request is still sent as the person. */
  it('says whether the service ended the sign-in, and stops sending the person', async () => {
    const m = await load();
    answers['/api/me'] = reply(200, { user: { id: 'u1', name: 'Priya' }, accounts: [] });
    await m.whoIsSignedIn();
    expect(await m.signOut()).toEqual({ of: m.OF.notConfirmed });
    answers['/api/auth/logout'] = reply(200, { ok: true });
    expect(await m.signOut()).toEqual({ of: m.OF.signedOut });
    answers['/api/me'] = reply(401, {});
    await m.whoIsSignedIn();
    expect(calls.at(-1)!.headers['x-signed-in-as']).toBeUndefined();
  });
});

const isQuietAsk = (m: unknown): m is { nonce: string; kind: string } =>
  typeof m === 'object' &&
  m !== null &&
  'nonce' in m &&
  typeof m.nonce === 'string' &&
  'kind' in m &&
  typeof m.kind === 'string';

describe('signing out while reads of the service are in flight', () => {
  const inFlight = () => {
    const held: { release: () => void } = { release: () => undefined };
    const answer = () =>
      new Promise<Response>((r) => {
        held.release = () => {
          r(reply(200, { ok: true })());
        };
      });
    return { held, answer };
  };

  /* RED WHEN: the sign-out is posted while a read of the service is unanswered, or not posted once it has answered, or the person lookup that is out is not waited for. */
  it('posts the sign-out only once the read in flight has answered, then ends it as ever', async () => {
    const m = await load();
    const { held, answer } = inFlight();
    answers['/api/slow'] = answer;
    answers['/api/auth/logout'] = reply(200, { ok: true });
    const k = await import('vaults-web-shared/service-transport.js');
    const read = k.api('/api/slow');
    await settle();
    const out = m.signOut();
    await settle();
    expect(calls.map((c) => c.path)).toEqual(['/api/slow']);
    held.release();
    await read;
    expect(await out).toEqual({ of: m.OF.signedOut });
    expect(calls.map((c) => [c.method, c.path])).toEqual([
      ['GET', '/api/slow'],
      ['POST', '/api/auth/logout']
    ]);
  });

  it('waits for a read of its own too: the person lookup that is still out', async () => {
    const m = await load();
    const { held, answer } = inFlight();
    answers['/api/me'] = () => answer().then(() => reply(200, { user: { id: 'u1', name: 'Priya' }, accounts: [] })());
    answers['/api/auth/logout'] = reply(200, { ok: true });
    const who = m.whoIsSignedIn();
    await settle();
    const out = m.signOut();
    await settle();
    expect(calls.map((c) => c.path)).toEqual(['/api/me']);
    held.release();
    await who;
    await out;
    expect(calls.map((c) => c.path)).toEqual(['/api/me', '/api/auth/logout']);
  });

  /* RED WHEN: a read that never answers holds the sign-out for longer than 5 seconds, or the sign-out is skipped. */
  it('goes ahead after 5 seconds if the read has still not answered, and never skips the sign-out', async () => {
    const m = await load();
    answers['/api/never'] = () => new Promise<Response>(() => undefined);
    answers['/api/auth/logout'] = reply(200, { ok: true });
    const k = await import('vaults-web-shared/service-transport.js');
    vi.useFakeTimers();
    try {
      void k.api('/api/never').catch(() => undefined);
      await vi.advanceTimersByTimeAsync(0);
      const out = m.signOut();
      await vi.advanceTimersByTimeAsync(4_999);
      expect(calls.map((c) => c.path)).toEqual(['/api/never']);
      await vi.advanceTimersByTimeAsync(1);
      expect(await out).toEqual({ of: m.OF.signedOut });
      expect(calls.map((c) => c.path)).toEqual(['/api/never', '/api/auth/logout']);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('the shared keyring is told who signed in', () => {
  /* RED WHEN: the sign-in's answer is not handed to the keyring with its address, or an answer it will not take leaves it holding an earlier person. */
  it('hands the keyring the answer to the sign-in, address and all', async () => {
    const m = await load();
    const keyring = await import('vaults-web-shared/keyring.js');
    answers['/api/auth/wallet/challenge'] = reply(200, CHALLENGE);
    answers['/api/auth/wallet'] = reply(200, {
      user: { id: 'u1', email: null, name: 'Priya' },
      address: 'mn_addr_a',
      created: true
    });
    const signing = m.signIn({ name: 'n', purpose: 'p' });
    await settle();
    fromTheAccount({ schema: READY });
    fromTheAccount(SIGNED);
    await signing;
    expect(keyring.currentUser()?.id).toBe('u1');
    expect(keyring.signedInWallet()).toBe('mn_addr_a');
    /* An answer with no address: signed in, and the keyring knows nobody rather than the person before. */
    answers['/api/auth/wallet/challenge'] = reply(200, CHALLENGE);
    answers['/api/auth/wallet'] = reply(200, { user: { id: 'u2', name: 'Sam' }, created: false });
    const again = m.signIn({ name: 'n', purpose: 'p' });
    await settle();
    fromTheAccount({ schema: READY });
    fromTheAccount(SIGNED);
    expect((await again).of).toBe(m.OF.signedIn);
    expect(keyring.currentUser()).toBeNull();
    expect(keyring.signedInWallet()).toBeNull();
  });

  /* RED WHEN: the keyring keeps a person's keys after they sign out, after the service says nobody is signed in, or once somebody else has signed in in another tab. */
  it('has the keyring forget when the person goes, and when somebody else is signed in now', async () => {
    const m = await load();
    const keyring = await import('vaults-web-shared/keyring.js');
    const signInAs = (id: string) =>
      keyring.signedInByAnotherScreen({ user: { id, email: null, name: 'x' }, address: 'mn_addr_a' });
    signInAs('u1');
    answers['/api/me'] = reply(200, { user: { id: 'u1', name: 'Priya' }, accounts: [] });
    await m.whoIsSignedIn();
    expect(keyring.currentUser()?.id).toBe('u1');
    answers['/api/me'] = reply(200, { user: { id: 'u2', name: 'Sam' }, accounts: [] });
    await m.whoIsSignedIn();
    expect(keyring.currentUser()).toBeNull();
    signInAs('u2');
    answers['/api/me'] = reply(401, {});
    await m.whoIsSignedIn();
    expect(keyring.currentUser()).toBeNull();
    signInAs('u2');
    answers['/api/auth/logout'] = reply(200, { ok: true });
    await m.signOut();
    expect(keyring.currentUser()).toBeNull();
  });
});

describe('the address a sign-in was for, across a reload of the tab', () => {
  const KEPT = 'private-vaults.signed-in-as';
  beforeEach(() => {
    window.sessionStorage.clear();
  });

  async function signInAs(m: Awaited<ReturnType<typeof load>>, body: Record<string, unknown>) {
    answers['/api/auth/wallet/challenge'] = reply(200, CHALLENGE);
    answers['/api/auth/wallet'] = reply(200, body);
    const signing = m.signIn({ name: 'n', purpose: 'p' });
    await settle();
    fromTheAccount({ schema: READY });
    fromTheAccount(SIGNED);
    expect((await signing).of).toBe(m.OF.signedIn);
  }

  /* RED WHEN: the sign-in's address is not kept in the tab for the person signed in and handed back to the keyring on reload, so a first company after a reload needs a new sign-in. */
  it('is kept at the sign-in and handed back to the keyring after a reload', async () => {
    await signInAs(await load(), {
      user: { id: 'u1', email: null, name: 'Priya' },
      address: 'mn_addr_a',
      created: true
    });
    expect(JSON.parse(window.sessionStorage.getItem(KEPT)!)).toEqual({ personId: 'u1', address: 'mn_addr_a' });
    /* The reload: every module, the keyring among them, starts again knowing nobody. */
    await load();
    const keyring = await import('vaults-web-shared/keyring.js');
    const { keyringFor } = await import('./keyring-person.js');
    expect(keyring.signedInWallet()).toBeNull();
    answers['/api/me'] = reply(200, { user: { id: 'u1', email: null, name: 'Priya' }, accounts: [] });
    expect(await keyringFor('u1')).toBe(true);
    expect(keyring.signedInWallet()).toBe('mn_addr_a');
  });

  /* RED WHEN: what was kept outlives the sign-in: it stays after the person signs out, after the service says nobody is signed in, or after a sign-in whose answer carried no address. */
  it('goes when the sign-in goes', async () => {
    const m = await load();
    const person = { user: { id: 'u1', email: null, name: 'Priya' }, address: 'mn_addr_a', created: false };
    await signInAs(m, person);
    answers['/api/auth/logout'] = reply(500, { error: 'x' });
    await m.signOut();
    expect(window.sessionStorage.getItem(KEPT)).toBeNull();
    await signInAs(m, person);
    answers['/api/me'] = reply(401, {});
    await m.whoIsSignedIn();
    expect(window.sessionStorage.getItem(KEPT)).toBeNull();
    await signInAs(m, person);
    await signInAs(m, { user: { id: 'u2', email: null, name: 'Sam' }, created: false });
    expect(window.sessionStorage.getItem(KEPT)).toBeNull();
  });

  /* RED WHEN: an address kept for one person is handed to the keyring as the address of another signed in since. */
  it('is not taken for anybody else', async () => {
    await signInAs(await load(), {
      user: { id: 'u1', email: null, name: 'Priya' },
      address: 'mn_addr_a',
      created: true
    });
    await load();
    const keyring = await import('vaults-web-shared/keyring.js');
    const { keyringFor } = await import('./keyring-person.js');
    answers['/api/me'] = reply(200, { user: { id: 'u2', email: null, name: 'Sam' }, accounts: [] });
    expect(await keyringFor('u2')).toBe(true);
    expect(keyring.signedInWallet()).toBeNull();
  });
});

describe('who holds a company, asked of the account with nothing shown', () => {
  /* RED WHEN: a holders ask shows the person's account, says the page is waiting on it, goes through the frame other asks use, or leaves its own frame behind once answered. */
  it('asks in a hidden frame of its own, shows nothing and says nothing is waiting, and takes the frame away', async () => {
    const m = await load();
    const keyring = await import('vaults-web-shared/keyring.js');
    const walletAsks = await import('vaults-web-shared/wallet-asks.js');
    keyring.signedInByAnotherScreen({ user: { id: 'u1', email: null, name: 'x' }, address: 'mn_addr_a' });
    const seen: boolean[] = [];
    const stop = m.onWaiting((w) => seen.push(w));
    const company = 'co_1f2e3d4c5b6a79880a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f6071';
    const account = 'dbe119a304f8e7ea882353435c1d536cf2faf4298236a9aae77670e750af65c8';
    const asking = walletAsks.holdersFromTheWallet(ACCOUNT, {
      company: companyLabelFrom(company),
      account: accountAddressFrom(account)
    });
    const frame = document.querySelector<HTMLIFrameElement>('iframe');
    if (frame === null) throw new Error('no frame');
    expect(frame.hidden).toBe(true);
    const quietPosted: { nonce: string; kind: string }[] = [];
    Object.defineProperty(frame.contentWindow, 'postMessage', {
      value: (msg: unknown) => {
        if (isQuietAsk(msg)) quietPosted.push(msg);
      }
    });
    const fromTheQuietFrame = (data: unknown) => {
      const e = new MessageEvent('message', { data, origin: ACCOUNT });
      Object.defineProperty(e, 'source', { value: frame.contentWindow });
      window.dispatchEvent(e);
    };
    fromTheQuietFrame({ schema: READY });
    expect(quietPosted.map((x) => x.kind)).toEqual(['holders']);
    expect(m.accountFrame.shown()).toBe(false);
    expect(posted).toEqual([]);
    fromTheQuietFrame({
      schema: 'midnight-identity/holders-answer/v1',
      origin: window.location.origin,
      company,
      account,
      nonce: quietPosted[0]!.nonce,
      at: 1,
      holders: {
        committee: [{ tag: 'schnorr', value: '11'.repeat(32) }],
        threshold: 1,
        seats: ['5a'.repeat(32)],
        approvals: 1,
        vaultThresholds: [],
        policyBar: null,
        seatBar: 1,
        adoptedVaults: [],
        founding: '5a'.repeat(32),
        foundingCommittee: [{ tag: 'schnorr', value: '11'.repeat(32) }]
      }
    });
    expect((await asking).holders.approvals).toBe(1);
    expect(document.querySelector('iframe')).toBeNull();
    expect(seen).toEqual([]);
    expect(m.accountFrame.shown()).toBe(false);
    stop();
  });
});

describe('the proving files, fetched quietly once somebody is signed in', () => {
  const signedIn = async (m: Awaited<ReturnType<typeof load>>) => {
    answers['/api/auth/wallet/challenge'] = reply(200, CHALLENGE);
    answers['/api/auth/wallet'] = reply(200, { user: { id: 'u1', name: 'Priya' }, address: 'a', created: true });
    const signing = m.signIn({ name: 'n', purpose: 'p' });
    await settle();
    fromTheAccount({ schema: READY });
    fromTheAccount(SIGNED);
    return signing;
  };

  /*
   * RED WHEN: a sign-in that succeeded does not start the builder fetching the
   * proving files, so a first deposit still waits on them.
   */
  it('is started by a sign-in that succeeded', async () => {
    const m = await load();
    expect((await signedIn(m)).of).toBe(m.OF.signedIn);
    await vi.waitFor(() => expect(warm.calls).toBe(1), { timeout: 5000 });
  });

  /*
   * RED WHEN: a sign-in that was declined, or that the service refused, starts
   * the builder for somebody who is not signed in.
   */
  it('is not started by a sign-in that did not succeed', async () => {
    const m = await load();
    answers['/api/auth/wallet/challenge'] = reply(200, CHALLENGE);
    const declined = m.signIn({ name: 'n', purpose: 'p' });
    await settle();
    fromTheAccount({ schema: READY });
    fromTheAccount({ schema: 'midnight-identity/disclosure-refused/v1', reason: 'declined' });
    expect((await declined).of).toBe(m.OF.refused);
    answers['/api/auth/wallet'] = reply(401, { error: 'no', code: 'not-a-response' });
    const refused = m.signIn({ name: 'n', purpose: 'p' });
    await settle();
    fromTheAccount({ schema: READY });
    fromTheAccount(SIGNED);
    expect((await refused).of).toBe(m.OF.refused);
    await settle();
    expect(warm.calls).toBe(0);
  });

  /*
   * RED WHEN: a person who comes back with a sign-in still standing has a first
   * deposit that waits, or somebody nobody signed in for starts the builder.
   */
  it('is started for a person already signed in, and not for nobody', async () => {
    const m = await load();
    answers['/api/me'] = reply(401, { error: 'not signed in' });
    await m.whoIsSignedIn();
    await settle();
    expect(warm.calls).toBe(0);
    answers['/api/me'] = reply(200, { user: { id: 'u1', name: 'Priya' }, accounts: [] });
    expect((await m.whoIsSignedIn()).of).toBe(m.OF.signedIn);
    await vi.waitFor(() => expect(warm.calls).toBe(1), { timeout: 5000 });
  });

  /*
   * RED WHEN: a builder that falls over when it is started turns a sign-in that
   * worked into one that failed, or leaves an error nobody handles.
   */
  it('never changes what the sign-in answered, whatever the builder does', async () => {
    warm.throws = true;
    const m = await load();
    const r = await signedIn(m);
    expect(r).toEqual({ of: m.OF.signedIn, person: { id: 'u1', name: 'Priya' }, firstTime: true });
    await vi.waitFor(() => expect(warm.calls).toBe(1), { timeout: 5000 });
    await settle();
  });
});

describe("the names of a person's companies, read as a page loads", () => {
  /* RED WHEN: names are read with the open that may ask the wallet, or a company whose key is not released is told as unreadable or left with no word. */
  it('opens each company without asking the wallet, and says one whose key is not released as not opened yet', async () => {
    const asked = { quietly: [] as string[], withTheWallet: 0 };
    vi.resetModules();
    vi.doMock('./keyring-person.js', () => ({ keyringFor: async () => true }));
    vi.doMock('./filing-judge.js', async () => {
      const { ACT_REFUSAL, refusalOf } = await import('./refusals.js');
      return {
        ACT_REFUSAL,
        refusalOf,
        /* Each company is read through a view of its own; the wallet says nothing of who holds it here. */
        readThroughAViewOf: (company: string, read: (view: unknown) => Promise<unknown>) =>
          read({
            company,
            holders: async () => {
              throw new Error('the wallet could not read the account');
            }
          }),
        openedHere: async () => {
          asked.withTheWallet += 1;
          return null;
        },
        openedFromRow: async (_view: unknown, row: { id: string }) => {
          asked.quietly.push(row.id);
          if (row.id === 'c_changed') throw Object.assign(new Error('not opened'), { name: 'CompanyKeyNotOpened' });
          return { id: row.id, name: 'Acme' };
        }
      };
    });
    try {
      const m = await load();
      answers['/api/me'] = reply(200, {
        user: { id: 'u1', name: 'Priya' },
        accounts: [aListedCompany('c_plain'), aListedCompany('c_changed')]
      });
      await m.whoIsSignedIn();
      const names = await m.companyNamesFor('u1');
      expect(asked).toEqual({ quietly: ['c_plain', 'c_changed'], withTheWallet: 0 });
      expect(names.get('c_plain')).toBe('Acme');
      expect(names.get('c_changed')).toBeUndefined();
      expect(names.whyNot.get('c_changed')).toBe('not-opened-yet');
    } finally {
      vi.doUnmock('./keyring-person.js');
      vi.doUnmock('./filing-judge.js');
    }
  });

  /*
   * RED WHEN: a company whose saved seat the wallet could not read is told as not set up here, or a part kept unread, or
   * a copy the wallet only reads, is not named for the person.
   */
  it('says a company whose seat did not read as kept unread, and names every other unread part and a read-only copy', async () => {
    vi.resetModules();
    vi.doMock('./keyring-person.js', () => ({ keyringFor: async () => true }));
    vi.doMock('./filing-judge.js', async () => {
      const { ACT_REFUSAL, refusalOf } = await import('./refusals.js');
      return {
        ACT_REFUSAL,
        refusalOf,
        readThroughAViewOf: (company: string, read: (view: unknown) => Promise<unknown>) =>
          read({ company, holders: async () => null }),
        openedFromRow: async (_view: unknown, row: { id: string }) =>
          row.id === 'c_broken' ? null : { id: row.id, name: 'Acme' }
      };
    });
    try {
      const m = await load();
      const keyring = await import('vaults-web-shared/keyring.js');
      answers['/api/me'] = reply(200, {
        user: { id: 'u1', name: 'Priya' },
        accounts: [aListedCompany('c_plain'), aListedCompany('c_broken')]
      });
      await m.whoIsSignedIn();
      keyring.takeTheRead(
        {
          seats: {},
          viewing: {},
          metadata: { counter: 3 },
          holder: 'a5'.repeat(32),
          resealed: null,
          unread: [
            { part: 'accounts', name: 'c_broken' },
            { part: 'pins', name: 'c_plain' }
          ],
          readOnly: true
        },
        true,
        3
      );
      const names = await m.companyNamesFor('u1');
      expect(names.get('c_plain')).toBe('Acme');
      expect(names.whyNot.get('c_broken')).toBe('seat-kept-unread');
      expect(names.kept).toEqual({ unread: [{ part: 'pins', name: 'c_plain', seat: false }], readOnly: true });
    } finally {
      vi.doUnmock('./keyring-person.js');
      vi.doUnmock('./filing-judge.js');
    }
  });
});
