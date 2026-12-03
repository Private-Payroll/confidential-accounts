/** Supplying the five a deployment writes with: nothing handed in answers nothing, and there is nothing in between. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { CoinlessCustomer } from '../midnight/coinless-customer.js';
import type { FeeSponsor } from '../midnight/ledger.js';
import { theNetwork } from '../midnight/network.js';
import { aFundedPair } from '../testing/a-funded-pair.js';
import { freshStore } from '../testing/fresh-store.js';
import { storeDir } from './deployment.js';
import { refusalForCapability } from './write-capability.js';
import {
  artifactsIn,
  deploymentWriteCapability,
  type FundedParties,
  storagePasswordFrom
} from './write-capability-for-deployment.js';

let made = 0n;
/** A funded pair of its own: each fee payer answers its capacity with its own mark. */
const parties = (): FundedParties => {
  made += 1n;
  return aFundedPair(made);
};

/** Whether `used` is `given` behind the guard: it answers with the given payer's own mark. */
const isTheOneGiven = async (used: FeeSponsor | undefined, given: FeeSponsor): Promise<boolean> =>
  used !== undefined && (await used.capacity()).dust === (await given.capacity()).dust;

/** A deployment root OUTSIDE this repository. Nothing here writes into the tree. */
const deploymentRoot = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'capability-'));
  mkdirSync(storeDir(root, theNetwork({})), { recursive: true });
  writeFileSync(
    join(storeDir(root, theNetwork({})), 'maintenance-authority.json'),
    JSON.stringify({ kind: 'unmaintainable' })
  );
  return root;
};

describe('a deployment that was handed no wallet', () => {
  it('gets nothing back, and nothing is read off disk to find that out', async () => {
    // RED WHEN: the no-wallet answer is moved below the authority read, so a watcher refuses for a record it never uses.
    const nowhere = mkdtempSync(join(tmpdir(), 'empty-'));
    try {
      await expect(deploymentWriteCapability(nowhere, {}, null)).resolves.toBeUndefined();
    } finally {
      rmSync(nowhere, { recursive: true, force: true });
    }
  });

  it('and the boundary above then names all five, which is what a watcher needs to read', () => {
    // RED WHEN: `undefined` stops producing the whole list, so someone who wired none sees only the first.
    const said = refusalForCapability(undefined)!;
    for (const piece of ['maintenance authority', 'compiled contract', 'wallet', 'fee', 'private state']) {
      expect(said.toLowerCase()).toContain(piece.toLowerCase());
    }
  });
});

describe('a deployment that was handed one', () => {
  it('reads the recorded authority rather than choosing one', async () => {
    // RED WHEN: `maintenanceAuthority` is defaulted to any value; the root records `unmaintainable`, which none would guess.
    const root = deploymentRoot();
    try {
      const c = await deploymentWriteCapability(root, {}, parties());
      expect(c!.maintenanceAuthority).toEqual({ kind: 'unmaintainable' });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('refuses when the authority has not been recorded, rather than writing without one', async () => {
    // RED WHEN: the authority read is wrapped in anything that swallows its refusal.
    const root = mkdtempSync(join(tmpdir(), 'no-authority-'));
    try {
      await expect(deploymentWriteCapability(root, {}, parties())).rejects.toThrow(/no maintenance authority/i);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('hands back the pair it was given and not something built here', async () => {
    // RED WHEN: either member is replaced by a locally constructed object: a fee payer assembled here is one nobody chose.
    const root = deploymentRoot();
    const p = parties();
    try {
      const c = await deploymentWriteCapability(root, {}, p);
      expect(c!.customer).toBe(p.customer);
      expect(await isTheOneGiven(c?.sponsor, p.sponsor)).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('and the fee payer it hands back is refused inside a company transaction, whichever payer was given', async () => {
    // RED WHEN: the payer chosen is handed on unguarded, so a payer held in this process is asked mid-transaction.
    const root = deploymentRoot();
    try {
      const c = await deploymentWriteCapability(root, {}, parties());
      const store = await freshStore();
      await expect(store.inNewCompany('co_1', async () => c?.sponsor.capacity())).rejects.toThrow(
        /^the fee payer was called while company co_1's transaction is open/u
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("and what comes back can actually write, by the boundary's own rule", async () => {
    // RED WHEN: any of the five is omitted from the returned object, or a member the write path calls is renamed.
    const root = deploymentRoot();
    try {
      const c = await deploymentWriteCapability(root, {}, parties());
      expect(refusalForCapability(c), 'the supplier produced a capability that cannot write').toBeNull();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('the private state key', () => {
  it('is fetched when it is used and is not held in the object', async () => {
    // RED WHEN: the value is read at the moment the thunk is built, so it sits in the object for the life of the process.
    const env: NodeJS.ProcessEnv = {};
    const key = storagePasswordFrom(env);
    env.MIDNIGHT_PRIVATE_STATE_PASSWORD = 'not-a-secret: a test literal';
    await expect(key()).resolves.toBe('not-a-secret: a test literal');
  });

  it('refuses, when the deployment starts, a private-state key the store would refuse at its first write', () => {
    // RED WHEN: a set key is not checked until the store is first opened, so a deployment starts that cannot write.
    expect(() => storagePasswordFrom({ MIDNIGHT_PRIVATE_STATE_PASSWORD: 'short1A!' })).toThrow(
      /would refuse it \(too_short\).*at least 16 characters/
    );
    expect(() => storagePasswordFrom({ MIDNIGHT_PRIVATE_STATE_PASSWORD: 'onlylowercaseletters' })).toThrow(
      /insufficient_classes/
    );
    expect(() => storagePasswordFrom({ MIDNIGHT_PRIVATE_STATE_PASSWORD: 'Usable-Store-Key-2026' })).not.toThrow();
  });

  it('refuses rather than defaulting, because a default is a store anybody can open', async () => {
    // RED WHEN: a fallback value is introduced; the store holds the signing material a device proves with.
    await expect(storagePasswordFrom({})()).rejects.toThrow(/no key/i);
  });

  it('and a deployment that will never write is not stopped from reading by its absence', async () => {
    // RED WHEN: the check is hoisted out of the returned function, so a watcher with no key stops serving reads.
    const root = deploymentRoot();
    try {
      const c = await deploymentWriteCapability(root, {}, parties());
      expect(typeof c!.storagePassword).toBe('function');
      await expect(c!.storagePassword()).rejects.toThrow();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('where the compiled contract is looked for', () => {
  it("is under the deployment's own root", () => {
    // RED WHEN: the path is a constant, so every deployment on a machine proves against one deployment's keys.
    expect(artifactsIn('/somewhere')).toBe('/somewhere/contracts/managed');
    expect(artifactsIn('/elsewhere')).not.toBe(artifactsIn('/somewhere'));
  });
});

describe("a fee payer this deployment's settings name", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  const customerOnly = () => ({ customer: parties().customer });
  const named = parties().sponsor;

  /* RED WHEN: a wallet is built here for the company, or the side that is made refuses nothing. */
  it("is enough to write, and the company's side it comes with holds nothing and refuses a coin", async () => {
    const root = deploymentRoot();
    try {
      const c = await deploymentWriteCapability(root, {}, null, () => named);
      expect(c, 'no capability came back').toBeDefined();
      expect(c!.customer).toBeInstanceOf(CoinlessCustomer);
      expect(refusalForCapability(c)).toBeNull();
      const needsACoin = {
        intents: new Map([[1, {}]]),
        imbalances: (segment: number) => new Map(segment === 0 ? [[{ tag: 'shielded' }, -1n]] : []),
        bind: () => 'bound',
        serialize: () => new Uint8Array()
      };
      await expect(c!.customer.balanceOwnLegs(needsACoin, new Date())).rejects.toThrow(/holds none for any company/);
      const movesNothing = { ...needsACoin, imbalances: () => new Map([[{ tag: 'dust' }, -5n]]) };
      await expect(c!.customer.balanceOwnLegs(movesNothing, new Date())).resolves.toBe('bound');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  /* RED WHEN: a deployment with no fee payer at all writes. */
  it('without a fee payer there is still nothing to write with', async () => {
    const nowhere = mkdtempSync(join(tmpdir(), 'empty-'));
    try {
      await expect(deploymentWriteCapability(nowhere, {}, null, () => null)).resolves.toBeUndefined();
    } finally {
      rmSync(nowhere, { recursive: true, force: true });
    }
  });

  /* RED WHEN: the configured fee payer is ignored when only the company's side is handed in. */
  it("pays, once the company's side is handed in", async () => {
    const root = deploymentRoot();
    const handed = customerOnly();
    try {
      const c = await deploymentWriteCapability(root, {}, handed, () => named);
      expect(c, 'no capability came back').toBeDefined();
      expect(await isTheOneGiven(c?.sponsor, named), 'the fee payer the settings name was not the one used').toBe(true);
      expect(c!.customer).toBe(handed.customer);
      expect(refusalForCapability(c)).toBeNull();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  /* RED WHEN: the two-fee-payer refusal is removed, so one silently wins. */
  it('and one handed in as well is refused', async () => {
    const root = deploymentRoot();
    try {
      await expect(deploymentWriteCapability(root, {}, parties(), () => named)).rejects.toThrow(
        /its settings name another/
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  /* RED WHEN: the default reader does not turn the two settings into a client, or a half-configured deployment starts. */
  it('comes from the two settings, and half of them is refused', async () => {
    const root = deploymentRoot();
    const env = {
      MIDNIGHT_FEE_PAYER_URL: 'http://127.0.0.1:6310',
      MIDNIGHT_FEE_PAYER_SECRET: 'not-a-secret: a test literal of enough length'
    };
    try {
      const c = await deploymentWriteCapability(root, env, customerOnly());
      expect(c, 'no capability came back').toBeDefined();
      const asked: string[] = [];
      vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
        asked.push(`${url} ${new Headers(init?.headers).get('authorization') ?? ''}`);
        return Response.json({ dust: '3', night: '4' });
      });
      expect(await c?.sponsor.capacity()).toEqual({ dust: 3n, night: 4n });
      expect(asked).toEqual([`http://127.0.0.1:6310/capacity Bearer ${env.MIDNIGHT_FEE_PAYER_SECRET}`]);
      await expect(
        deploymentWriteCapability(root, { MIDNIGHT_FEE_PAYER_URL: env.MIDNIGHT_FEE_PAYER_URL }, null)
      ).rejects.toThrow(/MIDNIGHT_FEE_PAYER_SECRET is not/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
