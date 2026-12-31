/** The service adds fees and keeps records: nothing it loads, its own or a package's, can hand a transaction to the network. */
import { existsSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

import { sponsorWalletStandIn } from 'vaults-core/midnight/fee-payer-stand-ins.test-support.js';
import { WalletFeeSponsor } from 'vaults-core/midnight/sponsor.js';
import { productFiles } from 'vaults-core/testing/product-files.js';
import { describe, expect, it } from 'vitest';

import { importsOf } from '../../scripts/browser-graph.js';
import { exportTarget, SOURCE_CONDITION } from '../../scripts/package-exports.js';
import { finalisedTransactionCodec, RemoteFeeSponsor } from '../fee-payer/client.js';
import { guardedFeeSponsor } from './write-capability-for-deployment.js';

const ROOT = join(import.meta.dirname, '..', '..');

/** What sends in the wallet SDK, Midnight.js and the node's own interface, looked for where code names it. */
const SENDS =
  /\b(?:submit(?:Transaction|Tx|TxAsync|CallTx|DeployTx|DeployContract)?|deployContract|sendMnTransaction|midnightProvider|createLedger9MidnightProvider)\b/u;
/** A send of its own by any other object: an HTTP answer and the indexer's socket are the two things a service sends on. */
const SENDS_ITSELF = /(?<!\b(?:res|socket|ws))\s*\.\s*(?:send|signAndSend)\s*\(/u;
/** The node's own calls that take a transaction, which travel as text. */
const NODE_CALLS = /author_submit\w*|author_rotate\w*|transaction_v1_broadcast|sendMnTransaction/u;
/** What signs with a key held here, and the file a contract's old maintenance key is kept in. */
const SIGNS =
  /\b(?:signData(?:Async)?|signIntent|signRecipe|signingKeyFromBip340|sampleSigningKey|setSigningKey|getSigningKey|createKeystore)\b|maintenance-authority/u;

const withoutComments = (text: string): string =>
  text.replace(/\/\*[\s\S]*?\*\//gu, '').replace(/(^|\s)\/\/[^\n]*/gu, '$1');

/** Source with its comments and its texts for people taken out, so only what runs is read. */
const code = (text: string): string => withoutComments(text).replace(/'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"/gu, "''");

/** Shared files that also sign, each with a key its caller hands it; the service calls their readers and holds no such key. */
const SIGNED_BY_A_WALLET = [
  'packages/identity/src/profile/disclosure.ts',
  'packages/identity/src/profile/committee-sign.ts',
  'packages/core/src/midnight/contract-call-built.ts'
];

/** Every member a value answers to, its own and its class's. */
const membersOf = (value: object): string[] => [
  ...Object.keys(value),
  ...Object.getOwnPropertyNames(Object.getPrototypeOf(value))
];

/** This repository's packages by name, each with its folder and what it exports. */
const PACKAGES = new Map(
  ['packages/core', 'packages/identity', 'packages/web-shared', 'packages/ui', 'apps/wallet', 'contracts'].map(
    (dir) => {
      const { name, exports }: { name: string; exports?: unknown } = JSON.parse(
        readFileSync(join(ROOT, dir, 'package.json'), 'utf8')
      );
      return [name, { dir, exports }];
    }
  )
);

/** The file of this repository an import names, null for an installed package's, or a throw where it cannot be followed. */
const followed = (specifier: string, from: string): string | null => {
  if (/[`${}+()]/u.test(specifier)) throw new Error(`${from} works out what it imports, so what it loads is not known`);
  let named: string;
  if (specifier.startsWith('.')) named = join(ROOT, from, '..', specifier);
  else {
    const name = [...PACKAGES.keys()].find((n) => specifier === n || specifier.startsWith(`${n}/`));
    if (name === undefined) return null;
    const { dir, exports } = PACKAGES.get(name)!;
    const target = exportTarget(exports, `.${specifier.slice(name.length)}`, [SOURCE_CONDITION, 'import', 'default']);
    if (target === undefined) throw new Error(`${from} names ${specifier}, which its package does not export`);
    named = join(ROOT, dir, target);
  }
  /* What the compiler wrote is circuits alone, and is absent where nothing was compiled. */
  if (/\/managed[^/]*\//u.test(named) || named.endsWith('.json')) return null;
  const file = [named, named.replace(/\.js$/u, '.ts'), named.replace(/\.js$/u, '.tsx')].find((f) => existsSync(f));
  if (file === undefined) throw new Error(`${from} names ${specifier}, and no file is there`);
  return relative(ROOT, file);
};

/** Every file of this repository the service loads, each with the file that loads it. */
const loadedByTheService = async (): Promise<Map<string, string>> => {
  const own = productFiles(ROOT, ['src']).filter((f) => !/\.test\.|\.test-support\.|^src\/testing\//u.test(f));
  const loaded = new Map(own.map((f) => [f, 'the service']));
  for (const [file] of loaded) {
    for (const { specifier } of await importsOf(file, readFileSync(join(ROOT, file), 'utf8'))) {
      const next = followed(specifier, file);
      if (next !== null && !loaded.has(next)) loaded.set(next, file);
    }
  }
  return loaded;
};

/** The loaded files `found` answers for, each with the file that loads it. */
const naming = (loaded: ReadonlyMap<string, string>, found: (text: string) => boolean): string[] =>
  [...loaded]
    .filter(([file]) => found(readFileSync(join(ROOT, file), 'utf8')))
    .map(([file, by]) => `${file}, loaded by ${by}`);

describe('no module the service loads sends a transaction', () => {
  it('none names a way to send one, nor a provider set or a runner that has one', async () => {
    const loaded = await loadedByTheService();
    /* RED WHEN: the walk stops at the service's own files, so a send one import away is not seen. */
    expect([...loaded.keys()]).toEqual(
      expect.arrayContaining([
        'src/wiring/chain.ts',
        'packages/core/src/midnight/sponsor.ts',
        'packages/identity/src/wallet/released-versions.ts'
      ])
    );
    /* RED WHEN: a way to submit is put back under src, the fee payer's own service included, or in anything it loads. */
    expect(naming(loaded, (text) => SENDS.test(code(text)) || SENDS_ITSELF.test(code(text)))).toEqual([]);
    /* RED WHEN: the node is asked by its own call, whose name is text and in no wallet's or library's interface. */
    expect(naming(loaded, (text) => NODE_CALLS.test(withoutComments(text)))).toEqual([]);
  });

  it('none signs with a key of its own, or names the file an old one is kept in', async () => {
    /* RED WHEN: the service, or anything it loads, reads a signing key again or signs what a wallet or a committee must. */
    const loaded = await loadedByTheService();
    expect(naming(loaded, (text) => SIGNS.test(withoutComments(text)))).toEqual(
      SIGNED_BY_A_WALLET.map((file) => `${file}, loaded by ${loaded.get(file)}`)
    );
  });

  it('a module that works out what it imports is refused, since what it loads cannot be read', () => {
    /* RED WHEN: a computed import is passed over, and what it loads is never looked at. */
    for (const computed of ['`vaults-core/midnight/${name}.js`', "'vaults-core/' + name", 'moduleNamed(name)'])
      expect(() => followed(computed, 'src/wiring/chain.ts')).toThrow(/works out what it imports/u);
  });

  it('neither fee payer the service can hold has a way to send, guarded or not', () => {
    const wallet = sponsorWalletStandIn(
      Object.fromEntries(
        [
          'handleOf',
          'ledgerTransactionOf',
          'balanceFinalizedTransaction',
          'finalizeRecipe',
          'revert',
          'estimateFee',
          'paidFee',
          'balances',
          'lifecycle'
        ].map((step) => [step, async () => undefined])
      )
    );
    const ours = new WalletFeeSponsor(wallet, { perTransaction: 1n });
    const remote = new RemoteFeeSponsor(new URL('http://127.0.0.1:1/'), 'a test literal', finalisedTransactionCodec());
    /* RED WHEN: a fee payer is given any member not read here, as one that hands in or pays again would be. */
    expect(membersOf(ours).sort()).toEqual([
      'addFeeToHandBack',
      'answersWithinMs',
      'bookedBy',
      'ceiling',
      'company',
      'constructor',
      'estimated',
      'fees',
      'hashOfTransaction',
      'held',
      'landed',
      'landedOnTheChain',
      'neverLanded',
      'noFeeYet',
      'notPaid',
      'onPay',
      'oneAtATime',
      'paidFor',
      'payFee',
      'payingFor',
      'recordLanded',
      'recorded',
      'release',
      'takeHandOver',
      'timing',
      'waitForTheView',
      'wallet'
    ]);
    expect(membersOf(remote).sort()).toEqual([
      'addFeeToHandBack',
      'answersWithinMs',
      'asked',
      'codec',
      'company',
      'constructor',
      'fetchImpl',
      'oneAtATime',
      'paid',
      'payingFor',
      'secret',
      'url'
    ]);
    expect(Object.keys(guardedFeeSponsor(ours)).sort()).toEqual([
      'addFeeToHandBack',
      'answersWithinMs',
      'oneAtATime',
      'payingFor',
      'release'
    ]);
    expect(Object.keys(guardedFeeSponsor(remote)).sort()).toEqual([
      'addFeeToHandBack',
      'answersWithinMs',
      'oneAtATime',
      'payingFor'
    ]);
  });
});
