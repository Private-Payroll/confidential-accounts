import { readFileSync } from 'node:fs';

import { globSync } from 'tinyglobby';
import { describe, expect, it } from 'vitest';

import { NOT_SOURCES, sourcesIn } from '../testing/table-writes.js';

/** Only the checks in scopes.ts make a scope: no product file makes one, forges one, or opens the store beneath it. */
const ROOT = new URL('../../', import.meta.url).pathname;
const THE_CHECKS = 'src/db/scopes.ts';
const NOT_PRODUCT = /(\.test-support\.tsx?$|^src\/testing\/)/u;
const SCOPE = String.raw`(?:Company|CompanyWrite|Person|Invitation|Reader)ScopeOf`;
const DOOR = String.raw`(?:\.at|\.invitation|readIn|writeIn|asPersonIn|inInvitation|readInvitation|putUserOf|userOf|superAdminScopeOf)\(`;
const FORGES = [
  new RegExp(String.raw`\bas\s+${SCOPE}\b`, 'u'),
  new RegExp(String.raw`<\s*${SCOPE}\s*>\s*[\w(]`, 'u'),
  new RegExp(String.raw`${DOOR}.*\bas\s+(?:any|never|unknown)\b`, 'u'),
  /from\s+'[^']*(?:scopes-through-their-checks|\.test-support)\.js'/u
];
const OPENS_THE_STORE = /from\s+'[^']*\/company-store\.js'/u;

/** Each product file that forges a scope, reaches a test's scopes, or opens the store from outside it, as `file:line`. */
const scopeMakers = (files: readonly string[], read: (f: string) => string): string[] =>
  files
    .filter((f) => f !== THE_CHECKS && !NOT_PRODUCT.test(f))
    .flatMap((f) =>
      read(f)
        .split('\n')
        .flatMap((line, i) =>
          FORGES.some((p) => p.test(line)) || (!f.startsWith('src/db/') && OPENS_THE_STORE.test(line))
            ? [`${f}:${i + 1}`]
            : []
        )
    );

const THE_SIGN_IN = 'src/core/wallet-identity.ts';
const MAKES_A_PERSON = /\b(?:personOfWalletKey|makePerson)\(/u;

/** Each product file but the wallet sign-in that asks for a person's scope by a wallet key or a new user row, as `file:line`. */
const personMakers = (files: readonly string[], read: (f: string) => string): string[] =>
  files
    .filter((f) => f !== THE_SIGN_IN && !f.startsWith('src/db/') && !NOT_PRODUCT.test(f))
    .flatMap((f) =>
      read(f)
        .split('\n')
        .flatMap((line, i) => (MAKES_A_PERSON.test(line) ? [`${f}:${i + 1}`] : []))
    );

describe('a scope is made only by the check that admits a caller to it', () => {
  it('no product or maintenance file but scopes.ts forges a scope, and none opens the store beneath the scopes', () => {
    // RED WHEN: a product file casts to a scope, reaches a test's scopes, or imports the company store from outside it.
    const files = [
      ...sourcesIn(ROOT),
      ...globSync('.maintainer/**/*.{ts,js,mjs,cjs}', { cwd: ROOT, ignore: NOT_SOURCES, dot: true })
    ];
    expect(files.length).toBeGreaterThan(500);
    expect(files.some((f) => f.startsWith('.maintainer/'))).toBe(true);
    expect(scopeMakers(files, (f) => readFileSync(ROOT + f, 'utf8'))).toEqual([]);
  });

  it('only the wallet sign-in, after its signature checks, asks for a person by wallet key or makes one', () => {
    // RED WHEN: a product file other than the wallet sign-in calls the wallet-key check or makes a person.
    const files = [
      ...sourcesIn(ROOT),
      ...globSync('.maintainer/**/*.{ts,js,mjs,cjs}', { cwd: ROOT, ignore: NOT_SOURCES, dot: true })
    ];
    expect(files).toContain(THE_SIGN_IN);
    expect(personMakers(files, (f) => readFileSync(ROOT + f, 'utf8'))).toEqual([]);
    const text: Record<string, string> = {
      'src/server/a.ts': 'const { person } = (await store.personOfWalletKey(key))!;',
      'src/core/b.ts': 'await this.store.makePerson(user);',
      [THE_SIGN_IN]: 'await this.store.makePerson(user);',
      'src/db/c.ts': 'return scopes.makePerson(this.#store, user);',
      'src/testing/d.ts': 'store.makePerson(u);'
    };
    expect(personMakers(Object.keys(text), (f) => text[f]!)).toEqual(['src/server/a.ts:1', 'src/core/b.ts:1']);
  });

  it('finds every way a product file could forge a scope, wherever it has one', () => {
    // RED WHEN: the census passes over a cast, a forged argument, a test's scopes, or the store opened from outside.
    const text: Record<string, string> = {
      'src/a.ts': "import { aPersonSignedIn } from '../testing/scopes-through-their-checks.js';",
      'src/b.ts': '\nconst s = x as CompanyWriteScopeOf;',
      'src/c.ts': 'const s = <ReaderScopeOf>x;',
      'src/d.ts': "store.at({ company: 'c1' } as never);",
      'src/e.ts': "import { seeded } from './a-company.test-support.js';",
      'src/core/f.ts': "import { CompanyStore } from '../db/company-store.js';",
      '.maintainer/g.ts': 'store.superAdminScopeOf(x as any, company);',
      'src/db/h.ts': "import { CompanyStore } from './company-store.js';",
      'src/i.test-support.ts': 'const s = x as PersonScopeOf;',
      'src/l.ts': "import { aSealedAccount } from '../testing/a-sealed-account-of-members.js';",
      'src/testing/j.ts': "import { CompanyStore } from '../db/company-store.js';",
      'src/db/scopes.ts': 'const s = x as CompanyScopeOf;',
      'src/k.ts': 'const f = (s: Promise<PersonScopeOf>) => s;'
    };
    expect(scopeMakers(Object.keys(text), (f) => text[f]!)).toEqual([
      'src/a.ts:1',
      'src/b.ts:2',
      'src/c.ts:1',
      'src/d.ts:1',
      'src/e.ts:1',
      'src/core/f.ts:1',
      '.maintainer/g.ts:1'
    ]);
  });
});
