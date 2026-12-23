/**
 * No shipped file reads the network from the environment, falls back to a network name, or writes where a network is
 * reached; each scan is also run over a made-up file that does, so a search that matches nothing cannot pass.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { productRoots } from 'vaults-core/testing/product-files.js';
import { describe, expect, it } from 'vitest';

import {
  codeOf,
  fallsBackToANetwork,
  overridesAnEndpoint,
  readsTheEnvironment,
  type Sources,
  sourcesIn,
  THE_ONE_READER,
  writesAnEndpoint
} from '../testing/network-readers.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));

/** The record states where a network is reached. */
const THE_RECORD = join('packages', 'core', 'src', 'core', 'networks.json');

/** This file carries the shapes it hunts in its own controls, so it is not part of what the scans read. */
const THIS_FILE = join('src', 'core', 'nothing-else-reads-the-network.test.ts');

/** Every folder that ships code, the applications whole, and the repository's own configuration and workflows. */
const SHIPPED_DIRS = ['.', ...productRoots(ROOT), 'apps', '.github'];

const THE_REPOSITORY: Sources = new Map([...sourcesIn(ROOT, SHIPPED_DIRS)].filter(([f]) => f !== THIS_FILE));

/** A made-up repository put through the same comment stripper the real one goes through. */
const sourcesOf = (files: readonly (readonly [string, string])[]): Sources =>
  new Map(files.map(([f, c]) => [f, codeOf(c)] as const));

describe('one reader of the environment, and the scan that notices a second', () => {
  it('reads a repository that is actually there, so the scans below are not vacuous', () => {
    // RED WHEN: the walk stops finding the source, and every scan below passes over an empty list.
    expect(THE_REPOSITORY.size).toBeGreaterThan(300);
    expect([...THE_REPOSITORY.keys()]).toContain(THE_ONE_READER);
    // RED WHEN: the walk lands anywhere but this repository's root, or a shipped top-level folder is renamed.
    const rootEntries = readdirSync(ROOT);
    for (const shipped of ['package.json', 'src', 'scripts', 'contracts']) expect(rootEntries).toContain(shipped);
    // RED WHEN: the walk stops reaching the root configuration, the apps' own or the workflow files.
    const reached = [...THE_REPOSITORY.keys()];
    expect(reached).toContain('vitest.config.ts');
    expect(reached).toContain('apps/web/vite.config.ts');
    expect(reached.some((f) => f.endsWith('.yml') || f.endsWith('.yaml'))).toBe(true);
  });

  it('nothing but the resolver reads `MIDNIGHT_NETWORK_ID`', () => {
    // RED WHEN: a shipped file reads the environment for a network.
    expect(readsTheEnvironment(THE_REPOSITORY)).toEqual([]);
  });

  it('finds a read of the environment, or of the settings parsed from it, in each spelling', () => {
    // RED WHEN: the scan misses a spelling, so a reader written another way walks past it.
    const sample = sourcesOf([
      ['a/door.ts', "const N = process.env.MIDNIGHT_NETWORK_ID ?? 'stagenet';"],
      ['a/page.ts', 'const N = import.meta.env.MIDNIGHT_NETWORK_ID;'],
      ['a/index.ts', "const N = process.env['MIDNIGHT_NETWORK_ID'];"],
      ['a/wiring.ts', 'const N = env.MIDNIGHT_NETWORK_ID;'],
      ['a/parsed.ts', 'const N = settings.MIDNIGHT_NETWORK_ID;'],
      ['a/parsing.ts', 'const N = settingsFrom().MIDNIGHT_NETWORK_ID;'],
      ['a/taken.ts', 'const { MIDNIGHT_NETWORK_ID } = settings;'],
      ['a/innocent.ts', 'const N = theNetwork();']
    ]);
    expect(readsTheEnvironment(sample)).toEqual([...sample.keys()].filter((f) => f !== 'a/innocent.ts').sort());
  });

  it('the resolver really does read it, so the first claim is about something', () => {
    // RED WHEN: the resolver stops reading the variable, and the scan passes because nothing does.
    const resolver = THE_REPOSITORY.get(THE_ONE_READER)!;
    expect(resolver).toMatch(/settingsFrom\(\)/);
    expect(resolver).toContain('MIDNIGHT_NETWORK_ID');
  });

  it('nothing falls back to a network name of its own', () => {
    // RED WHEN: a shipped file writes `?? '<a network>'` or `|| '<a network>'`.
    expect(fallsBackToANetwork(THE_REPOSITORY)).toEqual([]);
  });

  it('finds a fallback to a network name, and not an explicit argument', () => {
    // RED WHEN: the scan misses a fallback, or flags a caller that names its network, which is the wanted habit.
    const sample = sourcesOf([
      ['a/door.ts', "const N = process.env.MIDNIGHT_NETWORK_ID || 'stagenet';"],
      ['a/other.ts', 'const N = asked ?? "preview";'],
      ['a/innocent.ts', "payeeOf(address, 'stagenet');"]
    ]);
    expect(fallsBackToANetwork(sample)).toEqual(['a/door.ts', 'a/other.ts']);
  });
});

describe('one statement of where a network is reached', () => {
  it('no shipped file writes a Midnight endpoint; the record is where they live', () => {
    // RED WHEN: a url for a network is typed into a shipped file.
    expect(writesAnEndpoint(THE_REPOSITORY)).toEqual([]);
  });

  it('nothing here lets the environment answer ahead of the record', () => {
    // RED WHEN: a shipped file puts a node or indexer variable in front of the record.
    expect(overridesAnEndpoint(THE_REPOSITORY), 'a file overrides an endpoint').toEqual([]);
  });

  it('finds an endpoint override in each of its three variables', () => {
    // RED WHEN: the override scan misses a node, indexer or indexer socket variable.
    const sample = sourcesOf([
      ['a/door.ts', 'const I = process.env.MIDNIGHT_INDEXER_URL || THE.indexer;'],
      ['a/other.ts', 'const N = process.env.MIDNIGHT_NODE_URL ?? THE.node;'],
      ['a/ws.ts', 'const W = process.env.MIDNIGHT_INDEXER_WS_URL || THE.indexerWs;'],
      ['a/innocent.ts', 'const I = endpointsOf(theNetwork()).indexer;']
    ]);
    expect(overridesAnEndpoint(sample)).toEqual(['a/door.ts', 'a/other.ts', 'a/ws.ts']);
  });

  it('the comment stripper leaves the urls it is meant to leave, and blanks the comments', () => {
    const line = "const I = 'https://indexer.stagenet.shielded.tools/api/v4/graphql';";
    // RED WHEN: a url stops surviving the strip, which makes every endpoint claim vacuous.
    expect(codeOf(line)).toContain('shielded.tools');
    // RED WHEN: a comment naming a host stops being blanked.
    expect(codeOf(`${line} // a comment naming indexer.preview.midnight.network`)).not.toContain('midnight.network');
    expect(codeOf('/* process.env.MIDNIGHT_NETWORK_ID */ const a = 1;')).not.toContain('MIDNIGHT_NETWORK_ID');
    // RED WHEN: a quote in a comment opens a string, or a comment marker in a string opens a comment.
    expect(codeOf("// it's fine\nconst u = 'https://rpc.stagenet.shielded.tools';")).toContain(
      'rpc.stagenet.shielded.tools'
    );
  });

  it('finds an endpoint written in code, and not one read from the record', () => {
    // RED WHEN: the endpoint scan misses a host in a url, a fallback or a fetch.
    const sample = sourcesOf([
      ['a/check.ts', "const I = process.env.X || 'https://indexer.stagenet.shielded.tools/api/v4/graphql';"],
      ['a/probe.ts', "fetch('https://rpc.preview.midnight.network');"],
      ['a/innocent.ts', 'const I = endpointsOf(theNetwork()).indexer;']
    ]);
    expect(writesAnEndpoint(sample)).toEqual(['a/check.ts', 'a/probe.ts']);
  });

  it('finds a host written in the wallet like one written anywhere else', () => {
    // RED WHEN: the wallet is let off the scan, so its node or indexer could be typed into its own configuration.
    const sample = sourcesOf([
      [
        join('apps', 'wallet', 'src', 'config.ts'),
        "export const INDEXER_HTTP_URL = 'https://indexer.stagenet.shielded.tools/api/v4/graphql';"
      ],
      [
        join('apps', 'wallet', 'src', 'chain', 'facade.ts'),
        "export const NODE_RPC_URL = 'wss://rpc.midnight-preprod.blockfrost.io';"
      ],
      [join('apps', 'wallet', 'src', 'innocent.ts'), 'export const INDEXER_HTTP_URL = endpointsOf(NETWORK).indexer;']
    ]);
    expect(writesAnEndpoint(sample)).toEqual([
      join('apps', 'wallet', 'src', 'chain', 'facade.ts'),
      join('apps', 'wallet', 'src', 'config.ts')
    ]);
  });

  it('the record carries them, so the scan is not passing over an empty subject', () => {
    // RED WHEN: the record stops being where the endpoints are.
    const record = readFileSync(join(ROOT, THE_RECORD), 'utf8');
    expect(record).toMatch(/shielded\.tools/);
    expect(record).toMatch(/\.midnight\.network/);
    expect(record).toMatch(/blockfrost\.io/);
  });
});
