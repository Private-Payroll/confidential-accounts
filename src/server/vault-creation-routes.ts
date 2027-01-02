/** A company's vaults recorded and listed. */
import type express from 'express';
import { bare, type Hex, HEX64 } from 'vaults-core/core/crypto.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import { vaultBornHeldRefusal } from 'vaults-core/midnight/vault-circuits.js';
import { z } from 'zod';

import type { CompanyVaultReads } from './company-vault-reads-and-sends.js';

/** The routes that record and list a company's vaults. */
export function vaultCreationRoutes(r: express.Router, reads: CompanyVaultReads): void {
  const { deps, now, guard, companyOf, accountOf, accountCommittee } = reads;
  /* ---- keys ---- */

  /* A signer's vault keys are offered, and folded into the roster, through `signerRoutes`. */

  /* ---- vaults ---- */

  r.get('/api/accounts/:id/vaults', ...guard, async (_req, res) => {
    /* What this service recorded and nothing more: where a vault stands is each device's own read of the chain. */
    const rows = await companyOf(res).read((all) => all.listCompanyVaults());
    res.json({ rows: rows.map(({ vault, recordedAt }) => ({ vault, recordedAt })) });
  });

  /** Why the chain does not show a vault as the company's: none refuses with 503 but a chain that did not answer. */
  const notTheCompanysOnTheChain = async (
    vault: Hex,
    { company, committee, why }: Awaited<ReturnType<typeof accountCommittee>>
  ): Promise<{ readonly status: 409 | 503; readonly error: string } | null> => {
    const unread = (what: string, e: unknown) =>
      ({ status: 503, error: `the chain could not be asked ${what}: ${messageOf(e)}. Nothing was recorded.` }) as const;
    if (company === null) return { status: 409, error: `${why} Nothing was recorded.` };
    try {
      if (deps.chain.accountVaults === undefined) throw new Error('it is not read here');
      if ((await deps.chain.accountVaults(company.address)).some((v) => bare(v) === vault)) return null;
    } catch (e) {
      return unread("which vaults the company's account lists", e);
    }
    if (committee === null) return { status: 503, error: `${why} Nothing was recorded.` };
    let state: unknown;
    try {
      state = await deps.chain.contractState(vault);
    } catch (e) {
      return unread('for this vault', e);
    }
    if (state === null || state === undefined)
      return { status: 503, error: 'the chain does not show this vault yet. Nothing was recorded.' };
    const refusal = vaultBornHeldRefusal(
      state,
      {
        account: company.address,
        holders: committee,
        verifierKeys: await deps.verifierKeys(),
        startingLedgerOf: deps.chain.startingLedgerOf
      },
      'a vault of this company',
      undefined,
      ' Nothing was recorded.'
    );
    return refusal === null ? null : { status: 409, error: refusal };
  };

  /*
   * Records a vault that a member's wallet made, on the chain's word alone: either the account lists it, or it is new
   * and held by today's super admins. Nothing is sent, and asking again changes nothing.
   */
  r.post('/api/accounts/:id/vaults', ...guard, async (req, res) => {
    const body = z.object({ vault: z.string().max(80) }).safeParse(req.body);
    const vault = body.success ? bare(body.data.vault) : '';
    if (!HEX64.test(vault)) {
      res.status(400).json({ error: 'this request names no vault. Nothing was recorded.' });
      return;
    }
    const at = companyOf(res);
    const recorded = async (): Promise<boolean> => (await at.read((rows) => rows.getCompanyVault(vault))) !== null;
    if (await recorded()) {
      res.json({ vault });
      return;
    }
    const account = await accountOf(res);
    const held = await accountCommittee(at, account);
    const refused = await notTheCompanysOnTheChain(vault as Hex, held);
    if (refused !== null) {
      res.status(refused.status).json({ error: refused.error });
      return;
    }
    if ((await deps.store.ownerOfAddress(vault)) !== null && !(await recorded())) {
      res.status(409).json({ error: 'that address is already recorded for something else. Nothing was recorded.' });
      return;
    }
    try {
      await at.write((ops) =>
        ops.putCompanyVault({ accountId: account.id, vault: vault as Hex, recordedAt: now().toISOString() }, 0)
      );
    } catch (e) {
      /* Two members' wallets may record one vault at once: the second finds it recorded. */
      if (!(await recorded())) throw e;
      res.json({ vault });
      return;
    }
    res.status(201).json({ vault });
  });
}
