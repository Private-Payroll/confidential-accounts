/**
 * A deployment's facts, each from its one home: the network from `theNetwork`, the address from the deployment record
 * (checked against that network, never a second source of it), the indexer and node from the endpoint table, the prover set.
 */
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import { type NetworkName } from 'vaults-core/midnight/network.js';

import { ENDPOINTS, theNetwork } from '../network-setting.js';
import { type Settings, settingsFrom } from '../settings.js';

/** The facts, resolved: every field is present or the object does not exist, so nothing reads a missing half elsewhere. */
export interface Deployment {
  readonly network: NetworkName;
  /** The account this machine deployed, or null: a company founded from its signer's browser has its address in its own record. */
  readonly contractAddress: string | null;
  readonly indexerUrl: string;
  readonly indexerWsUrl: string;
  readonly nodeUrl: string;
  readonly proverUrl: string;
  /** Where sealed blobs live, with the network in the path: blobs are filed under one constant commitment, so two chains would collide. */
  readonly sealedStateRoot: string;
  /** The private-state store's key, per network: private state read on another chain is a witness against the wrong contract. */
  readonly privateStateId: string;
  /** The compiled circuit assets the proof server is given. */
  readonly zkConfigPath: string;
  /** The vault's compiled assets: another contract's, so another directory, named here once like every other endpoint. */
  readonly vaultZkConfigPath: string;
}

/** What a deploy writes, of which this module reads two fields. */
interface DeploymentRecord {
  network?: unknown;
  contractAddress?: unknown;
}

/** The folder everything kept on disk for `network` lives in, so a run on one network never touches another's files. */
export const storeDir = (root: string, network: NetworkName): string => join(root, '.midnight', network);

/**
 * The folder every local database and its copies are kept under, outside the repository and every working folder.
 * @param home the person's home folder; the system's own when not given.
 */
export const localDataDir = (home: string = homedir()): string =>
  join(home, 'Library', 'Application Support', 'confidential-accounts');

/**
 * The folder the local database keeps `network`'s companies in, outside the repository and every working folder.
 * @param home the person's home folder; the system's own when not given.
 */
export const localDatabaseDir = (network: NetworkName, home: string = homedir()): string =>
  join(localDataDir(home), 'postgres', network);

/**
 * The folder the dated copies of `network`'s local database go in: beside the data, outside the repository.
 * @param home the person's home folder; the system's own when not given.
 */
export const localDatabaseBackupsDir = (network: NetworkName, home: string = homedir()): string =>
  join(localDataDir(home), 'backups', network);

/** Where the deploy writes the record of the account contract on `network`. */
export const deploymentRecordPath = (root: string, network: NetworkName): string =>
  join(storeDir(root, network), `${network}-contract.json`);

/** The deployment `input` resolves to; every refusal is here, over plain values, so the rules are tested without a disk. */
export function resolveDeployment(input: {
  network: NetworkName;
  record: DeploymentRecord | null;
  recordPath: string;
  endpoints: { indexerUrl: string; indexerWsUrl: string; nodeUrl: string } | undefined;
  proverUrl: string | undefined;
  stateRoot: string;
  zkConfigPath: string;
  vaultZkConfigPath: string;
}): Deployment {
  const { network, record, recordPath, endpoints, proverUrl } = input;

  if (record && (typeof record.network !== 'string' || record.network !== network)) {
    throw new Error(
      `the deployment record at ${recordPath} was written for ` +
        `"${String(record.network)}", and this deployment signs people in on "${network}". ` +
        'A network name is part of every address on both sides, so proceeding would read ' +
        "one chain's contract while writing the other chain's addresses. Deploy to " +
        `"${network}" and record it, or run this deployment on "${String(record.network)}".`
    );
  }

  const address = record ? record.contractAddress : null;
  if (record && (typeof address !== 'string' || address.trim() === '')) {
    throw new Error(
      `the deployment record at ${recordPath} carries no contract address. A record ` +
        'without one is a deploy that did not finish; there is deliberately no other ' +
        'place to put the address, because a second place is a second deployment.'
    );
  }

  if (!endpoints) {
    throw new Error(
      `no indexer and node are known for "${network}". The endpoint table is keyed by ` +
        'the network this deployment is compiled for, so a network with no entry cannot ' +
        'be reached at all rather than reached at a guess.'
    );
  }

  // No default on purpose: a defaulted prover comes up looking healthy and fails at the first round anybody raises.
  if (proverUrl === undefined || proverUrl.trim() === '') {
    throw new Error(
      'no proof server is configured, and there is deliberately no default. Set ' +
        'MIDNIGHT_PROVER_URL to the proof server this deployment should use. It is ' +
        'required rather than assumed because a deployment that guesses wrong comes up ' +
        'looking healthy and fails at the first round anybody raises.'
    );
  }

  return {
    network,
    contractAddress: typeof address === 'string' ? address : null,
    indexerUrl: endpoints.indexerUrl,
    indexerWsUrl: endpoints.indexerWsUrl,
    nodeUrl: endpoints.nodeUrl,
    proverUrl,
    sealedStateRoot: join(storeDir(input.stateRoot, network), 'sealed'),
    privateStateId: `confidential-accounts-${network}`,
    zkConfigPath: input.zkConfigPath,
    vaultZkConfigPath: input.vaultZkConfigPath
  };
}

/** The reader. I/O, then the rules above. */
export function deployment(
  root: string,
  settings: Pick<Settings, 'MIDNIGHT_NETWORK_ID' | 'MIDNIGHT_PROVER_URL'> = settingsFrom()
): Deployment {
  const network = theNetwork(settings);
  const recordPath = deploymentRecordPath(root, network);

  let record: DeploymentRecord | null = null;
  try {
    const parsed: unknown = JSON.parse(readFileSync(recordPath, 'utf8'));
    record = parsed === null ? null : typeof parsed === 'object' ? { ...parsed } : {};
  } catch (e: unknown) {
    // A file that exists and cannot be read is not reported as absence: only a missing one means no deploy happened.
    if (!(e instanceof Error && 'code' in e && e.code === 'ENOENT')) {
      throw new Error(
        `the deployment record at ${recordPath} could not be read: ${messageOf(e)}. ` +
          'It is not missing, so this is not a deployment that has not happened; ' +
          'something has written that file badly.',
        { cause: e }
      );
    }
  }

  return resolveDeployment({
    network,
    record,
    recordPath,
    endpoints: ENDPOINTS[network],
    proverUrl: settings.MIDNIGHT_PROVER_URL,
    stateRoot: root,
    zkConfigPath: join(root, 'contracts', 'managed'),
    vaultZkConfigPath: join(root, 'contracts', 'managed-vault')
  });
}
