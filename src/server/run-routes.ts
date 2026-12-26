/**
 * A company's payroll runs on the product's server: drawn, sealed and signed on a signer's device and kept here as given,
 * for a seat the directory holds now under the signing key; this opens none of it and makes no payslip or key.
 */
import express from 'express';
import { isRunFiling } from 'vaults-core/core/filings-checked.js';
import type { WiringName } from 'vaults-core/core/provenance.js';
import { runFilingRefusal } from 'vaults-core/core/run-filing.js';
import { runEntry } from 'vaults-core/midnight/record-manifest.js';
import { FILING_REFUSAL } from 'vaults-core/midnight/seat-directory.js';
import { z } from 'zod';

import { NotEntered } from '../db/company-store/manifest.js';
import { type PostgresStore, VersionMoved } from '../db/postgres-store.js';
import { personSignedInOf } from './authed.js';
import { entriesSentWith, notEnteredSaid } from './entered-with-its-filing.js';
import { companyScopeOf } from './request-scope.js';
import {
  CHAIN_UNREAD,
  DirectoryChainUnread,
  type DirectoryNow,
  type DirectoryOf,
  filerSeatNow
} from './seat-directory-route.js';

/** What this route needs of the store. */
export type RunRouteStore = Pick<PostgresStore, 'at'>;

const ALREADY_KEPT = { refused: 'already-kept', error: 'a run by this name is already kept. Nothing was kept.' };

export const runRoutes = (deps: {
  readonly signedIn: express.RequestHandler;
  readonly member: express.RequestHandler;
  readonly store: RunRouteStore;
  readonly directoryOf: DirectoryOf;
  readonly wiring: () => WiringName;
}): express.Router => {
  const router = express.Router();

  /*
   * Keeps a run drawn on a device: a run of this company signed whole by the signed-in person's own seat, not held yet, and
   * only drawn; the key epoch it names refuses nothing here. Its entry is written with it, or neither is.
   */
  router.post(
    '/api/accounts/:id/runs',
    deps.signedIn,
    deps.member,
    express.json({ limit: '4mb' }),
    async (req, res) => {
      const b = z
        .object({ run: z.unknown(), entries: z.unknown().optional() })
        .strict()
        .safeParse(req.body ?? {});
      const company = String(req.params.id);
      if (!b.success) {
        res.status(400).json({
          error:
            "this is not a run to keep: a run is drawn, sealed and signed on a signer's own device. Nothing was kept."
        });
        return;
      }
      const run = b.data.run;
      if (!isRunFiling(company, run)) {
        res.status(422).json({
          refused: 'not-a-run',
          error: `this is not a run this company can keep: ${runFilingRefusal(company, run)}. Nothing was kept.`
        });
        return;
      }
      let now: DirectoryNow;
      try {
        now = await deps.directoryOf(companyScopeOf(res));
      } catch (e) {
        if (!(e instanceof DirectoryChainUnread)) throw e;
        res.status(503).json({ error: CHAIN_UNREAD(e) });
        return;
      }
      const seat = filerSeatNow(now, personSignedInOf(res).person, run.filedBy.publicKey);
      if (typeof seat === 'string') {
        res
          .status(403)
          .json({ refused: seat, error: `this run is not kept: ${FILING_REFUSAL[seat]}. Nothing was kept.` });
        return;
      }
      const at = deps.store.at(companyScopeOf(res));
      const account = await at.read((rows) => rows.getAccount());
      if (account === null) {
        res.status(404).json({ error: 'account not found' });
        return;
      }
      if (run.status !== 'draft' || (run.proposalIds ?? []).length > 0 || run.settledAt !== undefined) {
        res.status(422).json({
          refused: 'not-a-drawn-run',
          error: 'a run is kept here as it is drawn, with nothing raised from it yet. Nothing was kept.'
        });
        return;
      }
      const given = entriesSentWith(company, b.data.entries, [
        (e) => ({ own: runEntry(company, run, e.version), filer: run.filedBy.publicKey })
      ]);
      if ('why' in given) {
        res.status(422).json({ refused: 'no-entry', error: `this run is not kept: ${given.why}. Nothing was kept.` });
        return;
      }
      try {
        await at.write(async (ops) => {
          await ops.putRun({ ...run, wiring: deps.wiring() }, 0);
          await ops.enterWithItsFiling(given.entries);
        });
      } catch (e) {
        if (e instanceof NotEntered) {
          res.status(409).json(notEnteredSaid(e.refusal, 'Nothing was kept.'));
          return;
        }
        if (!(e instanceof VersionMoved)) throw e;
        res.status(409).json(ALREADY_KEPT);
        return;
      }
      res.status(201).json({ run: { id: run.id } });
    }
  );

  return router;
};
