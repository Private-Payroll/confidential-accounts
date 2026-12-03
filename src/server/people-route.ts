/**
 * A company's people on the product's server: read as their signed records, and changed only by a seat's device filing
 * the next version, which makes every check that needs what is inside the seal; this server files it without a key.
 */
import express from 'express';
import { z } from 'zod';

import type { Invite } from '../core/types.js';
import { messageOf } from '../core/what-was-thrown.js';
import { type PostgresStore, versionOf } from '../db/postgres-store.js';
import {
  assertCompanyRecordId,
  type CompanyRecordStore,
  type PeopleRecords,
  type PersonStanding,
  type SealedCompanyRecord,
  toCompanyWire
} from '../midnight/sealed-record-wire.js';
import { fileCompanyRecord, type FilingAnswer } from './company-records-route.js';
import { listAsked, READ_AT_ONCE, READ_BODY_LIMIT } from './read-at-once.js';
import type { DirectoryNow } from './seat-directory-route.js';
import type {} from './signed-in-request.js';

/** What these routes need of the service's store. */
export type PeopleRouteStore = Pick<PostgresStore, 'getAccount' | 'handoversFor' | 'listInvites' | 'inCompany'>;

/** The record a request files under `key` of its body, and its version and body as sent. */
const filedIn = (given: unknown, key: 'person' | 'vendor') => {
  const sent = typeof given === 'object' && given !== null ? given : {};
  const message =
    key === 'person' ? ('person' in sent ? sent.person : undefined) : 'vendor' in sent ? sent.vendor : undefined;
  const has = typeof message === 'object' && message !== null;
  return {
    message,
    id: has && 'id' in message ? message.id : undefined,
    version: has && 'version' in message ? message.version : undefined,
    body: has && 'body' in message ? message.body : undefined
  };
};

/*
 * Empties what waited on the invitations `matches` picks and drops their offers, in one transaction, each on the version
 * read, so neither is a second standing copy.
 */
const handoversLetGo = (store: PeopleRouteStore, company: string, matches: (i: Invite) => boolean): Promise<void> =>
  store.inCompany(company, async (ops) => {
    for (const invite of (await ops.listInvites()).filter(matches)) {
      const built = invite.offer
        ? await ops.putInvite({ ...invite, offer: null }, versionOf(invite))
        : versionOf(invite);
      await ops.setHandover(invite.token, null, built);
    }
  });

/**
 * The company whose records hold this person, when the signed-in person is its member; null for anyone else. The one
 * answer behind every read or change of one person.
 */
export type PersonHeldFor = (personId: string, userId: unknown) => Promise<string | null>;

/** `PersonHeldFor` over the company's people as their records hold them and the service's own answer to membership. */
export const personHeldIn =
  (
    people: () => PeopleRecords,
    isMember: (accountId: string, userId: string) => boolean | Promise<boolean>
  ): PersonHeldFor =>
  async (personId, userId) => {
    const company = await people().companyOfPerson(personId);
    return company !== null && typeof userId === 'string' && (await isMember(company, userId)) ? company : null;
  };

const peopleUnread = (e: unknown) => ({
  error: `the company's people could not be read: ${messageOf(e)}`
});

/** Lets through only a person on the payroll of a company the signed-in person is a member of; anybody else gets 404. */
export const ownsPersonBy =
  (heldFor: PersonHeldFor): express.RequestHandler =>
  (req, res, next) => {
    heldFor(String(req.params.id), req.userId).then(
      (company) => {
        if (company === null) {
          res.status(404).json({ error: 'not found' });
          return;
        }
        next();
      },
      (e: unknown) => {
        res.status(502).json(peopleUnread(e));
      }
    );
  };

/** What the people's routes are given: the gates, the company's stores and its directory. */
export interface PeopleRouteDeps {
  readonly signedIn: express.RequestHandler;
  readonly member: express.RequestHandler;
  /** The person named in the path is on a payroll the signed-in person is a member of. */
  readonly ownsPerson: express.RequestHandler;
  /** The answer `ownsPerson` stands behind, asked of each person a read of many names. */
  readonly heldFor: PersonHeldFor;
  readonly store: PeopleRouteStore;
  readonly records: () => CompanyRecordStore;
  /** The company's people, kept with its other records: the only copy of each. */
  readonly people: () => PeopleRecords;
  readonly directoryOf: (accountId: string) => Promise<DirectoryNow>;
}

/** The version a body carries, filed as person `id` of `company` when its standing is `allowed`; or why not. */
const personFiledBy =
  (deps: PeopleRouteDeps) =>
  async (
    req: express.Request,
    company: string,
    id: string,
    allowed: readonly PersonStanding[],
    what: string,
    first = false,
    keepsStanding = false
  ): Promise<FilingAnswer> => {
    const { message, version, body } = filedIn(req.body, 'person');
    let facts: unknown;
    try {
      const sealed: unknown = JSON.parse(String(body));
      facts = typeof sealed === 'object' && sealed !== null && 'facts' in sealed ? sealed.facts : undefined;
    } catch {
      facts = undefined;
    }
    const status = typeof facts === 'object' && facts !== null && 'status' in facts ? facts.status : undefined;
    if (!allowed.some((a) => a === status)) {
      return {
        status: 422,
        body: {
          refused: 'not-this-change',
          error: `${what}, and the version filed does not say so. Nothing was filed.`
        }
      };
    }
    if (keepsStanding) {
      let newest: SealedCompanyRecord | null;
      try {
        newest = await deps.records().get(company, 'person', id);
      } catch (e) {
        return { status: 502, body: { error: `the person could not be read: ${messageOf(e)}` } };
      }
      if (newest?.facts?.status !== status) {
        return {
          status: 422,
          body: {
            refused: 'not-this-change',
            error: `${what}, and the version filed does. Change where a person stands through their status. Nothing was filed.`
          }
        };
      }
    }
    if (first !== (version === 1)) {
      return {
        status: 422,
        body: {
          refused: first ? 'not-a-new-person' : 'not-a-change',
          error: first
            ? 'a person made payable from their own sign-in is a new person, filed as their first version. Nothing was filed.'
            : 'this changes a person already on the payroll, as the next version of their record. Nothing was filed.'
        }
      };
    }
    return fileCompanyRecord(
      { records: deps.records(), accountOf: (a) => deps.store.getAccount(a), directoryOf: deps.directoryOf },
      (req as { userId?: unknown }).userId,
      { company, kind: 'person', id },
      version,
      message
    );
  };

/** The company whose payroll the person `id` is on; the person gate has already found them on one. */
const companyOfHeld = async (deps: PeopleRouteDeps, id: string): Promise<string> =>
  (await deps.people().companyOfPerson(id))!;

/** The routes that change a person, each version filed signed on a seat's device. */
const personChangeRoutes = (router: express.Router, deps: PeopleRouteDeps, json: express.RequestHandler): void => {
  const file = personFiledBy(deps);
  const companyOf = (id: string): Promise<string> => companyOfHeld(deps, id);

  /* **WHERE A PERSON STANDS**, changed on a seat's device: active, or a leaver. */
  router.post('/api/people/:id/status', deps.signedIn, deps.ownsPerson, json, async (req, res) => {
    const id = String(req.params.id);
    const company = await companyOf(id);
    const answer = await file(
      req,
      company,
      id,
      ['active', 'leaver'],
      'a status change makes a person active or a leaver'
    );
    res.status(answer.status).json(answer.body);
  });

  /* A change of a person's details, sealed and signed on a seat's device; where the person stands is not this route's to change. */
  router.post('/api/people/:id/details', deps.signedIn, deps.ownsPerson, json, async (req, res) => {
    const id = String(req.params.id);
    const company = await companyOf(id);
    const answer = await file(
      req,
      company,
      id,
      ['active', 'pending', 'leaver'],
      'a change of details leaves where a person stands as it was',
      false,
      true
    );
    res.status(answer.status).json(answer.body);
  });

  /*
   * Files the version the admitting device signed, only while a hand-over waits, then empties what waited and drops the
   * offer, so neither is a second standing copy.
   */
  router.post('/api/employees/:id/admit', deps.signedIn, deps.ownsPerson, json, async (req, res) => {
    const id = String(req.params.id);
    const company = await companyOf(id);
    const [waiting = null] = await deps.store.handoversFor(company, [id], 'employee');
    if (waiting === null) {
      res.status(409).json({
        refused: 'nothing-handed-over',
        error: 'nothing waits to be admitted for this person, so there is nothing to admit. Nothing was filed.'
      });
      return;
    }
    const answer = await file(req, company, id, ['active'], 'admitting a person makes them active');
    if (answer.status === 201) await handoversLetGo(deps.store, company, (i) => i.subjectId === id);
    res.status(answer.status).json(answer.body);
  });

  /* A signer makes themselves payable from their own device: their first person record, with the code their wallet signed. */
  router.post('/api/accounts/:id/self-payee', deps.signedIn, deps.member, json, async (req, res) => {
    const company = String(req.params.id);
    const { id } = filedIn(req.body, 'person');
    if (typeof id !== 'string') {
      res.status(400).json({ refused: 'not-a-person', error: 'nothing here is a person to file. Nothing was filed.' });
      return;
    }
    const answer = await file(
      req,
      company,
      id,
      ['active'],
      'a person made payable from their own sign-in stands active',
      true
    );
    res.status(answer.status).json(answer.body);
  });
};

/** The vendors' hand-overs, as both reads of one answer them. */
const vendorHandoversIn = (deps: PeopleRouteDeps) => {
  /** The newest of the company's invitations of the vendor `vid` that something waits on, or undefined. */
  const vendorWaiting = async (company: string, vid: string): Promise<Invite | undefined> =>
    (await deps.store.listInvites(company)).find((i) => i.subjectId === vid && i.kind === 'vendor' && i.handover);

  /** What the vendor `vid` handed over to `company`, sealed, as both reads of it answer; nothing for a vendor the company has not invited. */
  const vendorHandoverOf = async (company: string, vid: string) => ({
    inbox: (await vendorWaiting(company, vid))?.handover ?? null
  });
  return { vendorWaiting, vendorHandoverOf };
};

/** The read of what many people, or many vendors, handed over, in one request. */
const manyHandoversRoute = (
  router: express.Router,
  deps: PeopleRouteDeps,
  handoversOf: (company: string, ids: readonly string[]) => Promise<readonly { readonly inbox: unknown }[]>,
  vendorHandoverOf: (company: string, vid: string) => Promise<{ readonly inbox: unknown }>
): void => {
  /*
   * What many people (or many vendors) handed over, sealed, in the order asked. One person not this company's refuses the
   * whole request, as if they did not exist, and nothing is read.
   */
  router.post(
    '/api/accounts/:id/handovers',
    deps.signedIn,
    deps.member,
    express.json({ limit: READ_BODY_LIMIT }),
    async (req, res) => {
      const company = String(req.params.id);
      const vendors = listAsked(req.body, 'vendors', z.unknown());
      if (vendors !== null) {
        let named: readonly string[];
        try {
          named = vendors.map(assertCompanyRecordId);
        } catch (e) {
          res.status(400).json({
            refused: 'not-a-list',
            error: `${messageOf(e)}. Name one to ${READ_AT_ONCE} of the company's vendors, each by their id. Nothing was read.`
          });
          return;
        }
        res.status(200).json({ handovers: await Promise.all(named.map((vid) => vendorHandoverOf(company, vid))) });
        return;
      }
      let people: readonly string[];
      try {
        const asked = listAsked(req.body, 'people', z.unknown());
        if (asked === null) throw new Error('this is not a list of people');
        people = asked.map(assertCompanyRecordId);
      } catch (e) {
        res.status(400).json({
          refused: 'not-a-list',
          error: `${messageOf(e)}. Name one to ${READ_AT_ONCE} of the company's people, each by their id. Nothing was read.`
        });
        return;
      }
      let held: readonly (string | null)[];
      try {
        held = await Promise.all([...new Set(people)].map((p) => deps.heldFor(p, req.userId)));
      } catch (e) {
        res.status(502).json(peopleUnread(e));
        return;
      }
      if (held.some((c) => c !== company)) {
        res.status(404).json({
          refused: 'not-this-companys-person',
          error:
            "a person named is not one of this company's people, so nothing was read. Ask only for the people on this company's payroll."
        });
        return;
      }
      res.status(200).json({ handovers: await handoversOf(company, people) });
    }
  );
};

/** The routes of a vendor's hand-over: what waits, and their admission. */
const vendorRoutes = (
  router: express.Router,
  deps: PeopleRouteDeps,
  json: express.RequestHandler,
  { vendorWaiting, vendorHandoverOf }: ReturnType<typeof vendorHandoversIn>
): void => {
  /* What a vendor handed over, sealed: only an invitation of this company's names it, so another company's vendor is never read. */
  router.get('/api/accounts/:id/vendors/:vid/handover', deps.signedIn, deps.member, async (req, res) => {
    res.status(200).json(await vendorHandoverOf(String(req.params.id), String(req.params.vid)));
  });

  /* A vendor admitted: the next version of their entry, filed only while a hand-over waits; then what waited and the offer go. */
  router.post('/api/accounts/:id/vendors/:vid/admit', deps.signedIn, deps.member, json, async (req, res) => {
    const company = String(req.params.id);
    const vid = String(req.params.vid);
    if ((await vendorWaiting(company, vid)) === undefined) {
      res.status(409).json({
        refused: 'nothing-handed-over',
        error: 'nothing waits to be admitted for this vendor, so there is nothing to admit. Nothing was filed.'
      });
      return;
    }
    const { message, version } = filedIn(req.body, 'vendor');
    if (version === 1) {
      res.status(422).json({
        refused: 'not-a-change',
        error: 'admitting a vendor files the next version of their entry, not a first one. Nothing was filed.'
      });
      return;
    }
    const answer = await fileCompanyRecord(
      { records: deps.records(), accountOf: (a) => deps.store.getAccount(a), directoryOf: deps.directoryOf },
      (req as { userId?: unknown }).userId,
      { company, kind: 'vendor', id: vid },
      version,
      message
    );
    if (answer.status === 201)
      await handoversLetGo(deps.store, company, (i) => i.subjectId === vid && i.kind === 'vendor');
    res.status(answer.status).json(answer.body);
  });
};

export const peopleRoutes = (deps: PeopleRouteDeps): express.Router => {
  const router = express.Router();
  const json = express.json({ limit: '1mb' });
  /* What each person handed over, sealed, as every read of it answers: what one person's read and the list read hand back. */
  const handoversOf = async (company: string, ids: readonly string[]) =>
    (await deps.store.handoversFor(company, ids, 'employee')).map((inbox) => ({ inbox }));

  /* The people as their sealed records: each newest version, and whether a hand-over waits to be admitted. */
  router.get('/api/accounts/:id/people', deps.signedIn, deps.member, async (req, res) => {
    const company = String(req.params.id);
    let people: readonly SealedCompanyRecord[];
    try {
      people = await deps.people().peopleOf(company);
    } catch (e) {
      res.status(502).json(peopleUnread(e));
      return;
    }
    const handed = await deps.store.handoversFor(
      company,
      people.map((r) => r.id),
      'employee'
    );
    res.status(200).json({
      people: people.map((r, i) => ({ filed: toCompanyWire(r), handedOver: (handed[i] ?? null) !== null }))
    });
  });
  personChangeRoutes(router, deps, json);

  /**
   * The sealed hand-over, for the admin's own machine to open and work the confirmation code out from.
   * This route cannot read what it serves: no parameter or body here can carry the viewing key, and none may be added.
   */
  router.get('/api/employees/:id/handover', deps.signedIn, deps.ownsPerson, async (req, res) => {
    const id = String(req.params.id);
    const [handed] = await handoversOf(await companyOfHeld(deps, id), [id]);
    res.json(handed);
  });
  const vendors = vendorHandoversIn(deps);
  manyHandoversRoute(router, deps, handoversOf, vendors.vendorHandoverOf);
  vendorRoutes(router, deps, json, vendors);
  return router;
};
