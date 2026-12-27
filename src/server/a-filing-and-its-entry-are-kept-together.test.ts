/*
 * A filing and its entry in the company's records are one request and one write: the service keeps both or neither, and
 * the same request sent again after a lost answer is the one filing. A company record, a run as drawn, and a raise.
 */
import type { Hex } from 'vaults-core/core/crypto.js';
import { signRunFiling } from 'vaults-core/core/run-filing.js';
import { openSealedRun, sealedRunOf } from 'vaults-core/core/run-legs.js';
import {
  type ManifestEntryBody,
  recordKeyOf,
  runEntry,
  signedWithItsEntry,
  signManifestEntry
} from 'vaults-core/midnight/record-manifest.js';
import { toCompanyWire } from 'vaults-core/midnight/sealed-record-wire.js';
import { bodyField } from 'vaults-core/testing/answer-body.js';
import type { LegRaiseDoors } from 'vaults-web-shared/leg-raise-doors.js';
import { raiseRunOnDevice } from 'vaults-web-shared/payroll-run-on-device.js';
import { describe, expect, vi } from 'vitest';

import {
  ADA,
  CO,
  entriesHeld,
  fileDatabaseOwner,
  keptNow,
  KEY,
  readCompany,
  recordsUnder,
  sendAs
} from './a-company-of-two-seats.test-support.js';
import { type FiledRaise, it, RAISE, raisingOn, runId } from './a-leg-is-raised-on-the-device.test-support.js';

vi.mock('midnight-identity/network', async (original) =>
  (await import('../testing/a-test-network.js')).aBuildForTheTestNetwork(original)
);

const SECRET = ADA.signingSecret as Hex;
type Answer = { readonly status: number; readonly body: unknown };
/** One filing as its device sends it: what it names, its request with or without its entries, and what the service keeps of it. */
interface AFiling {
  readonly names: readonly Omit<ManifestEntryBody, 'digest'>[];
  readonly send: (o?: { readonly withoutEntries?: true }) => Promise<Answer>;
  readonly kept: () => Promise<unknown>;
}
let made = 0;

const aCompanyRecord = async (): Promise<AFiling> => {
  const id = `vlt_together_${(made += 1)}`;
  const rec = signedWithItsEntry(
    {
      company: CO,
      kind: 'vault-info',
      id,
      version: 1,
      keyEpoch: 0,
      sealed: { iv: 'iv', tag: 't', body: 'b' },
      wrapped: []
    },
    SECRET
  );
  const { entry: _entry, ...bare } = rec;
  return {
    names: [{ store: 'company', kind: 'vault-info', id, version: 1 }],
    send: (o) =>
      sendAs('ada')(`/api/accounts/${CO}/records/vault-info/${id}/1`, {
        method: 'PUT',
        body: JSON.stringify(toCompanyWire(o?.withoutEntries === true ? bare : rec))
      }),
    kept: async () => (await (await recordsUnder()).versions('vault-info', id)).map((r) => r.version)
  };
};

const aDrawnRun = async (): Promise<AFiling> => {
  const drawn = openSealedRun((await readCompany((r) => r.getRun(runId)))!, KEY);
  const id = `run_together${String((made += 1)).padStart(4, '0')}`;
  const run = signRunFiling(
    CO,
    sealedRunOf({ ...drawn, id, period: `2031-${String(made).padStart(2, '0')}` }, KEY, 0),
    SECRET
  );
  const entries = [signManifestEntry(CO, runEntry(CO, run, 1), SECRET)];
  return {
    names: [{ store: 'run', kind: 'run', id, version: 1 }],
    send: (o) =>
      sendAs('ada')(`/api/accounts/${CO}/runs`, {
        method: 'POST',
        body: JSON.stringify(o?.withoutEntries === true ? { run } : { run, entries })
      }),
    kept: async () => {
      const kept = await readCompany((r) => r.getRun(id));
      return kept === null ? [] : [1];
    }
  };
};

const aRaise = async (): Promise<AFiling> => {
  const held: FiledRaise[] = [];
  const doors = raisingOn(ADA);
  const caught: LegRaiseDoors = {
    ...doors,
    service: {
      ...doors.service,
      file: async (_company, b) => {
        held.push(b);
        throw new Error('held');
      }
    }
  };
  await expect(raiseRunOnDevice(caught, { runId, ...RAISE })).rejects.toThrow('held');
  const { entries, ...filing } = held[0]!;
  const id = filing.proposal.id;
  return {
    names: [
      { store: 'run', kind: 'run', id: runId, version: 2 },
      { store: 'proposal', kind: 'proposal', id, version: 1 }
    ],
    send: (o) =>
      sendAs('ada')(`/api/accounts/${CO}/proposals`, {
        method: 'POST',
        body: JSON.stringify(o?.withoutEntries === true ? filing : { ...filing, entries })
      }),
    kept: async () => {
      const [run, proposal] = await readCompany(async (r) => [await r.getRun(runId), await r.getProposal(id)] as const);
      const changed = run?.status === 'proposed' && run.proposalIds?.includes(id) === true;
      return [...(changed ? ['run'] : []), ...(proposal === null ? [] : ['proposal'])];
    }
  };
};

const FILINGS = { 'a company record': aCompanyRecord, 'a run as drawn': aDrawnRun, 'a raise of a run': aRaise };
/** How many times each version `f` names is entered. */
const entered = async (f: AFiling): Promise<number[]> => {
  const held = await entriesHeld(CO);
  return f.names.map((n) => held.filter((e) => recordKeyOf(e) === recordKeyOf(n) && e.version === n.version).length);
};
const nothingOf = (f: AFiling) => ({ kept: [], entered: f.names.map(() => 0) });
const heldOf = async (f: AFiling) => ({ kept: await f.kept(), entered: await entered(f) });

describe('A FILING AND ITS ENTRY ARE KEPT TOGETHER OR NOT AT ALL', () => {
  for (const [what, make] of Object.entries(FILINGS)) {
    it(`${what}: THE SERVICE FAILING BETWEEN THE TWO WRITES LEAVES NEITHER, AND THE SAME REQUEST THEN LEAVES BOTH`, async () => {
      const f = await make();
      const owner = fileDatabaseOwner();
      await owner`ALTER TABLE manifest_entries ADD CONSTRAINT nothing_enters CHECK (false) NOT VALID`;
      try {
        /* RED WHEN: a failure is answered as filed, or the filing stays with no entry, which stops every device that reads it. */
        expect((await f.send()).status).toBeGreaterThanOrEqual(500);
        expect(await heldOf(f)).toEqual(nothingOf(f));
      } finally {
        await owner`ALTER TABLE manifest_entries DROP CONSTRAINT nothing_enters`;
      }
      expect((await f.send()).status).toBeLessThan(300);
      expect((await heldOf(f)).entered).toEqual(f.names.map(() => 1));
    });

    it(`${what}: ITS ENTRY REFUSED, NOTHING OF IT IS FILED`, async () => {
      const f = await make();
      const passed = signManifestEntry(CO, { ...f.names[0]!, version: 9, digest: '9a'.repeat(32) as Hex }, SECRET);
      await keptNow.at(CO).write((ops) => ops.enterInManifest([passed]));
      const answer = await f.send();
      /* RED WHEN: a filing whose entry the records passed is kept all the same, and named by nothing for good. */
      expect(answer.status).toBeGreaterThanOrEqual(400);
      expect(answer.status).toBeLessThan(500);
      expect(String(bodyField(answer.body, 'error'))).toMatch(/was superseded: version 9 of it is already/u);
      expect(await heldOf(f)).toEqual(nothingOf(f));
      await fileDatabaseOwner()`
        DELETE FROM manifest_entries WHERE company = ${CO} AND record_key = ${recordKeyOf(passed)} AND version = 9`;
    });

    it(`${what}: SENT AGAIN AFTER ITS ANSWER WAS LOST, IT IS ANSWERED AS FILED, AND THERE IS ONE OF EACH`, async () => {
      const f = await make();
      const first = await f.send();
      expect(first.status).toBeLessThan(300);
      const held = await heldOf(f);
      /* RED WHEN: the same filing with the same entry is refused as taken, or files or enters a second one. */
      const again = await f.send();
      expect(again.status).toBe(first.status);
      expect(await heldOf(f)).toEqual(held);
      expect(held.entered).toEqual(f.names.map(() => 1));
    });

    it(`${what}: SENT WITHOUT ITS ENTRY IT IS REFUSED, SAYING TO RELOAD THE PAGE`, async () => {
      const f = await make();
      const answer = await f.send({ withoutEntries: true });
      /* RED WHEN: a filing is kept that a second request must enter, or an older page is not told what to do. */
      expect(answer.status).toBe(422);
      expect(String(bodyField(answer.body, 'error'))).toMatch(/Reload the page and do it again/u);
      expect(await heldOf(f)).toEqual(nothingOf(f));
    });
  }
});
