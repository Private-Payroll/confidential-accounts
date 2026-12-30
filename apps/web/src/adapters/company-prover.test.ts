// @vitest-environment jsdom
import type * as CompanyProverHereModule from 'vaults-web-shared/company-prover-here.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type * as FilingJudgeModule from './filing-judge.js';

// What the page tells every screen of where payments are proved: who may choose, what is in force and whether a next
// version may be filed, over the real check of the person's own seat, with the shared reader of the choice stood in.
const kr = vi.hoisted(() => ({ here: {} as object, givenUp: [] as unknown[] }));
vi.mock('./filing-judge.js', async (real) => ({ ...(await real<typeof FilingJudgeModule>()) }));
vi.mock('vaults-web-shared/company-prover-here.js', async (real) => ({
  ...(await real<typeof CompanyProverHereModule>()),
  companyProverHere: async () => kr.here,
  companyProversBefore: async (_reach: unknown, inForce: unknown) => {
    kr.givenUp.push(inForce);
    return { servedBefore: [], earlierUnread: false };
  }
}));

const { proverOfTheRead } = await import('./company-prover.js');
const { openViewOf } = await import('./filing-judge.js');

const ADMIN = { seat: '01'.padEnd(64, '0'), signingKey: 'a1'.repeat(32), role: 'admin', retired: null };
const SIGNER = { seat: '02'.padEnd(64, '0'), signingKey: 'b2'.repeat(32), role: 'approver', retired: null };
const HERE = { another: new Set(), dir: { seats: [ADMIN, SIGNER] }, holders: { seats: [ADMIN.seat, SIGNER.seat] } };
const OWN = { prover: 'own', at: 'https://prover.example.com' };
const NOTHING = { inForce: null, notUsed: null, waiting: null, unread: null, next: null };

const read = (ownKey: string, directory: () => Promise<unknown> = async () => HERE) =>
  proverOfTheRead(
    JSON.parse('{}'),
    Object.assign(JSON.parse('{}'), {
      view: openViewOf('c-1'),
      label: `co_${'c1'.repeat(32)}`,
      account: 'c0'.repeat(32),
      roster: async () => ({ signers: [] }),
      directory,
      ownKey
    })
  );

beforeEach(() => {
  kr.here = NOTHING;
  kr.givenUp.length = 0;
});

describe('where payments are proved, as the page reads it', () => {
  /* RED WHEN: a signer who is no admin is told they may choose, or a directory not read is told as either. */
  it("says who may choose by the person's own seat, and nothing where the directory was not read", async () => {
    expect(await read(ADMIN.signingKey)).toMatchObject({ mayChoose: true, you: ADMIN.seat });
    expect(await read(SIGNER.signingKey)).toMatchObject({ mayChoose: false, you: SIGNER.seat });
    const unread = async () => Promise.reject(new Error('not read'));
    expect(await read(ADMIN.signingKey, unread)).toMatchObject({ mayChoose: null, you: null });
  });

  /* RED WHEN: what is in force is not passed on, or is asked for among the services used before. */
  it('passes on what is in force, and leaves it out of what was used before', async () => {
    kr.here = { ...NOTHING, inForce: { choice: OWN, seat: ADMIN.seat } };
    const said = await read(ADMIN.signingKey);
    expect(said.inForce?.choice).toEqual(OWN);
    await said.before();
    expect(kr.givenUp).toEqual([OWN]);
  });

  /* RED WHEN: a choice that could not be read is offered for filing with no next version, or refused with one. */
  it('says whether a next version may be filed', async () => {
    expect((await read(ADMIN.signingKey)).mayFile).toBe(true);
    kr.here = { ...NOTHING, unread: 'held back' };
    expect((await read(ADMIN.signingKey)).mayFile).toBe(false);
    kr.here = { ...NOTHING, unread: 'held back', next: { version: 2 } };
    expect((await read(ADMIN.signingKey)).mayFile).toBe(true);
  });
});
