/** What a device builds a call on, read from the chain: public state only, nothing that opens a note. */
import type express from 'express';
import type { Hex } from 'vaults-core/core/crypto.js';
import { messageOf, nameOf } from 'vaults-core/core/what-was-thrown.js';

import { type CompanyVaultReads, fold, HEX64 } from './company-vault-reads-and-sends.js';

/** The routes that answer what the chain holds for a call to be built on. */
export function callStateRoutes(r: express.Router, reads: CompanyVaultReads): void {
  const { deps, guard, accountOf, theVault } = reads;

  /* ---- a private payment out ---- */

  /* Read at one block, so the vault's call and the account's answer to it are built on the same moment. */
  r.get('/api/accounts/:id/vaults/:vault/payout-state', ...guard, async (req, res) => {
    const record = await theVault(req, res);
    if (record === null) return;
    const company = await deps.company(record.accountId);
    if (company === null) {
      res.status(409).json({
        error: 'this company has no contract on the chain this service can read, so nothing can be paid out.'
      });
      return;
    }
    if (deps.chain.payoutState === undefined) {
      res.status(503).json({ error: 'this deployment reads no chain, so nothing can be paid out.' });
      return;
    }
    try {
      const state = await deps.chain.payoutState(record.vault, company.address);
      if (state === null) {
        res.status(409).json({
          error: "the chain does not hold this vault and this company's account at one block yet. Try again shortly."
        });
        return;
      }
      res.json({ vault: record.vault, account: company.address, ...state });
    } catch (e) {
      res.status(503).json({ error: `the chain could not be read for this payment: ${messageOf(e)}` });
    }
  });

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

  r.get('/api/accounts/:id/vaults/:vault/events/:tx', ...guard, async (req, res) => {
    const record = await theVault(req, res);
    if (record === null) return;
    const tx = fold(String(req.params.tx));
    if (!HEX64.test(tx)) {
      res.status(400).json({ error: 'a transaction is named by its hash, sixty-four hex characters.' });
      return;
    }
    if (deps.chain.eventsOf === undefined) {
      res.status(503).json({ error: 'this deployment reads no chain.' });
      return;
    }
    try {
      res.json({ events: await deps.chain.eventsOf(tx as Hex) });
    } catch (e) {
      /* The reader's own name travels, because "not yet" and "never" are different answers to a person waiting. */
      res.status(503).json({ error: messageOf(e), kind: nameOf(e) });
    }
  });

  /*
   * Which of this vault's transactions created an output, by its commitment: only an output this vault owns answers,
   * and the device judges the events itself before it records anything.
   */
  r.get('/api/accounts/:id/vaults/:vault/created/:commitment', ...guard, async (req, res) => {
    const record = await theVault(req, res);
    if (record === null) return;
    const commitment = fold(String(req.params.commitment));
    if (!HEX64.test(commitment)) {
      res.status(400).json({ error: 'an output is named by its commitment, sixty-four hex characters.' });
      return;
    }
    if (deps.chain.createdBy === undefined) {
      res.status(503).json({ error: 'this deployment reads no chain.' });
      return;
    }
    try {
      const found = await deps.chain.createdBy(record.vault, commitment);
      res.json(
        found === null
          ? { found: false }
          : { found: true, transactionHash: found.transactionHash, events: found.events }
      );
    } catch (e) {
      res.status(503).json({ error: messageOf(e), kind: nameOf(e) });
    }
  });
}
