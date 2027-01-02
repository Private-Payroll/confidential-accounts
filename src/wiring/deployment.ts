/**
 * The facts of a deployment, each from one place: the network from `theNetwork`, the address from the deployment record
 * (which must be for that network), and the indexer from the endpoint table.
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
  /**
   * Where sealed state is kept. The path names the network, because every state is filed under the same constant value
   * and two networks would overwrite each other.
   */
  readonly sealedStateRoot: string;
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
  endpoints: { indexerUrl: string; indexerWsUrl: string } | undefined;
  stateRoot: string;
}): Deployment {
  const { network, record, recordPath, endpoints } = input;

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
      `no indexer is known for "${network}". The endpoint table is keyed by ` +
        'the network this deployment is compiled for, so a network with no entry cannot ' +
        'be reached at all rather than reached at a guess.'
    );
  }

  return {
    network,
    contractAddress: typeof address === 'string' ? address : null,
    indexerUrl: endpoints.indexerUrl,
    indexerWsUrl: endpoints.indexerWsUrl,
    sealedStateRoot: join(storeDir(input.stateRoot, network), 'sealed')
  };
}

/** The reader. I/O, then the rules above. */
export function deployment(root: string, settings: Pick<Settings, 'MIDNIGHT_NETWORK_ID'> = settingsFrom()): Deployment {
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
    stateRoot: root
  });
}
