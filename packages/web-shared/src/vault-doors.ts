/** What the vault steps ask of the chain, the wallet and the service. */
import type { AccountAddress, CompanyLabel } from 'midnight-identity/profile/company-label';
import type { AccountHolders } from 'midnight-identity/profile/records-key';
import type { FirstSecretShown } from 'midnight-identity/profile/request';
import type { KeysHeld } from 'vaults-core/core/company-key.js';
import type { Hex } from 'vaults-core/core/crypto.js';
import type { ApproverRoster } from 'vaults-core/core/vault-approvers.js';
import type { RosterVaultKeys } from 'vaults-core/core/vault-keys.js';
import type { SeatsAsTheWalletRead } from 'vaults-core/midnight/secret-readers.js';
import type { PoolSigner, SealedPool } from 'vaults-core/midnight/vault-pool.js';
import type { FirstSecretRunParts } from 'vaults-core/midnight/vault-start.js';

import type { DeviceRecords, DeviceSigner } from './deposit-on-device.js';
import type { SignerMaterial } from './governed-call-builder.js';
import type { GovernedCallService } from './governed-call-on-device.js';
import type { HandOver } from './hand-over.js';
import type { RecordsEntered } from './record-entered-here.js';
import type { CoinsKeptHere } from './vault-coins-kept-here.js';
import type { VaultInfoRecords } from './vault-info-here.js';
import type { VaultMaking } from './vault-made-here.js';
import type { DirectoryRead } from './vault-page-doors.js';
import type { VaultService } from './vault-service.js';
import type { SecretRunOnTheWire, VaultBuilderClient } from './vault-worker-client.js';
import type { VaultsReadOnce } from './vaults-read-in-the-view.js';

/** A vault's company account as the signer's own wallet read it off the chain for this step, never what the service says. */
export interface VaultAsTheWalletRead {
  readonly holders: AccountHolders;
}

/** Where a step reads its vault's company account from the person's own wallet. */
export interface VaultOnChainDoors {
  readonly onChain: (vault: Hex) => Promise<VaultAsTheWalletRead>;
  /** Retired vaults this step admits as the company's beside the adopted ones, read off the account's own list; absent, none. */
  readonly retiredAdmitted?: readonly string[];
}

/** Where a step reads the vault itself: through this device's vault worker, at the indexer the person's own wallet names. */
export interface ChainHereDoors extends VaultOnChainDoors {
  /** The company's account, which a vault must be pinned to for money to go in or out of it. */
  readonly account: AccountAddress;
  readonly builder: Pick<VaultBuilderClient, 'vaultOnChain'>;
  /** The indexer the person's own wallet reads the chain through, exactly as it said it; null when it said none. */
  readonly indexer: () => Promise<{ readonly indexerUri: string; readonly indexerWsUri: string } | null>;
  /** The step's vaults, read together once for it and kept in its view (`vaultsReadInTheView`); absent, each standing is read alone. */
  readonly vaultsHere?: VaultsReadOnce;
}

/** Where a step into or out of the vault reads what it is built on: this device's vault worker, at the wallet's indexer. */
export interface BuiltOnHereDoors {
  readonly account: AccountAddress;
  readonly builder: Pick<VaultBuilderClient, 'chainAtOneBlock' | 'eventsOf' | 'createdBy'>;
  readonly indexer: ChainHereDoors['indexer'];
}

/** What the chain holds for one vault, as this device read it (`vaultStandingHere`); nothing of who holds it. */
export interface VaultChainView {
  readonly vault: Hex;
  readonly onChain: boolean;
  /** The time of the block that dates `state`, epoch ms; absent where the read named none. */
  readonly blockTime?: number;
  /** Base64 of the vault's contract state. */
  readonly state?: string;
  readonly notes?: readonly Hex[];
  readonly everCreated?: readonly string[];
  /** The vault's secret's commitment and its split journal (nullifier, masked amount), read only with `notes`. */
  readonly nonceCommitment?: string;
  readonly splitJournal?: readonly (readonly [string, string])[];
  /** Why the chain shows no vault at the address; only when `onChain` is false. */
  readonly why?: string;
  /** `true` only when the notes were read off a ledger of the shape this build's vault has. */
  readonly notesFromThisBuild?: boolean;
  readonly notesWhy?: string;
}

export type VaultStage =
  | 'checking the committee'
  | 'building the vault'
  | 'sending the vault'
  | 'waiting for the chain'
  | 'filing the name'
  | 'adopting the vault'
  | 'reading the secret back'
  | 'setting the secret'
  | 'writing the sealed copies'
  | 'waiting for approvals'
  | 'opening the pool'
  | 'checking the vault'
  | 'choosing the coin'
  | 'building the deposit'
  | 'asking your wallet'
  | 'sending the deposit'
  | 'recording the deposit'
  | 'choosing the notes'
  | 'reading the chain'
  | 'writing the payment down'
  | 'building the payment'
  | 'sending the payment'
  | 'waiting for the payment'
  | 'recording the payment'
  | 'writing the merge down'
  | 'building the merge'
  | 'sending the merge'
  | 'waiting for the merge'
  | 'recording the merge'
  | 'done';

export interface Pacing {
  readonly sleep: (ms: number) => Promise<void>;
  /** How long to keep asking the chain for one thing to appear. */
  readonly waitMs?: number;
  readonly everyMs?: number;
  readonly progress?: (stage: VaultStage) => void;
}

/** Asks `ask` every `everyMs` until it answers something, for at most `waitMs`; null when it never did. */
export async function until<T>(pacing: Pacing, ask: () => Promise<T | null>): Promise<T | null> {
  const every = pacing.everyMs ?? 6_000;
  const tries = Math.max(1, Math.ceil((pacing.waitMs ?? 10 * 60_000) / every));
  for (let i = 0; i < tries; i += 1) {
    const got = await ask();
    if (got !== null) return got;
    await pacing.sleep(every);
  }
  return null;
}

export interface CreateVaultDoors extends PoolDoors {
  /** Where each finished call goes: from the person's own wallet, or through the service the company hosts itself. */
  readonly handOver: HandOver;
  /** The address of the company's account, which the new vault is pinned to; a label or another vault's address does not build. */
  readonly account: AccountAddress;
  readonly service: VaultService;
  readonly builder: VaultBuilderClient;
  /** This signer's own three, from the keyring this device opened: the account's rounds are proved with them. */
  readonly material: SignerMaterial;
  /** What every key the vault's secret is sealed to is checked against, before this device raises or approves it. */
  readonly secretReaders: SecretReaderSources;
  /** The company as this device counts it for the vault check before it raises, approves or carries out the adoption. */
  readonly approvers: () => Promise<ApproverRoster>;
  readonly vaultName: (vault: Hex) => string;
  /** The time now, in milliseconds. */
  readonly clock?: () => number;
  /** The newest block's time at the wallet's indexer: it says a written-down raise can no longer reach the chain. */
  readonly chainTime?: () => Promise<number>;
  /** Where the vault's adoption and first secret run are written down as the company's proposals, and raised. */
  readonly proposals: VaultStartProposals;
  /** Where the vault's name and description are filed right after the deploy, with the seat and keys the proposals use. */
  readonly vaultInfo?: VaultInfoRecords;
  /** What a new vault is made with: where this device keeps it, and what its deploy is held to. Absent where none is made. */
  readonly making?: VaultMaking;
  /** For a vault adopted again, the proposal that retired it: the adoption is made from it. Absent for one never retired. */
  readonly again?: Hex;
}

/** Where a new vault's two proposals are written down and raised, believed only through the directory this device reads. */
export interface VaultStartProposals {
  /** The company's id at the service, which its proposals are kept under. */
  readonly accountId: string;
  /** `cancel` withdraws a record whose raise can no longer reach the chain, before another is raised in its place. */
  readonly service: Required<Pick<GovernedCallService, 'callState' | 'file' | 'sealedProposals' | 'standing'>> &
    Pick<GovernedCallService, 'cancel'>;
  readonly directory: DirectoryRead;
  /** The company's keys, as this device holds them: each record is sealed under the one in force. */
  readonly companyKeys: KeysHeld;
  /** This seat's filing key: what the company's directory names the seat by, and what signs each record and relay. */
  readonly signingSecret: Hex;
  readonly entered: RecordsEntered;
  /** Asks the service to write the adoption, or with `run` the first secret run, down as carried out; `run` is public parts. */
  readonly carried?: (
    proposalId: string,
    body: {
      readonly vault: string;
      readonly filer: string;
      readonly run?: FirstSecretRunParts;
      readonly again?: string;
    }
  ) => Promise<unknown>;
}

/** What a secret's readers are checked against, none of it the service's word alone; no committee is read. */
export interface SecretReaderSources {
  readonly company: CompanyLabel;
  /** Who holds the account and `vault`, asked of the wallet afresh each check; `firstSecret` also shows the person its keys. */
  readonly read: (vault: Hex, firstSecret?: FirstSecretShown) => Promise<SeatsAsTheWalletRead | null>;
  readonly roster: () => Promise<readonly RosterVaultKeys[]>;
}

export interface PoolDoors extends Pacing {
  readonly service: VaultService;
  /** The company's account and the vault, as the signer's own wallet reads them for each step. */
  readonly account: AccountAddress;
  readonly onChain: VaultOnChainDoors['onChain'];
  /** The vault is read on this device, by its vault worker, at the indexer the person's own wallet names. */
  readonly builder: Pick<VaultBuilderClient, 'vaultOnChain'>;
  readonly indexer: ChainHereDoors['indexer'];
  readonly vaultsHere?: ChainHereDoors['vaultsHere'];
  readonly me: DeviceSigner;
  /** This device's own records key, so it is not wrapped to twice. */
  readonly myRecordsKey: Hex;
  readonly signers: () => Promise<readonly PoolSigner[]>;
  readonly records: DeviceRecords;
  /** The deposit coins this device has believed, kept sealed in this browser (`vault-coins-kept-here.ts`); absent, none are kept. */
  readonly kept?: CoinsKeptHere;
  /** A new vault's secret kept here until the vault has started, so one the service did not file is filed again, not remade. */
  readonly secretKeptHere?: SecretKeptHere;
}

/** Where a wallet keeps a vault's secrets until the company's records have them, and each run's public copies tree. */
export interface SecretKeptHere {
  /** Keeps the record that files `secret`, beside any other secret kept for the vault. */
  keep(vault: Hex, secret: Hex, filed: SealedPool): Promise<void>;
  /** What is kept for the vault, a record for each secret: another tab may have made one too. */
  held(vault: Hex): Promise<SecretsHeld>;
  /** Forgets one secret that is filed, and the runs that set its commitment; what is kept of any other stays. */
  drop(vault: Hex, secret: Hex, commitment: Hex): Promise<void>;
  keepRun?(vault: Hex, run: RunKept): Promise<void>;
  /**
   * Every run of that commitment this wallet kept, oldest first: who each sealed the secret to. Null when one cannot be
   * read: who holds that secret is then not known, so it is never raised or filed as one a signer who left cannot open.
   */
  runsHeld?(vault: Hex, commitment: Hex): Promise<readonly RunKept[] | null>;
}

/** The secrets a wallet keeps for one vault, and how many more it keeps that it cannot read. */
interface SecretsHeld {
  readonly records: readonly SealedPool[];
  readonly unread: number;
}

/** A secret run's copies tree as a wallet keeps it: the vault, the commitment it sets, the commitment it replaces, and every sealed copy with its path. */
export type RunKept = Pick<SecretRunOnTheWire, 'vault' | 'commitment' | 'copies' | 'previous'>;
