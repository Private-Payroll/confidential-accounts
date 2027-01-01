// @vitest-environment node
/** Every sentence a conversion can end on is written for both directions, and none says more than is known. */
import { CONVERSION_STATES, CONVERSION_STOPS } from 'midnight-identity/profile/act-intents-converter';
import type { ActEnded } from 'midnight-identity/profile/channel';
import { describe, expect, it } from 'vitest';

import {
  type Direction,
  earlierEnded,
  landedIn,
  linesAsked,
  SENTENCES,
  type WhyStopped,
  whyWords,
  wordsFor
} from './conversion-words.js';

const WORDS = SENTENCES['en'] ?? {};
const DIRECTIONS: readonly Direction[] = ['wrap', 'unwrap'];
const ENDINGS = ['not-sent', 'refused', 'never-landed'] as const;
const WHYS: readonly WhyStopped[] = [
  ...CONVERSION_STATES.filter((state) => state !== 'landed'),
  ...CONVERSION_STOPS,
  'stopped',
  'not-looked'
];

interface End {
  readonly state?: string;
  readonly why?: ActEnded['why'];
  readonly code?: string;
  readonly unconfirmed?: number;
}
const ended = ({ state, why = 'stopped', code, unconfirmed = 0 }: End): ActEnded => ({
  schema: 'midnight-identity/act-ended/v1',
  nonce: 'n1',
  intent: 'wrap',
  ended: 'stopped',
  step: 1,
  steps: 4,
  unconfirmed,
  why,
  ...(code === undefined ? {} : { code }),
  ...(state === undefined ? {} : { outcome: { state } })
});
const TOKENS = ['00'.repeat(32), 'ab'.repeat(32)];
const askFor = (direction: Direction, token: string, lookAgain: 'yes' | 'no') =>
  wordsFor(direction, { name: direction, fields: { token, amount: '7', payment: 'cd'.repeat(32), lookAgain } });
const last = (direction: Direction, end: End) => {
  const { title, lines } = askFor(direction, 'ab'.repeat(32), 'no').ended(ended(end), null);
  return [title.key, lines[0]?.key];
};

describe.each(DIRECTIONS)('the words of a conversion, %s', (direction) => {
  it('are all written, for a token with a name and for one without, and none is written that is never said', () => {
    /* A refusal is said with its amount, by the end. */
    const used = new Set(WHYS.filter((why) => why !== 'refused').map((why) => whyWords(why, direction).key));
    for (const token of TOKENS) {
      const moved = { token, amount: 7n };
      const about = { ...moved, direction, origin: 'x', account: 'x', address: 'x', fee: 1n };
      for (const lookAgain of ['yes', 'no'] as const) {
        const words = askFor(direction, token, lookAgain);
        const { title, refused, checks, approving, paysFrom, running, lines, ended: end } = words;
        const ends = [undefined, ...CONVERSION_STATES].map((state) =>
          end(ended(state === undefined ? {} : { state }), null)
        );
        const all = [
          title,
          approving,
          running,
          ...(paysFrom === undefined ? [] : [paysFrom]),
          ...checks,
          ...lines,
          ...(refused === null ? [] : [refused])
        ];
        for (const said of [...all, ...ends])
          for (const { key } of 'title' in said ? [said.title, ...said.lines] : [said]) used.add(key);
      }
      used.add(landedIn(direction, 'x').key);
      for (const ending of ['landed', ...ENDINGS] as const) used.add(earlierEnded(moved, ending).key);
      const earlier = earlierEnded(moved, 'landed');
      for (const { key } of linesAsked({ ...about, isFromAnother: true, wasTried: true, earlier })) used.add(key);
    }
    /* RED WHEN: a person is shown the name of a sentence in place of the sentence. */
    expect([...used].filter((key) => typeof WORDS[key] !== 'string')).toEqual([]);
    /* Said elsewhere: the steps, NIGHT and another payment, and a listed token's line. */
    const elsewhere = /^act\.convert\.(?:step|.*night|over\.another-open|shown\.token-(?:listed|verified))/u;
    const other = direction === 'wrap' ? 'unwrap' : 'wrap';
    const isOthers = (key: string) => new RegExp(`[-.]${other}(?:-|$)`, 'u').test(key);
    const its = Object.keys(WORDS).filter((key) => key.startsWith('act.convert.') && !elsewhere.test(key));
    /* RED WHEN: a sentence stays in the file after the last thing that said it is gone. */
    expect(its.filter((key) => !used.has(key) && !isOthers(key))).toEqual([]);
  });

  it('say that proofs are still made after the yes, and for how long that way', () => {
    const after = direction === 'wrap' ? /about 20 seconds/u : /about a minute and a half/u;
    const { running } = askFor(direction, 'ab'.repeat(32), 'no');
    /* RED WHEN: a person waits a minute and a half after their yes with nothing that says why, and stops it. */
    expect(WORDS[running.key]).toMatch(after);
    expect(WORDS[`act.convert.step.pay-${direction}.detail`]).toMatch(after);
    const all = Object.values(WORDS).join(' ');
    expect(all).not.toMatch(/longest step|usually/iu);
    /* RED WHEN: the fee and the token are said to be added after the question that shows the fee. */
    expect(all).not.toContain('adds the token');
  });

  it('title each way it can stand as what it is', () => {
    /* RED WHEN: a payment that never arrived, or that the network refused, is titled as one that was not sent. */
    expect(Object.fromEntries(CONVERSION_STATES.map((state) => [state, last(direction, { state })[0]]))).toEqual({
      landed: `act.convert.over.landed-${direction}-unlisted`,
      refused: 'act.convert.over.refused',
      'never-landed': 'act.convert.over.never-landed',
      'not-sent': 'act.convert.over.not-sent',
      'may-still-land': 'act.convert.over.may-still-land',
      'no-record': 'act.convert.over.no-record'
    });
    expect(last(direction, { state: 'no-record', code: 'another-open' })[0]).toBe('act.convert.over.another-open');
    expect(last(direction, {})[0]).toBe('act.convert.over.nothing-now');
  });

  it('name the amount and the token at every end', () => {
    for (const token of TOKENS)
      for (const state of [undefined, ...CONVERSION_STATES]) {
        const { title, lines } = askFor(direction, token, 'no').ended(
          ended(state === undefined ? {} : { state }),
          null
        );
        const values = [title, ...lines].flatMap((said) => Object.values(said.values ?? {}));
        /* RED WHEN: "It is now private" is said, and nothing on the screen says what is. */
        expect(values, `${state} ${token}`).toEqual(
          expect.arrayContaining(token === TOKENS[0] ? ['NIGHT'] : ['7', token])
        );
      }
  });

  it('speak from how it stands where the action was cut short', () => {
    const cut = (state: string | undefined, why: ActEnded['why']) =>
      last(direction, state === undefined ? { why } : { state, why })[1];
    /* RED WHEN: a stop is told as nothing sent of one that was, or that may have been. */
    expect(cut('may-still-land', 'stopped')).toBe('act.convert.why.may-still-land');
    expect(cut('refused', 'stopped')).toBe(`act.convert.why.refused-${direction}-unlisted`);
    expect(cut(undefined, 'out-of-time')).toBe('act.convert.why.not-looked');
    expect(cut('not-sent', 'stopped')).toBe('act.convert.why.stopped');
    expect(cut('not-sent', 'out-of-time')).toBe('act.convert.why.out-of-time');
    expect(cut('not-sent', 'step-failed')).toBe('act.convert.why.not-made');
  });

  it('say that it may still arrive where nothing is known of it but that something was sent', () => {
    /* RED WHEN: an end that was withheld is told as nothing sent, and the person pays again. */
    expect(last(direction, { unconfirmed: 1 })).toEqual([
      'act.convert.over.may-still-land',
      'act.convert.why.may-still-land'
    ]);
  });

  it('speak of no fee where nothing is sent, and never say that none was paid of one that may have been', () => {
    const look = askFor(direction, 'ab'.repeat(32), 'yes');
    const said = [look.title, look.approving, look.running, ...look.lines].map(({ key }) => WORDS[key]).join(' ');
    expect(said).not.toMatch(/\bfee\b/u);
    expect(said).toMatch(/Checking sends nothing/u);
    for (const why of ['may-still-land', 'refused', 'no-record', 'another-open', 'not-read', 'not-looked'] as const)
      expect(WORDS[whyWords(why, direction).key], why).not.toMatch(/no fee was paid|has not moved/u);
  });
});
