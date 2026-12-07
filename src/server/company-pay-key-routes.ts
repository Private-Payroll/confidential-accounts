import type express from 'express';
import { z } from 'zod';

import type { CompanyCreationState } from '../core/company-founding.js';
import type { Hex } from '../core/crypto.js';
import type { Ledger } from '../core/ledger.js';
import { proposalFilingRefusal, type SignedProposalFiling } from '../core/proposal-filing.js';
import type { AccountDeploy, SealedAccount, SealedProposal } from '../core/types.js';
import type { CompanyWritesAt } from '../db/company-at.js';
import { type PostgresStore, VersionMoved } from '../db/postgres-store.js';
import type { CompanyWriteScopeOf } from '../db/scopes.js';
import type { CompanyRecordsUnder } from '../midnight/sealed-record-wire.js';
import { refusalForPayKeyCall } from '../wiring/vault-submission.js';
import { HEX_64, secretCarried } from './company-made-on-the-device.js';
import { isProposalFiling } from './filings-checked.js';
import { companyScopeOf } from './request-scope.js';
import { type Answer, answerHeld, answerOnceReleased, type Claim, claimed } from './send-claims.js';

const HEX64 = /^[0-9a-f]{64}$/u;
const TX_LIMIT = 1_000_000;

/** What the pay-record key's routes read of the service: the company's recorded deploy, its proposals and its first state. */
export interface PayKeyDeps {
  readonly store: Pick<PostgresStore, 'at'>;
  readonly ledger: Pick<Ledger, 'wiring'>;
  /** The company's sealed records: the founding seat is read from the signature on the company's first state. */
  readonly records: { under(scope: CompanyWriteScopeOf): Pick<CompanyRecordsUnder, 'get'> };
  /** A proposal's identity on the chain, from its payload and its salt, for no vault. */
  readonly proposalIdOf: (payload: Hex, salt: Hex) => Hex;
}

/** What the creation routes share with the pay-record key's: their gate, the company named in the path, where its creation stands, and the one send. */
export interface CreationSteps {
  readonly guard: express.RequestHandler[];
  readonly accountOf: (company: CompanyWritesAt) => Promise<SealedAccount>;
  readonly standingOf: (company: CompanyWritesAt, record: AccountDeploy | null) => Promise<CompanyCreationState>;
  readonly send: (
    answer: Answer,
    accountId: string,
    what: string,
    bytes: Uint8Array,
    check: (tx: unknown) => string | null | Promise<string | null>,
    after?: string,
    started?: () => Promise<void>
  ) => Promise<{ ref: string } | null>;
}

/** Mounts the routes that commit a company's finished account to its pay-record key, on the router the creation routes are on. */
export function payKeyRoutes(r: express.Router, deps: PayKeyDeps, steps: CreationSteps): void {
  const { guard, accountOf, standingOf, send } = steps;

  /*
   * The pay-record key, committed and sealed from signers' devices: raised with its record by the founding signer, approved
   * by any. Each is read as exactly one call of that circuit, moving nothing, and sent one at a time.
   */
  const payKeyOwed = async (
    res: express.Response,
    account: SealedAccount,
    nothing: string
  ): Promise<AccountDeploy | null> => {
    const company = deps.store.at(companyScopeOf(res));
    const recorded = await company.read((rows) => rows.getAccountDeploy());
    const standing = await standingOf(company, recorded);
    if (recorded === null || standing !== 'pay-key-owed') {
      res.status(409).json({
        nothingWasSent: true,
        state: standing,
        error:
          standing === 'finished'
            ? `this company's account is already committed to its pay-record key. ${nothing}`
            : `this company's account is not finished yet, so its pay-record key cannot be committed. ${nothing}`
      });
      return null;
    }
    return recorded;
  };
  const PAY_KEY_WHAT: Readonly<Record<'propose' | 'approve' | 'sealPayKey', string>> = {
    propose: 'raising the proposal that commits the company to its pay-record key',
    approve: 'approving the proposal that commits the company to its pay-record key',
    sealPayKey: "sealing the company's pay-record key to the signer carrying it out"
  };
  /**
   * Sends one step of committing the key, one at a time per step: its reference, or null once answered; `nothing` is said
   * with a refusal. `within`, a claim the caller holds around the step, is released before any answer the step writes.
   */
  const sendStep = async (
    res: express.Response,
    account: string,
    recorded: AccountDeploy,
    call: 'propose' | 'approve' | 'sealPayKey',
    tx: string,
    nothing: string,
    within?: Pick<Claim, 'release'>
  ): Promise<{ ref: string } | null> => {
    const claim = await claimed(deps.store.at(companyScopeOf(res)), `pay-key ${call}`);
    if (claim === null) {
      await within?.release();
      answerHeld(res, `this step is being sent right now by another request. ${nothing}`);
      return null;
    }
    try {
      return await send(
        answerOnceReleased(res, {
          release: async () => {
            await claim.release();
            await within?.release();
          }
        }),
        account,
        PAY_KEY_WHAT[call],
        new Uint8Array(Buffer.from(tx, 'base64')),
        (read) => refusalForPayKeyCall(read, { account: recorded.address, circuit: call }),
        call === 'propose' ? nothing : undefined,
        claim.renewed
      );
    } finally {
      await claim.release();
    }
  };
  /** The founding seat's signing public key, read from the company's first state as filed; null when this service holds none. */
  const foundingSignerKeyOf = async (res: express.Response): Promise<string | null> => {
    const state = await deps.records.under(companyScopeOf(res)).get('state', '0');
    const key = state?.filedBy?.publicKey;
    return typeof key === 'string' && HEX64.test(key.toLowerCase()) ? key.toLowerCase() : null;
  };

  /** Why a signed proposal is not one this company can write down as its pay-record key's proposal, or null: the first reason that holds. */
  const filingRefusalOf = (filing: SignedProposalFiling, founding: string | null, salt: string): string | null => {
    return filing.pays !== undefined
      ? "the pay-record key's proposal pays nothing, and this one says it does"
      : founding === null
        ? 'this service holds no first state of this company, so it cannot tell its founding seat'
        : filing.filedBy.publicKey.toLowerCase() !== founding
          ? 'this proposal is not signed by the seat that founded this company'
          : deps.proposalIdOf(filing.digest, salt.toLowerCase() as Hex).toLowerCase() !== filing.chainId.toLowerCase()
            ? "this proposal's identity on the chain is not the one its payload and its salt make"
            : null;
  };

  /** Keeps the proposal's record once per identity: its name, and the record held before, or undefined once answered. */
  const keepTheRecord = async (
    company: CompanyWritesAt,
    answer: Answer,
    account: SealedAccount,
    filing: SignedProposalFiling,
    founding: string | null,
    body: { data: { tx?: string } },
    NOTHING: string
  ): Promise<{ id: string; already: SealedProposal | undefined } | undefined> => {
    const chainId = filing.chainId.toLowerCase();
    const already = (await company.read((rows) => rows.listProposals())).find(
      (p) => p.chainId.toLowerCase() === chainId
    );
    let id: string;
    if (already !== undefined) {
      if (
        already.filedBy?.publicKey.toLowerCase() !== founding ||
        proposalFilingRefusal(account.id, already) !== null
      ) {
        await answer(409, {
          nothingWasSent: true,
          error: `this company holds another record under this proposal's identity on the chain. ${NOTHING}`
        });
        return;
      }
      /* A raise under an earlier record must carry that record's deadline, or it could land after a withdrawal judged by the record. */
      if (body.data.tx !== undefined && already.createdAt !== filing.createdAt) {
        await answer(409, {
          nothingWasSent: true,
          code: 'raise-under-its-record',
          record: {
            id: already.id,
            digest: already.digest,
            chainId: already.chainId,
            keyEpoch: already.keyEpoch,
            createdAt: already.createdAt,
            sealed: already.sealed,
            filedBy: already.filedBy,
            ...(already.pays === undefined ? {} : { pays: already.pays })
          },
          error:
            `this proposal was written down already, at ${already.createdAt}, and a raise sent under it must carry the time ` +
            `that record says it may reach the chain by. Build the raise again from the record returned here. ${NOTHING}`
        });
        return;
      }
      id = already.id;
    } else {
      const kept = await company
        .write((ops) =>
          ops.putProposal(
            {
              id: filing.id,
              accountId: account.id,
              status: 'open',
              createdAt: filing.createdAt,
              digest: filing.digest,
              chainId: filing.chainId,
              approvalCount: 0,
              keyEpoch: filing.keyEpoch,
              sealed: filing.sealed,
              filedBy: { publicKey: filing.filedBy.publicKey, signature: filing.filedBy.signature },
              wiring: deps.ledger.wiring
            },
            0
          )
        )
        .then(
          () => true,
          (e: unknown) => {
            if (e instanceof VersionMoved) return false;
            throw e;
          }
        );
      if (!kept) {
        await answer(409, {
          nothingWasSent: true,
          error: `a proposal by this name is already written down. ${NOTHING}`
        });
        return;
      }
      id = filing.id;
    }
    return { id, already };
  };

  /*
   * The pay-record key's proposal, kept as the founding seat signed it and nothing in the clear, once per identity; the same
   * one again is answered with the record held. With `tx`, its raise is sent only once the record is kept.
   */
  r.post('/api/accounts/:id/creation/pay-key/proposal', ...guard, async (req, res) => {
    const NOTHING = 'Nothing was written down or sent.';
    const secret = secretCarried(req.body);
    if (secret !== null) {
      res.status(400).json({
        nothingWasSent: true,
        code: 'a-secret-was-sent',
        error: `this proposal carries "${secret}", which never leaves the founding signer's device, so it was refused. Treat what was sent as disclosed. ${NOTHING}`
      });
      return;
    }
    const body = z
      .object({ proposal: z.unknown(), proposalSalt: HEX_64, tx: z.string().min(1).max(TX_LIMIT).optional() })
      .strict()
      .safeParse(req.body);
    if (!body.success) {
      res
        .status(400)
        .json({ nothingWasSent: true, error: `this is not the pay-record key's proposal to write down. ${NOTHING}` });
      return;
    }
    const company = deps.store.at(companyScopeOf(res));
    const account = await accountOf(company);
    const recorded = await payKeyOwed(res, account, NOTHING);
    if (recorded === null) return;
    const filing = body.data.proposal;
    const founding = await foundingSignerKeyOf(res);
    if (!isProposalFiling(account.id, filing)) {
      res.status(422).json({
        nothingWasSent: true,
        error: `this is not a proposal this company can write down: ${proposalFilingRefusal(account.id, filing)}. ${NOTHING}`
      });
      return;
    }
    const refusal = filingRefusalOf(filing, founding, body.data.proposalSalt);
    if (refusal !== null) {
      res.status(422).json({ nothingWasSent: true, error: `${refusal}. ${NOTHING}` });
      return;
    }
    const claim = await claimed(company, 'pay-key proposal');
    if (claim === null) {
      answerHeld(
        res,
        `this company's pay-record key's proposal is being written down right now by another request. ${NOTHING}`
      );
      return;
    }
    const answer = answerOnceReleased(res, claim);
    try {
      const kept = await keepTheRecord(company, answer, account, filing, founding, body, NOTHING);
      if (kept === undefined) return;
      const { id, already } = kept;
      const status = already === undefined ? 201 : 200;
      if (body.data.tx === undefined) {
        await answer(status, { proposal: { id } });
        return;
      }
      /* The record is kept above, before the raise is handed to the chain: a raise this service sends always has one. */
      const sent = await sendStep(
        res,
        account.id,
        recorded,
        'propose',
        body.data.tx,
        'It is written down, and its raise was not sent.',
        claim
      );
      if (sent === null) return;
      await answer(status, { proposal: { id }, txRef: sent.ref });
    } finally {
      await claim.release();
    }
  });

  r.post('/api/accounts/:id/creation/pay-key', ...guard, async (req, res) => {
    const body = z
      .object({
        call: z.enum(['propose', 'approve', 'sealPayKey']),
        tx: z.string().min(1).max(TX_LIMIT)
      })
      .strict()
      .safeParse(req.body);
    if (!body.success) {
      res.status(400).json({
        nothingWasSent: true,
        error: 'this is not a step of committing the company to its pay-record key. Nothing was sent.'
      });
      return;
    }
    if (body.data.call === 'propose') {
      res.status(409).json({
        nothingWasSent: true,
        code: 'raised-with-its-record',
        error:
          'the proposal that commits the company to its pay-record key is raised only together with its record, which ' +
          "this service writes down first, so every signer's page lists it and any signer can approve it. Finish the " +
          'company again from its page. Nothing was sent.'
      });
      return;
    }
    const account = await accountOf(deps.store.at(companyScopeOf(res)));
    const recorded = await payKeyOwed(res, account, 'Nothing was sent.');
    if (recorded === null) return;
    const sent = await sendStep(res, account.id, recorded, body.data.call, body.data.tx, 'Nothing was sent.');
    if (sent === null) return;
    res.json({ txRef: sent.ref });
  });
}
