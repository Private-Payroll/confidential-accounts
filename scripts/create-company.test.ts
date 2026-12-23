/** The company creator builds its fee payer and company half as the launcher does, read from its source (it spends a fee on a live network). */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

const creator = readFileSync(join(import.meta.dirname, 'create-company.ts'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

describe('the company creator pays its fee through the one pair', () => {
  /* RED WHEN: the creator brings a wallet up before it has read its ceiling, or builds its pair without passing it on. */
  it('reads the fee ceiling before any wallet, and hands it to the pair', () => {
    const ceiling = creator.indexOf('feeCeilingFrom(settingsFrom()[FEE_CEILING_SETTING])');
    const bringUp = creator.indexOf('bringUpWallet(');
    expect(ceiling, 'the creator does not read the ceiling').toBeGreaterThan(-1);
    expect(ceiling, 'the creator brings a wallet up before reading the ceiling').toBeLessThan(bringUp);
    expect(creator, 'the creator does not pass the ceiling to the fee payer').toMatch(
      /(fundedPartiesOver|feePayerOver)\([\s\S]*?\bceiling,?\s*\)/
    );
  });

  /* RED WHEN: the creator goes back to building its own fee payer and company half, two constructions of one pair. */
  it('builds its pair the same way the launcher does', () => {
    expect(creator).toMatch(/const \{ sponsor, customer \} = fundedPartiesOver\(/);
    expect(creator).not.toMatch(/new WalletFeeSponsor|customerWalletOver|sponsorWalletOver/);
  });

  /* RED WHEN: a wallet comes up or the company is asked for before the local database is open and its store checked. */
  it("opens the local database and checks its store's network before any wallet or any fee", () => {
    const start = creator.indexOf('async function main()');
    const main = creator.slice(start, creator.indexOf('\n}\n', start));
    const opens = main.indexOf("withTheLocalDatabase(NETWORK, 'CREATE-COMPANY'");
    expect(opens, 'main does not open the local database').toBeGreaterThan(-1);
    for (const step of ['bringUpTheWallets(', 'assembleTheDeployment(', 'createTheCompany(']) {
      expect(main.indexOf(step), step).toBeGreaterThan(opens);
    }
    expect(creator.indexOf('bringUpWallet(')).toBeGreaterThan(creator.indexOf('async function bringUpTheWallets('));
    expect(creator.indexOf('accounts.create(')).toBeGreaterThan(creator.indexOf('async function createTheCompany('));
    const opener = readFileSync(join(import.meta.dirname, 'local-database.ts'), 'utf8');
    const within = opener.slice(opener.indexOf('export async function withTheLocalDatabase'));
    expect(within.indexOf('refuseAStoreNotFor(network, holder, sql)')).toBeGreaterThan(-1);
    expect(within.indexOf('refuseAStoreNotFor(network, holder, sql)')).toBeLessThan(within.indexOf('use(sql)'));
  });

  /* RED WHEN: the creator reaches a wallet or a network before it has asked whether it has what it waits for. */
  it('stands down before it reads anything, when the network or the funded seed is missing', () => {
    const standDown = creator.indexOf('standDownWhenMissing(');
    expect(standDown).toBeGreaterThan(-1);
    expect(standDown).toBeLessThan(creator.indexOf('const NETWORK = theNetwork()'));
  });
});
