import { ChargedState } from '@midnight-ntwrk/compact-runtime';
import type express from 'express';

import { ledger as readAccountLedger, pureCircuits as accountPure } from '../../contracts/managed/contract/index.js';
import { pureCircuits as vaultPure } from '../../contracts/managed-vault/contract/index.js';
import type { Hex } from '../core/crypto.js';
import type { Ledger } from '../core/ledger.js';
import { networkRecord } from '../core/networks.js';
import type { PostgresStore } from '../db/postgres-store.js';
import { openVaultRecords, type RecordsSql, refuseVaultsTheOperatorToolsKeep } from '../db/vault-records.js';
import { MidnightCommitments } from '../midnight/commitments.js';
import { DEPLOYED_CIRCUITS } from '../midnight/deferral.js';
import type { theNetwork } from '../midnight/network.js';
import { publicDataProviderAt } from '../midnight/providers.js';
import type { CompanyRecordStore, PeopleRecords } from '../midnight/sealed-record-wire.js';
import { adoptionRoundOf, firstSecretRunCarriedOf } from '../midnight/vault-start.js';
import type { ContractBook } from '../wiring/account-contract.js';
import { storeDir } from '../wiring/deployment.js';
import type { HandedInWiring } from '../wiring/handed-in.js';
import type { Startup } from '../wiring/product.js';
import { readFinishedTransaction, readProvenTransaction } from '../wiring/proven-submission.js';
import type { WriteCapability } from '../wiring/write-capability.js';
import { type AccountCreationDeps, accountCreationRoutes } from './account-creation.js';
import { companyRecordsRoutes } from './company-records-route.js';
import { type CompanyVaultDeps, companyVaultRoutes, type VaultChain } from './company-vaults.js';
import { invitationRoutes, type InvitationStore } from './invitations-route.js';
import { peopleRoutes, type PeopleRouteStore, type PersonHeldFor } from './people-route.js';
import { closedOnChain } from './proposal-closed-on-chain.js';
import type { RelayStore } from './proposal-relay-steps.js';
import { proposalRelayRoutes } from './proposal-relays.js';
import type { ReadersStore } from './readers-route.js';
import { readersRoutes } from './readers-route.js';
import { filedAsIn, type ManifestRouteStore, recordManifestRoutes } from './record-manifest-route.js';
import { appendRefusal } from './refusal-log.js';
import { runRoutes, type RunRouteStore } from './run-routes.js';
import {
  directoryChainFromTheContract,
  type DirectoryChainRead,
  directoryOf,
  type DirectoryStore,
  filerSeatNow,
  seatDirectoryRoutes
} from './seat-directory-route.js';
import { signerRoutes, type SignerRouteStore } from './signer-routes.js';
import { vaultArtefactPlaces, vaultArtefactRoutes } from './vault-artefacts.js';
import {
  accountCreationExpectationsIn,
  accountTemporaryVerifyingKey,
  accountVerifierKeysIn,
  committeeChangeWith,
  vaultChainFromTheIndexer,
  vaultVerifierKeysIn
} from './vault-chain.js';
import { mountVaultRecords, vaultAccountFromTheIndexer, type VaultAccountReader } from './vault-records-authority.js';
import type { VaultRecordsKept } from './vault-records-route.js';

/** The account's ledger out of a served state's data, which this build's runtime decoded; anything else is refused. */
const accountLedgerOf = (data: unknown): ReturnType<typeof readAccountLedger> => {
  if (!(data instanceof ChargedState)) throw new Error("the account's state carries no ledger this build reads");
  return readAccountLedger(data);
};
/** The store operations the routes below are given: each route's own, and the company lists the records and manifest read. */
export type RecordsAndChainStore = Pick<PostgresStore, 'listAccounts' | 'getAccount' | 'listRuns' | 'listProposals'> &
  ReadersStore &
  InvitationStore &
  PeopleRouteStore &
  SignerRouteStore &
  RunRouteStore &
  RelayStore &
  ManifestRouteStore &
  DirectoryStore &
  AccountCreationDeps['store'] &
  CompanyVaultDeps['store'];

/** What the routes below are built from: the parts the server made at start, and its sign-in and membership gates. */
export interface RecordsAndChainParts {
  readonly recordsSql: RecordsSql;
  readonly startup: Startup;
  readonly handed: HandedInWiring | null;
  readonly ledger: Ledger;
  readonly store: RecordsAndChainStore;
  readonly book: ContractBook;
  readonly companyRecords: CompanyRecordStore & PeopleRecords;
  readonly writeCapability: WriteCapability | undefined;
  readonly NETWORK: ReturnType<typeof theNetwork>;
  readonly authed: express.RequestHandler;
  readonly member: express.RequestHandler;
  readonly ownsPerson: express.RequestHandler;
  readonly personHeldFor: PersonHeldFor;
  readonly ownsProposal: express.RequestHandler;
  readonly refuseSigningSecret: express.RequestHandler;
  readonly meteredOfferLookup: (req: express.Request, res: express.Response) => Promise<boolean>;
}

/** What the chain and the records are read through, made once and shared by every route below. */
interface ChainReads {
  readonly records: VaultRecordsKept;
  readonly accountOf: VaultAccountReader;
  readonly theChain: VaultChain;
  readonly directoryChain: DirectoryChainRead;
  readonly directoryNow: (accountId: string, also?: readonly string[]) => ReturnType<typeof directoryOf>;
}

/** Mounts the company records, proposal and vault routes, each over one read of the chain made here. */
export async function mountRecordsAndChainRoutes(app: express.Express, parts: RecordsAndChainParts): Promise<void> {
  const reads = await chainReadsOf(parts);
  companyRecordRoutes(app, parts, reads);
  proposalRoutes(app, parts, reads);
  await vaultRoutes(app, parts, reads);
}

async function chainReadsOf(parts: RecordsAndChainParts): Promise<ChainReads> {
  const { recordsSql, startup, handed, ledger, store, NETWORK } = parts;
  /* A vault's sealed records: who may read and file them is answered by the chain and the company's signers. */
  const records: VaultRecordsKept = await openVaultRecords(recordsSql, {
    refuseToCreate: refuseVaultsTheOperatorToolsKeep(storeDir(process.cwd(), NETWORK))
  });
  const accountOf: VaultAccountReader = startup.started
    ? vaultAccountFromTheIndexer(await publicDataProviderAt(startup.deployment))
    : async () => {
        throw new Error(startup.refusal);
      };
  const refusingChain: VaultChain = {
    contractState: async () => {
      throw new Error(startup.started ? 'unreachable' : startup.refusal);
    },
    serialize: () => {
      throw new Error('no chain');
    },
    notesOf: () => {
      throw new Error('no chain');
    },
    startingLedgerOf: () => {
      throw new Error('no chain');
    },
    everCreated: async () => {
      throw new Error(startup.started ? 'unreachable' : startup.refusal);
    }
  };
  const theChain = startup.started
    ? await vaultChainFromTheIndexer({ url: startup.deployment.indexerUrl, wsUrl: startup.deployment.indexerWsUrl })
    : refusingChain;
  /* A test that hands in a simulated ledger hands in this read with it (`handInWiring`); nothing shipped can. */
  const directoryChain: DirectoryChainRead =
    handed?.directoryChain ??
    directoryChainFromTheContract({
      addressOf: async (accountId) => (await ledger.address(accountId))?.value ?? null,
      contractState: (address) => theChain.contractState(address as Hex),
      readLedger: accountLedgerOf
    });
  const directoryNow = (accountId: string, also?: readonly string[]) =>
    directoryOf(store, directoryChain, accountId, also);
  return { records, accountOf, theChain, directoryChain, directoryNow };
}

function companyRecordRoutes(app: express.Express, parts: RecordsAndChainParts, reads: ChainReads): void {
  const { authed, member, ownsPerson, personHeldFor, meteredOfferLookup, store, ledger, companyRecords } = parts;
  const { records, accountOf, directoryNow } = reads;
  mountVaultRecords(app, {
    signedIn: (req, res, next) => authed(req, res, next),
    records,
    accountOf,
    companies: () => store.listAccounts(),
    mayFileUnder: async (companyId, person, filer) =>
      typeof filerSeatNow(await directoryNow(companyId), person, filer) !== 'string'
  });

  app.use(
    companyRecordsRoutes({
      signedIn: (req, res, next) => authed(req, res, next),
      member: (req, res, next) => member(req, res, next),
      records: companyRecords,
      accountOf: (accountId) => store.getAccount(accountId),
      directoryOf: directoryNow
    })
  );
  /* A company's readers, kept only when its signers at the seat bar signed them (`readers-route.ts`). */
  app.use(
    readersRoutes({
      signedIn: (req, res, next) => authed(req, res, next),
      member: (req, res, next) => member(req, res, next),
      store,
      directoryOf: directoryNow
    })
  );
  app.use(
    invitationRoutes({
      signedIn: (req, res, next) => authed(req, res, next),
      member: (req, res, next) => member(req, res, next),
      store,
      records: () => companyRecords,
      directoryOf: directoryNow,
      meterOffer: (req, res) => meteredOfferLookup(req, res),
      recordRefusal: appendRefusal
    })
  );
  app.use(
    peopleRoutes({
      signedIn: (req, res, next) => authed(req, res, next),
      member: (req, res, next) => member(req, res, next),
      ownsPerson: (req, res, next) => ownsPerson(req, res, next),
      heldFor: personHeldFor,
      store,
      records: () => companyRecords,
      people: () => companyRecords,
      directoryOf: directoryNow
    })
  );
  /* A COMPANY'S SIGNERS: admitted, their vault keys offered, and the roster filed, each from a seat's own device. */
  app.use(
    signerRoutes({
      signedIn: (req, res, next) => authed(req, res, next),
      member: (req, res, next) => member(req, res, next),
      store,
      records: () => companyRecords,
      ledger,
      directoryOf: directoryNow
    })
  );
  /* A COMPANY'S PAYROLL RUNS: drawn, sealed and signed on a signer's own device, and kept as they are given. */
  app.use(
    runRoutes({
      signedIn: (req, res, next) => authed(req, res, next),
      member: (req, res, next) => member(req, res, next),
      store,
      directoryOf: directoryNow,
      wiring: () => ledger.wiring
    })
  );
}

function proposalRoutes(app: express.Express, parts: RecordsAndChainParts, reads: ChainReads): void {
  const { authed, member, ownsProposal, refuseSigningSecret, store, ledger, startup } = parts;
  const { theChain, directoryNow } = reads;
  /* Nothing here holds a key: each step is proved on a signer's device and only relayed. */
  app.use(
    proposalRelayRoutes({
      signedIn: (req, res, next) => authed(req, res, next),
      ownsProposal: (req, res, next) => ownsProposal(req, res, next),
      refuseSigningSecret: (req, res, next) => refuseSigningSecret(req, res, next),
      member: (req, res, next) => member(req, res, next),
      store,
      ledger,
      directoryOf: directoryNow,
      recordRefusal: appendRefusal,
      wiring: () => ledger.wiring,
      /* A proposal's identity is the contract's on every wiring, as the device that raised it made it. */
      proposalIdOf: (payloadHash, salt, vault) =>
        MidnightCommitments.proposalId(payloadHash as Hex, salt as Hex, vault as Hex | undefined),
      /* A vault's adoption, as the account's own functions make it, and the vaults its account lists on the chain now. */
      adoptionOf: (vault, again) => adoptionRoundOf(accountPure, vault, again),
      /* How the chain closed a proposal, read from the account's own history at this deployment's indexer. */
      closedOnChain: async (accountId, chainId) => {
        if (!startup.started) return 'unknown';
        const address = (await ledger.address(accountId))?.value ?? null;
        if (address === null) return 'unknown';
        const [{ indexerContractHistory }, runtime, chainLedger] = await Promise.all([
          import('../midnight/contract-history.js'),
          import('@midnight-ntwrk/compact-runtime'),
          import('@midnightntwrk/ledger-v9')
        ]);
        const history = indexerContractHistory(startup.deployment.indexerUrl, startup.deployment.indexerWsUrl);
        return closedOnChain(
          {
            accountPure,
            accountLedger: accountLedgerOf,
            runtimeState: runtime.ContractState,
            ledger: chainLedger,
            history: (account) => history.of(account)
          },
          String(address).toLowerCase().replace(/^0x/u, ''),
          chainId
        );
      },
      /* The chain's own time: the newest block this deployment's indexer names, read with the account, in milliseconds. */
      chainTimeOf: async (accountId) => {
        if (!startup.started) throw new Error(startup.refusal);
        const address = (await ledger.address(accountId))?.value ?? null;
        if (address === null) throw new Error('this company has no account on the chain');
        const { accountPresenceAt } = await import('../../packages/web-shared/src/vault-on-chain-here.js');
        return (
          await accountPresenceAt(startup.deployment.indexerUrl, String(address).toLowerCase().replace(/^0x/u, ''))
        ).blockTime;
      },
      vaultsAdopted: async (accountId) => {
        const address = (await ledger.address(accountId))?.value ?? null;
        if (address === null) return null;
        if (theChain.accountVaults === undefined) return null;
        try {
          return await theChain.accountVaults(address as Hex);
        } catch {
          return null;
        }
      },
      /* A vault's first secret run made again from its public parts, and the secret a vault holds on the chain now. */
      firstSecretRunOf: (vault, runParts) =>
        firstSecretRunCarriedOf({ vault: vaultPure, account: accountPure }, vault, runParts),
      vaultSecretOf: async (vault) => {
        try {
          const state = await theChain.contractState(vault);
          if (state === null || state === undefined) return { commitment: '00'.repeat(32), started: false };
          const held = theChain.startingLedgerOf(state);
          return { commitment: held.nonceCommitment, started: held.started };
        } catch {
          return null;
        }
      }
    })
  );
}

async function vaultRoutes(app: express.Express, parts: RecordsAndChainParts, reads: ChainReads): Promise<void> {
  const { authed, member, store, ledger, startup, book, companyRecords, writeCapability, NETWORK } = parts;
  const { records, theChain, directoryChain, directoryNow } = reads;
  /* Mounted before the general parser: a deploy is larger than most bodies. */
  app.use(vaultArtefactRoutes(vaultArtefactPlaces(process.cwd(), process.env)));
  app.use(
    seatDirectoryRoutes({
      signedIn: (req, res, next) => authed(req, res, next),
      member: (req, res, next) => member(req, res, next),
      store,
      chain: directoryChain
    })
  );
  app.use(
    recordManifestRoutes({
      signedIn: (req, res, next) => authed(req, res, next),
      member: (req, res, next) => member(req, res, next),
      store,
      directoryOf: directoryNow,
      filedAs: filedAsIn({
        company: companyRecords,
        vault: records,
        runs: (company) => store.listRuns(company),
        proposals: (company) => store.listProposals(company)
      })
    })
  );
  const creationExpected = accountCreationExpectationsIn(process.cwd());
  app.use(
    accountCreationRoutes({
      signedIn: (req, res, next) => authed(req, res, next),
      member: (req, res, next) => member(req, res, next),
      store,
      ledger,
      contractState: (address) => theChain.contractState(address),
      register: (accountId, address) => book.record(accountId, address),
      readers: { proven: readProvenTransaction },
      expected: creationExpected,
      records: companyRecords,
      proposalIdOf: (payload, salt) => MidnightCommitments.proposalId(payload, salt)
    })
  );
  app.use(
    companyVaultRoutes({
      signedIn: (req, res, next) => authed(req, res, next),
      member: (req, res, next) => member(req, res, next),
      store,
      company: async (accountId) => {
        const [address, status] = await Promise.all([ledger.address(accountId), ledger.status(accountId)]);
        if (!address || !status) return null;
        return {
          address: address.value as Hex,
          threshold: status.threshold,
          seats: status.signerCount,
          vaultThresholds: status.vaultThresholds.map((v) => ({ vault: v.vault as Hex, threshold: v.threshold }))
        };
      },
      ledger,
      chain: theChain,
      verifierKeys: vaultVerifierKeysIn(process.cwd()),
      /* The temporary key this deployment once created accounts under, so a seat it still holds is named as this service's. */
      account: {
        circuits: DEPLOYED_CIRCUITS,
        verifierKeys: accountVerifierKeysIn(process.cwd()),
        temporaryKey: startup.started
          ? await accountTemporaryVerifyingKey(writeCapability?.maintenanceAuthority)
          : undefined
      },
      readers: { proven: readProvenTransaction, finished: readFinishedTransaction },
      /* A change of the super admins is signed on their own devices; this deployment signs none of it. */
      committeeChange: startup.started ? committeeChangeWith(NETWORK) : undefined,
      /* The private registries this network lists, whose one write the fee route pays for. */
      registries: networkRecord(NETWORK).registries
    })
  );
}
