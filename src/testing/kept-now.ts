/** A test's own writes of what a store holds, each over the version kept now, or as a new row: a test setting a case up writes as the case needs, not as a route would after a read. */
import type { CollectedCommitteeSignatures } from '../core/committee-kept.js';
import type { CompanyVault, Invite, SealedAccount, SealedProposal, SealedRun } from '../core/types.js';
import type { CompanyVaultKeyIndex, VaultKeysOffer } from '../core/vault-keys.js';
import { partVersionsOf, type PostgresStore, versionOf } from '../db/postgres-store.js';

/** The writes over what `store` holds when each is made. */
export const keptNowIn = (store: () => PostgresStore) => ({
  proposal: async (p: SealedProposal): Promise<void> => {
    const kept = await store().getProposal(p.id);
    await store().putProposal(p, kept === null ? 0 : versionOf(kept));
  },
  run: async (r: SealedRun): Promise<void> => {
    const kept = await store().getRun(r.id);
    await store().putRun(r, kept === null ? 0 : versionOf(kept));
  },
  invite: async (i: Invite): Promise<void> => {
    const kept = (await store().listInvites(i.accountId)).find((k) => k.token === i.token);
    await store().putInvite(i, kept === undefined ? 0 : versionOf(kept));
  },
  account: async (a: SealedAccount): Promise<void> => {
    const kept = await store().getAccount(a.id);
    if (kept === null) return store().createAccount(a);
    await store().inCompany(a.id, (ops) => ops.writeEveryPart(a, partVersionsOf(kept)));
  },
  vaultKeysOffer: async (accountId: string, offer: VaultKeysOffer): Promise<void> => {
    const kept = (await store().vaultKeysOffersOf(accountId)).find(
      (o) => o.seat.toLowerCase() === offer.seat.toLowerCase() && o.person === offer.person
    );
    await store().putVaultKeysOffer(accountId, offer, kept === undefined ? 0 : versionOf(kept));
  },
  vaultKeysOffersGone: async (
    accountId: string,
    offers: readonly Pick<VaultKeysOffer, 'seat' | 'person'>[]
  ): Promise<void> => {
    const kept = await store().vaultKeysOffersOf(accountId);
    const read = offers.flatMap((o) =>
      kept
        .filter((k) => k.seat.toLowerCase() === o.seat.toLowerCase() && k.person === o.person)
        .map((k) => ({ seat: k.seat, person: k.person, builtOn: versionOf(k) }))
    );
    await store().dropVaultKeysOffers(accountId, read);
  },
  companyVault: async (v: CompanyVault): Promise<void> => {
    const kept = await store().getCompanyVault(v.vault);
    await store().putCompanyVault(v, kept === null ? 0 : versionOf(kept));
  },
  vaultKeyIndex: async (k: CompanyVaultKeyIndex): Promise<void> => {
    const kept = await store().getVaultKeyIndex(k.accountId);
    await store().putVaultKeyIndex(k, kept === null ? 0 : versionOf(kept));
  },
  committeeSignatures: async (c: CollectedCommitteeSignatures): Promise<void> => {
    const kept = await store().getCommitteeSignatures(c.accountId, c.address);
    await store().putCommitteeSignatures(c, kept === null ? 0 : versionOf(kept));
  }
});
