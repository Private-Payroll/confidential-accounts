import { createHash } from 'node:crypto';
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import config from '../../vitest.config.js';
import { Contract as AccountContract } from '../managed/contract/index.js';
import { Contract as VaultContract } from '../managed-vault/contract/index.js';
import { witnesses as accountWitnesses } from '../src/witnesses.js';
import { KEYLESS_JOB, NO_PROVING_KEYS } from './keyed-runs.mjs';
import {
  ACCOUNT_KEYS,
  type ContractKeys,
  keysOnDisk,
  provingKeysHere,
  refusalOfAKeylessRun,
  refusalOfThisBuild,
  VAULT_KEYS
} from './keys-on-disk.js';

// The gate every key-gated test stands behind, asked of keys written in a folder of this test's own outside the repository,
// so the repository's keys are copied from and never touched.
const sha = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');
const aFolder = (): string => mkdtempSync(join(tmpdir(), 'keys-on-disk-'));

/** A contract of two circuits whose keys are written here, each pinned as its own sha256. */
const twoCircuits = (): ContractKeys & { readonly dir: string } => {
  const dir = aFolder();
  const pinned: Record<string, string> = {};
  for (const c of ['first', 'second']) {
    const bytes = Buffer.from(`the verifier key of ${c}`);
    writeFileSync(join(dir, `${c}.verifier`), bytes);
    pinned[c] = sha(bytes);
  }
  return { name: 'a contract', dir, circuits: ['first', 'second'], expectedVk: pinned, module: 'its compiled module' };
};

describe('whether the keys on disk are the keys this build compiled', () => {
  it('passes when every circuit has its key and each is the one pinned', () => {
    const c = twoCircuits();
    /* RED WHEN keys that are all there and all current are refused, which stands every gated test down. */
    expect(keysOnDisk([c])).toMatchObject({ ok: true, anyOnDisk: true, problems: [] });
    rmSync(c.dir, { recursive: true });
  });

  it('REFUSES a missing key, naming the file', () => {
    const c = twoCircuits();
    rmSync(join(c.dir, 'second.verifier'));
    const answer = keysOnDisk([c]);
    /* RED WHEN a gate looks for one file only, so a partial set of keys passes it. */
    expect(answer.ok).toBe(false);
    expect(answer.problems).toEqual([`${join(c.dir, 'second.verifier')} is missing`]);
    expect(answer.why).toContain(`${join(c.dir, 'second.verifier')} is missing`);
    rmSync(c.dir, { recursive: true });
  });

  it('REFUSES a stale key, one whose sha256 is not what the compiled module pins, naming the file', () => {
    const c = twoCircuits();
    writeFileSync(join(c.dir, 'first.verifier'), Buffer.from('a key an earlier compile made'));
    const answer = keysOnDisk([c]);
    /* RED WHEN a key is taken because it exists, so keys from an earlier compile pass and fail inside a proof. */
    expect(answer.ok).toBe(false);
    expect(answer.problems).toEqual([
      `${join(c.dir, 'first.verifier')} is stale: its sha256 is not the key its compiled module pins for first`
    ]);
    rmSync(c.dir, { recursive: true });
  });

  it('REFUSES a key the compiled module pins nothing for, and a module that pins nothing at all', () => {
    const c = twoCircuits();
    /* RED WHEN a key with nothing to compare it against is taken as current. */
    expect(keysOnDisk([{ ...c, expectedVk: { first: c.expectedVk.first! } }]).problems).toEqual([
      `${join(c.dir, 'second.verifier')} has no key pinned for it in its compiled module`
    ]);
    /* RED WHEN a module compiled without keys is taken as agreeing with any keys on disk. */
    expect(keysOnDisk([{ ...c, expectedVk: {} }]).problems[0]).toBe(
      'its compiled module pins no verifier key for a contract, so no key on disk can be checked against it'
    );
    rmSync(c.dir, { recursive: true });
  });

  it('tells a build with no keys at all from one with stale or partial keys', () => {
    const empty = twoCircuits();
    for (const f of readdirSync(empty.dir)) rmSync(join(empty.dir, f));
    /* RED WHEN no keys at all reads as keys on disk. */
    expect(keysOnDisk([empty])).toMatchObject({ ok: false, anyOnDisk: false });
    const partial = twoCircuits();
    rmSync(join(partial.dir, 'first.verifier'));
    expect(keysOnDisk([partial])).toMatchObject({ ok: false, anyOnDisk: true });
    rmSync(empty.dir, { recursive: true });
    rmSync(partial.dir, { recursive: true });
  });

  it('asks every circuit the account deploys and every circuit of the vault', () => {
    // Against the circuits each compiled module declares it can prove, which a build without keys carries too: `expectedVk` is filled only
    // when keys are built, so it cannot say which circuits there are.
    const neverCalled = (): never => {
      throw new Error('this test builds no call, so no witness is asked');
    };
    const account = new AccountContract(accountWitnesses);
    const vault = new VaultContract({ noteToSpend: neverCalled, nonceSecret: neverCalled });
    /* RED WHEN either contract's gate leaves a circuit out, so a build missing that circuit's key passes. */
    expect([...ACCOUNT_KEYS.circuits].sort()).toEqual(Object.keys(account.provableCircuits).sort());
    expect([...VAULT_KEYS.circuits].sort()).toEqual(Object.keys(vault.provableCircuits).sort());
    /* RED WHEN a gate's list of circuits is empty, so the comparison above would hold over nothing. */
    expect(ACCOUNT_KEYS.circuits.length).toBeGreaterThan(0);
    expect(VAULT_KEYS.circuits.length).toBeGreaterThan(0);
  });
});

/** The checks' job that builds no keys, as GitHub's runner and the workflow set its environment. */
const KEYLESS = { GITHUB_ACTIONS: 'true', GITHUB_JOB: KEYLESS_JOB, [NO_PROVING_KEYS]: '1' };
const ROOT = join(import.meta.dirname, '..', '..');

describe("a run of the contract tests without this build's keys", () => {
  const none = { ok: false, anyOnDisk: false, problems: ['x is missing'], why: 'x is missing.' };
  const all = { ...none, ok: true, problems: [], why: '' };
  it("is refused, naming what is missing, unless it is the checks' job that builds no keys", () => {
    /* RED WHEN: a run with every key, or the checks' keyless job, is refused. */
    expect(refusalOfAKeylessRun(all, {})).toBeNull();
    expect(refusalOfAKeylessRun(none, KEYLESS)).toBeNull();
    /* RED WHEN: a run without keys, declared by anything but the one variable set to 1, stands its keyed tests down. */
    expect(refusalOfAKeylessRun(none, { ...KEYLESS, [NO_PROVING_KEYS]: 'yes' })).toMatch(/^NO_PROVING_KEYS is set/u);
    expect(refusalOfAKeylessRun(none, { KEYS_MUST_BE_BUILT: '' })).toMatch(/^the keyed tests are not run/u);
  });

  it('refuses the keyless variable in any run but that job, the keys on disk or not', () => {
    const outside = [
      { [NO_PROVING_KEYS]: '1' },
      { ...KEYLESS, GITHUB_JOB: 'keys' },
      { ...KEYLESS, GITHUB_ACTIONS: undefined }
    ];
    for (const env of outside) {
      /* RED WHEN: a shell that inherits the variable stands the keyed tests down, or reaches them past the setup. */
      expect(refusalOfAKeylessRun(none, env)).toMatch(/^NO_PROVING_KEYS is set, and only the checks' /u);
      expect(refusalOfAKeylessRun(all, env)).toMatch(/^NO_PROVING_KEYS is set/u);
      expect(refusalOfThisBuild(env, [])).toMatch(/^NO_PROVING_KEYS is set/u);
      expect(() => provingKeysHere(['account'], env)).toThrow(/^NO_PROVING_KEYS is set/u);
    }
  });

  it('is declared in the one job of the checks that the keyed tests honour it in', () => {
    const lines = readFileSync(join(ROOT, '.github/workflows/ci.yml'), 'utf8').split('\n');
    const jobOf = (i: number) =>
      lines
        .slice(0, i)
        .reverse()
        .find((l) => /^ {2}[\w-]+:$/u.test(l))
        ?.trim()
        .slice(0, -1);
    const declaring = lines.flatMap((l, i) => (l.trim().startsWith(`${NO_PROVING_KEYS}:`) ? [jobOf(i)] : []));
    /* RED WHEN: the workflow declares the variable in a job the keyed tests refuse it in, or in none. */
    expect(declaring).toEqual([KEYLESS_JOB]);
  });
});

describe("the contract tests' setup", () => {
  it('refuses a build whose keys are not the ones it compiled, unless the run declares it has none', () => {
    const c = twoCircuits();
    const stale = { ...c, expectedVk: { ...c.expectedVk, second: sha(Buffer.from('a key an earlier compile made')) } };
    /* RED WHEN: a build whose module pins one key while another sits on disk reaches the tests. */
    expect(refusalOfThisBuild({}, [stale])).toMatch(/second\.verifier is stale/u);
    /* RED WHEN: keys on disk beside a module compiled without keys reach the tests as if they were its keys. */
    expect(refusalOfThisBuild({}, [{ ...c, expectedVk: {} }])).toMatch(/pins no verifier key while 2 are on disk/u);
    /* RED WHEN: the checks' keyless job is refused. */
    expect(refusalOfThisBuild(KEYLESS, [stale])).toBeNull();
    rmSync(c.dir, { recursive: true });
  });

  it('leaves a contract compiled without keys, with none on disk, to each test that asks for its keys', () => {
    const dir = aFolder();
    const keyless = { name: 'a contract', dir, circuits: ['first'], expectedVk: {}, module: 'its module' };
    /* RED WHEN: a contract a mutation recompiled without keys refuses the run of every test, the ones that never ask for it included. */
    expect(refusalOfThisBuild({}, [keyless])).toBeNull();
    rmSync(dir, { recursive: true });
  });

  it('is the global setup of the contract tests, in every run of them', () => {
    const projects = config.test?.projects ?? [];
    const logic = projects.find((p) => typeof p === 'object' && 'test' in p && p.test?.name === 'contracts-logic');
    const setup =
      logic !== undefined && typeof logic === 'object' && 'test' in logic ? logic.test?.globalSetup : undefined;
    /* RED WHEN: the contract tests run with no setup refusing a build whose keys are not its own. */
    expect(setup).toEqual(['./contracts/test/keys-on-disk.globalSetup.ts']);
  });
});

/* The repository's own keys, copied into a folder of this test's own: never the repository's files themselves. */
const BUILT = provingKeysHere();
if (!BUILT)
  console.log(
    "  NOT CHECKED HERE: no verifier keys are on disk to copy, so the gate was not asked of this build's own keys. `npm run compact` then `npm run compact:vault -- --full` build them."
  );

describe.skipIf(!BUILT)(
  "the gate, asked of a copy of this build's own keys [needs verifier keys in contracts/managed*/keys; `npm run compact` then `npm run compact:vault -- --full` build them]",
  () => {
    const copied = (c: ContractKeys): ContractKeys => {
      const dir = aFolder();
      for (const f of readdirSync(c.dir)) if (f.endsWith('.verifier')) copyFileSync(join(c.dir, f), join(dir, f));
      return { ...c, dir };
    };

    it('passes on the copy as on the original, and refuses the copy once one of its keys is changed', () => {
      const account = copied(ACCOUNT_KEYS);
      const vault = copied(VAULT_KEYS);
      expect(keysOnDisk([account, vault])).toEqual(keysOnDisk());
      writeFileSync(join(vault.dir, 'payout.verifier'), Buffer.from('a key an earlier compile made'));
      /* RED WHEN a stale vault key passes the gate. */
      expect(keysOnDisk([account, vault]).problems).toContain(
        `${join(vault.dir, 'payout.verifier')} is stale: its sha256 is not the key ${VAULT_KEYS.module} pins for payout`
      );
      rmSync(join(account.dir, 'recordPaymentFromVault.verifier'));
      /* RED WHEN a missing account key passes the gate. */
      expect(keysOnDisk([account, vault]).problems).toContain(
        `${join(account.dir, 'recordPaymentFromVault.verifier')} is missing`
      );
      rmSync(account.dir, { recursive: true });
      rmSync(vault.dir, { recursive: true });
    });
  }
);
