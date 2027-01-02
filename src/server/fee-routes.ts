/** The one route that adds a network fee to a transaction a wallet finished, and hands it back for that wallet to send. */
import express from 'express';
import { toBase64 } from 'vaults-core/core/base64-bytes.js';
import { acceptsTheInvitation, INVITATION_REFUSAL, whyThisInvitationIsClosed } from 'vaults-core/core/invitation.js';
import type { Ledger } from 'vaults-core/core/ledger.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import type { SubmittedTransaction } from 'vaults-core/midnight/account-deploy.js';
import { FeeMayBeSetAside, FeeNotPaid } from 'vaults-core/midnight/sponsor.js';
import { FEE_KINDS } from 'vaults-core/wiring/paid-for-kinds.js';
import { z } from 'zod';

import { personSignedInOf } from './authed.js';
import { type CompanyVaultReads, HEX64, VAULT_TX_LIMIT } from './company-vault-reads-and-sends.js';
import { type Asked, feeKinds, type NotPaidFor } from './fee-kinds.js';

/** The registry writes paid for per seat the company's account holds, each day. */
export const REGISTRY_PUTS_A_SEAT = 2;

/**
 * How long a person who asks again is kept waiting while the chain catches up with their last fee: about two blocks.
 */
const LAST_FEE_LOOKED_FOR = { times: 5, everyMs: 3_000 } as const;

const FEE_ASKED = z
  .object({
    tx: z.string().min(1).max(VAULT_TX_LIMIT),
    kind: z.enum(FEE_KINDS),
    /** For a seat: the invitation and what accepts it, since the person is no member yet. */
    invitation: z
      .object({ id: z.string().min(1).max(256), acceptance: z.string().regex(HEX64) })
      .strict()
      .optional()
  })
  .strict();
type FeeAsked = z.infer<typeof FEE_ASKED>;

/**
 * A fee a person asked for whose transaction may still land: until when it may, and the identifiers the chain knows it
 * by.
 */
interface OpenFee {
  readonly until: number | null;
  readonly identifiers: readonly string[];
}

/** Whether this deployment's ledger pays fees. */
const paysFees = (ledger: Pick<Ledger, 'feeAddedTo'>): ledger is Required<Pick<Ledger, 'feeAddedTo'>> =>
  typeof ledger.feeAddedTo === 'function';

/** Registry writes paid for per company and UTC day, counted in this process: twice the seats on the company's account. */
const registryCount = (now: () => Date) => {
  const paid = new Map<string, number>();
  let day = '';
  return {
    /**
     * Counts one more for the company, or returns false when its day is full. It counts before the fee is paid, so two
     * requests at once count as two.
     */
    taken: (accountId: string, seats: number): boolean => {
      const today = now().toISOString().slice(0, 10);
      if (today !== day) paid.clear();
      day = today;
      const times = paid.get(accountId) ?? 0;
      if (times >= REGISTRY_PUTS_A_SEAT * Math.max(1, seats)) return false;
      paid.set(accountId, times + 1);
      return true;
    },
    /** Takes back one that was counted but not paid for. */
    givenBack: (accountId: string): void => {
      paid.set(accountId, Math.max(0, (paid.get(accountId) ?? 0) - 1));
    }
  };
};

/**
 * One open fee at a time per person, held in this process. A restart forgets it, and the only cost is that the person
 * could have a second open fee.
 */
const openFees = (reads: CompanyVaultReads) => {
  const { deps, now } = reads;
  const open = new Map<string, OpenFee>();
  const pause = (ms: number): Promise<void> => deps.pause?.(ms) ?? new Promise((resolve) => setTimeout(resolve, ms));
  /* The transaction itself is looked for, so the person is also freed when it landed with their own DUST instead. */
  const landed = async (fee: OpenFee): Promise<boolean> =>
    (await deps.chain.landed?.(fee.identifiers).catch(() => {
      /* An unread chain frees nobody: the fee's own deadline does. */
      return false;
    })) === true;
  const over = (fee: OpenFee): boolean => fee.until !== null && fee.until <= now().getTime();
  return {
    /** Takes the person's one place for this transaction, or returns their last fee when it is still open. */
    taken: async (person: string, identifiers: readonly string[]): Promise<OpenFee | null> => {
      for (let look = 0; ; look += 1) {
        const fee = open.get(person);
        const gone = fee === undefined || over(fee) || (fee.until !== null && (await landed(fee)));
        /* Nothing is awaited between the check and taking the place, so two requests can never both take it. */
        if (gone && open.get(person) === fee) {
          for (const [other, theirs] of open) if (over(theirs)) open.delete(other);
          open.set(person, { until: null, identifiers });
          return null;
        }
        if (fee !== undefined && !gone && (fee.until === null || look >= LAST_FEE_LOOKED_FOR.times - 1)) return fee;
        if (!gone) await pause(LAST_FEE_LOOKED_FOR.everyMs);
      }
    },
    keep: (person: string, fee: OpenFee): void => {
      open.set(person, fee);
    },
    free: (person: string): void => {
      open.delete(person);
    }
  };
};

export function feeRoutes(r: express.Router, reads: CompanyVaultReads): void {
  const { deps, now, companyOf, accountOf, superAdminOrMemberHere } = reads;
  const refusalFor = feeKinds(reads);
  const fees = openFees(reads);
  const registry = registryCount(now);

  /* A payer that cannot pay now, or is busy, answers 503 with the time it expects to; every other refusal is its own. */
  const answer = (res: express.Response, status: number, error: string, until: number | null = null): void => {
    res.status(status).json({ nothingWasSent: true, error, ...(until === null ? {} : { until }) });
  };

  const parsed = (req: express.Request, res: express.Response): FeeAsked | null => {
    const body = FEE_ASKED.safeParse(req.body);
    if (body.success && (body.data.kind === 'seat') === (body.data.invitation !== undefined)) return body.data;
    answer(res, 400, 'this is not one transaction to pay the fee for and its kind. Nothing was sent.');
    return null;
  };

  /* A seat is taken by a person who is no member yet, let in by what accepts their invitation and nothing else. */
  const invited = async (id: string, asked: NonNullable<FeeAsked['invitation']>): Promise<NotPaidFor | null> => {
    const opened = await deps.store.openInvitation(asked.id);
    const invite = opened?.invite;
    if (
      invite === undefined ||
      invite.accountId !== id ||
      !acceptsTheInvitation(asked.acceptance, invite.acceptanceHash)
    )
      return {
        status: 422,
        error: 'no invitation to a seat of this company answers to this acceptance. Nothing was sent.'
      };
    const closed = whyThisInvitationIsClosed(invite, ['signer'], now().getTime());
    return closed === null ? null : { status: 409, error: INVITATION_REFUSAL[closed] };
  };

  /*
   * Who may ask: a member. A change of who holds a contract may also be asked for by a super admin, and a seat by the
   * person invited to it.
   */
  const letIn: express.RequestHandler = (req, res, next) => {
    const kind: unknown = typeof req.body === 'object' && req.body !== null ? Reflect.get(req.body, 'kind') : undefined;
    if (kind === 'seat') next();
    else if (kind === 'committee-change') superAdminOrMemberHere(req, res, next);
    else deps.member(req, res, next);
  };

  /** What was asked, held to its kind; null once refused. */
  const checked = async (req: express.Request, res: express.Response, body: FeeAsked): Promise<Asked | null> => {
    const accountId = String(req.params.id);
    if (body.invitation !== undefined) {
      const why = await invited(accountId, body.invitation);
      if (why !== null) return (answer(res, why.status, why.error), null);
    }
    const seat = body.kind === 'seat';
    const company = await deps.company(accountId);
    let tx: SubmittedTransaction;
    try {
      tx = await deps.readers.finished(new Uint8Array(Buffer.from(body.tx, 'base64')));
    } catch {
      return (answer(res, 422, 'this is not a finished transaction this service can read. Nothing was sent.'), null);
    }
    const asked: Asked = {
      tx,
      company,
      rows: seat ? null : companyOf(res),
      account: seat ? null : await accountOf(res)
    };
    const why = await refusalFor(body.kind, asked);
    if (why !== null) return (answer(res, why.status, why.error), null);
    /* A transaction already on the chain can never land again, so a fee for it would only tie up DUST. */
    const there = await deps.chain.landed?.(tx.identifiers()).catch((e: unknown) => messageOf(e));
    if (typeof there === 'string')
      return (
        answer(res, 503, `the chain could not be asked about this transaction (${there}). Nothing was sent.`),
        null
      );
    if (there === true)
      return (answer(res, 409, 'the chain holds this transaction already, so it needs no fee.'), null);
    return asked;
  };

  /*
   * Nothing is sent here and no record is kept. `nothingWasSent` means only that this route sent nothing; whether the
   * transaction is on the chain, the wallet reads from the chain.
   */
  r.post('/api/accounts/:id/fee', deps.signedIn, express.json({ limit: '4mb' }), letIn, async (req, res) => {
    const body = parsed(req, res);
    if (body === null) return;
    const { ledger } = deps;
    if (!paysFees(ledger)) return answer(res, 503, 'this deployment pays no fees. Nothing was sent.');
    const asked = await checked(req, res, body);
    if (asked === null) return;
    const { person } = personSignedInOf(res);
    const identifiers = asked.tx.identifiers();
    const standing = await fees.taken(person, identifiers);
    if (standing !== null) {
      answer(
        res,
        503,
        'the fee payer holds one open fee at a time for each person, and your last one is still on its way. Nothing was sent.',
        standing.until
      );
      return;
    }
    const accountId = String(req.params.id);
    const counted = body.kind === 'registry-put';
    if (counted && !registry.taken(accountId, asked.company?.seats ?? 1)) {
      fees.free(person);
      const said = "as many registry entries as this company's seats need were paid for today. Nothing was sent.";
      return answer(res, 429, said);
    }
    try {
      const paid = await ledger.feeAddedTo(accountId, 'a transaction whose fee alone is paid here', asked.tx);
      fees.keep(person, { until: paid.submitBy, identifiers });
      res.json({ tx: toBase64(paid.tx), submitBy: paid.submitBy });
    } catch (e: unknown) {
      if (counted) registry.givenBack(accountId);
      /*
       * Only a payer that refused has set no DUST aside. One that answered too late may still do so, until the fee's
       * own deadline.
       */
      if (e instanceof FeeMayBeSetAside) fees.keep(person, { until: e.until, identifiers });
      else fees.free(person);
      if (e instanceof FeeNotPaid) answer(res, 503, messageOf(e), e.until);
      else answer(res, 422, messageOf(e));
    }
  });
}
