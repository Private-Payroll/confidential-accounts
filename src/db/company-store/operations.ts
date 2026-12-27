/** Every company operation, defined once over its scope, for the store and for a command's transaction alike. */
import { ROSTER_ID } from 'vaults-core/core/roster-record.js';
import type { SealedAccount, SealedProposal, SealedRun } from 'vaults-core/core/types.js';

import type { CompanyScope, CompanyWrite } from '../company-store.js';
import { noteWriter } from '../store-network.js';
import { companyRecordsIn, fileCompanyRecordIn } from '../vault-records.js';
import * as account from './account-parts.js';
import * as claims from './claims.js';
import * as committee from './committee.js';
import * as invites from './invites.js';
import * as manifest from './manifest.js';
import * as proposals from './proposals-runs.js';
import * as log from './records-log.js';
import * as vaults from './vaults-and-deploys.js';

/** An operation over a company's scope, bound to one open scope of it. */
const on =
  <S, A extends unknown[], R>(s: S, op: (s: S, ...a: A) => R) =>
  (...a: A): R =>
    op(s, ...a);

/** The reads of one company, bound to a read or write scope of it. */
export const readsIn = (s: CompanyScope) => ({
  getAccount: on(s, account.getAccount),
  deployOf: on(s, account.deployOf),
  getProposal: on(s, proposals.getProposal),
  listProposals: () => proposals.listProposals(s),
  liveProposalForChange: on(s, proposals.liveProposalForChange),
  getRun: on(s, proposals.getRun),
  listRuns: on(s, proposals.listRuns),
  invitationById: on(s, invites.invitationIn),
  listInvites: on(s, invites.listInvites),
  handoversFor: on(s, invites.handoversFor),
  getCompanyVault: on(s, vaults.getCompanyVault),
  listCompanyVaults: on(s, vaults.listCompanyVaults),
  getAccountDeploy: on(s, vaults.getAccountDeploy),
  getAccountOpening: on(s, vaults.getAccountOpening),
  getVaultKeyIndex: on(s, vaults.getVaultKeyIndex),
  vaultKeysOffersOf: on(s, vaults.vaultKeysOffersOf),
  directoryFilingsOf: on(s, log.directoryFilingsOf),
  directoryPassedOver: on(s, log.directoryPassedOver),
  newestEnteredOf: on(s, log.newestEnteredOf),
  entriesPendingAt: on(s, log.entriesPendingAt),
  headersPage: on(s, log.headersPage),
  treeForProofs: on(s, log.treeForProofs),
  getCommitteeSignatures: on(s, committee.getCommitteeSignatures),
  listCommitteeSignatures: on(s, committee.listCommitteeSignatures),
  listSuperAdminChanges: on(s, committee.listSuperAdminChanges),
  newestRoster: async () => (await companyRecordsIn(s, 'roster', ROSTER_ID, 'newest'))[0] ?? null,
  rosterVersions: () => companyRecordsIn(s, 'roster', ROSTER_ID, 'all'),
  claimHeld: on(s, claims.claimHeld)
});

const refuseAnother = (s: CompanyWrite, ...companies: readonly string[]): void => {
  const other = companies.find((c) => c !== s.company);
  if (other !== undefined)
    throw new Error(
      `this names company ${other} and is written in company ${s.company}'s scope, so nothing was written.`
    );
};

const owning =
  <B extends { readonly accountId: string }, A extends unknown[], R>(
    s: CompanyWrite,
    op: (s: CompanyWrite, row: B, ...a: A) => Promise<R>
  ) =>
  async (row: B, ...a: A): Promise<R> => {
    refuseAnother(s, row.accountId);
    return op(s, row, ...a);
  };

const part =
  <B extends object>(name: account.AccountPart) =>
  (s: CompanyWrite, body: B, builtOn: number) =>
    account.writePart(s, name, body, builtOn);

/** The writes of one company, bound to a write scope of it, each noting the wiring that wrote it. */
const writesIn = (s: CompanyWrite) => ({
  createAccount: async (a: SealedAccount) => {
    await account.createAccount(s, a);
    await noteWriter(s.sql, a);
  },
  writeEveryPart: async (a: SealedAccount, read: account.PartVersions) => {
    await account.writeEveryPart(s, a, read);
    await noteWriter(s.sql, a);
  },
  writeMembers: on(s, part<SealedAccount['memberUserIds']>('members')),
  writePendingSigners: on(s, part<SealedAccount['pendingSigners']>('pendingSigners')),
  writeReaders: (readers: object, builtOn: number) => account.writePart(s, 'readers', { readers }, builtOn),
  writeDeploy: on(s, part<Pick<SealedAccount, 'contractAddress' | 'addressSource'>>('deploy')),
  writeKeys: on(s, part<Pick<SealedAccount, 'wrappedKeys' | 'inboxPublicKey' | 'keyEpoch'>>('keys')),
  writeProfile: async (profile: account.AccountProfile, builtOn: number) => {
    const written = await account.writePart(s, 'profile', profile, builtOn);
    await noteWriter(s.sql, profile);
    return written;
  },
  putProposal: async (p: SealedProposal, builtOn: number) => {
    refuseAnother(s, p.accountId);
    const written = await proposals.putProposal(s, p, builtOn);
    await noteWriter(s.sql, p);
    return written;
  },
  putRun: async (r: SealedRun, builtOn: number) => {
    refuseAnother(s, r.accountId);
    const written = await proposals.putRun(s, r, builtOn);
    await noteWriter(s.sql, r);
    return written;
  },
  putRaisedRunAndProposal: async (r: SealedRun, runBuiltOn: number, p: SealedProposal) => {
    refuseAnother(s, r.accountId, p.accountId);
    const written = await proposals.putRaisedRunAndProposal(s, r, runBuiltOn, p);
    if (written) {
      await noteWriter(s.sql, r);
      await noteWriter(s.sql, p);
    }
    return written;
  },
  putInvite: owning(s, invites.putInvite),
  setHandover: on(s, invites.setHandover),
  putCompanyVault: owning(s, vaults.putCompanyVault),
  recordAccountDeploy: owning(s, vaults.recordAccountDeploy),
  keepOnlyAccountDeployDigests: on(s, vaults.keepOnlyAccountDeployDigests),
  replaceAccountDeploy: owning(s, vaults.replaceAccountDeploy),
  recordAccountOpening: owning(s, vaults.recordAccountOpening),
  putVaultKeyIndex: owning(s, vaults.putVaultKeyIndex),
  putVaultKeysOffer: on(s, vaults.putVaultKeysOffer),
  dropVaultKeysOffers: on(s, vaults.dropVaultKeysOffers),
  fileDirectory: on(s, log.fileDirectory),
  enterInManifest: on(s, manifest.enterInManifest),
  enterWithItsFiling: on(s, manifest.enterWithItsFiling),
  fileTreeHeader: on(s, log.fileTreeHeader),
  putCommitteeSignatures: owning(s, committee.putCommitteeSignatures),
  setSuperAdminChanges: on(s, committee.setSuperAdminChanges),
  putCompanyRecord: on(s, fileCompanyRecordIn),
  takeClaim: on(s, claims.takeClaim),
  releaseClaim: on(s, claims.releaseClaim)
});

/** The operations a command runs inside one company transaction. */
export type CompanyOps = ReturnType<typeof readsIn> & ReturnType<typeof writesIn>;

/** Every read and write of the company, bound to one open write scope. */
export const opsIn = (s: CompanyWrite): CompanyOps => ({ ...readsIn(s), ...writesIn(s) });
