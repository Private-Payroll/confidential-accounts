/**
 * Serves the public files a device proves a vault's transactions with, without a sign-in: what anybody proving these
 * circuits must hold, so the only refusal is of a name that is not one of them.
 */
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';

import express from 'express';
import { VAULT_ARTEFACT_PATH } from 'vaults-core/core/service-address.js';
import { DEPLOYED_CIRCUITS } from 'vaults-core/midnight/deferral.js';
import { ACCOUNT_CIRCUITS_SERVED_TO_A_DEVICE, VAULT_CIRCUITS } from 'vaults-core/midnight/vault-contract.js';

import { settingsFrom } from '../settings.js';
import { genuineParameterFiles, publishedByMidnight, type PublishedDigest } from './proving-parameters.js';

const BUILTIN = new Set(['output', 'spend', 'sign']);

/** The folders the files are served from. */
export interface VaultArtefactPlaces {
  /** The compiled vault: `contracts/managed-vault`. */
  readonly compiled: string;
  /** The public parameters and the network's own circuits, in the folder `MIDNIGHT_PARAMS_DIR` names. */
  readonly params: string;
  /** The compiled company account: `contracts/managed`. */
  readonly account: string;
}

/** The folders below `root`; `params` is taken from there too unless it is a whole path. */
export const vaultArtefactPlaces = (
  root: string,
  params: string = settingsFrom().MIDNIGHT_PARAMS_DIR
): VaultArtefactPlaces => ({
  compiled: resolve(root, 'contracts', 'managed-vault'),
  params: resolve(root, params),
  account: resolve(root, 'contracts', 'managed')
});

/** A named file: its folder, and its path below it. Every part is fixed here or matched by letters and digits, so none can climb out. */
interface ArtefactLocation {
  readonly root: string;
  readonly below: string;
  /** Set for public parameters: the file name their published digest is listed under. */
  readonly parameters?: string;
}

function vaultArtefactLocation(places: VaultArtefactPlaces, path: string): ArtefactLocation | null {
  const vault = /^\/(keys|zkir)\/([A-Za-z]+)\.(prover|verifier|bzkir)$/u.exec(path);
  if (vault) {
    const [, dir, circuit, ext] = vault;
    if (!(VAULT_CIRCUITS as readonly string[]).includes(circuit!)) return null;
    if ((dir === 'zkir') !== (ext === 'bzkir')) return null;
    return { root: places.compiled, below: join(dir!, `${circuit}.${ext}`) };
  }
  const account = /^\/account\/(keys|zkir)\/([A-Za-z]+)\.(prover|verifier|bzkir)$/u.exec(path);
  if (account) {
    const [, dir, circuit, ext] = account;
    /* Every circuit's verifying key, to deploy the account with; proving material only for the circuits a device proves. */
    const served =
      ext === 'verifier'
        ? (DEPLOYED_CIRCUITS as readonly string[]).includes(circuit!)
        : ACCOUNT_CIRCUITS_SERVED_TO_A_DEVICE.includes(circuit!);
    if (!served) return null;
    if ((dir === 'zkir') !== (ext === 'bzkir')) return null;
    return { root: places.account, below: join(dir!, `${circuit}.${ext}`) };
  }
  const params = /^\/params\/(bls_(?:midnight|filecoin)_2p\d{1,2})$/u.exec(path);
  if (params) return { root: places.params, below: params[1]!, parameters: params[1]! };
  const builtin = /^\/builtin\/zswap\/9\/(keys|zkir)\/([a-z]+)\.(prover|verifier|bzkir)$/u.exec(path);
  if (builtin) {
    const [, dir, name, ext] = builtin;
    if (!BUILTIN.has(name!) || (dir === 'zkir') !== (ext === 'bzkir')) return null;
    return { root: places.params, below: join('zswap', '9', `${name}.${ext}`) };
  }
  return null;
}

/** The file a request names, or null for anything that is not one of the files above. */
export function vaultArtefactFile(places: VaultArtefactPlaces, path: string): string | null {
  const at = vaultArtefactLocation(places, path);
  return at === null ? null : join(at.root, at.below);
}

const NOTHING_HERE = { error: 'there is no such proving material here.' };

/* Named, because a device can prove nothing of that size until whoever runs the server lets it fetch the file. */
const parametersNotHere = (name: string): { error: string } => ({
  error:
    `the public parameters ${name} are not on this server, or the copy here is not the one Midnight publishes, ` +
    'so nothing that needs them can be proved. The server fetches and checks them each time it starts: let it reach ' +
    'its parameter source, or set MIDNIGHT_PARAM_SOURCE to one that serves them, and restart it; then try again.'
});

/* Never cached: a file missing now can be here a minute later, since the server fetches parameters when it starts. */
const refuse = (res: express.Response, body: { error: string } = NOTHING_HERE): void => {
  res.setHeader('cache-control', 'no-store');
  res.status(404).json(body);
};

/**
 * The route the files are served on; a parameter file is sent only while it matches the digest Midnight publishes for it.
 * Warning: the check does not catch a file rewritten in place between it and the send; the server's own fetch renames.
 */
export function vaultArtefactRoutes(
  places: VaultArtefactPlaces,
  published: PublishedDigest = publishedByMidnight
): express.Router {
  const genuine = genuineParameterFiles(published);
  const r = express.Router();
  r.get(`${VAULT_ARTEFACT_PATH}/*path`, async (req, res) => {
    const at = vaultArtefactLocation(places, req.path.slice(VAULT_ARTEFACT_PATH.length));
    const file = at === null ? null : join(at.root, at.below);
    if (
      at !== null &&
      at.parameters !== undefined &&
      published(at.parameters) !== undefined &&
      (!existsSync(file!) || !(await genuine(file!, at.parameters)))
    ) {
      refuse(res, parametersNotHere(at.parameters));
      return;
    }
    if (
      at === null ||
      file === null ||
      !existsSync(file) ||
      (at.parameters !== undefined && !(await genuine(file, at.parameters)))
    ) {
      refuse(res);
      return;
    }
    res.type('application/octet-stream');
    /* Sent by its path below its folder: a whole path with a dot-named part is answered 404. The cache header rides on the
     * send, so a refusal a failed send turns into never carries it. */
    res.sendFile(at.below, { root: at.root, headers: { 'cache-control': 'public, max-age=3600' } }, (err) => {
      if (err && !res.headersSent) refuse(res);
    });
  });
  return r;
}
