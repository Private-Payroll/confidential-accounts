/** Supplying who pays a deployment's fees: nothing handed in answers nothing, and no key comes with it. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

import type { FeePayer } from 'vaults-core/midnight/ledger.js';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { theNetwork } from '../network-setting.js';
import { settingsFrom } from '../settings.js';
import { aFundedPair } from '../testing/a-funded-pair.js';
import { freshStore } from '../testing/fresh-store.js';
import { storeDir } from './deployment.js';
import type { FundedParties } from './handed-in-wallets.js';
import { refusalForCapability } from './write-capability.js';
import { deploymentWriteCapability } from './write-capability-for-deployment.js';

let made = 0n;
/** A wallet that pays, of its own: each answers what it is handed with its own mark. */
const parties = (): FundedParties => {
  made += 1n;
  return aFundedPair(made);
};

/** What a payer hands back of one transaction. */
const paidBy = async (payer: FeePayer | undefined): Promise<unknown> => {
  if (payer === undefined) throw new Error('nobody pays here');
  return payer.addFeeToHandBack('a transaction', new Date());
};

/** Whether `used` is `given` behind the guard: it answers with the given payer's own mark. */
const isTheOneGiven = async (used: FeePayer | undefined, given: FeePayer): Promise<boolean> =>
  isDeepStrictEqual(await paidBy(used), await paidBy(given));

describe('a deployment that was handed no wallet', () => {
  it('gets nothing back, and is told nobody pays', async () => {
    // RED WHEN: a deployment built only to watch is given something to pay with.
    const c = await deploymentWriteCapability({}, null);
    expect(c).toBeUndefined();
    expect(refusalForCapability(c)).toContain('nothing is wired to pay the transaction fee');
  });
});

describe('a deployment that was handed one', () => {
  it('holds the payer it was given and nothing else', async () => {
    // RED WHEN: the payer is replaced by one built here, or a key that can change a contract is held beside it again.
    const p = parties();
    const c = await deploymentWriteCapability({}, p);
    expect(await isTheOneGiven(c?.sponsor, p.sponsor)).toBe(true);
    expect(Object.keys(c ?? {})).toEqual(['sponsor']);
    expect(refusalForCapability(c), 'the supplier produced a capability that cannot write').toBeNull();
  });

  it('starts where an earlier release left a key file and a store password behind, and reads neither', async () => {
    // RED WHEN: starting reads the maintenance authority file again, so one that cannot be read stops the service.
    const root = mkdtempSync(join(tmpdir(), 'capability-'));
    const store = storeDir(root, theNetwork({}));
    mkdirSync(store, { recursive: true });
    writeFileSync(join(store, 'maintenance-authority.json'), 'not json');
    vi.stubEnv('MIDNIGHT_PRIVATE_STATE_PASSWORD', 'short');
    const cwd = vi.spyOn(process, 'cwd').mockReturnValue(root);
    try {
      await expect(deploymentWriteCapability(settingsFrom(), parties())).resolves.toBeDefined();
    } finally {
      cwd.mockRestore();
      vi.unstubAllEnvs();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('and the fee payer it hands back is refused inside a company transaction, whichever payer was given', async () => {
    // RED WHEN: the payer chosen is handed on unguarded, so a payer held in this process is asked mid-transaction.
    const c = await deploymentWriteCapability({}, parties());
    const store = await freshStore();
    await expect(store.makeCompany('co_1', async () => paidBy(c?.sponsor))).rejects.toThrow(
      /^the fee payer was called while company co_1's transaction is open/u
    );
  });
});

describe("a fee payer this deployment's settings name", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  const named = parties().sponsor;

  /* RED WHEN: a deployment with no fee payer at all writes. */
  it('without a fee payer there is still nothing to write with', async () => {
    await expect(deploymentWriteCapability({}, null, () => null)).resolves.toBeUndefined();
  });

  /* RED WHEN: the configured fee payer is ignored when no wallet is handed in. */
  it('pays, with no wallet handed in', async () => {
    const c = await deploymentWriteCapability({}, null, () => named);
    expect(c, 'no capability came back').toBeDefined();
    expect(await isTheOneGiven(c?.sponsor, named), 'the fee payer the settings name was not the one used').toBe(true);
    expect(refusalForCapability(c)).toBeNull();
  });

  /* RED WHEN: the two-fee-payer refusal is removed, so one silently wins. */
  it('and one handed in as well is refused', async () => {
    await expect(deploymentWriteCapability({}, parties(), () => named)).rejects.toThrow(/its settings name another/);
  });

  /* RED WHEN: the default reader does not turn the two settings into a client, or a half-configured deployment starts. */
  it('comes from the two settings, and half of them is refused', async () => {
    const env = {
      MIDNIGHT_FEE_PAYER_URL: 'http://127.0.0.1:6310',
      MIDNIGHT_FEE_PAYER_SECRET: 'not-a-secret: a test literal of enough length'
    };
    const c = await deploymentWriteCapability(env, null);
    expect(c, 'no capability came back').toBeDefined();
    const asked: string[] = [];
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      asked.push(`${url} ${new Headers(init?.headers).get('authorization') ?? ''}`);
      return Response.json({ error: 'busy' }, { status: 503 });
    });
    c?.sponsor.payingFor?.('acc_1');
    const ask = c?.sponsor.addFeeToHandBack({ serialize: () => new Uint8Array([1]) }, new Date());
    await expect(ask).rejects.toThrow('busy');
    expect(asked).toEqual([`http://127.0.0.1:6310/fee Bearer ${env.MIDNIGHT_FEE_PAYER_SECRET}`]);
    await expect(
      deploymentWriteCapability({ MIDNIGHT_FEE_PAYER_URL: env.MIDNIGHT_FEE_PAYER_URL }, null)
    ).rejects.toThrow(/MIDNIGHT_FEE_PAYER_SECRET is not/);
  });
});
