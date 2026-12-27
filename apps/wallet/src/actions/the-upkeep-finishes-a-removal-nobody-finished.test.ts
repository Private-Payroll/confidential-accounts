import { newSigningKeypair } from 'vaults-core/core/crypto.js';
import type { DirectoryFiling } from 'vaults-core/midnight/seat-directory.js';
import type * as SignerRemoved from 'vaults-web-shared/signer-removed-on-device.js';
import { standIn } from 'vaults-web-shared/vault-operation.test-support.js';
import type { DirectoryHere } from 'vaults-web-shared/vault-page-doors.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { CompanyReach } from './company-reach.js';
import type { StepContext } from './definition.js';
import type * as RemovalDoorsHere from './removal-doors.js';
import type * as RotationDoorsHere from './upkeep-rotation-doors.js';

/* What a seat action's upkeep does for a seat the chain removed and nobody retired; the filing itself is stood in for. */
const t = vi.hoisted(() => ({
  here: null as unknown,
  asked: 0,
  left: [] as { seat: string; why: string }[],
  written: [] as unknown[]
}));
vi.mock('./upkeep-rotation-doors.js', async (real) => ({
  ...(await real<typeof RotationDoorsHere>()),
  rotationDoorsIn: async () => ({ records: { directory: async () => t.here } })
}));
vi.mock('./removal-doors.js', async (real) => ({
  ...(await real<typeof RemovalDoorsHere>()),
  removalDoorsFor: () => ({})
}));
vi.mock('vaults-web-shared/signer-removed-on-device.js', async (real) => ({
  ...(await real<typeof SignerRemoved>()),
  retirementsOwedFiledHere: async () => {
    t.asked += 1;
    return { filed: t.left.length > 0 ? [] : ['b2'.repeat(32)], left: t.left };
  }
}));
const { removalsFinishedInTheUpkeep } = await import('./removal-finished-here.js');

const MINE = newSigningKeypair();
const [SEAT, FORMER] = ['a1'.repeat(32), 'b2'.repeat(32)];
const CLAIM = standIn<Extract<DirectoryFiling['change'], { kind: 'claim' }>>({
  kind: 'claim',
  entry: { statement: { seat: SEAT, signingKey: MINE.publicKey } }
});
const VIEW = standIn<ReturnType<CompanyReach['stepView']['current']>>({
  filings: async () => [
    standIn<DirectoryFiling>({ company: 'acc_1', version: 1, change: CLAIM }),
    standIn<DirectoryFiling>({ version: 2 })
  ],
  write: async (w: unknown) => {
    t.written.push(w);
    return [];
  }
});
const reach = standIn<CompanyReach>({
  companyKeys: {},
  stepView: standIn<CompanyReach['stepView']>({
    current: () => VIEW
  })
});
const ctx = standIn<StepContext>({ signal: new AbortController().signal });
const hereWith = (seats: readonly object[]) => standIn<DirectoryHere>({ dir: { seats }, holders: { seats: [SEAT] } });
const run = async () => {
  const left = vi.fn();
  const changed = await removalsFinishedInTheUpkeep(ctx, reach, MINE.publicKey, left);
  return { changed, left: left.mock.calls.length };
};
beforeEach(() => {
  t.asked = 0;
  t.left = [];
  t.written = [];
});

describe("A SEAT ACTION'S UPKEEP, WHERE THE CHAIN REMOVED A SEAT NOBODY RETIRED", () => {
  it('files the retirement from a seat the directory believes, and says what it could not file', async () => {
    t.here = hereWith([{ seat: SEAT, signingKey: MINE.publicKey, retired: null }]);
    /* RED WHEN: no press but the one that was cut ever files the retirement. */
    expect([await run(), t.asked]).toEqual([{ changed: true, left: 0 }, 1]);
    t.left = [{ seat: FORMER, why: 'not anchored' }];
    /* RED WHEN: a retirement that could not be filed is not left for the next seat action. */
    expect(await run()).toEqual({ changed: false, left: 1 });
  });

  it("files this seat's own entry again once the person's former seat is retired, and files no retirement of its own", async () => {
    t.here = hereWith([{ seat: FORMER, signingKey: 'c3'.repeat(32), retired: null }]);
    expect(await run()).toEqual({ changed: false, left: 0 });
    t.here = hereWith([{ seat: FORMER, signingKey: 'c3'.repeat(32), retired: true, retiredAt: 2 }]);
    /* RED WHEN: a person seated again stays believed by nobody after their former seat is retired. */
    expect(await run()).toEqual({ changed: true, left: 0 });
    expect(t.written).toEqual([[{ to: 'directory', filing: { company: 'acc_1', version: 3, change: CLAIM } }]]);
    /* RED WHEN: a seat no device believes files for the company. */
    expect(t.asked).toBe(0);
  });
});
