import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type * as Released from 'midnight-identity/wallet/released-versions';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  ACCOUNT_CIRCUITS_THE_WALLET_HOLDS_KEYS_FOR,
  REGISTRY_CIRCUITS_THE_WALLET_PROVES,
  VAULT_CIRCUITS_THE_WALLET_DEPLOYS,
  VAULT_CIRCUITS_THE_WALLET_PROVES
} from '../src/chain/account-circuits.js';
import { contractKeys, contractKeySources } from '../src/chain/contract-keys.js';
import { contractFilesServed, servedPathsOf, vendorContractKeys } from './vendor-contract-keys.mjs';
import { CONVERTER_CIRCUITS, converterFiles, converterSource, vendorConverterKeys } from './vendor-converter-keys.mjs';
import { missingKeys, missingKeysSaid, vendorKeys } from './vendor-keys.mjs';
import { againWith } from './vendor-keys-again.mjs';
import {
  everyOtherCircuit,
  NETWORK_CIRCUITS,
  networkFilesServed,
  sizesToVendor,
  vendorNetworkCircuits,
  vendorParameters
} from './vendor-network-keys.mjs';
import { KEYS_DIR, REPO_ROOT, WALLET_DIR } from './vendor-places.mjs';
import { pruneOrRefuse, pruneStale, staleKeysOf } from './vendor-prune.mjs';

/* The scripts that put the proving keys where the wallet serves them, run against a compile in a temporary folder. */

const pins = vi.hoisted(() => ({ of: {} as Record<string, string | undefined> }));
vi.mock('midnight-identity/wallet/released-versions', async (original) => ({
  ...(await original<typeof Released>()),
  newestManifestOf: (contract: string) => pins.of[contract]
}));
afterEach(() => vi.unstubAllGlobals());

const sha = (b: Uint8Array | string): string => createHash('sha256').update(b).digest('hex');
const HERE = fileURLToPath(new URL('.', import.meta.url));
const COMPILED = { account: 'managed', vault: 'managed-vault', registry: 'managed-registry' } as const;
type Contract = keyof typeof COMPILED;
const put = (at: string, bytes: string): void => {
  mkdirSync(dirname(at), { recursive: true });
  writeFileSync(at, bytes);
};
const quiet = () => {
  const lines: string[] = [];
  return { lines, log: (l: string) => void lines.push(l) };
};
/** Every file under a folder, by its path there. */
const filesIn = (dir: string): string[] =>
  existsSync(dir)
    ? readdirSync(dir, { recursive: true, encoding: 'utf8' })
        .filter((f) => /\.\w+$/u.test(f))
        .sort()
    : [];

/** A repository holding one compile of a contract with these circuits, and the hash of the manifest that certifies it. */
const aCompile = (contract: Contract, circuits: readonly string[], root = mkdtempSync(join(tmpdir(), 'vendor-'))) => {
  const at = join(root, 'contracts', COMPILED[contract]);
  const dir = (files: Readonly<Record<string, string>>) => ({
    type: 'directory',
    ...Object.fromEntries(
      Object.entries(files).map(([name, text]) => [name, { type: 'file', size: text.length, hash: sha(text) }])
    )
  });
  const named = (kinds: readonly string[]) =>
    Object.fromEntries(circuits.flatMap((c) => kinds.map((k) => [`${c}.${k}`, `${contract} ${c} ${k}`])));
  const keys = named(['prover', 'verifier']);
  const zkir = named(['bzkir']);
  for (const [f, text] of Object.entries(keys)) put(join(at, 'keys', f), text);
  for (const [f, text] of Object.entries(zkir)) put(join(at, 'zkir', f), text);
  const manifest = JSON.stringify({ 'manifest-version': '1', keys: dir(keys), zkir: dir(zkir) });
  put(join(at, 'compiler', 'contract-manifest.json'), manifest);
  return { root, at, keysDir: join(root, 'apps', 'wallet', 'public', 'keys'), pinned: sha(manifest) };
};
const vaultFiles = () =>
  contractFilesServed({ account: [], vaultProved: ['deposit'], vaultDeployed: ['deposit', 'payout'], registry: [] });

describe('the keys land in the folder the wallet serves', () => {
  it('the wallet, the repository and the served keys folder are read from where the script sits', () => {
    // RED WHEN: the script joins the wallet's path onto the wallet's own folder, so the keys land in a folder nothing serves
    expect(WALLET_DIR).toBe(join(HERE, '..'));
    expect(REPO_ROOT).toBe(join(HERE, '..', '..', '..'));
    expect(KEYS_DIR).toBe(join(REPO_ROOT, 'apps', 'wallet', 'public', 'keys'));
  });

  it('every circuit the wallet proves is served whole, and any other the vault installs by its verifier key alone', () => {
    const served = servedPathsOf(
      contractFilesServed({
        account: ACCOUNT_CIRCUITS_THE_WALLET_HOLDS_KEYS_FOR,
        vaultProved: VAULT_CIRCUITS_THE_WALLET_PROVES,
        vaultDeployed: VAULT_CIRCUITS_THE_WALLET_DEPLOYS,
        registry: REGISTRY_CIRCUITS_THE_WALLET_PROVES,
        converter: CONVERTER_CIRCUITS
      })
    );
    const whole = (contract: string, c: string) =>
      [`keys/${c}.prover`, `keys/${c}.verifier`, `zkir/${c}.bzkir`].map((f) => `${contract}/${f}`);
    // RED WHEN: a token made private cannot be turned back, for want of a key to prove it with
    expect(CONVERTER_CIRCUITS).toEqual(['wrap', 'redeem']);
    // RED WHEN: a payment finds no key to prove one of its circuits with, a merge of the vault's notes among them
    expect(VAULT_CIRCUITS_THE_WALLET_PROVES).toContain('mergeNotes');
    const wanted = [
      ...ACCOUNT_CIRCUITS_THE_WALLET_HOLDS_KEYS_FOR.flatMap((c) => whole('account', c)),
      ...VAULT_CIRCUITS_THE_WALLET_PROVES.flatMap((c) => whole('vault', c)),
      ...VAULT_CIRCUITS_THE_WALLET_DEPLOYS.map((c) => `vault/keys/${c}.verifier`),
      ...REGISTRY_CIRCUITS_THE_WALLET_PROVES.flatMap((c) => whole('registry', c)),
      ...CONVERTER_CIRCUITS.flatMap((c) => whole('converter', c)),
      ...[...Object.keys(COMPILED), 'converter'].map((c) => `${c}/compiler/contract-manifest.json`)
    ];
    // RED WHEN: a prover the wallet never uses, 180 MB for the largest, is copied and served
    expect([...served].sort()).toEqual([...new Set(wanted)].sort());
  });
});

describe("a contract's keys are copied from this build's compile alone", () => {
  it('makes the folder itself, and what it wrote is what the wallet proves with', async () => {
    const { root, keysDir, pinned } = aCompile('vault', ['deposit', 'payout']);
    expect(existsSync(keysDir)).toBe(false);
    const files = vaultFiles();
    const said = quiet();
    expect(
      await vendorContractKeys({
        contract: 'vault',
        compiled: 'contracts/managed-vault',
        files,
        pinned,
        repoRoot: root,
        keysDir,
        log: said.log
      })
    ).toBe(0);
    // RED WHEN: a first run in a checkout with no keys folder writes nothing, or a file lands where the wallet does not look
    expect(filesIn(keysDir)).toEqual([...servedPathsOf(files)].sort());
    pins.of = { account: 'a'.repeat(64), vault: pinned, registry: 'b'.repeat(64) };
    vi.stubGlobal('fetch', async (u: string) => {
      const at = join(keysDir, new URL(u).pathname.slice('/keys/'.length));
      return existsSync(at) ? new Response(new Uint8Array(readFileSync(at))) : new Response('none', { status: 404 });
    });
    const got = await contractKeys(contractKeySources('http://wallet.test/keys')).resolveKeyLocation(
      `contract:${'ab'.repeat(32)}/deposit?vk=${sha('vault deposit verifier')}`
    );
    expect(Buffer.from(got!.proverKey).toString()).toBe('vault deposit prover');
  });

  it('a file changed since its compile is refused by name and not written, and the others are', async () => {
    const { root, at, keysDir, pinned } = aCompile('vault', ['deposit', 'payout']);
    put(join(at, 'keys', 'deposit.prover'), 'vault deposit prover, changed');
    const said = quiet();
    expect(
      await vendorContractKeys({
        contract: 'vault',
        compiled: 'contracts/managed-vault',
        files: vaultFiles(),
        pinned,
        repoRoot: root,
        keysDir,
        log: said.log
      })
    ).toBe(1);
    // RED WHEN: a key the compile does not certify is copied beside the ones it does
    expect(said.lines.join('\n')).toContain('REFUSED vault/keys/deposit.prover');
    expect(filesIn(keysDir)).not.toContain('vault/keys/deposit.prover');
    expect(filesIn(keysDir)).toContain('vault/keys/payout.verifier');
  });

  it('another compile, a contract never compiled and one this build pins nothing for give no file at all', async () => {
    const { root, keysDir, pinned } = aCompile('vault', ['deposit', 'payout']);
    const said = quiet();
    const run = (contract: Contract, pin: string | undefined) =>
      vendorContractKeys({
        contract,
        compiled: `contracts/${COMPILED[contract]}`,
        files: vaultFiles(),
        pinned: pin,
        repoRoot: root,
        keysDir,
        log: said.log
      });
    // RED WHEN: keys of a compile this build was not made with are served, and every proof is then refused
    expect(await run('vault', 'c'.repeat(64))).toBe(1);
    expect(await run('vault', undefined)).toBe(1);
    expect(await run('account', pinned)).toBe(1);
    expect(filesIn(keysDir)).toEqual([]);
    expect(said.lines.join('\n')).toMatch(/contracts\/managed-vault is not the compile this build was made with/u);
  });
});

describe("the token converter's keys are copied from its package", () => {
  const run = (source = converterSource()) => {
    const keysDir = mkdtempSync(join(tmpdir(), 'vendor-converter-'));
    const said = quiet();
    return { keysDir, said, refused: vendorConverterKeys({ keysDir, source, log: said.log }) };
  };

  it('each file whole, where its own provider looks', async () => {
    const { keysDir, refused } = run();
    expect(await refused).toBe(0);
    // RED WHEN: the wallet serves the converter's files where its own provider does not look, or none of them
    expect(filesIn(keysDir)).toEqual([...servedPathsOf(converterFiles())].sort());
    const from = join(REPO_ROOT, converterSource()?.compiled ?? '');
    for (const { file } of converterFiles())
      expect(sha(readFileSync(join(keysDir, 'converter', file))), file).toBe(sha(readFileSync(join(from, file))));
    rmSync(keysDir, { recursive: true });
  });

  it('and none from a package that is not the release its library pins', async () => {
    const its = converterSource();
    if (its === null) throw new Error('this network has no converter');
    const { keysDir, said, refused } = run({ ...its, pinned: 'c'.repeat(64) });
    // RED WHEN: keys of another converter are served, and every conversion fails after its proof
    expect(await refused).toBe(1);
    expect(filesIn(keysDir)).toEqual([]);
    expect(said.lines.join('\n')).toContain('installs it');
  });

  it('nowhere on a network that has no converter', async () => {
    const network = 'a-network-without-one';
    // RED WHEN: a wallet for such a network cannot be given any key at all
    expect(converterSource(network)).toBeNull();
    const keysDir = mkdtempSync(join(tmpdir(), 'vendor-converter-'));
    expect(await vendorConverterKeys({ keysDir, network, log: quiet().log })).toBe(0);
    expect(filesIn(keysDir)).toEqual([]);
  });
});

describe("the network's keys come through the wallet SDK's own provider", () => {
  it('the files are written where that provider looks for them', async () => {
    const asked: string[] = [];
    vi.stubGlobal('fetch', async (u: URL) => {
      asked.push(u.pathname.replace('/keys/', ''));
      return new Response('not the file');
    });
    const into = mkdtempSync(join(tmpdir(), 'vendor-network-'));
    const said = quiet();
    const source = 'https://keys.test/keys';
    const circuits = Object.keys(NETWORK_CIRCUITS).length;
    expect(await vendorNetworkCircuits({ into, source, log: said.log })).toBe(circuits);
    /* The provider reads a circuit's prover first and stops at one that is not the ledger's. */
    // RED WHEN: the ledger moves a circuit to a new folder and the files still land in the old one
    expect(asked.sort()).toEqual(networkFilesServed.filter((f) => f.endsWith('.prover')).sort());
    // RED WHEN: bytes the ledger release does not declare are written
    expect(await vendorParameters({ sizes: [9], into, source, log: said.log })).toBe(1);
    expect(filesIn(into)).toEqual([]);
    expect(readdirSync(into)).toEqual([]);
    expect(said.lines.join('\n')).toMatch(/REFUSED bls_midnight_2p9: .* the ledger release declares/u);
  });

  it('every size needed, or only those asked for, each of which a circuit must need', () => {
    // RED WHEN: a size is vendored from a hand range rather than from what the circuits need, or an unneeded size is asked for and taken
    expect(sizesToVendor({ needs: [15, 9, 12], asked: null })).toEqual({ sizes: [9, 12, 15], refusal: null });
    expect(sizesToVendor({ needs: [9, 12], asked: [9] })).toEqual({ sizes: [9], refusal: null });
    expect(sizesToVendor({ needs: [9, 12], asked: [16] }).refusal).toBe(
      '--k names 16, which no circuit of this build needs: 9, 12'
    );
  });

  it("the circuits sized are the ones listed, the registry's compiled ones and the ledger's", () => {
    // RED WHEN: the registry's or a ledger circuit's size is not read, so the parameter it needs is never fetched
    const { root, keysDir } = aCompile('registry', ['put']);
    const listed = [{ label: 'deposit (vault)', ir: 'deposit.bzkir', kind: 'contract' as const }];
    expect(everyOtherCircuit({ listed, repoRoot: root, keysDir }).map((c) => [c.ir, c.kind])).toEqual([
      ['deposit.bzkir', 'contract'],
      [join(root, 'contracts/managed-registry/zkir/put.bzkir'), 'contract'],
      ...Object.values(NETWORK_CIRCUITS).map((c) => [join(keysDir, `${c}.bzkir`), 'network'])
    ]);
  });
});

describe('a key file the wallet no longer uses is not left behind', () => {
  const aFolder = () => {
    const keysDir = mkdtempSync(join(tmpdir(), 'vendor-served-'));
    const graveyard = mkdtempSync(join(tmpdir(), 'vendor-graveyard-'));
    for (const f of [
      'account/keys/propose.prover',
      'account/keys/amend.prover',
      'account/propose.prover',
      'zswap/9/a.prover'
    ])
      put(join(keysDir, f), f);
    put(join(keysDir, 'account', '.DS_Store'), 'the Finder');
    const at = { keysDir, folders: ['account', 'vault'], expected: ['account/keys/propose.prover'] };
    return { at, graveyard, run: { ...at, graveyard, stamp: 'now', command: 'npm run it -- --prune' } };
  };
  const STALE = ['account/keys/amend.prover', 'account/propose.prover'];

  it('files of a dropped circuit or of an older layout are named, in the folders the run walked and no others', () => {
    // RED WHEN: the old files stay unnoticed, or another run's folder is called stale
    expect(staleKeysOf(aFolder().at)).toEqual(STALE);
  });

  it('a run without --prune is refused with a count for each folder, and moves nothing', () => {
    const { at, run } = aFolder();
    const said = quiet();
    expect(pruneOrRefuse({ ...run, prune: false, log: said.log })).toBe(1);
    const all = said.lines.join('\n');
    for (const line of ['account/keys: 1 file(s)', 'account: 1 file(s)', 'layout moved', 'npm run it -- --prune'])
      expect(all).toContain(line);
    // RED WHEN: every file is listed by name, a hundred lines nobody reads
    for (const f of STALE) expect(all).not.toContain(f);
    expect(staleKeysOf(at)).toEqual(STALE);
  });

  it('a run that was refused anything offers and moves nothing', () => {
    const { at, run } = aFolder();
    const said = quiet();
    // RED WHEN: old keys are moved out after a run that copied none to take their place
    expect(pruneOrRefuse({ ...run, prune: true, refused: 3, log: said.log })).toBe(3);
    expect(said.lines).toEqual([]);
    expect(staleKeysOf(at)).toEqual(STALE);
  });

  it('--prune moves them out under a name that says where they came from', () => {
    const { at, graveyard, run } = aFolder();
    expect(pruneOrRefuse({ ...run, prune: true, log: quiet().log })).toBe(0);
    expect(staleKeysOf(at)).toEqual([]);
    expect(existsSync(join(at.keysDir, 'account/keys/propose.prover'))).toBe(true);
    // RED WHEN: a pruned file is deleted rather than moved
    expect(readFileSync(join(graveyard, 'vendor-keys-pruned-now-account-propose.prover'), 'utf8')).toBe(STALE[1]);
  });

  it('a graveyard name already taken is refused before anything moves, so no earlier pruned copy is replaced', () => {
    const { at, graveyard } = aFolder();
    put(join(graveyard, 'vendor-keys-pruned-now-account-propose.prover'), 'an earlier copy');
    expect(() => pruneStale({ keysDir: at.keysDir, stale: STALE, graveyard, stamp: 'now' })).toThrow(
      /nothing was moved/u
    );
    expect(staleKeysOf(at)).toEqual(STALE);
  });
});

describe("the network's run on a keys folder of an older layout, and on an empty one", () => {
  const OLD = ['spend', 'output', 'sign'].flatMap((c) =>
    ['bzkir', 'prover', 'verifier'].map((k) => `zswap/9/${c}.${k}`)
  );
  const aRun = (files: readonly string[]) => {
    const keysDir = mkdtempSync(join(tmpdir(), 'vendor-layout-'));
    const graveyard = mkdtempSync(join(tmpdir(), 'vendor-graveyard-'));
    for (const f of files) put(join(keysDir, f), f);
    const at = { keysDir, folders: ['zswap', 'dust'], expected: networkFilesServed };
    return { keysDir, graveyard, at, run: { ...at, graveyard, stamp: 'now', command: 'npm run it -- --prune' } };
  };

  it('counts the nine old files first, then PRUNE moves those out and no file the list serves', () => {
    const { keysDir, graveyard, at, run } = aRun([...OLD, ...networkFilesServed, 'bls_midnight_2p16']);
    const said = quiet();
    expect(pruneOrRefuse({ ...run, prune: false, log: said.log })).toBe(1);
    expect(staleKeysOf(at)).toEqual([...OLD].sort());
    expect(said.lines.join('\n')).toContain(`zswap/9: ${OLD.length} file(s)`);
    expect(pruneOrRefuse({ ...run, prune: againWith('PRUNE') !== null, log: said.log })).toBe(0);
    // RED WHEN: a served file or a parameter is moved, or an old file stays
    for (const f of [...networkFilesServed, 'bls_midnight_2p16']) expect(existsSync(join(keysDir, f)), f).toBe(true);
    expect(readdirSync(graveyard)).toHaveLength(OLD.length);
  });

  it('has nothing to refuse on an empty folder', () => {
    expect(pruneOrRefuse({ ...aRun([]).run, prune: false, log: quiet().log })).toBe(0);
  });
});

describe('what RUN-WEB looks for before it builds', () => {
  const sizes = async () => ({ sizes: [11], refused: 0 });
  const emptyFolder = () => mkdtempSync(join(tmpdir(), 'vendor-missing-'));

  it("names both doors over an empty keys folder, the network files and this build's contracts", async () => {
    const missing = await missingKeys(emptyFolder(), sizes);
    expect(missing.network).toEqual(networkFilesServed);
    expect(missing.contract.length).toBeGreaterThan(0);
    const said = missingKeysSaid(missing).join('\n');
    for (const command of ['run npm run vendor-keys', 'run npm run vendor-keys:account'])
      expect(said).toContain(command);
  });

  it('says nothing when every listed file is there, and asks for a parameter that is not', async () => {
    const keysDir = emptyFolder();
    const listed = [...networkFilesServed, ...(await missingKeys(keysDir, sizes)).contract];
    for (const f of listed) put(join(keysDir, f), f);
    // RED WHEN: a folder without the public parameters passes, and the first proof in the page fails
    expect((await missingKeys(keysDir, sizes)).network).toEqual(['bls_midnight_2p11']);
    put(join(keysDir, 'bls_midnight_2p11'), 'p');
    const none = await missingKeys(keysDir, sizes);
    expect(none).toEqual({ network: [], contract: [] });
    expect(missingKeysSaid(none)).toEqual([]);
  });
});

describe('the door runs a refused vendor run again only with what the person typed', () => {
  it('PRUNE moves out what the wallet no longer uses, anything else stops', () => {
    /* RED WHEN: a typed word is read loosely, so a stray answer prunes. */
    expect(againWith('PRUNE')).toEqual(['--prune']);
    for (const typed of ['', 'prune', 'REPIN', ' PRUNE', 'yes', 'constructor', '__proto__'])
      expect(againWith(typed), typed).toBeNull();
  });

  it('both scripts act only when run, never when imported with their own path as an argument', () => {
    /* RED WHEN: a script decides it was run from the arguments, so importing it fetches, writes or prints. */
    const run = (script: string, ...args: string[]) =>
      spawnSync(
        process.execPath,
        ['--input-type=module', '-e', `await import(${JSON.stringify(script)})`, script, ...args],
        { encoding: 'utf8' }
      );
    const again = join(HERE, 'vendor-keys-again.mjs');
    expect(run(again, 'PRUNE').stdout).toBe('');
    expect(run(join(HERE, 'vendor-keys.mjs'), '--k', '0')).toMatchObject({ status: 0, stdout: '' });
    expect(spawnSync(process.execPath, [again, 'PRUNE'], { encoding: 'utf8' }).stdout).toBe('--prune\n');
  });
});

describe('PRUNE sets the old files aside and does nothing else', () => {
  function everyContractFile() {
    return servedPathsOf(
      contractFilesServed({
        account: ACCOUNT_CIRCUITS_THE_WALLET_HOLDS_KEYS_FOR,
        vaultProved: VAULT_CIRCUITS_THE_WALLET_PROVES,
        vaultDeployed: VAULT_CIRCUITS_THE_WALLET_DEPLOYS,
        registry: REGISTRY_CIRCUITS_THE_WALLET_PROVES,
        converter: CONVERTER_CIRCUITS
      })
    );
  }
  const LISTED = 'as it was';
  const aFolder = (listed: readonly string[], old: string) => {
    const root = mkdtempSync(join(tmpdir(), 'vendor-prune-only-'));
    const keysDir = join(root, 'keys');
    for (const file of listed) put(join(keysDir, file), LISTED);
    put(join(keysDir, old), 'an older layout');
    return { keysDir, sizesOf: async () => ({ sizes: [9] }) };
  };
  const counted = () => {
    const asked: string[] = [];
    vi.stubGlobal('fetch', async (u: URL) => {
      asked.push(String(u));
      return new Response('not the file');
    });
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    return asked;
  };

  it.each([
    ["the network's", [], [...networkFilesServed, 'bls_midnight_2p9'], 'zswap/9/spend.prover'],
    ["the contracts'", ['--account'], everyContractFile(), 'account/keys/gone.verifier']
  ])('%s: nothing is fetched or copied, and the next look is clean', async (_, flags, listed, old) => {
    const at = aFolder(listed, old);
    const asked = counted();
    const code = await vendorKeys([...flags, '--prune'], at);
    expect(asked).toEqual([]);
    expect(listed.every((file) => readFileSync(join(at.keysDir, file), 'utf8') === LISTED)).toBe(true);
    expect(listed.filter((file) => !existsSync(join(at.keysDir, file)))).toEqual([]);
    expect(existsSync(join(at.keysDir, old))).toBe(false);
    /* RED WHEN: an old key is set aside outside the keys folder, which is the one place nothing commits or reads through. */
    expect(filesIn(join(at.keysDir, 'set-aside'))).toEqual([expect.stringMatching(/^vendor-keys-pruned-/)]);
    expect(code).toBe(0);
  });
});
