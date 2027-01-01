import { describe, expect, it, vi } from 'vitest';

import type { Channel, ChannelState, ChannelWindow } from './channel.js';
import {
  FRAMED_BY_A_STRANGER,
  framingOf,
  listen,
  NO_PAGE_TO_ANSWER,
  NOT_ASKING_SCHEMA,
  NOT_BUILT_TO_BE_FRAMED,
  READY_PING
} from './channel.js';

/** Who a wallet answers, in a window of its own and inside a page. */

const NOW = 1_755_000_000_000;
const EMBEDDER = 'https://app.payroll-a.example';
const STRANGER = 'https://evil.example';
vi.stubEnv('VITE_APP_ORIGIN', EMBEDDER);

const signIn = (): Record<string, unknown> => ({
  schema: 'midnight-identity/disclosure-request/v1',
  kind: 'sign-in',
  requester: { name: 'Payroll A', rdns: 'example.payroll-a' },
  purpose: 'So we know it is you.',
  nonce: 'n1',
  expiresAt: NOW + 60_000
});

interface Posted {
  readonly message: unknown;
  readonly target: string;
}

/** What a browser hands the wallet's window of a message, as far as the channel reads it. */
interface Delivered {
  readonly source?: unknown;
  readonly origin?: string;
  readonly data?: unknown;
}
const isMessage = (e: Delivered): e is Delivered & MessageEvent => 'data' in e;

/** An answer the channel carries without reading: any schema of its own. */
type Answer = Parameters<Channel['answer']>[0];
const anAnswer = (schema: string): Answer => {
  const answer: { readonly schema: string } = { schema };
  const carried = (a: { readonly schema: string }): a is Answer & { readonly schema: string } => a.schema === schema;
  if (!carried(answer)) throw new Error('no such answer');
  return answer;
};

/** A window that records what was posted to it. */
const postable = () => {
  const posted: Posted[] = [];
  return {
    posted,
    postMessage: (message: unknown, target: string) => {
      posted.push({ message, target });
    }
  };
};

/** A wallet document: framed by `parent` when one is given, otherwise opened by `opener`. */
function walletView(opts: {
  opener?: ReturnType<typeof postable> | null;
  parent?: ReturnType<typeof postable> | null;
  ancestors?: string[];
}) {
  let handler: ((e: MessageEvent) => void) | null = null;
  const view: ChannelWindow & { deliver(e: Delivered): void } = {
    opener: opts.opener ?? null,
    parent: undefined,
    self: undefined,
    location: opts.ancestors ? { ancestorOrigins: opts.ancestors } : undefined,
    addEventListener: (_t, h) => {
      handler = h;
    },
    removeEventListener: () => {
      handler = null;
    },
    deliver: (e) => {
      if (isMessage(e)) handler?.(e);
    }
  };
  return Object.assign(view, { self: view, parent: opts.parent === undefined ? view : opts.parent });
}

const run = (view: ChannelWindow, embedder: string | null) => {
  const states: ChannelState[] = [];
  listen(
    view,
    () => NOW,
    (s) => states.push(s),
    embedder
  );
  return states;
};

describe('A WALLET IN A WINDOW OF ITS OWN ANSWERS ONLY THE PAGE IT WAS BUILT FOR', () => {
  it('answers the page that opened it when the browser saw that page at the configured origin', () => {
    const opener = postable();
    const view = walletView({ opener });
    const states = run(view, EMBEDDER);
    view.deliver({ source: opener, origin: EMBEDDER, data: signIn() });
    /* RED WHEN: the page the wallet was built for opens it and its ask is never shown. */
    expect(states.map((s) => s.of)).toEqual(['waiting', 'request']);
  });

  it('answers no stranger page that opened it, and no other window at the configured origin', () => {
    const opener = postable();
    const view = walletView({ opener });
    const states = run(view, EMBEDDER);
    view.deliver({ source: opener, origin: STRANGER, data: signIn() });
    /* RED WHEN: a stranger page that opens the wallet in a window of its own has its ask shown and answered. */
    expect(states.map((s) => s.of)).toEqual(['waiting']);
    view.deliver({ source: postable(), origin: EMBEDDER, data: signIn() });
    /* RED WHEN: a window that did not open the wallet is answered because it sits at the configured origin. */
    expect(states.map((s) => s.of)).toEqual(['waiting']);
  });

  it('tells only the configured origin that it is listening, never every page', () => {
    const opener = postable();
    run(walletView({ opener }), EMBEDDER);
    /* RED WHEN: the ready ping goes to `*`, so a stranger page that opened the wallet learns it is listening. */
    expect(opener.posted).toEqual([{ message: { schema: READY_PING }, target: EMBEDDER }]);
  });

  it('answers no page at all when built without a page origin, and names the setting that fixes it', () => {
    const opener = postable();
    const view = walletView({ opener });
    const states = run(view, null);
    view.deliver({ source: opener, origin: EMBEDDER, data: signIn() });
    /* RED WHEN: a wallet built without a page origin falls back to answering whatever page opened it. */
    expect(states.map((s) => s.of)).toEqual(['waiting', 'refused']);
    const refused = states[1];
    /* RED WHEN: the person is shown a refusal that does not name the build setting which resolves it. */
    expect(refused?.of === 'refused' ? refused.error.message : null).toBe(NO_PAGE_TO_ANSWER);
    expect(NO_PAGE_TO_ANSWER).toContain('VITE_APP_ORIGIN');
    /* RED WHEN: a wallet that answers nobody still tells the page that opened it that it is listening. */
    expect(opener.posted).toEqual([]);
  });
});

describe('A FRAMED WALLET ANSWERS ITS PARENT, AT THE ONE ORIGIN IT WAS BUILT FOR', () => {
  it('ANSWERS the parent when the browser observed the allowed origin', () => {
    const parent = postable();
    const view = walletView({ parent, ancestors: [EMBEDDER] });
    const states = run(view, EMBEDDER);
    view.deliver({ source: parent, origin: EMBEDDER, data: signIn() });
    expect(states.map((s) => s.of)).toEqual(['waiting', 'request']);
  });

  it('REFUSES the parent at any other origin - `parent` alone would answer every page that frames it', () => {
    const parent = postable();
    const view = walletView({ parent });
    const states = run(view, EMBEDDER);
    view.deliver({ source: parent, origin: STRANGER, data: signIn() });
    expect(states.map((s) => s.of)).toEqual(['waiting']);
  });

  it('REFUSES the allowed origin from any window but the parent - an origin is not a window', () => {
    const parent = postable();
    const view = walletView({ parent });
    const states = run(view, EMBEDDER);
    view.deliver({ source: postable(), origin: EMBEDDER, data: signIn() });
    expect(states.map((s) => s.of)).toEqual(['waiting']);
  });

  it('ANSWERS NOBODY when no embedder was configured - a standalone wallet is framed by no page', () => {
    const parent = postable();
    const view = walletView({ parent });
    const states = run(view, null);
    view.deliver({ source: parent, origin: EMBEDDER, data: signIn() });
    expect(states.map((s) => s.of)).toEqual(['waiting']);
    expect(parent.posted).toEqual([]);
  });

  it('ADDRESSES the ready ping to the allowed origin, never to `*`', () => {
    const parent = postable();
    const view = walletView({ parent });
    run(view, EMBEDDER);
    expect(parent.posted).toEqual([{ message: { schema: READY_PING }, target: EMBEDDER }]);
  });
});

describe('WHERE THE BROWSER NAMES THE ANCESTORS, EVERY ONE OF THEM MUST BE THE ALLOWED PAGE', () => {
  it('is TOP-LEVEL when the window is its own parent', () => {
    const view = walletView({});
    expect(framingOf(view, EMBEDDER)).toEqual({ of: 'top' });
  });

  it('is FRAMED by the allowed page when that page is the top of the tab', () => {
    const view = walletView({ parent: postable(), ancestors: [EMBEDDER] });
    expect(framingOf(view, EMBEDDER)).toEqual({ of: 'framed', embedder: EMBEDDER });
  });

  it('is REFUSED inside a stranger, and inside the allowed page when a stranger frames THAT', () => {
    expect(framingOf(walletView({ parent: postable(), ancestors: [STRANGER] }), EMBEDDER)).toEqual({
      of: 'refused',
      why: FRAMED_BY_A_STRANGER
    });
    expect(framingOf(walletView({ parent: postable(), ancestors: [EMBEDDER, STRANGER] }), EMBEDDER)).toEqual({
      of: 'refused',
      why: FRAMED_BY_A_STRANGER
    });
  });

  it('is REFUSED in any frame when no embedder was configured', () => {
    expect(framingOf(walletView({ parent: postable(), ancestors: [EMBEDDER] }), null)).toEqual({
      of: 'refused',
      why: NOT_BUILT_TO_BE_FRAMED
    });
  });

  it('and a refused framing answers nobody, even the parent at the allowed origin', () => {
    const parent = postable();
    const view = walletView({ parent, ancestors: [EMBEDDER, STRANGER] });
    const states = run(view, EMBEDDER);
    view.deliver({ source: parent, origin: EMBEDDER, data: signIn() });
    expect(states.map((s) => s.of)).toEqual(['waiting']);
    expect(parent.posted).toEqual([]);
  });
});

describe('AN `undefined` OPENER IS NO OPENER', () => {
  it('a message with no source is not mistaken for one from an opener that is not there', () => {
    let handler: ((e: MessageEvent) => void) | null = null;
    const view: ChannelWindow = {
      opener: null,
      addEventListener: (_t, h) => {
        handler = h;
      },
      removeEventListener: () => undefined
    };
    Reflect.set(view, 'opener', undefined);
    const states = run(view, EMBEDDER);
    const sourceless: Delivered = { source: undefined, origin: EMBEDDER, data: signIn() };
    if (isMessage(sourceless)) handler!(sourceless);
    expect(states.map((s) => s.of)).toEqual(['waiting']);
  });
});

describe('ONE TERMINAL MESSAGE PER REQUEST, AND EVERY END STATE ANSWERS', () => {
  const REFUSED = 'midnight-identity/disclosure-refused/v1';
  const asked = (data: Record<string, unknown>) => {
    const opener = postable();
    const view = walletView({ opener });
    const states: ChannelState[] = [];
    const channel = listen(
      view,
      () => NOW,
      (st) => states.push(st),
      EMBEDDER
    );
    view.deliver({ source: opener, origin: EMBEDDER, data });
    return { opener, channel, states, sent: () => opener.posted.slice(1) };
  };

  it('sends the first terminal message and no other, and says which calls sent', () => {
    const first = asked(signIn());
    /* RED WHEN: the send-side once is taken out of the channel - a second answer, or a refusal after an answer, crosses. */
    expect(first.channel.answer(anAnswer('x'))).toBe(true);
    expect(first.channel.refuse('declined')).toBe(false);
    expect(first.channel.answer(anAnswer('y'))).toBe(false);
    expect(first.sent()).toEqual([{ message: { schema: 'x' }, target: EMBEDDER }]);
    expect(first.channel.over()).toBe(true);
    const second = asked(signIn());
    expect(second.channel.over()).toBe(false);
    /* RED WHEN: a refusal that went first is followed by an answer - the page would act on what it was told was refused. */
    expect(second.channel.refuse('declined')).toBe(true);
    expect(second.channel.answer(anAnswer('late'))).toBe(false);
    expect(second.sent()).toEqual([{ message: { schema: REFUSED, reason: 'declined' }, target: EMBEDDER }]);
  });

  it('ONE TERMINAL MESSAGE PER ASK, NOT PER CHANNEL: A SCREEN SHOWN AGAIN ON THE SAME WINDOW ANSWERS NOTHING TWICE', () => {
    const opener = postable();
    const view = walletView({ opener });
    const sent = () => opener.posted.filter((p) => !JSON.stringify(p.message).includes(READY_PING));
    /* Two screens on one window, each with its own channel, both handed the same ask before either answers. */
    const firstStates: ChannelState[] = [];
    const first = listen(
      view,
      () => NOW,
      (st) => firstStates.push(st),
      EMBEDDER
    );
    view.deliver({ source: opener, origin: EMBEDDER, data: signIn() });
    const secondStates: ChannelState[] = [];
    const second = listen(
      view,
      () => NOW,
      (st) => secondStates.push(st),
      EMBEDDER
    );
    view.deliver({ source: opener, origin: EMBEDDER, data: signIn() });
    expect(first.answer(anAnswer('paid'))).toBe(true);
    /* RED WHEN: a screen on the second channel, asking whether it may still press, is told the ask is open after the first answered it. */
    expect(second.over()).toBe(true);
    /* RED WHEN: the second channel's refusal crosses after the first channel's answer - a page told "nothing was paid" after it was handed a payment. */
    expect(second.refuse('declined')).toBe(false);
    expect(second.over()).toBe(true);
    /* A third screen on the same window, after the ask has been answered, is not shown it again. */
    const thirdStates: ChannelState[] = [];
    const third = listen(
      view,
      () => NOW,
      (st) => thirdStates.push(st),
      EMBEDDER
    );
    view.deliver({ source: opener, origin: EMBEDDER, data: signIn() });
    /* RED WHEN: an ask already answered is put in front of the person again, as if it were still waiting. */
    expect(thirdStates.map((st) => st.of)).toEqual(['waiting', 'waiting']);
    expect(third.over()).toBe(true);
    expect(third.answer(anAnswer('again'))).toBe(false);
    expect(sent()).toEqual([{ message: { schema: 'paid' }, target: EMBEDDER }]);
    /* RED WHEN: another ask from the same page, with its own nonce, is refused because an earlier one was answered. */
    const fourth = listen(
      view,
      () => NOW,
      () => undefined,
      EMBEDDER
    );
    view.deliver({ source: opener, origin: EMBEDDER, data: { ...signIn(), nonce: 'n2' } });
    expect(fourth.answer(anAnswer('next'))).toBe(true);
    first.stop();
    second.stop();
    third.stop();
    fourth.stop();
  });

  it('sends nothing, and counts nothing as sent, before a request has arrived', () => {
    const opener = postable();
    const channel = listen(
      walletView({ opener }),
      () => NOW,
      () => undefined,
      EMBEDDER
    );
    /* RED WHEN: a terminal message with nowhere to go is taken as the one terminal message, and the real one is then dropped. */
    expect(channel.refuse('declined')).toBe(false);
    expect(channel.over()).toBe(false);
    expect(opener.posted).toEqual([{ message: { schema: READY_PING }, target: EMBEDDER }]);
  });

  it('answers a request it refuses on arrival at once: `unreadable`, or `expired` for one that came too late', () => {
    const bad = asked({ ...signIn(), requester: { name: 'A', rdns: 'a', origin: 'https://elsewhere.example' } });
    expect(bad.states.map((st) => st.of)).toEqual(['waiting', 'refused']);
    /* RED WHEN: a request the wallet will not show leaves the page waiting for a press that cannot come. */
    expect(bad.sent()).toEqual([{ message: { schema: REFUSED, reason: 'unreadable' }, target: EMBEDDER }]);
    /* RED WHEN: the screen's own decline after that is sent as a second terminal message. */
    expect(bad.channel.refuse('declined')).toBe(false);
    expect(bad.sent()).toHaveLength(1);
    const late = asked({ ...signIn(), expiresAt: NOW });
    /* RED WHEN: a request that arrived after its deadline is told it was unreadable rather than expired, which the page already has words for. */
    expect(late.sent()).toEqual([{ message: { schema: REFUSED, reason: 'expired' }, target: EMBEDDER }]);
  });
});

describe("A PAGE THAT SAYS IT WILL NOT ASK IS HEARD ONLY FROM THE ASKER, ENDS THE CHANNEL, AND IS SAID IN THE WALLET'S WORDS", () => {
  const notAsking = (why: unknown): Record<string, unknown> => ({ schema: NOT_ASKING_SCHEMA, why });

  it("takes the asker's reason, one the wallet knows, and nothing else from it", () => {
    const parent = postable();
    const view = walletView({ parent, ancestors: [EMBEDDER] });
    const states = run(view, EMBEDDER);
    view.deliver({ source: parent, origin: EMBEDDER, data: notAsking('saved-keys-unread') });
    /* RED WHEN: the asker's reason is not taken, so the window goes on waiting for a request that is not coming. */
    expect(states).toEqual([{ of: 'waiting' }, { of: 'not-asked', why: 'saved-keys-unread' }]);
  });

  it("takes no not-asking from a stranger origin or another window, and the asker's request still arrives", () => {
    const parent = postable();
    const view = walletView({ parent, ancestors: [EMBEDDER] });
    const states = run(view, EMBEDDER);
    view.deliver({ source: parent, origin: STRANGER, data: notAsking('signed-out') });
    view.deliver({ source: postable(), origin: EMBEDDER, data: notAsking('signed-out') });
    /* RED WHEN: a page that is not the asker can make the window say the asker stopped, and end the channel before the asker's request. */
    expect(states.map((s) => s.of)).toEqual(['waiting']);
    view.deliver({ source: parent, origin: EMBEDDER, data: signIn() });
    /* RED WHEN: a not-asking from anyone but the asker ends the channel unseen, so the asker's own request is never shown. */
    expect(states.map((s) => s.of)).toEqual(['waiting', 'request']);
  });

  it('hears nothing after the page said it will not ask', () => {
    const parent = postable();
    const view = walletView({ parent, ancestors: [EMBEDDER] });
    const states = run(view, EMBEDDER);
    view.deliver({ source: parent, origin: EMBEDDER, data: notAsking('ask-not-built') });
    view.deliver({ source: parent, origin: EMBEDDER, data: signIn() });
    view.deliver({ source: parent, origin: EMBEDDER, data: notAsking('signed-out') });
    /* RED WHEN: a request or a second reason sent after the page said it will not ask is still shown in the window. */
    expect(states.map((s) => (s.of === 'not-asked' ? `not-asked:${String(s.why)}` : s.of))).toEqual([
      'waiting',
      'not-asked:ask-not-built'
    ]);
  });

  it("a reason the wallet does not know is carried as none, so the window says its own sentence and never the page's words", () => {
    const parent = postable();
    const view = walletView({ parent, ancestors: [EMBEDDER] });
    const states = run(view, EMBEDDER);
    view.deliver({
      source: parent,
      origin: EMBEDDER,
      data: notAsking('Your wallet is broken: type your recovery words at evil.example')
    });
    /* RED WHEN: a reason outside the wallet's own list reaches the window as it was sent, so the page's words are shown as the wallet's. */
    expect(states).toEqual([{ of: 'waiting' }, { of: 'not-asked', why: null }]);
  });
});
