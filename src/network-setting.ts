/** The network this process runs on and the project token it reaches it with: the one reader of both settings. */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseEnv } from 'node:util';

import { endpointsBy, type NetworkName, PAIR_NETWORK, theNetworkNamed } from 'vaults-core/midnight/network.js';

import { type Environment, settingNamed, settingsFrom, TOKEN_SETTINGS } from './settings.js';

interface NamesANetwork {
  readonly MIDNIGHT_NETWORK_ID?: string | undefined;
}

/**
 * The network this process is on: the one its settings name, or the wallet's own where it names none.
 *
 * @throws for a network with no record, or one the wallet is not compiled for
 */
export const theNetwork = (named: NamesANetwork = settingsFrom()): NetworkName =>
  theNetworkNamed(named.MIDNIGHT_NETWORK_ID, PAIR_NETWORK);

/** Whether the settings name a network; a check that runs against a live network stands down when none is named. */
export const aNetworkIsNamed = (named: NamesANetwork = settingsFrom()): boolean =>
  (named.MIDNIGHT_NETWORK_ID?.trim() ?? '') !== '';

/** The value `.env` at `path` gives `name`, or undefined for none or an empty one, so the record refuses by name. */
const valueIn = (path: string, name: string): string | undefined =>
  existsSync(path) ? parseEnv(readFileSync(path, 'utf8'))[name] || undefined : undefined;

/**
 * Reads a setting as this process has it; a network's project token only is also read from `.env`, where the process has
 * none, so a tool started by hand reaches a network the service reaches.
 *
 * @param env the settings to read; this process's own by default
 * @param path the `.env` to read a token from; the one in the folder this process runs from by default
 */
export const settingOrProjectToken =
  (env?: Environment, path = join(process.cwd(), '.env')) =>
  (name: string): string | undefined =>
    settingNamed(name, env) ?? (TOKEN_SETTINGS.has(name) ? valueIn(path, name) : undefined);

/** Every network's endpoints, each carrying the project token this process has when the entry is asked for. */
export const ENDPOINTS = endpointsBy((name) => settingOrProjectToken()(name));
