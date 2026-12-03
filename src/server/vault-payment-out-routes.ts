/** A payment out of a vault, and a merge of its notes, each paid for only out of a vault this service can vouch for. */
import type express from 'express';

import { refusalForMerge, refusalForPayout, refusalForPublicPayout } from '../wiring/vault-submission.js';
import type { CompanyVaultReads } from './company-vault-reads-and-sends.js';

/** The routes that send a payment out of a vault or a merge of its notes. */
export function vaultPaymentOutRoutes(r: express.Router, reads: CompanyVaultReads): void {
  const { guard, theVault, fundable, txFrom, send } = reads;

  /*
   * Only the fee on a private payment out: the account decides approval, window and who was paid inside the transaction;
   * a vault whose circuits are not this build's may pay out by rules this service never compiled, so no fee is paid for it.
   */
  r.post('/api/accounts/:id/vaults/:vault/payout', ...guard, async (req, res) => {
    const record = await theVault(req, res);
    if (record === null) return;
    const bytes = txFrom(req, res);
    if (bytes === null) return;
    /*
     * **THE SAME GATE, ASKED IN THIS DOOR'S OWN WORDS.** A person paying money
     * out is told why this payment is not paid for, never about money going in.
     */
    const gated = await fundable(req, res, record, 'this service pays no fee for a payment out of this vault');
    if (gated === null) return;
    const { account, company } = gated;
    const sent = await send(
      res,
      account.id,
      'a private payment out of a vault',
      'proven-moving-the-vaults-own-coins',
      bytes,
      (tx) => refusalForPayout(tx, { vault: record.vault, account: company.address })
    );
    if (sent === null) return;
    res.json({ txRef: sent.ref, transactionHash: sent.transactionHash });
  });

  /* Only the fee on a merge: it moves nothing out of the vault and needs no approval, behind the same gate. */
  r.post('/api/accounts/:id/vaults/:vault/merge', ...guard, async (req, res) => {
    const record = await theVault(req, res);
    if (record === null) return;
    const bytes = txFrom(req, res);
    if (bytes === null) return;
    const gated = await fundable(req, res, record, "this service pays no fee for a merge of this vault's notes");
    if (gated === null) return;
    const { account } = gated;
    const sent = await send(
      res,
      account.id,
      "a merge of a vault's notes",
      'proven-moving-the-vaults-own-coins',
      bytes,
      (tx) => refusalForMerge(tx, { vault: record.vault })
    );
    if (sent === null) return;
    res.json({ txRef: sent.ref, transactionHash: sent.transactionHash });
  });

  /* Only the fee on a public payment out, behind the same gate: `refusalForPublicPayout` says what it may carry. */
  r.post('/api/accounts/:id/vaults/:vault/public-payout', ...guard, async (req, res) => {
    const record = await theVault(req, res);
    if (record === null) return;
    const bytes = txFrom(req, res);
    if (bytes === null) return;
    const gated = await fundable(req, res, record, 'this service pays no fee for a payment out of this vault');
    if (gated === null) return;
    const { account, company } = gated;
    const sent = await send(
      res,
      account.id,
      'a public payment out of a vault',
      'proven-moving-the-vaults-own-coins',
      bytes,
      (tx) => refusalForPublicPayout(tx, { vault: record.vault, account: company.address })
    );
    if (sent === null) return;
    res.json({ txRef: sent.ref, transactionHash: sent.transactionHash });
  });
}
