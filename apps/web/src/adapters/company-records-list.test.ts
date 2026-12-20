// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { kr, LABEL, putTheStandInsBack } from './company-records.test-support.js';
import { aListedCompany } from './listed-company.test-support.js';

beforeEach(putTheStandInsBack);
afterEach(() => {
  vi.unstubAllEnvs();
});

describe('how many must approve, in the one list of companies', () => {
  /* RED WHEN: a company's approvals are the service's row (which says 1 here) rather than what the person's wallet read off the chain, or are named for a company the wallet could not read, or are asked for somebody else's list. */
  it("gives each company's approvals as the wallet read them, leaves out one it could not, and ignores the row's own number", async () => {
    vi.resetModules();
    const row = (id: string, over: object = {}) =>
      aListedCompany(id, { threshold: 1, companyLabel: LABEL, contractAddress: 'c0'.repeat(32), ...over });
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              user: { id: 'u1', name: 'Priya' },
              accounts: [row('c1'), row('c2', { contractAddress: null })]
            }),
            { status: 200 }
          )
      )
    );
    const session = await import('./session.js');
    expect((await session.approvalsNeededFor('u1')).size).toBe(0);
    const listed = await session.whoIsSignedIn();
    expect(JSON.stringify(listed)).not.toContain('approvalsNeeded');
    expect([...(await session.approvalsNeededFor('u1')).entries()]).toEqual([
      ['c1', { needed: 2, because: 'account' }]
    ]);
    kr.approvals = undefined;
    expect([...(await session.approvalsNeededFor('somebody else')).entries()]).toEqual([]);
    vi.unstubAllGlobals();
  });
});

describe('the names in the one list of companies', () => {
  /* RED WHEN: an unfinished company is listed with no name though this device kept its creation, or is named by the service's plain field; or a company this device can neither open nor has a creation of is named. */
  it("names a company that is not finished by the creation this device kept, never by the service's own field", async () => {
    vi.resetModules();
    const accounts = [
      aListedCompany('c2', { name: 'Service name 2' }),
      aListedCompany('c3', { name: 'Service name 3' }),
      aListedCompany('c1', { name: 'Service name 1' })
    ];
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ user: { id: 'u1', name: 'Priya' }, accounts }), { status: 200 }))
    );
    const was = kr.account;
    kr.account = null;
    kr.kept = { c2: 'Test-001', c1: 'Kept name 1' };
    try {
      const session = await import('./session.js');
      await session.whoIsSignedIn();
      expect([...(await session.companyNamesFor('u1')).entries()].sort()).toEqual([
        ['c1', 'Kept name 1'],
        ['c2', 'Test-001']
      ]);
      kr.account = was;
      expect((await session.companyNamesFor('u1')).get('c1')).toBe('Northwind');
    } finally {
      kr.account = was;
      kr.kept = {};
      vi.unstubAllGlobals();
    }
  });

  /* RED WHEN: a creation kept here that the service does not list is left out of the list and the names, is listed twice, or another person's creation is listed. */
  it('lists a creation kept here that the service does not list, once, by its name', async () => {
    vi.resetModules();
    const accounts = [aListedCompany('c1')];
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ user: { id: 'u1', name: 'Priya' }, accounts }), { status: 200 }))
    );
    kr.kept = { c1: 'Kept name 1', acc_unposted: 'Unposted Ltd' };
    try {
      const session = await import('./session.js');
      const who = await session.whoIsSignedIn();
      if (who.of !== 'signed-in') throw new Error('not signed in');
      const ids = who.companies.map((c) => c.id);
      expect(ids).toEqual(['c1', 'acc_unposted']);
      expect((await session.companyNamesFor('u1')).get('acc_unposted')).toBe('Unposted Ltd');
      kr.user = 'someone-else';
      const again = await session.whoIsSignedIn();
      if (again.of !== 'signed-in') throw new Error('not signed in');
      expect(again.companies.map((c) => c.id)).toEqual(['c1']);
    } finally {
      kr.kept = {};
      kr.user = 'u1';
      vi.unstubAllGlobals();
    }
  });

  /* RED WHEN: why a company's name did not open on this device is thrown away, or a reason is kept beside a name that opened. */
  it("keeps why a company's name did not open on this device, and no reason beside a name", async () => {
    vi.resetModules();
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              user: { id: 'u1', name: 'Priya' },
              accounts: [aListedCompany('c1')]
            }),
            { status: 200 }
          )
      )
    );
    const was = kr.account;
    try {
      const session = await import('./session.js');
      const { RosterNotBelieved } = await import('vaults-web-shared/roster-here.js');
      await session.whoIsSignedIn();
      kr.account = new RosterNotBelieved("This device does not believe the company's roster it was given (x).");
      const refused = await session.companyNamesFor('u1');
      expect(refused.get('c1')).toBeUndefined();
      expect(refused.whyNot.get('c1')).toBe('roster-not-believed');
      kr.account = null;
      expect((await session.companyNamesFor('u1')).whyNot.get('c1')).toBe('no-keys-here');
      kr.account = was;
      const named = await session.companyNamesFor('u1');
      expect(named.get('c1')).toBe('Northwind');
      expect(named.whyNot.size).toBe(0);
    } finally {
      kr.account = was;
      vi.unstubAllGlobals();
    }
    /* Every module the names read loads is loaded afresh here, which takes some seconds the first time. */
  }, 30_000);

  /* RED WHEN: names are read from a second list of companies asked of the service, or handed on for a list read for somebody else. */
  it('opens the names of the one list read when the person signed in, and asks the service nothing more', async () => {
    vi.resetModules();
    const fetched: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (path: string) => {
        fetched.push(path);
        return new Response(
          JSON.stringify({
            user: { id: 'u1', name: 'Priya' },
            accounts: [aListedCompany('c1', { threshold: 1 })]
          }),
          { status: 200 }
        );
      })
    );
    const session = await import('./session.js');
    expect((await session.companyNamesFor('u1')).size).toBe(0);
    await session.whoIsSignedIn();
    expect([...(await session.companyNamesFor('u1')).entries()]).toEqual([['c1', 'Northwind']]);
    expect([...(await session.companyNamesFor('somebody else')).entries()]).toEqual([]);
    /* No second list of companies is asked for: the names are the one list's. */
    expect(fetched.filter((p) => p.startsWith('/api/accounts'))).toEqual([]);
    vi.unstubAllGlobals();
  });

  /* RED WHEN: a list row that is not an account as the service serves it is opened as one, so its name is shown. */
  it('opens no name from a list row that is not an account as served, and says why', async () => {
    vi.resetModules();
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              user: { id: 'u1', name: 'Priya' },
              accounts: [{ id: 'c1', createdAt: 'x', signerCount: 1 }]
            }),
            { status: 200 }
          )
      )
    );
    try {
      const session = await import('./session.js');
      await session.whoIsSignedIn();
      const names = await session.companyNamesFor('u1');
      expect(names.get('c1')).toBeUndefined();
      expect(names.whyNot.get('c1')).toBe('did-not-finish');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
