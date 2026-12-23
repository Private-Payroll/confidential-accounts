/** A test's own writes of what a store holds, each over the version kept now, or as a new row: a test setting a case up writes as the case needs, not as a route would after a read. */
import type { CollectedCommitteeSignatures } from 'vaults-core/core/committee-kept.js';
import type { CompanyVault, Invite, SealedAccount, SealedProposal, SealedRun } from 'vaults-core/core/types.js';
import type { CompanyVaultKeyIndex, VaultKeysOffer } from 'vaults-core/core/vault-keys.js';

import { partVersionsOf, type PostgresStore, versionOf } from '../db/postgres-store.js';
import type { CompanyWriteScopeOf } from '../db/scopes.js';
import { aCompanyMade } from './scopes-through-their-checks.js';

/** The scope of each company a test holds, by company: what `keptNowIn` writes in, and what a test that made a company itself hands it. */
export type ScopesHeld = Map<string, CompanyWriteScopeOf>;

const ownHeld = new WeakMap<PostgresStore, ScopesHeld>();

/** The writes over what `store` holds when each is made, in the scope held for the company each names; `account` makes a company not yet held. */
export const keptNowIn = (store: () => PostgresStore, given?: ScopesHeld) => {
  /* Without a map given, scopes are held per store, so a store made again holds no company of the last one. */
  const heldOf = (): ScopesHeld => {
    if (given !== undefined) return given;
    const own = ownHeld.get(store()) ?? new Map();
    ownHeld.set(store(), own);
    return own;
  };
  const at = (company: string) => {
    const scope = heldOf().get(company);
    if (scope === undefined) throw new Error(`no company ${company} is made here: write its account first.`);
    return store().at(scope);
  };
  return {
    /** The company `company`, read and written in the scope held for it. */
    at,
    proposal: async (p: SealedProposal): Promise<void> => {
      const company = at(p.accountId);
      const kept = await company.read((r) => r.getProposal(p.id));
      await company.write((ops) => ops.putProposal(p, kept === null ? 0 : versionOf(kept)));
    },
    run: async (r: SealedRun): Promise<void> => {
      const company = at(r.accountId);
      const kept = await company.read((reads) => reads.getRun(r.id));
      await company.write((ops) => ops.putRun(r, kept === null ? 0 : versionOf(kept)));
    },
    invite: async (i: Invite): Promise<void> => {
      const company = at(i.accountId);
      const kept = (await company.read((r) => r.listInvites())).find((k) => k.token === i.token);
      await company.write((ops) => ops.putInvite(i, kept === undefined ? 0 : versionOf(kept)));
    },
    account: async (a: SealedAccount): Promise<void> => {
      if (!heldOf().has(a.id)) {
        heldOf().set(a.id, await aCompanyMade(store(), a));
        return;
      }
      const company = at(a.id);
      const kept = await company.read((r) => r.getAccount());
      if (kept === null) throw new Error(`the company ${a.id} holds no account.`);
      await company.write((ops) => ops.writeEveryPart(a, partVersionsOf(kept)));
    },
    vaultKeysOffer: async (accountId: string, offer: VaultKeysOffer): Promise<void> => {
      const company = at(accountId);
      const kept = (await company.read((r) => r.vaultKeysOffersOf())).find(
        (o) => o.seat.toLowerCase() === offer.seat.toLowerCase() && o.person === offer.person
      );
      await company.write((ops) => ops.putVaultKeysOffer(offer, kept === undefined ? 0 : versionOf(kept)));
    },
    vaultKeysOffersGone: async (
      accountId: string,
      offers: readonly Pick<VaultKeysOffer, 'seat' | 'person'>[]
    ): Promise<void> => {
      const company = at(accountId);
      const kept = await company.read((r) => r.vaultKeysOffersOf());
      const read = offers.flatMap((o) =>
        kept
          .filter((k) => k.seat.toLowerCase() === o.seat.toLowerCase() && k.person === o.person)
          .map((k) => ({ seat: k.seat, person: k.person, builtOn: versionOf(k) }))
      );
      await company.write((ops) => ops.dropVaultKeysOffers(read));
    },
    companyVault: async (v: CompanyVault): Promise<void> => {
      const company = at(v.accountId);
      const kept = await company.read((r) => r.getCompanyVault(v.vault));
      await company.write((ops) => ops.putCompanyVault(v, kept === null ? 0 : versionOf(kept)));
    },
    vaultKeyIndex: async (k: CompanyVaultKeyIndex): Promise<void> => {
      const company = at(k.accountId);
      const kept = await company.read((r) => r.getVaultKeyIndex());
      await company.write((ops) => ops.putVaultKeyIndex(k, kept === null ? 0 : versionOf(kept)));
    },
    committeeSignatures: async (c: CollectedCommitteeSignatures): Promise<void> => {
      const company = at(c.accountId);
      const kept = await company.read((r) => r.getCommitteeSignatures(c.address));
      await company.write((ops) => ops.putCommitteeSignatures(c, kept === null ? 0 : versionOf(kept)));
    }
  };
};
