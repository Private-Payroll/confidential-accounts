/** No path on which starting the server acquires a funded wallet: the server asks one module, which answers only what a launcher handed it, or null. */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

import { describe, expect, it } from 'vitest';

import { aFundedPair } from '../testing/a-funded-pair.js';
import { handedInFundedParties, handInFundedParties } from './handed-in-wallets.js';
import { deploymentWriteCapability } from './write-capability-for-deployment.js';

const ROOT = join(import.meta.dirname, '..', '..');
const SRC = join(ROOT, 'src');
/* The browser code both web applications share is a package of its own, and ships like `src/`. */
const SHARED = join(ROOT, 'packages', 'web-shared', 'src');
const DEFINED_IN = 'src/wiring/handed-in-wallets.ts';

/** Source with comments removed, so prose that names a thing is not a use of it. */
const code = (text: string): string =>
  text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .filter((l) => !l.trim().startsWith('//'))
    .join('\n');

const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return name === 'node_modules' ? [] : walk(p);
    return /\.(ts|tsx)$/.test(name) && !/\.test\.(ts|tsx)$/.test(name) ? [p] : [];
  });

describe('§1 - nothing the product ships can hand the server a wallet', () => {
  // RED WHEN any non-test module under src/, the server included, calls `handInFundedParties`: a server able to spend because it started.
  it('the setter is named only where it is defined', () => {
    const naming = [...walk(SRC), ...walk(SHARED)]
      .filter((p) => /handInFundedParties/.test(code(readFileSync(p, 'utf8'))))
      .map((p) => relative(ROOT, p));
    expect(naming).toEqual([DEFINED_IN]);
  });

  // RED WHEN the module that holds the pair reads the environment, making a pair reachable by configuration.
  it('the module that holds the pair reads no setting and no file', () => {
    const own = code(readFileSync(join(ROOT, DEFINED_IN), 'utf8'));
    expect(own).not.toMatch(/process\.env/);
    expect(own).not.toMatch(/from 'node:fs'|readFileSync|existsSync/);
    expect(own).not.toMatch(/bringUpWallet|seed/i);
  });
});

describe("§2 - the server's parties are the handed-in read, and nothing it builds", () => {
  // RED WHEN the server's third argument becomes anything but the handed-in read: a built pair, one looked up by name, or a second call.
  // The fee payer a deployment names is another process's client, resolved inside the supplier and held by its own cases.
  it('one call to the supplier, and its third argument is the handed-in read', () => {
    const server = code(readFileSync(join(SRC, 'server', 'service-parts.ts'), 'utf8'));
    const calls = server.match(/deploymentWriteCapability\s*\(/g) ?? [];
    expect(calls, 'the server calls the supplier more than once, or not at all').toHaveLength(1);
    expect(server).toMatch(
      /deploymentWriteCapability\(\s*process\.cwd\(\),\s*process\.env,\s*handedInFundedParties\(\)\s*,?\s*\)/
    );
  });
});

describe('§3 - the module answers what it was handed, once', () => {
  // RED WHEN the read answers anything but null before a hand-in, or the supplier builds a capability from it.
  it('nothing handed in is null, and the supplier answers it with no capability', async () => {
    expect(handedInFundedParties()).toBeNull();
    await expect(deploymentWriteCapability('/nowhere', {}, handedInFundedParties())).resolves.toBeUndefined();
  });

  /* RED WHEN: the half-a-pair refusal is removed. */
  it('a pair missing a half is refused and nothing is held', () => {
    // @ts-expect-error a pair with no fee payer is the invalid input this refusal is about
    expect(() => handInFundedParties({ customer: aFundedPair(1n).customer })).toThrow(/without both halves/);
    expect(handedInFundedParties()).toBeNull();
  });

  // RED WHEN a second hand-in replaces the first: the process would report one wallet and pay with another.
  it('the first pair is held and a second is refused', () => {
    const first = aFundedPair(1n);
    handInFundedParties(first);
    expect(handedInFundedParties()).toBe(first);
    expect(() => handInFundedParties(aFundedPair(2n))).toThrow(/already been handed/);
    expect(handedInFundedParties()).toBe(first);
  });
});
