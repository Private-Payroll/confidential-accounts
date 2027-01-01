import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { CONVERSION_STOPS } from 'midnight-identity/profile/act-intents-converter';
import { describe, expect, it } from 'vitest';

import english from './locales/en.json';
import { CONNECT_STOPS, END_STATES, PAGE_STOPS } from './wallets/wallet.js';

/** Every sentence is used and none is missing; every control is large enough for a finger. */

const SRC = fileURLToPath(new URL('.', import.meta.url));
const code = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
  .filter((p) => /\.tsx?$/.test(p) && !/\.test\.|testing\//.test(p))
  .map((p) => readFileSync(join(SRC, p), 'utf8'))
  .join('\n');
const keys = Object.keys(english);

/* A key put together as the page runs is matched by the fixed parts of the text that builds it. */
const built = [...code.matchAll(/`((?:[a-z-]+\.)+(?:\$\{[^}]*\}|[a-z.-])*)`/g)].map(
  (m) => new RegExp(`^${m[1]!.replace(/\./g, '\\.').replace(/\$\{[^}]*\}/g, '[a-z-]+')}$`)
);
const asked = [...code.matchAll(/'((?:[a-z-]+)(?:\.[a-z-]+)+)'/g)].map((m) => m[1]!);
const KIT = /^kit\./;

describe('the words', () => {
  /* RED WHEN: a sentence stays in the file after the last screen that showed it. */
  it('has no sentence no screen asks for', () => {
    const unused = keys.filter((k) => !KIT.test(k) && !asked.includes(k) && !built.some((p) => p.test(k)));
    expect(unused).toEqual([]);
  });

  /* RED WHEN: a screen asks for a sentence the file does not have, and shows its key. */
  it('has every sentence a screen asks for by name', () => {
    const missing = asked.filter(
      (k) => /^(app|lead|form|chooser|picker|note|end|run|step|window|how|why|connect)\./.test(k) && !keys.includes(k)
    );
    expect(missing).toEqual([]);
  });

  /* RED WHEN: a way a payment or a wallet can stop has no sentence. */
  it('has a sentence for every way the engine can stop', () => {
    /* These two have a note of their own, with a title. */
    const own = ['other-network', 'network-not-reached'];
    expect(CONNECT_STOPS.filter((c) => !own.includes(c) && !keys.includes(`connect.${c}`))).toEqual([]);
    expect([...PAGE_STOPS, ...CONVERSION_STOPS].filter((c) => !keys.includes(`why.${c}`))).toEqual([]);
    expect(END_STATES.length).toBe(8);
    for (const way of ['in', 'back']) expect(keys).toContain(`what.${way}`);
    expect(keys).toEqual(expect.arrayContaining(['when.today', 'when.other']));
  });
});

describe('a finger on a phone', () => {
  /* RED WHEN: the page's stylesheet lets a control of a phone be lower than 44 px. */
  it('meets no control lower than 44 px', () => {
    const css = readFileSync(join(SRC, 'app.css'), 'utf8');
    const rule = /@media \(max-width: 40rem\), \(pointer: coarse\) \{\s*([^{]*)\{\s*min-height: 2\.75rem;/.exec(
      css
    )?.[1];
    for (const control of ['button', 'input', "[role='tab']", "[data-slot='button']", 'a[data-touch]'])
      expect(rule).toContain(control);
  });
});
