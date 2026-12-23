/**
 * Who may read and file a vault's records under a checked company, as the chain, the company's address and its kept vaults say.
 * The chain reader is run against the vault's real compiled contract: a state made by its own constructor, read back through its own ledger.
 */
import { createConstructorContext, sampleContractAddress } from '@midnight-ntwrk/compact-runtime';
import { ContractState } from '@midnightntwrk/ledger-v9';
import { fromHex, type Hex } from 'vaults-core/core/crypto.js';
import { aSealedAccount } from 'vaults-core/testing/a-sealed-account-of-members.js';
import { servedBytes } from 'vaults-core/testing/served-state.js';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { CompanyReadsAt } from '../db/company-at.js';
import type { CompanyWriteScopeOf } from '../db/scopes.js';
import { aDatabaseForThisFile } from '../testing/fresh-store.js';
import { aCompanyMade } from '../testing/scopes-through-their-checks.js';
import {
  companyVaultAt,
  signersOfTheVaultsCompany,
  vaultAccountFromTheIndexer,
  type VaultAccountReader
} from './vault-records-authority.js';

const VAULT = 'ab'.repeat(32);
const COMPANY = 'c0'.repeat(32);
const FILER = 'f1'.repeat(32);
/* acc_dup carries acc_one's address too: a store that disagrees with itself. */
const ADDRESSES: Readonly<Record<string, string | null>> = {
  acc_one: COMPANY,
  acc_two: 'd0'.repeat(32),
  acc_old: null,
  acc_dup: COMPANY
};
/* acc_one claims VAULT; acc_two claims ANOTHERS, a vault pinned to acc_one's address. */
const ANOTHERS = 'ef'.repeat(32);
const KEPT_BY_OLD = '0d'.repeat(32);
const db = aDatabaseForThisFile();
const scope: Record<string, CompanyWriteScopeOf> = {};
const claims = async (company: string, vault: string): Promise<void> => {
  const v = {
    accountId: company,
    vault: vault as Hex,
    deployedAt: 'now',
    deployRef: 'tx',
    intended: { committee: [], threshold: 1 }
  };
  await db()
    .store.at(scope[company]!)
    .write((ops) => ops.putCompanyVault(v, 0));
};
beforeAll(async () => {
  for (const [id, address] of Object.entries(ADDRESSES)) {
    const over = address === null ? {} : { contractAddress: address };
    scope[id] = await aCompanyMade(db().store, aSealedAccount(id, ['ada'], over));
  }
  await claims('acc_one', VAULT);
  await claims('acc_two', ANOTHERS);
  await claims('acc_old', KEPT_BY_OLD);
});
const pinnedTo =
  (account: string | null): VaultAccountReader =>
  async (v) =>
    [VAULT, ANOTHERS, KEPT_BY_OLD].includes(v) ? account : null;
/* Every filer's seat entry stands in as naming its key: whose key it is, is `vault-records-authority.filing.test.ts`'s. */
const may = (accountOf: VaultAccountReader) =>
  signersOfTheVaultsCompany({
    accountOf,
    vaultOf: companyVaultAt(db().store),
    mayFileUnder: () => true
  });

describe("who may touch a vault's records", () => {
  it('A MEMBER OF THE COMPANY THE VAULT IS PINNED TO MAY READ AND FILE, and no other company may', async () => {
    const m = may(pinnedTo(COMPANY));
    expect(
      await m(scope.acc_one!, 'ada', VAULT, ['pool'], 'read'),
      "RED WHEN: a member of the vault's company is refused"
    ).toBe(true);
    expect(await m(scope.acc_one!, 'bo', VAULT, ['deposit-journal'], 'file', FILER)).toBe(true);
    expect(
      await m(scope.acc_two!, 'eve', VAULT, ['pool'], 'read'),
      "RED WHEN: a member of another company reads this vault's records"
    ).toBe(false);
    expect(
      await m(scope.acc_two!, 'eve', VAULT, ['pool'], 'file', FILER),
      'RED WHEN: a member of another company files for this vault'
    ).toBe(false);
  });

  it('decides from one read of the company: the vault it keeps and its own address together', async () => {
    const reads = vi.spyOn(CompanyReadsAt.prototype, 'read');
    try {
      expect(await may(pinnedTo(COMPANY))(scope.acc_one!, 'ada', VAULT, ['pool'], 'read')).toBe(true);
      /* RED WHEN: the vault and the company's address are read in two transactions. */
      expect(reads).toHaveBeenCalledTimes(1);
    } finally {
      reads.mockRestore();
    }
  });

  it('A VAULT IS TOUCHED ONLY UNDER THE COMPANY THAT KEEPS IT: two companies on one address, or a vault kept by a company it is not pinned to, let nobody in', async () => {
    const m = may(pinnedTo(COMPANY));
    expect(
      await m(scope.acc_dup!, 'mal', VAULT, ['pool'], 'read'),
      "RED WHEN: a company carrying another's address reads the vault that company keeps"
    ).toBe(false);
    expect(
      await m(scope.acc_dup!, 'mal', VAULT, ['pool'], 'file', FILER),
      "RED WHEN: a company carrying another's address files into the vault that company keeps"
    ).toBe(false);
    expect(
      await m(scope.acc_one!, 'ada', ANOTHERS, ['pool'], 'read'),
      'RED WHEN: a member of the company a vault is pinned to reads it where another company keeps it'
    ).toBe(false);
    expect(
      await m(scope.acc_one!, 'ada', ANOTHERS, ['deposit-journal'], 'file', FILER),
      "RED WHEN: a member of the company a vault is pinned to files into another company's records"
    ).toBe(false);
    expect(await m(scope.acc_two!, 'eve', ANOTHERS, ['pool'], 'read')).toBe(false);
  });

  it('A FILING WITH NO CHECKED SIGNER IS REFUSED, whoever sends it', async () => {
    const m = may(pinnedTo(COMPANY));
    expect(await m(scope.acc_one!, 'ada', VAULT, ['pool'], 'file'), 'RED WHEN: an unsigned filing is let through').toBe(
      false
    );
    expect(await m(scope.acc_one!, 'ada', VAULT, ['pool'], 'file', 'zz')).toBe(false);
  });

  it('REFUSES a vault the chain does not know, a vault pinned to another account, and a company with no account yet', async () => {
    expect(
      await may(pinnedTo(COMPANY))(scope.acc_one!, 'ada', 'cd'.repeat(32), ['pool'], 'read'),
      'RED WHEN: a vault the chain does not know is answered for'
    ).toBe(false);
    expect(
      await may(pinnedTo('e0'.repeat(32)))(scope.acc_one!, 'ada', VAULT, ['pool'], 'read'),
      'RED WHEN: a vault pinned to another account is let in under this company'
    ).toBe(false);
    expect(
      await may(pinnedTo(COMPANY))(scope.acc_old!, 'eve', KEPT_BY_OLD, ['pool'], 'read'),
      'RED WHEN: a company with no account address is matched to some vault'
    ).toBe(false);
    expect(await may(pinnedTo(COMPANY))(scope.acc_one!, 'ada', VAULT.toUpperCase(), ['pool'], 'read')).toBe(false);
  });

  it('matches the pinned address in any spelling the chain gives, and THROWS for an answer that is not one', async () => {
    expect(await may(pinnedTo(`0x${COMPANY.toUpperCase()}`))(scope.acc_one!, 'ada', VAULT, ['pool'], 'read')).toBe(
      true
    );
    await expect(
      may(pinnedTo('nonsense'))(scope.acc_one!, 'ada', VAULT, ['pool'], 'read'),
      'RED WHEN: a chain answer that is not an address is read as "nobody may"'
    ).rejects.toThrow(/not an address/);
    const down: VaultAccountReader = async () => {
      throw new Error('the indexer is not answering');
    };
    await expect(
      may(down)(scope.acc_one!, 'ada', VAULT, ['pool'], 'read'),
      'RED WHEN: a chain that cannot be read is answered as a refusal'
    ).rejects.toThrow(/not answering/);
  });
});

describe("the vault's pinned account, read from the chain", () => {
  it("IS THE ACCOUNT THE VAULT'S OWN CONSTRUCTOR PINNED, read through its own ledger", async () => {
    const { Contract } = await import('vaults-contracts/vault');
    const vault = new Contract({
      noteToSpend: () => {
        throw new Error('unused');
      },
      nonceSecret: () => {
        throw new Error('unused');
      }
    });
    const init = await vault.initialState(createConstructorContext({}, '0'.repeat(64)), {
      bytes: fromHex(COMPANY)
    });
    const address = sampleContractAddress();
    const read = vaultAccountFromTheIndexer({
      queryContractState: async (a) => (a === address ? servedBytes(init.currentContractState.serialize()) : null)
    });
    expect(await read(address), "RED WHEN: the account is read from anywhere but the vault's own ledger").toBe(COMPANY);
    expect(
      await read('cd'.repeat(32)),
      'RED WHEN: a contract the indexer does not have is answered as some account'
    ).toBeNull();
  });

  it("THROWS for a state that is not a vault's, and for an account that is not thirty-two bytes", async () => {
    const broken = vaultAccountFromTheIndexer(
      { queryContractState: async () => servedBytes(new ContractState().serialize()) },
      () => {
        throw new Error('not a vault');
      }
    );
    await expect(broken(VAULT), 'RED WHEN: an unreadable state is answered as no vault').rejects.toThrow(
      /could not be read as a vault/
    );
    const short = vaultAccountFromTheIndexer(
      { queryContractState: async () => servedBytes(new ContractState().serialize()) },
      () => ({
        account: { bytes: new Uint8Array(31) }
      })
    );
    await expect(short(VAULT)).rejects.toThrow(/not thirty-two bytes/);
  });
});
