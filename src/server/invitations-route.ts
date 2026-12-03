/**
 * Invitations on the product's server: kept, served sealed and accepted, none of it opened here. The inviting device makes
 * everything; this service keeps the lookup id, the hash of what accepts it, the sealed offer, who it is for and its expiry.
 */
import express from 'express';
import { nanoid } from 'nanoid';
import { z } from 'zod';

import type { Hex } from '../core/crypto.js';
import {
  acceptsTheInvitation,
  alreadyOnTheCompany,
  INVITATION_LIFETIME_MS,
  INVITATION_REFUSAL,
  type InvitationFiling,
  type InvitationKind,
  type InvitationRefusal,
  SUPER_ADMIN_INVITED_BY_THE_COMMITTEE,
  verifiedInvitationFiler,
  whyThisInvitationIsClosed,
  whyThisIsNotAnInvitation,
  withdrawalRefusal
} from '../core/invitation.js';
import type { Invite } from '../core/types.js';
import { partVersionsOf, type PostgresStore, VersionMoved, versionOf } from '../db/postgres-store.js';
import type { CompanyRecordStore } from '../midnight/sealed-record-wire.js';
import { filerSeatOf, FILING_REFUSAL } from '../midnight/seat-directory.js';
import { fileCompanyRecord } from './company-records-route.js';
import { isInvitationFiling, isWithdrawalFiling } from './filings-checked.js';
import { CHAIN_UNREAD, type DirectoryNow, filerSeatNow, signerSeatNow } from './seat-directory-route.js';
import { type Answer, letGo, WITHDRAWAL_RACED } from './seat-request-let-go.js';
import type {} from './signed-in-request.js';

/** What these routes need of the service's store. */
export type InvitationStore = Pick<
  PostgresStore,
  'getAccount' | 'invitationById' | 'putInvite' | 'inCompany' | 'fileCompanyRecordWith'
>;

const INVITATION_TAKEN: Answer = {
  status: 409,
  body: {
    refused: 'invitation-taken',
    error: 'an invitation is already filed under that link. Make the invitation again: a new one has a new link.'
  }
};
const INVITATION_CHANGED: Answer = {
  status: 409,
  body: {
    refused: 'invitation-changed',
    error: 'this invitation changed while it was being accepted. Reload the page and try again. Nothing was sent.'
  }
};

/* The company record filed with each kind's invitation (null: filed alone), so every device judges its filer like any record's. */
const RECORD_FILED_WITH: Readonly<Record<InvitationKind, 'person' | 'vendor' | null>> = {
  employee: 'person',
  vendor: 'vendor',
  signer: null,
  'super-admin': null
};

const KIND_SAID: Readonly<Record<InvitationKind, string>> = {
  employee: "an employee's",
  vendor: "a vendor's",
  signer: "a signer's",
  'super-admin': "a super admin's"
};

const HEX64_LOW = /^[0-9a-f]{64}$/;

const OLDER_KEY_REFUSAL =
  'this invitation was made under an older key of the company than the one it holds now, so a seat request cannot be filed after it expired. Ask the person who invited you for a new invitation. Nothing was sent.';

/* The seat numbers a wallet tries for one company: each makes a leaf at the invitation's rights and one at all vaults. */
const MOST_SEAT_NUMBERS = 64;

const SEALED = z
  .object({
    ephemeral: z.string().regex(/^[0-9a-f]{64}$/),
    iv: z.string().min(1),
    tag: z.string(),
    body: z.string().min(1)
  })
  .strict();

export const invitationRoutes = (deps: {
  readonly signedIn: express.RequestHandler;
  readonly member: express.RequestHandler;
  readonly store: InvitationStore;
  readonly records: () => CompanyRecordStore;
  readonly directoryOf: (accountId: string, also?: readonly string[]) => Promise<DirectoryNow>;
  /** Counts a look at an offer against whoever is asking, before any lookup; false once it has answered the refusal itself. */
  readonly meterOffer: (req: express.Request, res: express.Response) => Promise<boolean>;
  /** Writes a refusal down where every other refusal of this service is written, with the reason the person was given. */
  readonly recordRefusal: (method: string, path: string, status: number, kind: string, reason: string) => void;
}): express.Router => {
  const router = express.Router();
  const json = express.json({ limit: '1mb' });
  /** Every refusal one of these routes answers is written down, once, with its code and the sentence that was sent. */
  const logged: express.RequestHandler = (req, res, next) => {
    const send = res.json.bind(res);
    res.json = (body: unknown) => {
      if (res.statusCode >= 400) {
        const b = (body ?? {}) as { refused?: unknown; error?: unknown };
        deps.recordRefusal(
          req.method,
          req.originalUrl,
          res.statusCode,
          typeof b.refused === 'string' ? b.refused : 'Error',
          String(b.error ?? '')
        );
      }
      return send(body);
    };
    next();
  };

  const closedAnswer = (closed: InvitationRefusal): Answer => ({
    status: closed === 'not-found' ? 404 : 410,
    body: { refused: closed, error: INVITATION_REFUSAL[closed] }
  });

  /** Why an invitation a device filed is not kept, or null when it may be. */
  const refused = async (company: string, person: string, invitation: InvitationFiling): Promise<Answer | null> => {
    const filer = verifiedInvitationFiler(invitation);
    if (filer === null) {
      return {
        status: 403,
        body: {
          refused: 'not-signed',
          error:
            'an invitation is signed by the seat that makes it, over exactly what is filed, and this one is not. Nothing was filed.'
        }
      };
    }
    let now: DirectoryNow;
    try {
      now = await deps.directoryOf(company);
    } catch (e) {
      return { status: 503, body: { error: CHAIN_UNREAD(e) } };
    }
    const seat = filerSeatNow(now, person, filer);
    if (typeof seat === 'string') {
      return {
        status: 403,
        body: { refused: seat, error: `this invitation was not filed, because ${FILING_REFUSAL[seat]}.` }
      };
    }
    if ((await deps.store.invitationById(invitation.id)) !== null) return INVITATION_TAKEN;
    return null;
  };

  /** The invitation as this service keeps it: what finds it, what accepts it, and the offer it cannot open. */
  const kept = (company: string, person: string, invitation: InvitationFiling): Invite => {
    const now = Date.now();
    return {
      token: invitation.id,
      accountId: company,
      kind: invitation.kind,
      createdAt: new Date(now).toISOString(),
      createdBy: person,
      createdByKey: verifiedInvitationFiler(invitation),
      expiresAt: new Date(now + INVITATION_LIFETIME_MS).toISOString(),
      ...(invitation.person === undefined ? {} : { subjectId: invitation.person }),
      offer: invitation.offer,
      acceptanceHash: invitation.acceptanceHash,
      handover: null,
      keyEpoch: invitation.keyEpoch
    };
  };

  /** The invitation a request names and what accepts it, or why it may not be used. */
  const accepting = async (
    req: express.Request,
    kinds: readonly InvitationKind[],
    acceptance: string
  ): Promise<Invite | Answer> => {
    const invite = await deps.store.invitationById(String(req.params.id));
    const closed = whyThisInvitationIsClosed(invite, kinds, Date.now());
    if (closed !== null) return closedAnswer(closed);
    if (!acceptsTheInvitation(acceptance, invite!.acceptanceHash))
      return { status: 403, body: { refused: 'not-accepted', error: INVITATION_REFUSAL['not-accepted'] } };
    return invite!;
  };
  const isAnswer = (x: object): x is Answer => 'status' in x && 'body' in x;

  /*
   * Opens an invitation for a seat request. An expired one still takes a request for a seat the chain already holds that no
   * directory entry names (`late`); a withdrawn or used one never does. The same sign-in asking again gets the same id.
   */
  const acceptingSeatRequest = async (
    req: express.Request,
    acceptance: string,
    leaf: string | undefined,
    who: string
  ): Promise<{ invite: Invite; late: boolean } | Answer> => {
    const invite = await accepting(req, ['signer'], acceptance);
    if (!isAnswer(invite)) return { invite, late: false };
    const row = await deps.store.invitationById(String(req.params.id));
    if (
      invite.body.refused !== 'expired' ||
      leaf === undefined ||
      row === null ||
      row.kind !== 'signer' ||
      row.revokedAt ||
      row.acceptedAt ||
      !acceptsTheInvitation(acceptance, row.acceptanceHash)
    )
      return invite;
    const earlier = row.lateSeatRequests?.find((r) => r.leaf === leaf && r.userId === who);
    if (earlier !== undefined) return { status: 201, body: { id: earlier.id } };
    const rec = await deps.store.getAccount(row.accountId);
    if (rec !== null && (row.keyEpoch ?? 0) < rec.keyEpoch)
      return { status: 410, body: { refused: 'expired', error: OLDER_KEY_REFUSAL } };
    let now: DirectoryNow;
    try {
      now = await deps.directoryOf(row.accountId, [leaf]);
    } catch (e) {
      return { status: 503, body: { error: CHAIN_UNREAD(e) } };
    }
    const held = (now.chain?.seats.seats ?? []).some((x) => x.toLowerCase() === leaf);
    const named = now.dir.seats.some((x) => x.seat.toLowerCase() === leaf);
    return held && !named ? { invite: row, late: true } : invite;
  };
  /* The id a still-waiting seat request on this invitation was given, for the same person asking again: nothing is filed twice. */
  const seatRequestAskedAgain = async (req: express.Request, acceptance: string): Promise<string | null> => {
    const invite = await deps.store.invitationById(String(req.params.id));
    const signedIn = (req as { userId?: unknown }).userId;
    if (
      invite === null ||
      invite.kind !== 'signer' ||
      invite.revokedAt ||
      !invite.acceptedAt ||
      typeof invite.subjectId !== 'string'
    )
      return null;
    if (typeof signedIn !== 'string' || !acceptsTheInvitation(acceptance, invite.acceptanceHash)) return null;
    const rec = await deps.store.getAccount(invite.accountId);
    return rec !== null && rec.pendingSigners.some((p) => p.id === invite.subjectId && p.userId === signedIn)
      ? invite.subjectId
      : null;
  };

  /* An acceptance whose invitation another request changed first: the same person's request is answered with its id. */
  const acceptedMeanwhile = async (req: express.Request, acceptance: string, own: boolean): Promise<Answer> => {
    const again = own ? await seatRequestAskedAgain(req, acceptance) : null;
    if (again !== null) return { status: 201, body: { id: again } };
    const now = await accepting(req, ['signer'], acceptance);
    return isAnswer(now) ? now : INVITATION_CHANGED;
  };

  /*
   * Files the seat request an accepted signer's invitation ends in, for the person it is for, and answers with its id: the
   * request and the invitation's acceptance in one transaction, on the invitation's version read, so one acceptance seats one.
   */
  const fileTheSeatRequest = async (
    req: express.Request,
    b: { data: { acceptance: string; for?: string; waiting: z.infer<typeof SEALED>; leaf?: string } },
    signedIn: string,
    invite: Invite,
    late: boolean
  ): Promise<Answer> => {
    const who = b.data.for ?? signedIn;
    try {
      return await deps.store.inCompany(invite.accountId, async (ops): Promise<Answer> => {
        const rec = await ops.getAccount();
        if (rec === null) return closedAnswer('not-found');
        if (alreadyOnTheCompany(rec, who)) {
          return {
            status: 409,
            body: {
              refused: 'already-on-this-account',
              error:
                'that person is already on this company, so this invitation is not theirs to accept. Nothing was sent.'
            }
          };
        }
        const pending = {
          id: 'sgn_' + nanoid(10),
          userId: who,
          createdAt: new Date().toISOString(),
          sealed: b.data.waiting
        };
        await ops.writePendingSigners([...rec.pendingSigners, pending], partVersionsOf(rec).pendingSigners);
        await ops.putInvite(
          late
            ? {
                ...invite,
                subjectId: pending.id,
                lateSeatRequests: [
                  ...(invite.lateSeatRequests ?? []),
                  { leaf: b.data.leaf!, userId: who, id: pending.id }
                ]
              }
            : { ...invite, acceptedAt: pending.createdAt, subjectId: pending.id },
          versionOf(invite)
        );
        return { status: 201, body: { id: pending.id } };
      });
    } catch (e) {
      if (!(e instanceof VersionMoved)) throw e;
      return acceptedMeanwhile(req, b.data.acceptance, who === signedIn);
    }
  };

  /*
   * Files an invitation of any kind, checked and kept the same way (a super admin's is refused). An employee's or vendor's
   * first record is filed first, through the one company-record filing, and the invitation only once it is.
   */
  router.post('/api/accounts/:id/invites', logged, deps.signedIn, deps.member, json, async (req, res) => {
    const company = String(req.params.id);
    const person = (req as { userId?: unknown }).userId;
    const body: unknown = req.body;
    const invitation = typeof body === 'object' && body !== null && 'invitation' in body ? body.invitation : undefined;
    const given = typeof body === 'object' && body !== null && 'person' in body ? body.person : undefined;
    if (!isInvitationFiling(company, invitation) || typeof person !== 'string') {
      const why = whyThisIsNotAnInvitation(invitation, company);
      res.status(400).json({
        refused: 'not-an-invitation',
        error: `nothing was filed: ${why ?? 'an invitation is filed by somebody signed in'}.`
      });
      return;
    }
    if (invitation.kind === 'super-admin') {
      res.status(400).json({
        refused: 'super-admin-by-the-committee',
        error: `nothing was filed: ${SUPER_ADMIN_INVITED_BY_THE_COMMITTEE}.`
      });
      return;
    }
    const recordKind = RECORD_FILED_WITH[invitation.kind];
    if (recordKind === null && given !== undefined) {
      res.status(400).json({
        refused: 'not-an-invitation',
        error: `nothing was filed: ${KIND_SAID[invitation.kind]} invitation is filed with no record beside it.`
      });
      return;
    }
    const no = await refused(company, person, invitation);
    if (no !== null) {
      res.status(no.status).json(no.body);
      return;
    }
    if (recordKind !== null) {
      const id = typeof given === 'object' && given !== null && 'id' in given ? given.id : undefined;
      const version = typeof given === 'object' && given !== null && 'version' in given ? given.version : undefined;
      if (given === null || typeof given !== 'object' || id !== invitation.person || version !== 1) {
        res.status(400).json({
          refused: 'not-a-new-person',
          error:
            'an invitation is filed with the first version of the person or vendor entry it is for, and this one is not. Nothing was filed.'
        });
        return;
      }
      /* The person's first version and the invitation are one write: neither is filed without the other. */
      let taken = false;
      const records = deps.records();
      const filed = await fileCompanyRecord(
        {
          records: {
            get: (c, k, i) => records.get(c, k, i),
            versions: (c, k, i) => records.versions(c, k, i),
            readEach: (c, asked) => records.readEach(c, asked),
            at: (c, k, i, v) => records.at(c, k, i, v),
            put: (rec) =>
              deps.store.fileCompanyRecordWith(rec, async (ops) => {
                try {
                  await ops.putInvite(kept(company, person, invitation), 0);
                } catch (e) {
                  taken = e instanceof VersionMoved;
                  throw e;
                }
              })
          },
          accountOf: (a) => deps.store.getAccount(a),
          directoryOf: deps.directoryOf
        },
        person,
        { company, kind: recordKind, id: String(invitation.person) },
        1,
        given
      );
      const answer = taken ? INVITATION_TAKEN : filed;
      if (answer.status !== 201) {
        res.status(answer.status).json(answer.body);
        return;
      }
    } else {
      try {
        await deps.store.putInvite(kept(company, person, invitation), 0);
      } catch (e) {
        if (!(e instanceof VersionMoved)) throw e;
        res.status(INVITATION_TAKEN.status).json(INVITATION_TAKEN.body);
        return;
      }
    }
    res.status(201).json({
      filed: true,
      invitation: invitation.id,
      ...(invitation.person === undefined ? {} : { person: invitation.person })
    });
  });

  /* The offer, still sealed, for an invitee who may not have an account yet; metered by who asks, before any lookup. */
  router.get('/api/invites/:id/offer', logged, async (req, res) => {
    if (!(await deps.meterOffer(req, res))) return;
    const invite = await deps.store.invitationById(String(req.params.id));
    const closed = invite === null ? 'not-found' : whyThisInvitationIsClosed(invite, [invite.kind], Date.now());
    if (closed !== null) {
      const a = closedAnswer(closed);
      res.status(a.status).json(a.body);
      return;
    }
    res.status(200).json({ kind: invite!.kind, offer: invite!.offer, expiresAt: invite!.expiresAt });
  });

  /* The company a signer's invitation was filed to, asked with the link's proof, so the invitee's device can refuse another one. */
  router.post('/api/invites/:id/filed-to', logged, json, async (req, res) => {
    if (!(await deps.meterOffer(req, res))) return;
    const b = z.object({ acceptance: z.string() }).strict().safeParse(req.body);
    if (!b.success) {
      res.status(400).json({
        refused: 'not-an-acceptance',
        error: 'this is asked with the proof the link gives, and nothing else.'
      });
      return;
    }
    const invite = await accepting(req, ['signer'], b.data.acceptance);
    if (isAnswer(invite)) {
      res.status(invite.status).json(invite.body);
      return;
    }
    const rec = await deps.store.getAccount(invite.accountId);
    res.status(200).json({
      company:
        rec === null
          ? null
          : { id: invite.accountId, label: rec.companyLabel ?? null, account: rec.contractAddress ?? null }
    });
  });

  /*
   * A payee accepts, only as the kind the invitation was filed as. A field that would carry the hand-over in the clear is
   * refused by name; who accepted is not written here, since the admitting device reads it from what was handed over.
   */
  router.post('/api/invites/:id/accept-payee', logged, deps.signedIn, json, async (req, res) => {
    for (const [field, what] of [
      ['address', 'a receiving address'],
      ['wrappingPublicKey', 'a payslip key']
    ] as const) {
      const given: unknown = req.body;
      if (typeof given === 'object' && given !== null && field in given) {
        res.status(400).json({
          refused: 'handover-in-the-clear',
          code: 'handover-in-the-clear',
          error: `this posts ${what} in the clear, and this route takes only what was sealed on the payee's own device to the company's inbox key, so the field is refused rather than ignored. Nothing was sent.`
        });
        return;
      }
    }
    const b = z
      .object({ acceptance: z.string(), handover: SEALED, kind: z.enum(['employee', 'vendor']) })
      .strict()
      .safeParse(req.body);
    if (!b.success) {
      res.status(400).json({
        refused: 'not-an-acceptance',
        error:
          'an acceptance is the proof the link gives, what was sealed on this device and whether it accepts as an employee or a vendor, and nothing else. Nothing was sent.'
      });
      return;
    }
    /* Accepted only as the kind it was filed as, so a vendor's hand-over never waits on an employee's invitation, or the reverse. */
    const invite = await accepting(req, [b.data.kind], b.data.acceptance);
    if (isAnswer(invite)) {
      res.status(invite.status).json(invite.body);
      return;
    }
    const { handover } = b.data;
    try {
      await deps.store.inCompany(invite.accountId, async (ops) => {
        const accepted = await ops.putInvite({ ...invite, acceptedAt: new Date().toISOString() }, versionOf(invite));
        await ops.setHandover(invite.token, handover, accepted);
      });
    } catch (e) {
      if (!(e instanceof VersionMoved)) throw e;
      const now = await accepting(req, [b.data.kind], b.data.acceptance);
      const a = isAnswer(now) ? now : INVITATION_CHANGED;
      res.status(a.status).json(a.body);
      return;
    }
    res.status(201).json({ accepted: true, person: invite.subjectId });
  });

  /* A signer accepts, ending in the seat request every way of joining ends in; signed in but not `member`, since this makes them one. */
  router.post('/api/invites/:id/accept-signer', logged, deps.signedIn, json, async (req, res) => {
    const b = z
      .object({
        acceptance: z.string(),
        waiting: SEALED,
        for: z
          .string()
          .regex(/^[A-Za-z0-9_-]{1,64}$/)
          .optional(),
        leaf: z.string().regex(HEX64_LOW).optional()
      })
      .strict()
      .safeParse(req.body);
    if (!b.success) {
      res.status(400).json({
        refused: 'not-an-acceptance',
        error:
          'an acceptance is the proof the link gives and what was sealed on this device, and nothing else. Nothing was sent.'
      });
      return;
    }
    const again = b.data.for === undefined ? await seatRequestAskedAgain(req, b.data.acceptance) : null;
    if (again !== null) {
      res.status(201).json({ id: again });
      return;
    }
    const signedIn = req.userId!;
    const opened = await acceptingSeatRequest(req, b.data.acceptance, b.data.leaf, b.data.for ?? signedIn);
    if (isAnswer(opened)) {
      res.status(opened.status).json(opened.body);
      return;
    }
    const { invite, late } = opened;
    /* Only the seat that made this invitation may accept it for the person a pasted code names; anybody else accepts for themselves. */
    if (b.data.for !== undefined) {
      let now: DirectoryNow;
      try {
        now = await deps.directoryOf(invite.accountId);
      } catch (e) {
        res.status(503).json({ error: CHAIN_UNREAD(e) });
        return;
      }
      /* The seat that made the invitation: its person and the filing key it signed the invitation with (`filerSeatOf`). */
      const key = invite.createdByKey;
      if (
        invite.createdBy !== signedIn ||
        typeof key !== 'string' ||
        typeof filerSeatOf(now.dir, now.chain?.seats ?? null, signedIn, key as Hex) === 'string'
      ) {
        res.status(403).json({
          refused: 'not-yours-to-accept-for',
          error:
            'a seat request is filed for somebody else only by the seat that made the invitation for their code. Nothing was sent.'
        });
        return;
      }
    }
    const filed = await fileTheSeatRequest(req, b, signedIn, invite, late);
    res.status(filed.status).json(filed.body);
  });

  /* Which of the leaves and keys a wallet asks about an entry already names, retired seats included, so it picks a free seat number. */
  router.post('/api/invites/:id/seats-named', logged, deps.signedIn, json, async (req, res) => {
    const list = (most: number) => z.array(z.string().regex(HEX64_LOW)).max(most);
    if (!(await deps.meterOffer(req, res))) return;
    const b = z
      .object({ acceptance: z.string(), leaves: list(2 * MOST_SEAT_NUMBERS), keys: list(MOST_SEAT_NUMBERS) })
      .strict()
      .safeParse(req.body);
    if (!b.success) {
      res.status(400).json({
        refused: 'not-a-question',
        error:
          'this asks which of a bounded list of seats and keys the company already names, with the proof the link gives. Nothing was answered.'
      });
      return;
    }
    const invite = await accepting(req, ['signer'], b.data.acceptance);
    if (isAnswer(invite)) {
      res.status(invite.status).json(invite.body);
      return;
    }
    let now: DirectoryNow;
    try {
      now = await deps.directoryOf(invite.accountId);
    } catch (e) {
      res.status(503).json({ error: CHAIN_UNREAD(e) });
      return;
    }
    const leaves = new Set(now.dir.seats.map((x) => x.seat.toLowerCase()));
    const keys = new Set(now.dir.seats.map((x) => x.signingKey.toLowerCase()));
    res
      .status(200)
      .json({ leaves: b.data.leaves.filter((x) => leaves.has(x)), keys: b.data.keys.filter((x) => keys.has(x)) });
  });

  /*
   * Withdraws somebody waiting for a seat, held to its shape, signature and a seat the chain holds for its signer. Which leaf
   * the sealed request is for is not this service's to see: the signing device names it.
   */
  router.post(
    '/api/accounts/:id/signers/:signerId/withdraw',
    logged,
    deps.signedIn,
    deps.member,
    json,
    async (req, res) => {
      const company = String(req.params.id);
      const body: unknown = req.body;
      const withdrawal =
        typeof body === 'object' && body !== null && 'withdrawal' in body ? body.withdrawal : undefined;
      if (!isWithdrawalFiling(company, withdrawal) || withdrawal.signerId !== String(req.params.signerId)) {
        const why = withdrawalRefusal(withdrawal, company);
        res.status(403).json({
          refused: 'not-signed',
          error: `nobody was withdrawn: ${why ?? 'the withdrawal names another seat request than this one'}.`
        });
        return;
      }
      let now: DirectoryNow;
      /* The withdrawal's leaf is asked of the chain beside every seat an entry names, so a seat nobody has claimed yet is still seen. */
      try {
        now = await deps.directoryOf(company, [withdrawal.leaf]);
      } catch {
        res.status(503).json({
          error: 'the network could not be read just now, so nobody was withdrawn. Reload the page and try again.'
        });
        return;
      }
      const seat = signerSeatNow(now, withdrawal.signedBy);
      if (typeof seat === 'string') {
        res.status(403).json({ refused: seat, error: `nobody was withdrawn, because ${FILING_REFUSAL[seat]}.` });
        return;
      }
      const invite = await deps.store.invitationById(withdrawal.invitation);
      let answer: Answer;
      try {
        answer = await deps.store.inCompany(company, (ops) => letGo(ops, company, withdrawal, invite, now));
      } catch (e) {
        if (!(e instanceof VersionMoved)) throw e;
        answer = WITHDRAWAL_RACED;
      }
      res.status(answer.status).json(answer.body);
    }
  );

  return router;
};
