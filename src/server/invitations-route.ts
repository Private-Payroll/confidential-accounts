/**
 * Invitations on the product's server: kept, served sealed and accepted, none of it opened here. The inviting device makes
 * everything; this service keeps the lookup id, the hash of what accepts it, the sealed offer, who it is for and its expiry.
 */
import express from 'express';
import { nanoid } from 'nanoid';
import { type Hex, HEX64, HEX64 as HEX64_LOW } from 'vaults-core/core/crypto.js';
import { isInvitationFiling, isWithdrawalFiling } from 'vaults-core/core/filings-checked.js';
import {
  acceptsTheInvitation,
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
} from 'vaults-core/core/invitation.js';
import type { Invite } from 'vaults-core/core/types.js';
import { filerSeatOf, FILING_REFUSAL } from 'vaults-core/midnight/seat-directory.js';
import { z } from 'zod';

import type { InvitationAt } from '../db/invitation-at.js';
import { type PostgresStore, VersionMoved } from '../db/postgres-store.js';
import type { CompanyWriteScopeOf } from '../db/scopes.js';
import type { PostgresCompanyRecords } from '../db/vault-records.js';
import { personSignedInOf } from './authed.js';
import { fileCompanyRecord } from './company-records-route.js';
import { companyScopeOf } from './request-scope.js';
import {
  CHAIN_UNREAD,
  type DirectoryChainRead,
  DirectoryChainUnread,
  directoryFrom,
  type DirectoryNow,
  type DirectoryOf,
  filerSeatNow,
  signerSeatNow
} from './seat-directory-route.js';
import { type Answer, letGo, WITHDRAWAL_RACED } from './seat-request-let-go.js';
import type {} from './signed-in-request.js';

/** What these routes need of the service's store. */
export type InvitationStore = Pick<PostgresStore, 'at' | 'openInvitation' | 'invitation'>;

/** An invitation its link opened, with what that link may read and write. */
interface Opened {
  readonly invite: Invite;
  readonly link: InvitationAt;
}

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

const OLDER_KEY_REFUSAL =
  'this invitation was made under an older key of the company than the one it holds now, so a seat request cannot be filed after it expired. Ask the person who invited you for a new invitation. Nothing was sent.';

/* The seat numbers a wallet tries for one company: each makes a leaf at the invitation's rights and one at all vaults. */
const MOST_SEAT_NUMBERS = 64;

const SEALED = z
  .object({
    ephemeral: z.string().regex(HEX64),
    iv: z.string().min(1),
    tag: z.string(),
    body: z.string().min(1)
  })
  .strict();

export const invitationRoutes = (deps: {
  readonly signedIn: express.RequestHandler;
  readonly member: express.RequestHandler;
  readonly store: InvitationStore;
  readonly records: () => Pick<PostgresCompanyRecords, 'under'>;
  readonly directoryOf: DirectoryOf;
  /** The chain read a directory read through an invitation's link is believed against. */
  readonly directoryChain: DirectoryChainRead;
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
  const byLink = async (token: string): Promise<Opened | null> => {
    const o = await deps.store.openInvitation(token);
    return o === null ? null : { invite: o.invite, link: deps.store.invitation(o.scope) };
  };

  /* The directory of the company an invitation names, read through that invitation's own scope. */
  const directoryByLink = async ({ invite, link }: Opened, also?: readonly string[]): Promise<DirectoryNow> =>
    directoryFrom(deps.directoryChain, invite.accountId, await link.directoryRead(), also);

  const refused = async (
    scope: CompanyWriteScopeOf,
    person: string,
    invitation: InvitationFiling
  ): Promise<Answer | null> => {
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
      now = await deps.directoryOf(scope);
    } catch (e) {
      if (!(e instanceof DirectoryChainUnread)) throw e;
      return { status: 503, body: { error: CHAIN_UNREAD(e) } };
    }
    const seat = filerSeatNow(now, person, filer);
    if (typeof seat === 'string') {
      return {
        status: 403,
        body: { refused: seat, error: `this invitation was not filed, because ${FILING_REFUSAL[seat]}.` }
      };
    }
    if ((await deps.store.openInvitation(invitation.id)) !== null) return INVITATION_TAKEN;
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
  ): Promise<Opened | Answer> => {
    const got = await byLink(String(req.params.id));
    const closed = whyThisInvitationIsClosed(got?.invite ?? null, kinds, Date.now());
    if (closed !== null || got === null) return closedAnswer(closed ?? 'not-found');
    if (!acceptsTheInvitation(acceptance, got.invite.acceptanceHash))
      return { status: 403, body: { refused: 'not-accepted', error: INVITATION_REFUSAL['not-accepted'] } };
    return got;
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
  ): Promise<{ opened: Opened; late: boolean } | Answer> => {
    const invite = await accepting(req, ['signer'], acceptance);
    if (!isAnswer(invite)) return { opened: invite, late: false };
    const got = await byLink(String(req.params.id));
    const row = got?.invite ?? null;
    if (
      invite.body.refused !== 'expired' ||
      leaf === undefined ||
      got === null ||
      row === null ||
      row.kind !== 'signer' ||
      row.revokedAt ||
      row.acceptedAt ||
      !acceptsTheInvitation(acceptance, row.acceptanceHash)
    )
      return invite;
    const earlier = row.lateSeatRequests?.find((r) => r.leaf === leaf && r.userId === who);
    if (earlier !== undefined) return { status: 201, body: { id: earlier.id } };
    const named = await got.link.companyNamed();
    if (named !== null && (row.keyEpoch ?? 0) < named.keyEpoch)
      return { status: 410, body: { refused: 'expired', error: OLDER_KEY_REFUSAL } };
    let now: DirectoryNow;
    try {
      now = await directoryByLink(got, [leaf]);
    } catch (e) {
      return { status: 503, body: { error: CHAIN_UNREAD(e) } };
    }
    const held = (now.chain?.seats.seats ?? []).some((x) => x.toLowerCase() === leaf);
    const filed = now.dir.seats.some((x) => x.seat.toLowerCase() === leaf);
    return held && !filed ? { opened: got, late: true } : invite;
  };
  /* The id a still-waiting seat request on this invitation was given, for the same person asking again: nothing is filed twice. */
  const seatRequestAskedAgain = async (
    req: express.Request,
    acceptance: string,
    signedIn: string
  ): Promise<string | null> => {
    const got = await byLink(String(req.params.id));
    const invite = got?.invite ?? null;
    if (
      got === null ||
      invite === null ||
      invite.kind !== 'signer' ||
      invite.revokedAt ||
      !invite.acceptedAt ||
      typeof invite.subjectId !== 'string'
    )
      return null;
    if (!acceptsTheInvitation(acceptance, invite.acceptanceHash)) return null;
    return (await got.link.waitsFor(invite.subjectId, signedIn)) ? invite.subjectId : null;
  };

  /* An acceptance whose invitation another request changed first: the same person's request is answered with its id. */
  const acceptedMeanwhile = async (req: express.Request, acceptance: string, own: string | null): Promise<Answer> => {
    const again = own !== null ? await seatRequestAskedAgain(req, acceptance, own) : null;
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
    { invite, link }: Opened,
    late: boolean
  ): Promise<Answer> => {
    const who = b.data.for ?? signedIn;
    const pending = {
      id: 'sgn_' + nanoid(10),
      userId: who,
      createdAt: new Date().toISOString(),
      sealed: b.data.waiting
    };
    const after: Invite = late
      ? {
          ...invite,
          subjectId: pending.id,
          lateSeatRequests: [...(invite.lateSeatRequests ?? []), { leaf: b.data.leaf!, userId: who, id: pending.id }]
        }
      : { ...invite, acceptedAt: pending.createdAt, subjectId: pending.id };
    try {
      const filed = await link.fileSeatRequest(pending, invite, after);
      if (filed === 'not-found') return closedAnswer('not-found');
      if (filed === 'already-on-this-account') {
        return {
          status: 409,
          body: {
            refused: 'already-on-this-account',
            error:
              'that person is already on this company, so this invitation is not theirs to accept. Nothing was sent.'
          }
        };
      }
      return { status: 201, body: { id: pending.id } };
    } catch (e) {
      if (!(e instanceof VersionMoved)) throw e;
      return acceptedMeanwhile(req, b.data.acceptance, who === signedIn ? signedIn : null);
    }
  };

  /*
   * Files an invitation of any kind, checked and kept the same way (a super admin's is refused). An employee's or vendor's
   * first record is filed first, through the one company-record filing, and the invitation only once it is.
   */
  router.post('/api/accounts/:id/invites', logged, deps.signedIn, deps.member, json, async (req, res) => {
    const company = String(req.params.id);
    const person = personSignedInOf(res).person;
    const body: unknown = req.body;
    const invitation = typeof body === 'object' && body !== null && 'invitation' in body ? body.invitation : undefined;
    const given = typeof body === 'object' && body !== null && 'person' in body ? body.person : undefined;
    if (!isInvitationFiling(company, invitation)) {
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
    const scope = companyScopeOf(res);
    const no = await refused(scope, person, invitation);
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
      const filed = await fileCompanyRecord(
        {
          records: deps.records().under(scope),
          also: async (ops) => {
            try {
              await ops.putInvite(kept(company, person, invitation), 0);
            } catch (e) {
              taken = e instanceof VersionMoved;
              throw e;
            }
          },
          accountOf: () => deps.store.at(scope).read((r) => r.getAccount()),
          directoryNow: () => deps.directoryOf(scope)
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
        await deps.store.at(scope).write((ops) => ops.putInvite(kept(company, person, invitation), 0));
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
    const invite = (await byLink(String(req.params.id)))?.invite ?? null;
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
    const got = await accepting(req, ['signer'], b.data.acceptance);
    if (isAnswer(got)) {
      res.status(got.status).json(got.body);
      return;
    }
    const named = await got.link.companyNamed();
    res.status(200).json({
      company:
        named === null ? null : { id: got.invite.accountId, label: named.companyLabel, account: named.contractAddress }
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
    const got = await accepting(req, [b.data.kind], b.data.acceptance);
    if (isAnswer(got)) {
      res.status(got.status).json(got.body);
      return;
    }
    const { invite, link } = got;
    try {
      await link.acceptAsPayee(invite, new Date().toISOString(), b.data.handover);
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
    const signedIn = personSignedInOf(res).person;
    const again = b.data.for === undefined ? await seatRequestAskedAgain(req, b.data.acceptance, signedIn) : null;
    if (again !== null) {
      res.status(201).json({ id: again });
      return;
    }
    const opened = await acceptingSeatRequest(req, b.data.acceptance, b.data.leaf, b.data.for ?? signedIn);
    if (isAnswer(opened)) {
      res.status(opened.status).json(opened.body);
      return;
    }
    const { invite } = opened.opened;
    /* Only the seat that made this invitation may accept it for the person a pasted code names; anybody else accepts for themselves. */
    if (b.data.for !== undefined) {
      let now: DirectoryNow;
      try {
        now = await directoryByLink(opened.opened);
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
    const filed = await fileTheSeatRequest(req, b, signedIn, opened.opened, opened.late);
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
    const got = await accepting(req, ['signer'], b.data.acceptance);
    if (isAnswer(got)) {
      res.status(got.status).json(got.body);
      return;
    }
    let now: DirectoryNow;
    try {
      now = await directoryByLink(got);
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
        now = await deps.directoryOf(companyScopeOf(res), [withdrawal.leaf]);
      } catch (e) {
        if (!(e instanceof DirectoryChainUnread)) throw e;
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
      const at = deps.store.at(companyScopeOf(res));
      const invite = await at.read((r) => r.invitationById(withdrawal.invitation));
      let answer: Answer;
      try {
        answer = await at.write((ops) => letGo(ops, company, withdrawal, invite, now));
      } catch (e) {
        if (!(e instanceof VersionMoved)) throw e;
        answer = WITHDRAWAL_RACED;
      }
      res.status(answer.status).json(answer.body);
    }
  );

  return router;
};
