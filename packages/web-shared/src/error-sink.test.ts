/**
 * The page's error sink, driven by a made-up window and a `post` that keeps what it is given, so what would have crossed
 * the wire is read here; that a real browser fires these events is not something this can show.
 */
import { describe, expect, it } from 'vitest';

import { installErrorSink, type SinkPost, sinkUrlFor, type SinkWindow } from './error-sink.js';

type Listener = (event: unknown) => void;

/** A window that records instead of doing, and the posts made through it. */
const rig = () => {
  const listeners = new Map<string, { handler: Listener; capture: boolean }[]>();
  const posted: SinkPost[] = [];
  const originalCalls: string[] = [];
  const responses: unknown[] = [];

  const w: SinkWindow = {
    addEventListener: (type, handler, capture = false) => {
      listeners.set(type, [...(listeners.get(type) ?? []), { handler, capture }]);
    },
    fetch: async () => {
      const next = responses.shift();
      if (next instanceof Error) throw next;
      return next ?? { ok: true, status: 200 };
    },
    console: {
      error: (...a: unknown[]) => originalCalls.push(`error:${a.join(' ')}`),
      warn: (...a: unknown[]) => originalCalls.push(`warn:${a.join(' ')}`)
    },
    location: { href: 'http://localhost:5173/' },
    // Synchronous, so a test never waits: the debounce is not what is under test.
    setTimeout: (fn: () => void) => {
      fn();
      return 0;
    }
  };

  installErrorSink(w, (body) => {
    posted.push(body);
  });

  return {
    w,
    posted,
    originalCalls,
    /** Queue what the next `fetch` should do: a response, or an Error to reject with. */
    willAnswer: (value: unknown) => responses.push(value),
    fire: (type: string, event: unknown) => {
      for (const { handler } of listeners.get(type) ?? []) handler(event);
    },
    /** An event fired at an element that does not bubble: it reaches a window's capturing listeners only. */
    fireAtAnElement: (type: string, event: unknown) => {
      for (const { handler, capture } of listeners.get(type) ?? []) if (capture) handler(event);
    },
    /** Everything posted, flattened to text — what would reach the report. */
    text: () => JSON.stringify(posted)
  };
};

describe('the browser error sink', () => {
  it('keeps an uncaught error, with where it came from', () => {
    const r = rig();
    const error = new TypeError('t is not a function');
    r.fire('error', { error, filename: 'http://localhost:5173/main.tsx', lineno: 4, colno: 1 });
    expect(r.posted).toHaveLength(1);
    expect(r.posted[0]!.page).toBe('http://localhost:5173/');
    expect(r.posted[0]!.entries[0]!.level).toBe('error');
    expect(r.posted[0]!.entries[0]!.message).toContain('TypeError: t is not a function');
    expect(r.posted[0]!.entries[0]!.message).toContain('main.tsx:4:1');
  });

  it('THE ONE A WHITE PAGE NEEDS: a script that fails to load is kept too', () => {
    // RED WHEN: the listener stops capturing: this event does not bubble, and is the failure that leaves a page blank.
    const r = rig();
    r.fireAtAnElement('error', { target: { src: 'http://localhost:5173/main.tsx' } });
    expect(r.posted[0]!.entries[0]!.level).toBe('resource');
    expect(r.posted[0]!.entries[0]!.message).toContain('failed to load');
  });

  it('keeps an unhandled rejection', () => {
    const r = rig();
    r.fire('unhandledrejection', { reason: new Error('nope') });
    expect(r.posted[0]!.entries[0]!.level).toBe('rejection');
    expect(r.posted[0]!.entries[0]!.message).toContain('nope');
  });

  it('keeps console.error and console.warn', () => {
    const r = rig();
    r.w.console.error('boom', 1);
    r.w.console.warn('careful');
    const levels = r.posted.flatMap((p) => p.entries.map((e) => e.level));
    expect(levels).toEqual(['console.error', 'console.warn']);
  });

  it('THE ONE THAT SAYS IT CHANGES NOTHING: the original console is always called', () => {
    const r = rig();
    r.w.console.error('boom');
    r.w.console.warn('careful');
    expect(r.originalCalls).toEqual(['error:boom', 'warn:careful']);
  });

  it('keeps a failed response, by status and path, and hands back the same response', async () => {
    const r = rig();
    const response = { ok: false, status: 503, body: 'the one the caller gets' };
    r.willAnswer(response);
    const got = await r.w.fetch('/api/me');
    expect(got).toBe(response);
    expect(r.posted[0]!.entries[0]!.message).toBe('503 /api/me');
  });

  /* One turn of the event loop: the body's promise is already resolved, so there is nothing to wait for. */
  const settled = () =>
    new Promise((resolve) => {
      setTimeout(resolve, 0);
    });

  /** A response whose body can be read once, like a real one. */
  const answering = (status: number, body: string) => {
    let taken = false;
    return {
      ok: false,
      status,
      text: async () => {
        if (taken) throw new Error('body already read');
        taken = true;
        return body;
      },
      clone: () => ({ text: async () => body })
    };
  };

  it('the REASON is kept beside the status, so two refusals are two events', async () => {
    const r = rig();
    r.willAnswer(answering(400, JSON.stringify({ error: 'you are already on this account' })));
    await r.w.fetch('/api/accounts');
    await settled();
    expect(r.posted[0]!.entries[0]!.message).toBe('400 /api/accounts — you are already on this account');
  });

  /* RED WHEN: a refusal that names its cause with a `code` is recorded without it, with the code after a cut text, or a refusal with no code gets a bracket. */
  it('the CODE the service names beside its text is kept in front of the text', async () => {
    const r = rig();
    r.willAnswer(answering(401, JSON.stringify({ error: 'not signed in', code: 'session-not-valid' })));
    r.willAnswer(answering(400, JSON.stringify({ error: 'no', code: 7 })));
    await r.w.fetch('/api/me');
    await r.w.fetch('/api/accounts');
    await settled();
    expect(r.posted.flatMap((p) => p.entries.map((e) => e.message))).toEqual([
      '401 /api/me — [session-not-valid] not signed in',
      '400 /api/accounts — no'
    ]);
  });

  it('and the caller still gets the body, because the sink read a CLONE', async () => {
    // Reading `response.text()` here would drain the stream the screen
    // is about to read, and every refusal would render as an empty one.
    const r = rig();
    const response = answering(400, JSON.stringify({ error: 'that signer already has access' }));
    r.willAnswer(response);
    const got = await r.w.fetch('/api/accounts/a1/invites');
    await settled();
    expect(got).toBe(response);
    expect(await response.text()).toBe('{"error":"that signer already has access"}');
  });

  it('A SECRET IS REDACTED BEFORE THE BODY IS CUT, NOT AFTER', async () => {
    // RED WHEN: the body is cut first: half a key is too short for the redactor to see. The padding puts the key across the cut.
    const key = '0123456789abcdef'.repeat(4);
    const padding = 'the service refused this request. '.repeat(9).slice(0, 279);
    const r = rig();
    r.willAnswer(answering(400, JSON.stringify({ error: `${padding} ${key}` })));
    await r.w.fetch('/api/accounts/a1/people');
    await settled();

    const wire = r.text();
    expect(wire).not.toContain(key);
    // The half a cut would have left behind, named rather than implied.
    expect(wire).not.toContain(key.slice(0, 20));
    expect(wire).toContain('<redacted:hex>');
  });

  it('says nothing about a response that was fine', async () => {
    const r = rig();
    r.willAnswer({ ok: true, status: 200 });
    await r.w.fetch('/api/health');
    expect(r.posted).toHaveLength(0);
  });

  it('THE ONE THAT SAYS IT SWALLOWS NOTHING: a rejected fetch is re-thrown, unchanged', async () => {
    // A sink that swallows an error is worse than no sink: the screen fails
    // silently and the report says everything is fine.
    const r = rig();
    const failure = new Error('connection refused');
    r.willAnswer(failure);
    await expect(r.w.fetch('/api/me')).rejects.toBe(failure);
    expect(r.posted[0]!.entries[0]!.message).toContain('connection refused');
  });

  it('nothing shaped like a secret crosses the wire', () => {
    const r = rig();
    r.w.console.error('login failed for ' + '{"password":"hunter2","authKey":"0123456789abcdef0123456789abcdef"}');
    r.fire('error', {
      error: new Error('Your wallet seed is: ' + '39aebaeb0a2f4c1d8e7b6a5940312233445566778899aabbccddeeff00112233')
    });
    const wire = r.text();
    expect(wire).not.toContain('hunter2');
    expect(wire).not.toContain('0123456789abcdef');
    expect(wire).not.toContain('39aebaeb');
    expect(wire).toContain('<redacted');
  });

  it('does not watch its own post, so a service that is down cannot start a loop', async () => {
    // The reference to fetch is taken before the wrapper goes on, and the sink
    // posts through that one. Nothing here should have been recorded.
    const r = rig();
    r.willAnswer({ ok: false, status: 500 });
    await r.w.fetch('/api/me');
    const before = r.posted.length;
    expect(before).toBe(1);
    // Posting again must not add entries about the post itself.
    expect(r.posted[0]!.entries).toHaveLength(1);
  });

  it('stops keeping entries long before it could fill anything', () => {
    const r = rig();
    for (let i = 0; i < 500; i += 1) r.w.console.warn(`noise ${i}`);
    const kept = r.posted.reduce((n, p) => n + p.entries.length, 0);
    expect(kept).toBeLessThanOrEqual(500);
    expect(kept).toBeGreaterThan(0);
  });
});

describe('where a page posts what it kept', () => {
  /* RED WHEN: the wallet's page posts to its own address, which serves no report route, or the web application's page stops using the proxied path. */
  it('is the service itself from the wallet and the proxied path from the web application', () => {
    expect(sinkUrlFor('http://localhost:5180/accounts')).toBe('http://localhost:8787/api/dev/web-console');
    expect(sinkUrlFor('http://localhost:5173/')).toBe('/api/dev/web-console');
    expect(sinkUrlFor('not an address')).toBe('/api/dev/web-console');
  });
});
