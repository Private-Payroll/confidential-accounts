/** The service's store on PostgreSQL: each operation run in the company, person or shared scope it belongs to. */
import type { Sql } from 'postgres';

import type { CollectedCommitteeSignatures, KeptSuperAdminChange } from '../core/committee-kept.js';
import type { Hex } from '../core/crypto.js';
import type { InvitationKind } from '../core/invitation.js';
import type { Provenance } from '../core/provenance.js';
import type {
  AccountDeploy,
  AccountOpeningRecord,
  CompanyVault,
  Invite,
  SealedAccount,
  SealedProposal,
  SealedRun,
  User
} from '../core/types.js';
import type { CompanyVaultKeyIndex, VaultKeysOffer } from '../core/vault-keys.js';
import type { ManifestEntry } from '../midnight/record-manifest.js';
import type { HeadersPage, KeptTree, ProofsAsk, TreeHeader } from '../midnight/record-tree.js';
import type { SealedCompanyRecord } from '../midnight/sealed-record-wire.js';
import type { DirectoryFiling } from '../midnight/seat-directory.js';
import { type CompanyScope, CompanyStore, type CompanyStoreOptions, type CompanyWrite } from './company-store.js';
import * as account from './company-store/account-parts.js';
import type { ManifestRefusal } from './company-store/manifest.js';
import { type CompanyOps, opsIn, readsIn, writesIn } from './company-store/operations.js';
import * as proposals from './company-store/proposals-runs.js';
import * as users from './company-store/users.js';
import type { OfferRead } from './company-store/vaults-and-deploys.js';
import * as vaults from './company-store/vaults-and-deploys.js';
import { writtenBy } from './store-network.js';
import { fileCompanyRecordWith } from './vault-records.js';

export { partVersionsOf, profileOf } from './company-store/account-parts.js';
export type { CompanyOps } from './company-store/operations.js';
export { RowTaken, VersionMoved, versionOf } from './company-store/versioned.js';

export class PostgresStore {
  readonly #store: CompanyStore;

  private constructor(store: CompanyStore) {
    this.#store = store;
  }

  /** Opens the pool's store once the database has said its commits are durable. */
  static async open(sql: Sql, opts: CompanyStoreOptions = {}): Promise<PostgresStore> {
    return new PostgresStore(await CompanyStore.open(sql, opts));
  }

  /** One write transaction in a company: the callback reads and writes through the operations it is handed. */
  inCompany<T>(company: string, fn: (ops: CompanyOps) => Promise<T>): Promise<T> {
    return this.#store.inCompany(company, (s) => fn(opsIn(s)));
  }

  #read<T>(company: string, fn: (s: CompanyScope) => Promise<T>): Promise<T> {
    return this.#store.readCompany(company, fn);
  }
  #write<T>(company: string, fn: (s: CompanyWrite) => Promise<T>): Promise<T> {
    return this.#store.inCompany(company, fn);
  }
  async #found<T>(company: Promise<string | null>, fn: (s: CompanyScope) => Promise<T | null>): Promise<T | null> {
    const c = await company;
    return c === null ? null : this.#read(c, fn);
  }
  async #each<T>(companies: Promise<string[]>, fn: (s: CompanyScope) => Promise<T[]>): Promise<T[]> {
    const out: T[] = [];
    for (const c of await companies) out.push(...(await this.#read(c, fn)));
    return out;
  }
  #accountsOf(companies: Promise<string[]>): Promise<SealedAccount[]> {
    return this.#each(companies, async (s) => {
      const a = await account.getAccount(s);
      return a === null ? [] : [a];
    });
  }

  /** Files a company record's next version and what `also` writes beside it, in one write, its refusals named as the records store names them. */
  fileCompanyRecordWith(rec: SealedCompanyRecord, also: (ops: CompanyOps) => Promise<void>): Promise<void> {
    return fileCompanyRecordWith(this.#store, rec, (s) => also(opsIn(s)));
  }

  inNewCompany<T>(company: string, fn: (ops: CompanyOps) => Promise<T>): Promise<T> {
    return this.#store.inNewCompany(company, (s) => fn(opsIn(s)));
  }
  createAccount(a: SealedAccount): Promise<void> {
    return this.#store.inNewCompany(a.id, (s) => writesIn(s).createAccount(a));
  }
  getAccount(id: string): Promise<SealedAccount | null> {
    return this.#read(id, (s) => readsIn(s).getAccount());
  }
  writeMembers(id: string, ids: SealedAccount['memberUserIds'], builtOn: number): Promise<number> {
    return this.#write(id, (s) => writesIn(s).writeMembers(ids, builtOn));
  }
  writePendingSigners(id: string, p: SealedAccount['pendingSigners'], builtOn: number): Promise<number> {
    return this.#write(id, (s) => writesIn(s).writePendingSigners(p, builtOn));
  }
  writeReaders(id: string, readers: object, builtOn: number): Promise<number> {
    return this.#write(id, (s) => writesIn(s).writeReaders(readers, builtOn));
  }
  writeDeploy(
    id: string,
    d: Pick<SealedAccount, 'contractAddress' | 'addressSource'>,
    builtOn: number
  ): Promise<number> {
    return this.#write(id, (s) => writesIn(s).writeDeploy(d, builtOn));
  }
  writeKeys(
    id: string,
    k: Pick<SealedAccount, 'wrappedKeys' | 'inboxPublicKey' | 'keyEpoch'>,
    builtOn: number
  ): Promise<number> {
    return this.#write(id, (s) => writesIn(s).writeKeys(k, builtOn));
  }
  writeProfile(id: string, profile: account.AccountProfile, builtOn: number): Promise<number> {
    return this.#write(id, (s) => writesIn(s).writeProfile(profile, builtOn));
  }
  listAccounts(): Promise<SealedAccount[]> {
    return this.#accountsOf(this.#store.lookup(account.companiesWithAnAccount));
  }
  accountsForUser(userId: string): Promise<SealedAccount[]> {
    return this.#accountsOf(this.#store.lookup((sql) => account.companiesOfPerson(sql, userId)));
  }
  accountsCarrying(label: string): Promise<string[]> {
    return this.#store.lookup((sql) => account.companiesCarrying(sql, label));
  }

  getProposal(id: string): Promise<SealedProposal | null> {
    return this.#found(
      this.#store.lookup((sql) => proposals.companyOfId(sql, 'proposals', id)),
      (s) => readsIn(s).getProposal(id)
    );
  }
  listProposals(accountId: string): Promise<SealedProposal[]> {
    return this.#read(accountId, (s) => readsIn(s).listProposals());
  }
  putProposal(p: SealedProposal, builtOn: number): Promise<number> {
    return this.#write(p.accountId, (s) => writesIn(s).putProposal(p, builtOn));
  }
  getRun(id: string): Promise<SealedRun | null> {
    return this.#found(
      this.#store.lookup((sql) => proposals.companyOfId(sql, 'runs', id)),
      (s) => readsIn(s).getRun(id)
    );
  }
  listRuns(accountId: string): Promise<SealedRun[]> {
    return this.#read(accountId, (s) => readsIn(s).listRuns());
  }
  putRun(r: SealedRun, builtOn: number): Promise<number> {
    return this.#write(r.accountId, (s) => writesIn(s).putRun(r, builtOn));
  }
  putRaisedRunAndProposal(r: SealedRun, runBuiltOn: number, p: SealedProposal): Promise<boolean> {
    return this.#write(r.accountId, (s) => writesIn(s).putRaisedRunAndProposal(r, runBuiltOn, p));
  }
  runsOfLabelFor(label: string, period: string): Promise<SealedRun[]> {
    return this.#store.readByLabel(label, (s) => proposals.runsOfPeriod(s, period)).then((runs) => runs.flat());
  }

  putUser(u: User, builtOn: number): Promise<number> {
    return this.#store.asPerson(u.id, (s) => users.putUser(s, u, builtOn));
  }
  getUser(id: string): Promise<User | null> {
    return this.#store.asPerson(id, users.getUser);
  }
  getUserByWalletKey(walletKey: string): Promise<User | null> {
    return this.#store.lookup((sql) => users.getUserByWalletKey(sql, walletKey));
  }
  listUserIds(): Promise<string[]> {
    return this.#store.lookup(users.userIds);
  }
  writtenBy(): Promise<Provenance[]> {
    return this.#store.lookup(writtenBy);
  }

  putInvite(i: Invite, builtOn: number): Promise<number> {
    return this.#write(i.accountId, (s) => writesIn(s).putInvite(i, builtOn));
  }
  invitationById(id: string): Promise<Invite | null> {
    return this.#found(this.#store.companyOfInvitation(id), (s) => readsIn(s).invitationById(id));
  }
  listInvites(accountId: string): Promise<Invite[]> {
    return this.#read(accountId, (s) => readsIn(s).listInvites());
  }
  handoversFor(accountId: string, subjectIds: readonly string[], kind: InvitationKind): Promise<Invite['handover'][]> {
    return this.#read(accountId, (s) => readsIn(s).handoversFor(subjectIds, kind));
  }

  putCompanyVault(v: CompanyVault, builtOn: number): Promise<number> {
    return this.#write(v.accountId, (s) => writesIn(s).putCompanyVault(v, builtOn));
  }
  getCompanyVault(vault: string): Promise<CompanyVault | null> {
    return this.#found(
      this.#store.lookup((sql) => vaults.companyOfAddress(sql, vault)),
      (s) => readsIn(s).getCompanyVault(vault)
    );
  }
  listCompanyVaults(accountId: string): Promise<CompanyVault[]> {
    return this.#read(accountId, (s) => readsIn(s).listCompanyVaults());
  }
  recordAccountDeploy(d: AccountDeploy): Promise<boolean> {
    return this.#write(d.accountId, (s) => writesIn(s).recordAccountDeploy(d));
  }
  getAccountDeploy(accountId: string): Promise<AccountDeploy | null> {
    return this.#read(accountId, (s) => readsIn(s).getAccountDeploy());
  }
  keepOnlyAccountDeployDigests(accountId: string, builtOn: number): Promise<boolean> {
    return this.#write(accountId, (s) => writesIn(s).keepOnlyAccountDeployDigests(builtOn));
  }
  replaceAccountDeploy(d: AccountDeploy, builtOn: number): Promise<boolean> {
    return this.#write(d.accountId, (s) => writesIn(s).replaceAccountDeploy(d, builtOn));
  }
  recordAccountOpening(o: AccountOpeningRecord): Promise<boolean> {
    return this.#write(o.accountId, (s) => writesIn(s).recordAccountOpening(o));
  }
  getAccountOpening(accountId: string): Promise<AccountOpeningRecord | null> {
    return this.#read(accountId, (s) => readsIn(s).getAccountOpening());
  }
  putVaultKeyIndex(k: CompanyVaultKeyIndex, builtOn: number): Promise<number> {
    return this.#write(k.accountId, (s) => writesIn(s).putVaultKeyIndex(k, builtOn));
  }
  getVaultKeyIndex(accountId: string): Promise<CompanyVaultKeyIndex | null> {
    return this.#read(accountId, (s) => readsIn(s).getVaultKeyIndex());
  }
  vaultKeysOffersOf(accountId: string): Promise<VaultKeysOffer[]> {
    return this.#read(accountId, (s) => readsIn(s).vaultKeysOffersOf());
  }
  putVaultKeysOffer(accountId: string, offer: VaultKeysOffer, builtOn: number): Promise<number> {
    return this.#write(accountId, (s) => writesIn(s).putVaultKeysOffer(offer, builtOn));
  }
  dropVaultKeysOffers(accountId: string, offers: readonly OfferRead[]): Promise<void> {
    return this.#write(accountId, (s) => writesIn(s).dropVaultKeysOffers(offers));
  }

  directoryFilingsOf(accountId: string): Promise<DirectoryFiling[]> {
    return this.#read(accountId, (s) => readsIn(s).directoryFilingsOf());
  }
  fileDirectory(accountId: string, filing: DirectoryFiling): Promise<boolean> {
    return this.#write(accountId, (s) => writesIn(s).fileDirectory(filing));
  }
  directoryPassedOver(accountId: string): Promise<ReadonlySet<number>> {
    return this.#read(accountId, (s) => readsIn(s).directoryPassedOver());
  }
  enterInManifest(accountId: string, entries: readonly ManifestEntry[]): Promise<ManifestRefusal | null> {
    return this.#write(accountId, (s) => writesIn(s).enterInManifest(entries));
  }
  newestEnteredOf(accountId: string, recordKeys: readonly string[]): Promise<number[]> {
    return this.#read(accountId, (s) => readsIn(s).newestEnteredOf(recordKeys));
  }
  entriesPendingAt(accountId: string, root: Hex): Promise<ManifestEntry[] | null> {
    return this.#read(accountId, (s) => readsIn(s).entriesPendingAt(root));
  }
  headersPage(accountId: string, after: number, limit: number): Promise<HeadersPage> {
    return this.#read(accountId, (s) => readsIn(s).headersPage(after, limit));
  }
  treeForProofs(accountId: string, ask: ProofsAsk): Promise<KeptTree> {
    return this.#read(accountId, (s) => readsIn(s).treeForProofs(ask));
  }
  fileTreeHeader(accountId: string, header: TreeHeader, given: readonly ManifestEntry[] = []): Promise<string | null> {
    return this.#write(accountId, (s) => writesIn(s).fileTreeHeader(header, given));
  }

  putCommitteeSignatures(c: CollectedCommitteeSignatures, builtOn: number): Promise<number> {
    return this.#write(c.accountId, (s) => writesIn(s).putCommitteeSignatures(c, builtOn));
  }
  getCommitteeSignatures(accountId: string, address: string): Promise<CollectedCommitteeSignatures | null> {
    return this.#read(accountId, (s) => readsIn(s).getCommitteeSignatures(address));
  }
  listCommitteeSignatures(accountId: string): Promise<CollectedCommitteeSignatures[]> {
    return this.#read(accountId, (s) => readsIn(s).listCommitteeSignatures());
  }
  listSuperAdminChanges(accountId: string): Promise<KeptSuperAdminChange[]> {
    return this.#read(accountId, (s) => readsIn(s).listSuperAdminChanges());
  }
  setSuperAdminChanges(
    accountId: string,
    changes: readonly KeptSuperAdminChange[],
    read: ReadonlyMap<string, number>
  ): Promise<void> {
    return this.#write(accountId, (s) => writesIn(s).setSuperAdminChanges(changes, read));
  }

  takeClaim(accountId: string, key: string, lapsesAfterMs: number): Promise<number | null> {
    return this.#write(accountId, (s) => writesIn(s).takeClaim(key, lapsesAfterMs));
  }
  claimHeld(accountId: string, key: string, lapsesAfterMs: number): Promise<boolean> {
    return this.#read(accountId, (s) => readsIn(s).claimHeld(key, lapsesAfterMs));
  }
  renewClaim(accountId: string, key: string, position: number): Promise<boolean> {
    return this.#write(accountId, (s) => writesIn(s).renewClaim(key, position));
  }
  releaseClaim(accountId: string, key: string, position: number): Promise<void> {
    return this.#write(accountId, (s) => writesIn(s).releaseClaim(key, position));
  }

  newestRoster(accountId: string): Promise<SealedCompanyRecord | null> {
    return this.#read(accountId, (s) => readsIn(s).newestRoster());
  }
  rosterVersions(accountId: string): Promise<SealedCompanyRecord[]> {
    return this.#read(accountId, (s) => readsIn(s).rosterVersions());
  }
}
