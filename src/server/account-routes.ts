import type express from 'express';
import { readCompanyLabel } from 'midnight-identity/profile/company-label';
import { HEX64 } from 'vaults-core/core/crypto.js';
import { saysNothingWasSent } from 'vaults-core/core/jobs.js';
import type { Ledger } from 'vaults-core/core/ledger.js';
import { decideList, type ListVerdict, type Marked, type WiringName } from 'vaults-core/core/provenance.js';
import { isRole, type Role } from 'vaults-core/core/roles.js';
import { messageOf, nameOf } from 'vaults-core/core/what-was-thrown.js';
import { feeAnswerCodeOf } from 'vaults-core/midnight/sponsor.js';
import { z } from 'zod';

import { type AccountService, CompanyLabelTaken, NotACompanyLabel } from '../core/account-service.js';
import { companyForSession, NoCompanyAddress } from '../core/company-address.js';
import type { IdentityService } from '../core/identity.js';
import type { PostgresStore } from '../db/postgres-store.js';
import { companyAccessIn, type CompanyWriteScopeOf } from '../db/scopes.js';
import type { PostgresCompanyRecords } from '../db/vault-records.js';
import { personSignedInOf, signedInOf, userSignedInOf } from './authed.js';
import { aCompanyCreatedOnTheLedger } from './company-made-on-the-device.js';
import { withoutReaders } from './readers-route.js';
import { appendRefusal } from './refusal-log.js';
import { companyScopeOf, readHere } from './request-scope.js';
import { credentialOf } from './session-cookie.js';

/** What the account routes are built from: the store, the account and identity services, the ledger, and the server's gates. */
export interface AccountRouteParts {
  readonly store: Pick<PostgresStore, 'at' | 'accountAwaited' | 'makeCompany'>;
  readonly accounts: AccountService;
  readonly identity: IdentityService;
  readonly ledger: Pick<Ledger, 'wiring' | 'takesCompaniesFromTheirFoundingSigner' | 'submitProven'>;
  /** The wiring the deployment selected: lists are judged by the ledger that wrote what they hold. */
  readonly chosen: { readonly name: WiringName };
  readonly companyRecordStore: Pick<PostgresCompanyRecords, 'under'>;
  readonly authed: express.RequestHandler;
  readonly member: express.RequestHandler;
  readonly wrap: (fn: express.RequestHandler) => express.RequestHandler;
}

/** Mounts the routes that list, read, create and unlock a person's companies, and read their rounds, runs and ledger status. */
export function accountRoutes(app: express.Express, parts: AccountRouteParts): void {
  const { store, accounts, identity, ledger, chosen, companyRecordStore, authed, member, wrap } = parts;

  /*
   * Every list of accounts, rounds or runs goes through here, so a record that never reached a chain is told apart before a
   * screen says the money is there. The rule is `decideList`, shared with the in-process build.
   */
  const answerList = <T extends Marked>(res: express.Response, rows: readonly T[]): void => {
    const verdict: ListVerdict<T> = decideList(chosen.name, rows);
    if (verdict.listed) {
      res.json(verdict.rows);
      return;
    }
    res.status(409).json({ error: verdict.message, code: verdict.refusal, counts: verdict.counts });
  };

  // Scoped to the caller: the list endpoint, not a directory of the estate.
  /* A company as served: its account record and its newest roster, sealed as filed; the readers the gate keeps are left out. */
  const withRoster = async <T extends { id: string }>(rec: T, scope: CompanyWriteScopeOf) => ({
    ...withoutReaders(rec),
    roster: await store.at(scope).read((rows) => rows.newestRoster())
  });

  /* The companies a person sits in, oldest first, each read under the scope its check makes: as a member, or as awaited. */
  const companiesOf = async (res: express.Response) => {
    const signed = signedInOf(res);
    if (signed === null) throw new Error("this route lists a person's companies only after the sign-in check.");
    const out = [];
    for (const company of new Set(signed.membership.filter((m) => m.seat !== 'reader').map((m) => m.company))) {
      const access = companyAccessIn(signed, company);
      const held =
        access.seat === 'member'
          ? await store.at(access.scope).read(async (rows) => {
              const account = await rows.getAccount();
              return account === null ? null : { account, roster: await rows.newestRoster() };
            })
          : await store.accountAwaited(signed, company);
      if (held !== null) out.push({ ...withoutReaders(held.account), roster: held.roster });
    }
    return out;
  };

  /* An account leaves sealed: this process does not hold the key, so no route here can name the company. */
  app.get(
    '/api/me',
    authed,
    wrap(async (req, res) => {
      const u = userSignedInOf(res);
      /* The sign-in answer carries a list, so it is held to the list rule and refuses as the list route does, in the same words. */
      const verdict = decideList(chosen.name, await companiesOf(res));
      if (!verdict.listed) {
        res.status(409).json({ error: verdict.message, code: verdict.refusal, counts: verdict.counts });
        return;
      }
      res.json({
        user: { id: u.id, email: u.email, name: u.name },
        accounts: verdict.rows
      });
    })
  );

  app.post(
    '/api/accounts',
    authed,
    wrap(async (req, res) => {
      /* On a chain this service makes nothing for a company: it checks and records what the founding signer's device sealed. */
      const onTheLedger = await aCompanyCreatedOnTheLedger(
        { store, ledger, records: companyRecordStore },
        () => identity.signIn(credentialOf(req.headers).token),
        req.body
      );
      if (onTheLedger !== null) {
        res.status(onTheLedger.status).json(onTheLedger.body);
        return;
      }
      const body = z
        .object({
          name: z.string().min(1),
          signers: z
            .array(
              z.object({
                name: z.string().min(1),
                role: z.custom<Role>(isRole)
              })
            )
            .min(1),
          threshold: z.number().int().min(1),
          /* Every signer's keys are derived from the label the founding wallet drew, so it is required and never made up here. */
          companyLabel: z.string(),
          /* Recorded before any deploy exists, so the deploy is read against a key recorded first, never one it carries itself. */
          foundingKey: z
            .object({ tag: z.literal('schnorr'), value: z.string().regex(HEX64) })
            .strict()
            .optional(),
          /* The account's constructor commitment the deploy is read against, sent with the key it is held by. */
          start: z
            .object({ payKeyCommitment: z.string().regex(HEX64) })
            .strict()
            .optional()
        })
        .refine((b) => (b.foundingKey === undefined) === (b.start === undefined))
        .parse(req.body);
      /* A company made on a device is refused by name on the simulated ledger, rather than dropped and a second one made here. */
      if (typeof req.body === 'object' && req.body !== null && 'founding' in req.body) {
        res.status(409).json({
          code: 'made-here-on-the-simulated-ledger',
          error:
            'the simulated ledger makes its companies on this service, and a company made on a device is refused. Nothing was created.'
        });
        return;
      }
      /* A person may found many companies, so a second one is not refused. The creator takes the first seat, or nobody could open it. */
      const signers = body.signers.map((s, i) => ({ ...s, userId: i === 0 ? personSignedInOf(res).person : null }));
      const label = readCompanyLabel(body.companyLabel);
      if (label === null) {
        res.status(400).json({ error: new NotACompanyLabel().message, code: 'not-a-company-label' });
        return;
      }
      try {
        const created = await accounts.create(body.name, signers, body.threshold, undefined, label);
        const { foundingKey, start } = body;
        if (foundingKey !== undefined && start !== undefined) {
          /* What the account must be deployed from, recorded before the founding signer's device builds the deploy. */
          const leaf = created.account.signers[0]?.leafCommitment ?? null;
          if (
            leaf === null ||
            !(await store.at(created.scope).write((ops) =>
              ops.recordAccountOpening({
                accountId: created.account.id,
                foundingKey,
                foundingLeaf: String(leaf).toLowerCase(),
                companyLabel: label,
                ...start
              })
            ))
          ) {
            throw new Error(
              "what this company's account must be created from could not be recorded, so it cannot be created."
            );
          }
        }
        res.json({ account: created.account, viewingKey: created.viewingKey, secrets: created.secrets });
      } catch (e) {
        if (e instanceof CompanyLabelTaken) {
          res.status(409).json({ error: e.message, code: 'company-label-taken' });
          return;
        }
        throw e;
      }
    })
  );

  app.get(
    '/api/accounts',
    authed,
    wrap(async (req, res) => {
      answerList(res, await companiesOf(res));
    })
  );

  app.get(
    '/api/accounts/:id',
    authed,
    member,
    wrap(async (req, res) => {
      const scope = companyScopeOf(res);
      res.json(await withRoster(await accounts.require(scope), scope));
    })
  );

  app.get(
    '/api/accounts/:id/proposals',
    authed,
    member,
    wrap(async (req, res) => {
      answerList(res, await readHere(store, res, (rows) => rows.listProposals()));
    })
  );

  /*
   * Sends a transaction a signer's device proved. `nothingWasSent: true` is a refusal before any submission, final;
   * `false` is a failed submission that may have landed, which the device must not report as nothing sent.
   */
  app.post('/api/accounts/:id/proven', authed, member, async (req, res) => {
    /* Held under the body limit above, so a refusal here is this route's and not the parser's. */
    const body = z.object({ tx: z.string().min(1).max(1_000_000) }).safeParse(req.body);
    if (!body.success) {
      res.status(400).json({
        nothingWasSent: true,
        error: 'this request carries no proven transaction to send. Nothing was sent.'
      });
      return;
    }
    if (typeof ledger.submitProven !== 'function') {
      res.status(503).json({
        nothingWasSent: true,
        error: 'this deployment does not send transactions proved on a device, so nothing was sent.'
      });
      return;
    }
    try {
      const ref = await ledger.submitProven(String(req.params.id), new Uint8Array(Buffer.from(body.data.tx, 'base64')));
      res.json({ txRef: ref.ref });
    } catch (e: unknown) {
      const nothing = saysNothingWasSent(e);
      const reason = messageOf(e);
      /* A fee payer's code rides only on a nothing-sent answer: a 502 may have landed. */
      const code = nothing ? feeAnswerCodeOf(e) : null;
      appendRefusal(req.method, req.originalUrl, nothing ? 422 : 502, nameOf(e), reason);
      res.status(nothing ? 422 : 502).json({ nothingWasSent: nothing, error: reason, ...(code ? { code } : {}) });
    }
  });

  /* The chain's own view of the open proposal and its approvals, apart from our records: answering from the database offers a button the chain rejects. */
  app.get(
    '/api/accounts/:id/ledger',
    authed,
    member,
    wrap(async (req, res) => {
      res.json(await accounts.ledgerStatus(String(req.params.id)));
    })
  );

  /**
   * Which company this sign-in may ask a wallet to open: its label and account address, both public, looked up from the
   * company's own record. Never read the body here: it is where a claim would go. No key passes through.
   */
  app.post(
    '/api/accounts/:id/unlock',
    authed,
    member,
    wrap(async (req, res) => {
      try {
        const { label, account } = await companyForSession(store, companyScopeOf(res));
        res.json({ company: label, account });
      } catch (e) {
        if (e instanceof NoCompanyAddress) {
          /* Not-yours is the same 404 `member` gives, for the same reason. */
          res.status(e.code === 'company-not-yours' ? 404 : 409).json({ error: e.message, code: e.code });
          return;
        }
        throw e;
      }
    })
  );

  app.get(
    '/api/accounts/:id/runs',
    authed,
    member,
    wrap(async (req, res) => {
      answerList(res, await readHere(store, res, (rows) => rows.listRuns()));
    })
  );
}
