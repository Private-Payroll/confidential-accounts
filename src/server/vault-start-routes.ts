/** A vault's start, paid for step by step, each step held while it could still land. */
import type express from 'express';
import type { CompanyVault, SealedAccount } from 'vaults-core/core/types.js';
import { vaultStandingIsFunded } from 'vaults-core/core/vault-standing.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import type { SubmittedTransaction } from 'vaults-core/midnight/account-deploy.js';
import type { VaultStartingLedger } from 'vaults-core/midnight/vault-circuits.js';
import {
  refusalForSecretCopy,
  refusalForSetNonceSecret,
  refusalForStartAccountCall
} from 'vaults-core/wiring/calls-moving-nothing.js';
import { z } from 'zod';

import { vaultIsTheCompanys } from '../wiring/vault-funding-gate.js';
import { personSignedInOf } from './authed.js';
import { type CompanyVaultReads, VAULT_TX_LIMIT, vaultState } from './company-vault-reads-and-sends.js';
import { companyScopeOf } from './request-scope.js';
import { answerHeld, claimed } from './send-claims.js';

/** The routes of a vault's start, and the check the fee route asks before it pays for one of its steps. */
export function vaultStartRoutes(r: express.Router, reads: CompanyVaultReads) {
  const { deps, guard, companyOf, accountOf, NO_COMPANY, theVault, whyNotFunded, txFrom, send, HANDOVER_LIFETIME_MS } =
    reads;

  /* ---- a vault's start ---- */

  /* Each step is proved on a signer's device; only its fee is paid here. */

  /* A step sent holds its claim in the company's rows for as long as it could still land: it is released only when nothing was sent. */
  const stepKey = (key: string): string => `vault-start ${key}`;
  const startStillPending = (res: express.Response, key: string): Promise<boolean> =>
    deps.store.at(companyScopeOf(res)).read((rows) => rows.claimHeld(stepKey(key), HANDOVER_LIFETIME_MS));
  const startableFor = async (
    record: CompanyVault,
    account: SealedAccount,
    res: express.Response,
    marked: Readonly<Record<string, unknown>> = {}
  ) => {
    const company = await deps.company(account.id);
    if (company === null) {
      res.status(409).json({ nothingWasSent: true, ...marked, error: `${NO_COMPANY} Nothing was sent.` });
      return null;
    }
    const refused = await whyNotFunded(
      companyOf(res),
      record.vault,
      company.address,
      undefined,
      undefined,
      'this vault is not started from here',
      vaultIsTheCompanys
    );
    if (refused !== null && !vaultStandingIsFunded(vaultState(refused.vaultRead ?? { state: 'answered' }, refused))) {
      res.status(409).json({ nothingWasSent: true, ...marked, error: refused.why });
      return null;
    }
    return { record, account, company };
  };
  /* A first secret or a sealed copy is paid for only when the start route would send it; each refusal carries `marked`. */
  const startStepMayGo = async (
    record: CompanyVault,
    account: SealedAccount,
    kind: 'vault-secret' | 'vault-copy',
    res: express.Response,
    marked: Readonly<Record<string, unknown>> = {}
  ): Promise<boolean> => {
    if ((await startableFor(record, account, res, marked)) === null) return false;
    let start: VaultStartingLedger;
    try {
      start = deps.chain.startingLedgerOf(await deps.chain.contractState(record.vault));
    } catch (e) {
      res.status(503).json({
        nothingWasSent: true,
        ...marked,
        error: `the chain could not be read for this vault (${messageOf(e)}). Nothing was sent.`
      });
      return false;
    }
    if (
      kind === 'vault-secret' &&
      (!/^0+$/u.test(start.nonceCommitment) || (await startStillPending(res, `${record.vault}:secret`)))
    ) {
      res.status(409).json({
        nothingWasSent: true,
        ...marked,
        error:
          'this vault already holds a secret, or one is on its way, so a first one is not paid for again. Nothing was sent.'
      });
      return false;
    }
    if (kind === 'vault-copy' && start.started) {
      res.status(409).json({
        nothingWasSent: true,
        ...marked,
        error: "every sealed copy of this vault's secret is already written. Nothing was sent."
      });
      return false;
    }
    return true;
  };

  /** The vault and its company, for a vault that is the company's as the chain and the record show it now; or the refusal, sent. */
  const startable = async (req: express.Request, res: express.Response) => {
    const record = await theVault(req, res);
    if (record === null) return null;
    return startableFor(record, await accountOf(res), res);
  };

  /** Sends one step once, holding it until it could no longer land, and answers with the reference. */
  const sendStep = async (
    res: express.Response,
    key: string,
    accountId: string,
    what: string,
    bytes: Uint8Array,
    check: (tx: SubmittedTransaction) => string | null
  ) => {
    const claim = await claimed(deps.store.at(companyScopeOf(res)), stepKey(key), HANDOVER_LIFETIME_MS);
    if (claim === null) {
      answerHeld(
        res,
        `${what} was sent and the chain has not shown it yet, and the chain would refuse a second copy once the first ` +
          'lands. Nothing was sent; wait for the first, then create the vault again to carry on.'
      );
      return;
    }
    const sent = await send(res, accountId, what, 'proven-moving-nothing', bytes, check, {
      nothingSent: claim.release,
      started: claim.renewed
    });
    if (sent === null) return;
    res.json({ txRef: sent.ref, transactionHash: sent.transactionHash });
  };

  r.post('/api/accounts/:id/vaults/:vault/start/account', ...guard, async (req, res) => {
    const body = z
      .object({
        tx: z.string().min(1).max(VAULT_TX_LIMIT),
        step: z.enum(['adoption', 'secret-run']),
        call: z.enum(['approve', 'adopt', 'closeDeadProposal'])
      })
      .strict()
      .safeParse(req.body);
    if (!body.success || (body.data.step === 'secret-run' && body.data.call !== 'approve')) {
      res.status(400).json({
        nothingWasSent: true,
        error: "this is not a step of a vault's start on the company's account. Nothing was sent."
      });
      return;
    }
    const at = await startable(req, res);
    if (at === null) return;
    const { step, call } = body.data;
    /* Carrying out happens once per vault; an approval once per person. */
    const key = `${at.record.vault}:${step}:${call}${call === 'approve' ? `:${personSignedInOf(res).person}` : ''}`;
    const what =
      step === 'secret-run'
        ? "approving this vault's first secret"
        : call === 'approve'
          ? 'approving the adoption of this vault'
          : call === 'adopt'
            ? 'adopting this vault'
            : 'closing the adoption of this vault, past its time';
    await sendStep(res, key, at.account.id, what, new Uint8Array(Buffer.from(body.data.tx, 'base64')), (tx) =>
      refusalForStartAccountCall(tx, { account: at.company.address, circuit: call })
    );
  });

  r.post('/api/accounts/:id/vaults/:vault/start/secret', ...guard, async (req, res) => {
    const bytes = txFrom(req, res);
    if (bytes === null) return;
    const at = await startable(req, res);
    if (at === null) return;
    /* A first secret, and only while the vault holds none: the chain read now, never a record kept here. */
    let held: string;
    try {
      held = deps.chain.startingLedgerOf(await deps.chain.contractState(at.record.vault)).nonceCommitment;
    } catch (e) {
      res.status(503).json({
        nothingWasSent: true,
        error: `the chain could not be read for this vault (${messageOf(e)}). Nothing was sent.`
      });
      return;
    }
    if (!/^0+$/u.test(held)) {
      res.status(409).json({
        nothingWasSent: true,
        error: 'this vault already holds a secret, so a first one is not set again. Nothing was sent.'
      });
      return;
    }
    await sendStep(res, `${at.record.vault}:secret`, at.account.id, "setting this vault's first secret", bytes, (tx) =>
      refusalForSetNonceSecret(tx, { vault: at.record.vault, account: at.company.address })
    );
  });

  r.post('/api/accounts/:id/vaults/:vault/start/copy', ...guard, async (req, res) => {
    const body = z
      .object({ tx: z.string().min(1).max(VAULT_TX_LIMIT), place: z.number().int().min(0).max(1023) })
      .strict()
      .safeParse(req.body);
    if (!body.success) {
      res.status(400).json({
        nothingWasSent: true,
        error: "this is not one sealed copy of a vault's secret, by its place. Nothing was sent."
      });
      return;
    }
    const at = await startable(req, res);
    if (at === null) return;
    let started: boolean;
    try {
      started = deps.chain.startingLedgerOf(await deps.chain.contractState(at.record.vault)).started;
    } catch (e) {
      res.status(503).json({
        nothingWasSent: true,
        error: `the chain could not be read for this vault (${messageOf(e)}). Nothing was sent.`
      });
      return;
    }
    if (started) {
      res.status(409).json({
        nothingWasSent: true,
        error: "every sealed copy of this vault's secret is already written. Nothing was sent."
      });
      return;
    }
    await sendStep(
      res,
      `${at.record.vault}:copy:${body.data.place}`,
      at.account.id,
      "writing a sealed copy of this vault's secret",
      new Uint8Array(Buffer.from(body.data.tx, 'base64')),
      (tx) => refusalForSecretCopy(tx, { vault: at.record.vault })
    );
  });

  return { startStepMayGo };
}
