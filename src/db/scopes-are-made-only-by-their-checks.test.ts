import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { personMakers, scopeMakers, THE_SIGN_IN } from '../testing/scope-makers.js';
import { sourcesIn } from '../testing/table-writes.js';

/** Only the checks in scopes.ts make a scope: no shipped file makes one, forges one, or opens the store beneath it. */
const ROOT = new URL('../../', import.meta.url).pathname;

describe('a scope is made only by the check that admits a caller to it', () => {
  it('no shipped file but scopes.ts forges a scope, and none opens the store beneath the scopes', () => {
    // RED WHEN: a shipped file casts to a scope, reaches a test's scopes, or imports the company store from outside it.
    const files = sourcesIn(ROOT);
    expect(files.length).toBeGreaterThan(500);
    expect(scopeMakers(files, (f) => readFileSync(ROOT + f, 'utf8'))).toEqual([]);
  });

  it('only the wallet sign-in, after its signature checks, asks for a person by wallet key or makes one', () => {
    // RED WHEN: a product file other than the wallet sign-in calls the wallet-key check or makes a person.
    const files = sourcesIn(ROOT);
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
      'scripts/g.ts': 'store.superAdminScopeOf(x as any, company);',
      'src/db/h.ts': "import { CompanyStore } from './company-store.js';",
      'src/i.test-support.ts': 'const s = x as PersonScopeOf;',
      'src/l.ts': "import { aSealedAccount } from '../testing/a-sealed-account-of-members.js';",
      'src/testing/j.ts': "import { CompanyStore } from '../db/company-store.js';",
      'src/db/scopes.ts': 'const s = x as CompanyScopeOf;',
      'src/k.ts': 'const f = (s: Promise<PersonScopeOf>) => s;',
      'packages/core/src/testing/m.ts': 'const s = x as CompanyScopeOf;',
      'packages/core/src/n.ts': 'const s = x as CompanyScopeOf;',
      'packages/core/src/midnight/testing/o.ts': 'const s = x as CompanyScopeOf;'
    };
    expect(scopeMakers(Object.keys(text), (f) => text[f]!)).toEqual([
      'src/a.ts:1',
      'src/b.ts:2',
      'src/c.ts:1',
      'src/d.ts:1',
      'src/e.ts:1',
      'src/core/f.ts:1',
      'scripts/g.ts:1',
      'packages/core/src/n.ts:1',
      'packages/core/src/midnight/testing/o.ts:1'
    ]);
  });
});
