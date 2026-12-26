/** What a device builds a call on, read from the chain: public state only, nothing that opens a note. */
import type express from 'express';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';

import type { CompanyVaultReads } from './company-vault-reads-and-sends.js';

/** The route that answers what the chain holds for a call to be built on. */
export function callStateRoutes(r: express.Router, reads: CompanyVaultReads): void {
  const { deps, guard, accountOf } = reads;

  /* Public state only, read at one block: the device composes its own half of a raise or an approval. */
  r.get('/api/accounts/:id/call-state', ...guard, async (_req, res) => {
    const account = await accountOf(res);
    const company = await deps.company(account.id);
    if (company === null) {
      res.status(409).json({
        error:
          'this company has no contract on the chain this service can read, so no round can be raised or approved on it yet.'
      });
      return;
    }
    if (deps.chain.accountCallState === undefined) {
      res
        .status(503)
        .json({ error: 'this deployment reads no chain, so no round can be raised or approved from a device.' });
      return;
    }
    try {
      const state = await deps.chain.accountCallState(company.address);
      if (state === null) {
        res.status(409).json({ error: "the chain does not show this company's account yet. Try again shortly." });
        return;
      }
      res.json({ account: company.address, ...state });
    } catch (e) {
      res.status(503).json({ error: `the chain could not be read for this company: ${messageOf(e)}` });
    }
  });
}
