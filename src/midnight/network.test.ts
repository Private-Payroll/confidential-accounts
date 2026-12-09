/**
 * The network id is a string segment of every address the SDK encodes, and a wrong shape fails on the first transaction.
 * These tests run the real address codec from node_modules, offline.
 */
import { fileURLToPath } from 'node:url';

import { parseCoinPublicKeyToHex } from '@midnightntwrk/midnight-js-utils';
import { ShieldedCoinPublicKey } from '@midnightntwrk/wallet-sdk-address-format';
import { describe, expect, it, vi } from 'vitest';

import { endpointsOf, isNetworkId, NETWORK_IDS, networkRecord } from '../core/networks.js';
import {
  ENDPOINTS,
  exportTestkitEnv,
  isNetworkName,
  NETWORKS,
  PAIR_NETWORK,
  theNetwork,
  theNetworkNamed,
  theNetworkRecord
} from './network.js';

/** A coin public key as it would really arrive from a wallet on `network`. */
const addressOn = (network: string) =>
  String(ShieldedCoinPublicKey.codec.encode(network, new ShieldedCoinPublicKey(Buffer.alloc(32, 7))));

describe('network id: a segment of every address', () => {
  it('is interpolated verbatim into the address, so its shape is load bearing', () => {
    expect(addressOn('preview')).toMatch(/^mn_shield-cpk_preview1/);
    expect(addressOn('testnet')).toMatch(/^mn_shield-cpk_testnet1/);
    // The codec checks only the character set, so a wrong name fails late.
    expect(addressOn('stagenet')).toMatch(/^mn_shield-cpk_stagenet1/);
  });

  it('the ledger and the protocol package export no NetworkId enum', async () => {
    // RED WHEN: either package exports a numeric NetworkId again, which a call site could take for a network name.
    expect('NetworkId' in (await import('@midnightntwrk/ledger-v9'))).toBe(false);
    expect('NetworkId' in (await import('@midnightntwrk/midnight-js-protocol/v9'))).toBe(false);
  });

  it('a numeric id fails for some numbers and encodes for others', () => {
    // The codec refuses 0 outright.
    expect(() => addressOn('0')).toThrow(/disallowed characters/);

    // But 2 is a legal character, so it encodes into a well-formed address for a network that does not exist.
    expect(addressOn('2')).toMatch(/^mn_shield-cpk_21/);
  });

  it('the lowercase name round-trips on every network we support', () => {
    // RED WHEN: the codec stops taking a network's own name as its address segment.
    for (const name of NETWORKS) {
      const hex = parseCoinPublicKeyToHex(addressOn(name), name);
      expect(hex).toBe('07'.repeat(32));
    }
  });
});

/** Each assertion names the change that turns it red, since what is pinned is a refusal. */
describe('network selection: the one reader, and what it refuses', () => {
  const asked = (name: string | undefined) => theNetwork({ MIDNIGHT_NETWORK_ID: name });

  it('refuses a name no record exists for, and names the ones that do', () => {
    for (const invented of [
      'Testnet2',
      'STAGENET',
      'stagenet2',
      'prod',
      'production',
      'main',
      'localhost',
      'undefined',
      'null',
      'devnet',
      'testnet'
    ]) {
      // RED WHEN: an unknown name resolves to anything, which is silent and ends as an address no wallet can read.
      expect(() => asked(invented), invented).toThrow(/names no network this application has a record for/);
      // RED WHEN: the refusal stops saying what would resolve it.
      expect(() => asked(invented), invented).toThrow(new RegExp(NETWORK_IDS.join(', ')));
    }
  });

  it('refuses a name that has a record but is not the one this build is compiled for', () => {
    const other = NETWORK_IDS.find((id) => id !== PAIR_NETWORK)!;
    // RED WHEN: the environment can select a network again, so a deployment disagrees with the wallet it signs in with.
    expect(() => asked(other)).toThrow(/disagrees with the wallet/);
    expect(() => asked(other)).toThrow(new RegExp(PAIR_NETWORK));
  });

  it('naming nothing is the ordinary case and is not a default', () => {
    // RED WHEN: an unset variable resolves to a written-down name rather than the constant both products are built on.
    expect(asked(undefined)).toBe(PAIR_NETWORK);
    expect(asked('')).toBe(PAIR_NETWORK);
    expect(asked('   ')).toBe(PAIR_NETWORK);
    expect(theNetwork({})).toBe(PAIR_NETWORK);
  });

  it('the build has a record, and the record says what kind of network it is', () => {
    // RED WHEN: the pair moves to a network nobody has written a record for.
    expect(isNetworkId(PAIR_NETWORK)).toBe(true);
    expect(theNetworkRecord({}).id).toBe(PAIR_NETWORK);
    expect(['test', 'real']).toContain(theNetworkRecord({}).kind);
  });

  it('every id is a name the toolchain takes, round-tripped through the real codec', async () => {
    // The codec takes any string as the segment, so each id is put through an encode and a decode.
    // RED WHEN: a record carries an id the codec cannot round-trip.
    for (const id of NETWORK_IDS) {
      const hex = parseCoinPublicKeyToHex(addressOn(id), id);
      expect(hex, id).toBe('07'.repeat(32));
      // RED WHEN: a record's id stops being one of the names the two products share.
      expect(isNetworkName(id), id).toBe(true);
    }
  });

  it('a build compiled for a network with no record refuses, and says so', () => {
    // The pair is compiled into another package, so the rules take both values and this drives the pair directly.
    // RED WHEN: a build is allowed to run on a network nobody has written a record for.
    expect(() => theNetworkNamed(undefined, 'devnet')).toThrow(
      /this build is compiled for "devnet" and there is no record for that network/
    );
    expect(() => theNetworkNamed('stagenet', 'devnet')).toThrow(/no record for that network/);
    // A pair with a record resolves.
    expect(theNetworkNamed(undefined, 'preview')).toBe('preview');
    expect(theNetworkNamed('preview', 'preview')).toBe('preview');
    // RED WHEN: an unset variable resolves to a written-down name rather than the pair it was handed.
    expect(theNetworkNamed(undefined, 'preprod')).toBe('preprod');
    expect(() => theNetworkNamed('stagenet', 'preprod')).toThrow(/disagrees with the wallet/);
  });

  it('the one reader writes down no network name of its own', async () => {
    // RED WHEN: a name is typed into the resolver, which no behavioural test can tell from the pair, so the text is read.
    const { readFileSync } = await import('node:fs');
    const source: string = readFileSync(fileURLToPath(new URL('./network.ts', import.meta.url)), 'utf8');
    const code = source.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ');
    for (const id of NETWORK_IDS) {
      expect(code, id).not.toMatch(new RegExp(`['"\`]${id}['"\`]`));
    }
  });

  it('the disagreement refusal names both values and both homes', () => {
    let said = '';
    try {
      theNetworkNamed('preview', 'stagenet');
    } catch (e) {
      said = e instanceof Error ? e.message : String(e);
    }
    // RED WHEN: the refusal stops saying what was asked for, what this build is for, or where the second value lives.
    expect(said).toContain('preview');
    expect(said).toContain('stagenet');
    expect(said).toContain('MIDNIGHT_NETWORK_ID');
    expect(said).toContain('midnight-identity/network');
  });

  it('carries the v4 indexer path on every network Midnight serves itself', () => {
    const own = NETWORK_IDS.filter(
      (id) => networkRecord(id).endpoints !== null && networkRecord(id).endpoints!.projectToken === null
    );
    expect(own.length).toBeGreaterThan(0);
    for (const name of own) {
      expect(ENDPOINTS[name]!.indexerUrl, name).toContain('/api/v4/graphql');
      expect(ENDPOINTS[name]!.indexerWsUrl, name).toContain('/api/v4/graphql/ws');
    }
    expect(ENDPOINTS.preview!.faucetUrl).toBe('https://faucet.preview.midnight.network/api/drips');
  });

  it('preprod is reached through blockfrost, with the project token read when the table is asked', () => {
    // RED WHEN: preprod's record names other hosts than its network is served from, or carries the token itself.
    const recorded = networkRecord('preprod').endpoints!;
    expect(recorded.node).toBe('https://rpc.midnight-preprod.blockfrost.io');
    expect(recorded.indexer).toBe('https://midnight-preprod.blockfrost.io/api/v0');
    expect(recorded.indexerWs).toBe('wss://midnight-preprod.blockfrost.io/api/v0/ws');
    expect(recorded.projectToken).toEqual({ setting: 'BLOCKFROST_PREPROD_PROJECT_ID', parameter: 'project_id' });
    // RED WHEN: the table is built at load, before the environment file is read, so preprod is reached with no token.
    vi.stubEnv('BLOCKFROST_PREPROD_PROJECT_ID', '');
    expect(() => ENDPOINTS.preprod).toThrow(/BLOCKFROST_PREPROD_PROJECT_ID is not set here/);
    vi.stubEnv('BLOCKFROST_PREPROD_PROJECT_ID', 'aProjectToken42');
    const e = ENDPOINTS.preprod!;
    for (const url of [e.nodeUrl, e.nodeWsUrl, e.indexerUrl, e.indexerWsUrl]) {
      expect(new URL(url).searchParams.get('project_id'), url).toBe('aProjectToken42');
    }
    expect(e.nodeWsUrl.startsWith('wss://rpc.midnight-preprod.blockfrost.io/')).toBe(true);
    vi.unstubAllEnvs();
  });

  it('a network that gives no test money away is not given a faucet', () => {
    const noFaucet = NETWORK_IDS.filter((id) => {
      const e = networkRecord(id).endpoints;
      return e !== null && e.faucet === null;
    });
    // RED WHEN: every reachable network has a faucet, which makes the loop below vacuous.
    expect(noFaucet.length).toBeGreaterThan(0);
    for (const id of noFaucet) {
      // RED WHEN: a faucet is invented for a network whose record says it has none.
      expect(ENDPOINTS[id]!.faucetUrl, id).toBeUndefined();
      expect(Object.prototype.hasOwnProperty.call(ENDPOINTS[id]!, 'faucetUrl'), id).toBe(false);
    }
  });

  it('knows stagenet is on shielded.tools, not midnight.network', () => {
    const e = ENDPOINTS.stagenet!;
    expect(e.indexerUrl).toBe('https://indexer.stagenet.shielded.tools/api/v4/graphql');
    expect(e.nodeUrl).toBe('https://rpc.stagenet.shielded.tools');
    expect(e.nodeWsUrl).toBe('wss://rpc.stagenet.shielded.tools');
    expect(e.faucetUrl).toBe('https://faucet.stagenet.shielded.tools');
  });

  it('the endpoints table is the records and not a second copy of them', () => {
    // RED WHEN: the table is written out again beside the records, so a network is in it without a record or endpoints.
    for (const id of Object.keys(ENDPOINTS)) {
      expect(isNetworkId(id), id).toBe(true);
      expect(networkRecord(id).endpoints, id).not.toBeNull();
    }
    for (const id of NETWORK_IDS) {
      expect(Object.prototype.hasOwnProperty.call(ENDPOINTS, id), id).toBe(networkRecord(id).endpoints !== null);
    }
  });

  it('a network with a record and no endpoints is named, refused and not invented', () => {
    const unreachable = NETWORK_IDS.filter((id) => networkRecord(id).endpoints === null);
    // RED WHEN: every network becomes reachable, which would make the two assertions below vacuous.
    expect(unreachable.length).toBeGreaterThan(0);
    for (const id of unreachable) {
      // RED WHEN: a missing endpoint is defaulted to somebody else's host.
      expect(() => endpointsOf(id), id).toThrow(/has no endpoints recorded/);
      expect(ENDPOINTS[id], id).toBeUndefined();
      // It is still a network we can name.
      expect(networkRecord(id).id, id).toBe(id);
    }
  });
});

describe('every network reaches testkit through the variables it reads, filled from the record', () => {
  it('sets exactly the variables EnvVarRemoteTestEnvironment reads', () => {
    const vars = exportTestkitEnv('stagenet');
    // Names taken from the built testkit.
    expect(vars.MN_TEST_NETWORK_ID).toBe('stagenet');
    expect(vars.MN_TEST_WALLET_NETWORK_ID).toBe('stagenet');
    expect(vars.MN_TEST_INDEXER).toContain('indexer.stagenet.shielded.tools');
    expect(vars.MN_TEST_INDEXER_WS).toContain('wss://');
    expect(vars.MN_TEST_NODE).toBe('https://rpc.stagenet.shielded.tools');
    expect(vars.MN_TEST_NODE_WS).toBe('wss://rpc.stagenet.shielded.tools');
    expect(vars.MN_TEST_FAUCET).toBe('https://faucet.stagenet.shielded.tools');
    // They are in the environment, not only returned.
    expect(process.env.MN_TEST_NODE).toBe('https://rpc.stagenet.shielded.tools');
  });

  it('derives a websocket node url when one is not given explicitly', () => {
    const vars = exportTestkitEnv('preview');
    expect(vars.MN_TEST_NODE_WS).toBe('wss://rpc.preview.midnight.network');
  });
});
