// The network's own circuit keys and public parameters, fetched and checked by the wallet SDK's own provider.
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { WasmProver } from '@midnightntwrk/wallet-sdk/prover-client/effect';
import { CONTRACT_TABLE } from 'vaults-contracts/contract-sources';

import CIRCUITS from '../src/chain/network-circuits.json' with { type: 'json' };
import { watched } from './vendor-fetch.mjs';

/** Each of the ledger's circuits, by the location a proof names, and where that provider looks for its files. Listed by us
 * because the wallet SDK exports the provider and not its list; a test compares these paths with the ones it asks for. */
export const NETWORK_CIRCUITS = Object.freeze({ ...CIRCUITS });
const KINDS = { prover: 'proverKey', verifier: 'verifierKey', bzkir: 'ir' };

/** Every file of the ledger's circuits the wallet serves. */
export const networkFilesServed = Object.values(NETWORK_CIRCUITS).flatMap((c) =>
  Object.keys(KINDS).map((kind) => `${c}.${kind}`)
);

/*
 * A new provider for each request: a provider keeps everything it has read in memory, and the parameters alone are
 * hundreds of megabytes.
 */
const provider = (source) => WasmProver.makeV9KeyMaterialProvider(source === undefined ? undefined : { source });

/**
 * Fetches one item and writes its files. If the fetch fails, it logs which item was refused and writes none of its
 * files.
 */
async function written({ name, read, into, log }) {
  let files;
  /*
   * The provider downloads with the global `fetch` and reports no progress, so the global is replaced with a watched
   * one while it reads.
   */
  const plain = globalThis.fetch;
  globalThis.fetch = watched(plain, { log });
  try {
    files = await read();
  } catch (e) {
    log(`  !! REFUSED ${name}: ${e?.message ?? e}`);
    log('     Nothing was written for it. Run this again to fetch it afresh.');
    return 1;
  } finally {
    globalThis.fetch = plain;
  }
  for (const [file, bytes] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(into, file)), { recursive: true });
    writeFileSync(path.join(into, file), bytes);
    log(`  ${file.padEnd(48)} ${String(bytes.length).padStart(10)} bytes`);
  }
  return 0;
}

/**
 * Fetches the ledger's circuits into a folder.
 * @param source where to fetch from; the ledger release's own host when not given
 * @returns how many circuits were refused
 */
export async function vendorNetworkCircuits({ into, source, log = console.log }) {
  let refused = 0;
  for (const [location, at] of Object.entries(NETWORK_CIRCUITS)) {
    const read = async () => {
      const material = await provider(source).lookupKey(location);
      if (material === undefined) throw new Error('the wallet SDK knows no such circuit.');
      return Object.fromEntries(Object.entries(KINDS).map(([kind, part]) => [`${at}.${kind}`, material[part]]));
    };
    refused += await written({ name: location, read, into, log });
  }
  return refused;
}

/** Fetches the public parameters of each size into a folder, from the same place and checked the same way. */
export async function vendorParameters({ sizes, into, source, log = console.log }) {
  let refused = 0;
  for (const k of sizes) {
    const file = `bls_midnight_2p${k}`;
    const read = async () => ({ [file]: await provider(source).getParams(k) });
    refused += await written({ name: file, read, into, log });
  }
  return refused;
}

/**
 * The circuits whose sizes say which parameters the wallet needs: this build's account and vault ones (`listed`), every
 * circuit the registry's compile wrote and every ledger circuit the wallet serves.
 */
export const everyOtherCircuit = ({ listed, repoRoot, keysDir }) => {
  const zkir = path.join(repoRoot, CONTRACT_TABLE.registry.compiled, 'zkir');
  const registry = (existsSync(zkir) ? readdirSync(zkir) : [])
    .filter((f) => f.endsWith('.bzkir'))
    .sort()
    .map((f) => ({ label: `${f.slice(0, -'.bzkir'.length)} (registry)`, ir: path.join(zkir, f), kind: 'contract' }));
  const network = Object.values(NETWORK_CIRCUITS).map((c) => ({
    label: `${c} (network)`,
    ir: path.join(keysDir, `${c}.bzkir`),
    kind: 'network'
  }));
  return [...listed, ...registry, ...network];
};

/**
 * The parameter sizes a run vendors: every size the circuits need, or the ones `--k` asked for, each of which must be needed.
 * @returns the sizes, sorted, and a refusal naming any asked size no circuit needs (null when there is none)
 */
export const sizesToVendor = ({ needs, asked }) => {
  const sizes = [...new Set(asked ?? needs)].sort((a, b) => a - b);
  const extra = sizes.filter((k) => !needs.includes(k));
  return {
    sizes,
    refusal:
      extra.length === 0
        ? null
        : `--k names ${extra.join(', ')}, which no circuit of this build needs: ${needs.join(', ')}`
  };
};
