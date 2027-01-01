// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';

import { REGISTRY } from './attributes.js';
import type { ActEnded, ChannelState, ChannelWindow } from './channel.js';
import { ACT_ENDED_SCHEMA, listen, READY_PING } from './channel.js';
import { asked, parseAsk, parseRequest, PROGRESS_SCHEMA, RequestError } from './request.js';

const NOW = 1_755_000_000_000;
const ORIGIN = 'https://payroll-a.example';
vi.stubEnv('VITE_APP_ORIGIN', ORIGIN);

/** The refusal `work` ends in, which a test expects of it. */
const refusalOf = (work: () => unknown): RequestError => {
  try {
    work();
  } catch (e) {
    if (e instanceof RequestError) return e;
    throw e;
  }
  throw new Error('should have refused');
};

const wire = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  schema: 'midnight-identity/disclosure-request/v1',
  requester: { name: 'Payroll A', rdns: 'example.payroll-a' },
  purpose: 'To pay you, we need to know who you are.',
  wants: [
    { attribute: 'given-name', required: true },
    { attribute: 'email', required: false, reason: 'For your payslip.' }
  ],
  nonce: 'n1',
  expiresAt: NOW + 60_000,
  ...over
});

describe('THE ORIGIN IS OBSERVED, NEVER CLAIMED', () => {
  it('the parsed request carries the origin the PARSER was handed', () => {
    const request = parseRequest(wire(), ORIGIN, NOW);
    expect(request.requester.origin).toBe(ORIGIN);
  });

  it('A REQUEST THAT NAMES ITS OWN ORIGIN IS REFUSED BY NAME, NOT IGNORED', () => {
    /* Ignoring it would leave an honest sender believing it was honoured, and a dishonest one free to try again. */
    for (const payload of [
      wire({ requester: { name: 'A', rdns: 'a', origin: 'https://someone-else.example' } }),
      wire({ origin: 'https://someone-else.example' })
    ]) {
      expect(refusalOf(() => parseRequest(payload, ORIGIN, NOW)).code).toBe('claims-its-own-origin');
    }
  });

  it('even an origin that AGREES with the observed one is refused', () => {
    /* The field is not checked, it is absent: one that is sometimes read can be made to be read. */
    expect(() => parseRequest(wire({ requester: { name: 'A', rdns: 'a', origin: ORIGIN } }), ORIGIN, NOW)).toThrow(
      RequestError
    );
  });

  it('an origin nobody could authenticate is refused before anything is shown', () => {
    for (const bad of ['', 'http://payroll-a.example', 'null']) {
      expect(() => parseRequest(wire(), bad, NOW)).toThrow(RequestError);
    }
  });
});

describe('the request is parsed, never guessed', () => {
  it('a different schema is refused with both names in the sentence', () => {
    const refused = refusalOf(() => parseRequest(wire({ schema: 'something/else' }), ORIGIN, NOW));
    expect(refused.code).toBe('wrong-schema');
    expect(refused.message).toContain('something/else');
  });

  it('a want that does not say whether it is required is refused, never defaulted', () => {
    /* Required and optional are shown differently, and the difference is not the wallet's to guess. */
    expect(() => parseRequest(wire({ wants: [{ attribute: 'given-name' }] }), ORIGIN, NOW)).toThrow(RequestError);
  });

  it('an expired request is refused', () => {
    expect(() => parseRequest(wire(), ORIGIN, NOW + 60_001)).toThrow(RequestError);
  });

  it('a request asking for nothing is refused', () => {
    expect(() => parseRequest(wire({ wants: [] }), ORIGIN, NOW)).toThrow(RequestError);
  });

  it('the same attribute twice is refused', () => {
    expect(() =>
      parseRequest(
        wire({
          wants: [
            { attribute: 'email', required: true },
            { attribute: 'email', required: false }
          ]
        }),
        ORIGIN,
        NOW
      )
    ).toThrow(RequestError);
  });
});

describe('the requester cannot define an attribute', () => {
  it('an unknown name is SHOWN as unknown and never becomes an attribute', () => {
    const request = parseRequest(
      wire({
        wants: [
          { attribute: 'given-name', required: true },
          { attribute: 'national-insurance-number', required: true }
        ]
      }),
      ORIGIN,
      NOW
    );
    const rows = asked(request, REGISTRY);
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.known)).toEqual([true, false]);
    expect(REGISTRY.knows('national-insurance-number')).toBe(false);
  });

  /* Refused, not dropped: a want carrying a value would be a payer naming where a payee is paid, and dropping it in silence
   * leaves an honest page believing it counted. The shape is refused, so no list of forbidden names has to be kept. */
  it('A REQUEST THAT NAMES AN ADDRESS IS NOT SERVED THAT ADDRESS', () => {
    /* The one that costs money: a payer proposing the payee's own address. */
    expect(() =>
      parseRequest(
        wire({
          wants: [
            {
              attribute: 'receiving-address',
              required: true,
              address: 'mn_shield-addr_undeployed1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq'
            }
          ]
        }),
        ORIGIN,
        NOW
      )
    ).toThrow(/never what the answer is/u);

    /* And on the request itself, where no kind of ask may name one. */
    expect(() =>
      parseRequest(
        wire({
          wants: [{ attribute: 'receiving-address', required: true }],
          address: 'mn_shield-addr_undeployed1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq'
        }),
        ORIGIN,
        NOW
      )
    ).toThrow(/telling somebody where their own money goes/u);

    /* A sign-in has no `wants` to hide one in: the refusal is read before the kind is, so it covers every kind. */
    expect(() =>
      parseAsk(
        wire({
          kind: 'sign-in',
          address: 'mn_shield-addr_undeployed1qqqq'
        }),
        ORIGIN,
        NOW
      )
    ).toThrow(RequestError);

    /* Each has a code of its own: one that named the wrong place would tell a page something untrue of its message. */
    const inAWant = wire({ wants: [{ attribute: 'given-name', required: true, address: 'anything' }] });
    expect(refusalOf(() => parseRequest(inAWant, ORIGIN, NOW)).code).toBe('a-want-proposes-a-value');
    const onTheRequest = wire({ wants: [{ attribute: 'given-name', required: true }], address: 'anything' });
    expect(refusalOf(() => parseRequest(onTheRequest, ORIGIN, NOW)).code).toBe('proposes-an-address');
  });

  it('a rule sent alongside a name is refused, and our definition is untouched', () => {
    expect(() =>
      parseRequest(
        wire({
          wants: [
            {
              attribute: 'given-name',
              required: true,
              validate: { of: 'text', maxLength: 2 },
              selfAssertable: false,
              sensitivity: 'sensitive'
            }
          ]
        }),
        ORIGIN,
        NOW
      )
    ).toThrow(/is asked for with a 'validate' beside it/u);
    /* The registry is this wallet's, and nothing that arrives in a request changes it. */
    expect(REGISTRY.definitionOf('given-name')!.validate).toEqual({
      of: 'text',
      minLength: 1,
      maxLength: 100
    });
  });

  it('AND THE THREE FIELDS A WANT MAY CARRY STILL PASS', () => {
    const request = parseRequest(
      wire({
        wants: [{ attribute: 'given-name', required: true, reason: 'for your payslip' }]
      }),
      ORIGIN,
      NOW
    );
    expect(Object.keys(request.wants[0]!).sort()).toEqual(['attribute', 'reason', 'required']);
  });
});

describe('the channel observes the origin and answers only there', () => {
  const anOpener = () => ({ postMessage: vi.fn<(message: unknown, target: string) => void>() });
  const channelFor = (opener: ReturnType<typeof anOpener>) => {
    const handlers: ((event: MessageEvent) => void)[] = [];
    const states: ChannelState[] = [];
    const view: ChannelWindow = {
      opener,
      addEventListener: (_t, h) => {
        handlers.push(h);
      },
      removeEventListener: () => {
        /* not exercised here */
      }
    };
    const channel = listen(
      view,
      () => NOW,
      (s) => states.push(s),
      ORIGIN
    );
    const deliver = (data: unknown, source: unknown = opener): void => {
      const arrived = Object.defineProperty(new MessageEvent('message', { origin: ORIGIN, data }), 'source', {
        value: source
      });
      for (const h of handlers) h(arrived);
    };
    return { channel, states, deliver };
  };

  it('pings the opener at the page origin only, with a constant and no data at all', () => {
    const opener = anOpener();
    channelFor(opener);
    /* RED WHEN: the ready ping goes to `*` instead of the one page origin the wallet answers. */
    expect(opener.postMessage).toHaveBeenCalledWith({ schema: READY_PING }, ORIGIN);
    expect(opener.postMessage.mock.calls[0]?.[0]).toStrictEqual({ schema: READY_PING });
  });

  it('takes the origin off the EVENT and hands it to the parser', () => {
    const opener = anOpener();
    const { states, deliver } = channelFor(opener);
    deliver(wire());
    const last = states[states.length - 1]!;
    expect(last.of).toBe('request');
    expect(last.of === 'request' && last.request.requester.origin).toBe(ORIGIN);
  });

  it('ignores a message from anything that is not the page that opened this tab', () => {
    const opener = anOpener();
    const { states, deliver } = channelFor(opener);
    deliver(wire(), anOpener());
    expect(states.map((s) => s.of)).toEqual(['waiting']);
  });

  it('ANSWERS ONLY THE ORIGIN IT OBSERVED', () => {
    const opener = anOpener();
    const { channel, deliver } = channelFor(opener);
    deliver(wire());
    const answer: ActEnded = {
      schema: ACT_ENDED_SCHEMA,
      nonce: 'n1',
      intent: 'any',
      ended: 'done',
      step: 1,
      steps: 1,
      unconfirmed: 0
    };
    expect(channel.answer(answer)).toBe(true);
    const last = opener.postMessage.mock.calls[opener.postMessage.mock.calls.length - 1]!;
    expect(last[1]).toBe(ORIGIN);
  });

  it('ONE REQUEST - a second, while the first is on screen, is ignored', () => {
    const opener = anOpener();
    const { states, deliver } = channelFor(opener);
    deliver(wire());
    deliver(wire({ purpose: 'Actually we want everything.' }));
    const requests = states.filter((s) => s.of === 'request');
    expect(requests).toHaveLength(1);
    expect(requests[0]!.of === 'request' && requests[0]!.request.purpose).toBe(
      'To pay you, we need to know who you are.'
    );
  });

  it('a refusal says only that it was refused', () => {
    const opener = anOpener();
    const { channel, deliver } = channelFor(opener);
    deliver(wire());
    channel.refuse('declined');
    const last = opener.postMessage.mock.calls[opener.postMessage.mock.calls.length - 1]!;
    expect(last[0]).toEqual({
      schema: 'midnight-identity/disclosure-refused/v1',
      reason: 'declined'
    });
    expect(last[1]).toBe(ORIGIN);
  });

  it('AND A REFUSED REQUEST IS ANSWERED AT THE OBSERVED ORIGIN, NOT THE CLAIMED ONE', () => {
    /* The one case where the origin the browser saw and the one the page claims differ. */
    const opener = anOpener();
    const { channel, deliver } = channelFor(opener);
    deliver(wire({ requester: { name: 'A', rdns: 'a', origin: 'https://elsewhere.example' } }));
    channel.refuse('declined');
    const last = opener.postMessage.mock.calls[opener.postMessage.mock.calls.length - 1]!;
    expect(last[1]).toBe(ORIGIN);
    expect(last[1]).not.toBe('https://elsewhere.example');
  });

  it('a bad request becomes a `refused` state carrying the named reason', () => {
    const opener = anOpener();
    const { states, deliver } = channelFor(opener);
    deliver(wire({ requester: { name: 'A', rdns: 'a', origin: 'https://elsewhere.example' } }));
    const last = states[states.length - 1]!;
    expect(last.of).toBe('refused');
    expect(last.of === 'refused' && last.error.code).toBe('claims-its-own-origin');
  });
});

describe("AN ASKER SAYS IT KNOWS THE WALLET'S WORD FOR BEING AT WORK", () => {
  it('only by naming exactly that message, and saying so widens nothing else', () => {
    const plain = parseAsk(wire(), ORIGIN, NOW);
    /* RED WHEN: an ask that said nothing is marked as hearing progress, or the field appears on every ask. */
    expect('hearsProgress' in plain).toBe(false);
    const hears = parseAsk(wire({ progress: PROGRESS_SCHEMA }), ORIGIN, NOW);
    /* RED WHEN: the parser drops the field an asker set, so a page that knows the message is never told the wallet is at work. */
    expect(hears.hearsProgress).toBe(true);
    for (const other of ['midnight-identity/wallet-progress/v2', true, 1, { schema: PROGRESS_SCHEMA }]) {
      /* RED WHEN: anything but the exact name is taken as knowing it. */
      expect('hearsProgress' in parseAsk(wire({ progress: other }), ORIGIN, NOW), String(other)).toBe(false);
    }
    /* RED WHEN: saying it changes what the person is shown or asked for. */
    const { hearsProgress: _said, ...rest } = hears;
    expect(rest).toEqual(plain);
    expect(PROGRESS_SCHEMA).toBe('midnight-identity/wallet-progress/v1');
  });
});
