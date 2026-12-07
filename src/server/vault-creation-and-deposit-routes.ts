/** A vault created, handed over, read and paid into, behind the gate. */
import type { SignatureVerifyingKey } from '@midnightntwrk/ledger-v9';
import type express from 'express';
import { z } from 'zod';

import type { Hex } from '../core/crypto.js';
import { messageOf } from '../core/what-was-thrown.js';
import { PublicBalanceUnreadable, publicHoldingsOf } from '../midnight/public-balance.js';
import {
  type ContractAnswer,
  readVaultDeploy,
  refusalForDeposit,
  refusalForHandover,
  refusalForPublicDeposit
} from '../wiring/vault-submission.js';
import {
  type AccountNotReady,
  type CompanyVaultReads,
  toBase64,
  VAULT_TX_LIMIT,
  vaultState
} from './company-vault-reads-and-sends.js';

/* An input's owner read as the key it must be; anything else is thrown, and the deposit check refuses what it cannot read. */
const isAVerifyingKey = (owner: unknown): owner is SignatureVerifyingKey =>
  typeof owner === 'object' &&
  owner !== null &&
  'tag' in owner &&
  typeof owner.tag === 'string' &&
  'value' in owner &&
  typeof owner.value === 'string';

/** The public address of an input's owner, by the ledger's own derivation. */
const ownersAddress = async (): Promise<(owner: unknown) => string> => {
  const { addressFromKey } = await import('@midnightntwrk/ledger-v9');
  return (owner) => {
    if (!isAVerifyingKey(owner)) throw new Error("this input's owner is not a signature verifying key");
    return addressFromKey(owner);
  };
};

/** The routes that create, hand over, read and pay into a company's vaults. */
export function vaultCreationAndDepositRoutes(r: express.Router, reads: CompanyVaultReads): void {
  const {
    deps,
    now,
    guard,
    companyOf,
    accountOf,
    NO_COMPANY,
    accountCommittee,
    theVault,
    authorityOf,
    accountFactsOf,
    whyNotFunded,
    fundable,
    txFrom,
    send
  } = reads;
  /* ---- keys ---- */

  /* A signer's vault keys are offered, and folded into the roster, through `signerRoutes`. */

  /*
   * The committee holding the account on the chain and the readers, with nobody's name on either: a device checks the
   * readers against its own roster, never by the committee.
   */
  r.get('/api/accounts/:id/vault-keys', ...guard, async (_req, res) => {
    const account = await accountOf(res);
    const { company, committee, why } = await accountCommittee(account);
    const index = await companyOf(res).read((rows) => rows.getVaultKeyIndex());
    const readers = index !== null && company !== null && index.signerCount === company.seats ? [...index.readers] : [];
    res.json({ committee, why, readers });
  });

  /* ---- vaults ---- */

  r.get('/api/accounts/:id/vaults', ...guard, async (_req, res) => {
    const account = await accountOf(res);
    const company = await deps.company(account.id);
    const out = [];
    const at = companyOf(res);
    const accountFacts = company === null ? undefined : await accountFactsOf(at, company.address);
    for (const v of await at.read((rows) => rows.listCompanyVaults())) {
      const refused: {
        why: string;
        heldByOthers: boolean;
        accountNotReady?: AccountNotReady;
        notStarted?: true;
        vaultRead?: ContractAnswer;
      } | null =
        company === null
          ? { why: NO_COMPANY, heldByOthers: false, accountNotReady: 'unknown' }
          : await whyNotFunded(at, v.vault, company.address, undefined, accountFacts);
      out.push({
        vault: v.vault,
        deployedAt: v.deployedAt,
        /* Where the vault stands, from the read the gate was given. */
        state: vaultState(refused?.vaultRead ?? { state: 'answered' }, refused),
        why: refused?.why ?? null
      });
    }
    res.json({ rows: out });
  });

  r.post('/api/accounts/:id/vaults', ...guard, async (req, res) => {
    const bytes = txFrom(req, res);
    if (bytes === null) return;
    const account = await accountOf(res);
    const { company, committee, why } = await accountCommittee(account);
    if (company === null || committee === null) {
      res.status(409).json({ nothingWasSent: true, error: `${why} Nothing was sent.` });
      return;
    }
    /* No vault before the account runs every circuit of this build: it would be pinned to rules nobody here has read. */
    const accountNow = await accountFactsOf(companyOf(res), company.address);
    if (!accountNow.bornHeld) {
      res.status(409).json({
        nothingWasSent: true,
        error:
          "this company's account was not created held by its committee from its first transaction, so no vault is " +
          'made for it: money put into a vault pays out on this account. Nothing was sent.'
      });
      return;
    }
    if (accountNow.circuits !== null) {
      res.status(409).json({
        nothingWasSent: true,
        error:
          "this company's account is not finished being created yet, so no vault is made for it. Finish creating " +
          'the company first. Nothing was sent.'
      });
      return;
    }
    const verifierKeys = await deps.verifierKeys();
    let vault: Hex | null = null;
    /* Recorded whenever a submission was attempted, including one that may have landed,
     * because a vault nobody recorded is one nobody would ever hand over. */
    const record = async (ref: string): Promise<void> => {
      const made = vault;
      if (made === null) return;
      /* Born held: the reader above read the deploy as held from its first transaction by exactly the committee holding the
       * company's account on the chain. The deploy's bytes are not kept: nothing reads them, and the chain holds the vault. */
      await companyOf(res).write((ops) =>
        ops.putCompanyVault(
          {
            accountId: account.id,
            vault: made,
            deployedAt: now().toISOString(),
            deployRef: ref,
            intended: { committee: committee.committee.map((k) => ({ ...k })), threshold: committee.threshold },
            bornHeld: true
          },
          0
        )
      );
    };
    const sent = await send(
      res,
      account.id,
      'deploying a vault',
      'proven-moving-nothing',
      bytes,
      async (tx) => {
        const verdict = readVaultDeploy(tx, {
          account: company.address,
          holders: committee,
          verifierKeys,
          startingLedgerOf: deps.chain.startingLedgerOf
        });
        if ('refusal' in verdict) return verdict.refusal;
        vault = verdict.vault as Hex;
        if ((await deps.store.ownerOfAddress(vault))?.kind === 'vault')
          return 'a vault at that address is already recorded. Nothing was sent.';
        return null;
      },
      { mayHaveLanded: () => record('unknown') }
    );
    if (sent === null) return;
    await record(sent.ref);
    res.status(201).json({ vault, txRef: sent.ref, state: 'deploy-sent' });
  });

  r.post('/api/accounts/:id/vaults/:vault/handover', ...guard, async (req, res) => {
    const record = await theVault(req, res);
    if (record === null) return;
    const bytes = txFrom(req, res);
    if (bytes === null) return;
    const account = await accountOf(res);
    /* The vault is handed to the committee holding the company's account on the chain now, and to nothing else. */
    const { committee, why } = await accountCommittee(account);
    if (committee === null) {
      res.status(409).json({ nothingWasSent: true, error: `${why} Nothing was sent.` });
      return;
    }
    const read = await authorityOf(record.vault);
    if (read.state !== 'read') {
      res.status(503).json({
        nothingWasSent: true,
        error: `the chain could not be asked who holds this vault (${read.why}). Nothing was sent.`
      });
      return;
    }
    const sent = await send(
      res,
      account.id,
      "handing a vault to the company's committee",
      'proven-moving-nothing',
      bytes,
      (tx) => refusalForHandover(tx, { vault: record.vault, to: committee, onChain: read.authority })
    );
    if (sent === null) return;
    res.json({ txRef: sent.ref, state: 'handover-sent' });
  });

  /* Nobody who holds a contract is read here; whether money may move is the device's to answer and the gate's to refuse. */
  r.get('/api/accounts/:id/vaults/:vault/chain', ...guard, async (req, res) => {
    const record = await theVault(req, res);
    if (record === null) return;
    let state: unknown;
    try {
      state = await deps.chain.contractState(record.vault);
    } catch (e) {
      res.status(503).json({ error: `the chain could not be read for this vault: ${messageOf(e)}` });
      return;
    }
    if (state === null || state === undefined) {
      res.json({ vault: record.vault, onChain: false });
      return;
    }
    /* Whether the vault is started: adopted, its first secret approved and every sealed copy written. */
    let started = false;
    try {
      started = deps.chain.startingLedgerOf(state).started;
    } catch {
      /* a state that is not a vault's is not started */
    }
    /* Whether the notes were read off a ledger of this build's shape: a device compares its own record only when they were. */
    let notesFromThisBuild = false;
    let notesWhy: string | undefined;
    if (deps.chain.ledgerIsThisBuilds === undefined) {
      notesWhy =
        'this service is not set up to check how a vault is laid out, so it does not vouch for which notes ' +
        'the vault holds. Whoever runs the service turns that check on';
    } else {
      try {
        await deps.chain.ledgerIsThisBuilds(state);
        notesFromThisBuild = true;
      } catch (e) {
        notesWhy = messageOf(e);
      }
    }
    let everCreated: string[];
    try {
      everCreated = [...(await deps.chain.everCreated(record.vault))];
    } catch (e) {
      res.status(503).json({
        error: `the vault's history could not be read in full: ${messageOf(e)}`
      });
      return;
    }
    /*
     * The vault's public money, off the same state, read here because the page does not carry the ledger: a balance not
     * read is said in words, never sent as an empty list, which would mean the vault holds none.
     */
    let publicBalances: { token: string; amount: string }[] | undefined;
    let publicBalancesWhy: string | undefined;
    try {
      publicBalances = publicHoldingsOf(state).map((h) => ({ token: h.token, amount: h.amount.toString() }));
    } catch (e) {
      /* Only the reader's own refusal is passed on in its words; anything else is said plainly. */
      publicBalancesWhy =
        e instanceof PublicBalanceUnreadable
          ? e.message
          : 'this service could not read what the vault holds in public money';
    }
    res.json({
      vault: record.vault,
      onChain: true,
      state: toBase64(deps.chain.serialize(state)),
      ...(publicBalances === undefined ? { publicBalancesWhy } : { publicBalances }),
      notes: deps.chain.notesOf(state),
      notesFromThisBuild,
      ...(notesWhy === undefined ? {} : { notesWhy }),
      everCreated,
      started
    });
  });

  r.post('/api/accounts/:id/vaults/:vault/deposit', ...guard, async (req, res) => {
    const record = await theVault(req, res);
    if (record === null) return;
    const bytes = txFrom(req, res);
    if (bytes === null) return;
    const gated = await fundable(res, record);
    if (gated === null) return;
    const { account } = gated;
    const sent = await send(res, account.id, 'a deposit into a vault', 'finished-by-the-depositor', bytes, (tx) =>
      refusalForDeposit(tx, { vault: record.vault })
    );
    if (sent === null) return;
    res.json({ txRef: sent.ref, transactionHash: sent.transactionHash });
  });

  /*
   * A public deposit behind the same gate as a private one: only the transaction is taken, refused unless it puts exactly
   * one public token, a positive amount, into this vault from the depositor's own public money.
   */
  r.post('/api/accounts/:id/vaults/:vault/public-deposit', ...guard, async (req, res) => {
    const record = await theVault(req, res);
    if (record === null) return;
    const asked = z
      .object({ tx: z.string().min(1).max(VAULT_TX_LIMIT) })
      .strict()
      .safeParse(req.body);
    if (!asked.success) {
      res.status(400).json({
        nothingWasSent: true,
        error:
          "this request does not carry the public deposit's transaction and nothing else. Nothing was sent and no " +
          'money moved. Reload the page and try again; if it happens again, the service needs attention.'
      });
      return;
    }
    const bytes = new Uint8Array(Buffer.from(asked.data.tx, 'base64'));
    const gated = await fundable(res, record);
    if (gated === null) return;
    const { account } = gated;
    const sent = await send(
      res,
      account.id,
      'a public deposit into a vault',
      'finished-by-the-depositor',
      bytes,
      async (tx) =>
        refusalForPublicDeposit(tx, {
          vault: record.vault,
          addressOf: await ownersAddress()
        })
    );
    if (sent === null) return;
    res.json({ txRef: sent.ref, transactionHash: sent.transactionHash });
  });
}
