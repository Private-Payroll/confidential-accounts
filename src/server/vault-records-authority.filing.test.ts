import { ContractState } from '@midnightntwrk/ledger-v9';
import type { Hex } from 'vaults-core/core/crypto.js';
import { aSealedAccount } from 'vaults-core/testing/a-sealed-account-of-members.js';
import { servedBytes } from 'vaults-core/testing/served-state.js';
import { beforeAll, describe, expect, it } from 'vitest';

import type { CompanyWriteScopeOf } from '../db/scopes.js';
import { aDatabaseForThisFile } from '../testing/fresh-store.js';
import { aCompanyMade } from '../testing/scopes-through-their-checks.js';
import {
  type CompanyVaultReader,
  NotAVaultsState,
  signersOfTheVaultsCompany,
  vaultAccountFromTheIndexer
} from './vault-records-authority.js';

/* A filing is bound to the key the filer's own seat entry names, with the directory's answer stood in by a table; `vault-records-authority.test.ts` holds who else may file. */
const VAULT = 'ab'.repeat(32);
const ACCOUNT = 'cd'.repeat(32);
const MINE = '11'.repeat(32);
const THEIRS = '22'.repeat(32);
const db = aDatabaseForThisFile();
const vaultOf: CompanyVaultReader = async (s, v) => ({
  kept: await db()
    .store.at(s)
    .read((r) => r.getCompanyVault(v)),
  address: s.company === 'acc_1' ? ACCOUNT : null
});
let acc1: CompanyWriteScopeOf;
beforeAll(async () => {
  acc1 = await aCompanyMade(db().store, aSealedAccount('acc_1', ['ada', 'bo']));
  const kept = {
    accountId: 'acc_1',
    vault: VAULT as Hex,
    deployedAt: 'now',
    deployRef: 'tx',
    intended: { committee: [], threshold: 1 }
  };
  await db()
    .store.at(acc1)
    .write((ops) => ops.putCompanyVault(kept, 0));
});
const accountOf = async () => ACCOUNT;

describe("A FILING IS FROM THE KEY ITS FILER'S OWN SEAT ENTRY NAMES", () => {
  const given: Record<string, string> = { ada: MINE, bo: THEIRS };
  const asked: unknown[] = [];
  const may = signersOfTheVaultsCompany({
    accountOf,
    vaultOf,
    mayFileUnder: (scope, person, filer) => {
      asked.push([scope.company, person, filer]);
      return scope.company === 'acc_1' && given[person] === filer;
    }
  });

  it("files under the key the person's entry names, in any spelling, and asks about the company, the person and the key - never the record's kind", async () => {
    asked.length = 0;
    expect(await may(acc1, 'ada', VAULT, ['pool'], 'file', MINE)).toBe(true);
    expect(await may(acc1, 'ada', VAULT, ['pool'], 'file', MINE.toUpperCase())).toBe(true);
    /* RED WHEN: the record's kind is handed on, so the server could judge which kinds a seat's role may file. */
    expect(asked).toEqual([
      ['acc_1', 'ada', MINE],
      ['acc_1', 'ada', MINE]
    ]);
  });

  it("REFUSES a filing signed with another member's key, or with a key nobody gave", async () => {
    expect(await may(acc1, 'ada', VAULT, ['pool'], 'file', THEIRS)).toBe(false);
    expect(await may(acc1, 'ada', VAULT, ['nonce-secret'], 'file', '33'.repeat(32))).toBe(false);
  });

  it('REFUSES a member with no entry at all, and still lets them read', async () => {
    const none = signersOfTheVaultsCompany({ accountOf, vaultOf, mayFileUnder: () => false });
    expect(await none(acc1, 'ada', VAULT, ['pool'], 'file', MINE)).toBe(false);
    expect(await none(acc1, 'ada', VAULT, ['pool'], 'read')).toBe(true);
  });

  it("a person their company's directory gives no key is refused whatever key they sign with", async () => {
    expect(await may(acc1, 'carol', VAULT, ['pool'], 'file', MINE)).toBe(false);
  });
});

describe('THE VAULT RECORD ROUTES READ THEIR OWN BODY LIMIT', () => {
  it('the vault routes are mounted before the general one-megabyte parser', async () => {
    const { readFileSync } = await import('node:fs');
    const index = readFileSync(new URL('./index.ts', import.meta.url), 'utf8').replace(/\s+/gu, ' ');
    const mounted = index.indexOf('await mountRecordsAndChainRoutes(app, {');
    expect(mounted).toBeGreaterThan(-1);
    /* The routes that mount the vault records and vaults are mounted first. */
    const general = index.indexOf("app.use(express.json({ limit: '1mb' }));");
    expect(mounted).toBeLessThan(general);
    const routes = readFileSync(new URL('./records-and-chain-routes.ts', import.meta.url), 'utf8').replace(/\s+/gu, '');
    expect(routes).toContain('mountVaultRecords(app,{');
    expect(routes).toContain('app.use(companyVaultRoutes({');
    expect(routes).not.toMatch(/express\.json\(/u);
  });
});

describe('A CONTRACT THAT IS NOT A VAULT IS REFUSED, NOT LEFT UNDECIDED', () => {
  it('a state the vault ledger cannot read grants nobody anything, and says so as a refusal', async () => {
    const notAVault = vaultAccountFromTheIndexer(
      { queryContractState: async () => servedBytes(new ContractState().serialize()) },
      () => {
        throw new Error('not this layout');
      }
    );
    await expect(notAVault(VAULT)).rejects.toBeInstanceOf(NotAVaultsState);
    const may = signersOfTheVaultsCompany({ accountOf: notAVault, vaultOf, mayFileUnder: () => true });
    expect(await may(acc1, 'ada', VAULT, ['pool'], 'read')).toBe(false);
  });

  it('and a chain that fails for any other reason is still undecided', async () => {
    const down = signersOfTheVaultsCompany({
      accountOf: async () => {
        throw new Error('indexer down');
      },
      vaultOf,
      mayFileUnder: () => true
    });
    await expect(down(acc1, 'ada', VAULT, ['pool'], 'read')).rejects.toThrow(/indexer down/);
  });
});
