/** The route that sends a finished company's founding seal: the founding seat's one `sealToSeat` call. */
import type express from 'express';
import type { CompanyCreationState } from 'vaults-core/core/company-founding.js';
import type { AccountDeploy, SealedAccount } from 'vaults-core/core/types.js';
import type { SubmittedTransaction } from 'vaults-core/midnight/account-deploy.js';
import { refusalForFoundingSeal } from 'vaults-core/wiring/calls-moving-nothing.js';
import { z } from 'zod';

import type { CompanyWritesAt } from '../db/company-at.js';
import type { PostgresStore } from '../db/postgres-store.js';
import { companyScopeOf } from './request-scope.js';
import { type Answer, answerHeld, answerOnceReleased, claimed } from './send-claims.js';

const TX_LIMIT = 1_000_000;
const NOTHING = 'Nothing was sent.';

/** What the creation routes share with the founding seal's: their gate, the company named in the path, where its creation stands, and the one send. */
export interface CreationSteps {
  readonly guard: express.RequestHandler[];
  readonly accountOf: (company: CompanyWritesAt) => Promise<SealedAccount>;
  readonly standingOf: (company: CompanyWritesAt, record: AccountDeploy | null) => Promise<CompanyCreationState>;
  readonly send: (
    answer: Answer,
    accountId: string,
    what: string,
    bytes: Uint8Array,
    check: (tx: SubmittedTransaction) => string | null | Promise<string | null>,
    after?: string,
    started?: () => Promise<void>
  ) => Promise<{ ref: string } | null>;
}

/** The recorded deploy while every later step is on the chain and the founding seal is not; null once refused. */
const sealOwed = async (
  store: Pick<PostgresStore, 'at'>,
  standingOf: CreationSteps['standingOf'],
  res: express.Response
): Promise<AccountDeploy | null> => {
  const company = store.at(companyScopeOf(res));
  const recorded = await company.read((rows) => rows.getAccountDeploy());
  const standing = await standingOf(company, recorded);
  if (recorded === null || standing !== 'pay-key-owed') {
    res.status(409).json({
      nothingWasSent: true,
      state: standing,
      error:
        standing === 'finished'
          ? `this company's founding seat has already sealed its pay-record key. ${NOTHING}`
          : `this company's account is not finished yet, so its founding seal cannot be sent. ${NOTHING}`
    });
    return null;
  }
  return recorded;
};

/** Mounts the founding seal's route on the router the creation routes are on. */
export function foundingSealRoute(r: express.Router, store: Pick<PostgresStore, 'at'>, steps: CreationSteps): void {
  const { guard, accountOf, standingOf, send } = steps;
  r.post('/api/accounts/:id/creation/pay-key', ...guard, async (req, res) => {
    const body = z
      .object({ call: z.literal('sealToSeat'), tx: z.string().min(1).max(TX_LIMIT) })
      .strict()
      .safeParse(req.body);
    if (!body.success) {
      res.status(400).json({ nothingWasSent: true, error: `this is not the founding seat's seal. ${NOTHING}` });
      return;
    }
    const account = await accountOf(store.at(companyScopeOf(res)));
    const recorded = await sealOwed(store, standingOf, res);
    if (recorded === null) return;
    const claim = await claimed(store.at(companyScopeOf(res)), 'pay-key sealToSeat');
    if (claim === null) {
      answerHeld(res, `this step is being sent right now by another request. ${NOTHING}`);
      return;
    }
    try {
      const sent = await send(
        answerOnceReleased(res, claim),
        account.id,
        "sealing the company's pay-record key to the seat that founded it",
        new Uint8Array(Buffer.from(body.data.tx, 'base64')),
        (read) => refusalForFoundingSeal(read, { account: recorded.address }),
        undefined,
        claim.renewed
      );
      if (sent !== null) res.json({ txRef: sent.ref });
    } finally {
      await claim.release();
    }
  });
}
