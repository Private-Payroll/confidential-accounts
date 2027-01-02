/**
 * Where the server keeps a company's sealed records, filed by its seats. Nothing here can open one. A device checks
 * every version it reads against the chain its wallet read, so it never has to trust this server.
 */
import express from 'express';
import type { SealedAccount } from 'vaults-core/core/types.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import { carriedEntryRefusal } from 'vaults-core/midnight/carried-entry.js';
import type { ManifestEntry } from 'vaults-core/midnight/record-manifest.js';
import {
  assertCompanyRecordId,
  assertCompanyRecordKind,
  assertWireVersionNumber,
  type CompanyRecordAsked,
  type CompanyRecordKind,
  fromCompanyWire,
  type SealedCompanyRecord,
  toCompanyWire,
  verifiedCompanyFiler
} from 'vaults-core/midnight/sealed-record-wire.js';
import { FILING_REFUSAL } from 'vaults-core/midnight/seat-directory.js';
import { z } from 'zod';

import { NotEntered } from '../db/company-store/manifest.js';
import type { CompanyOps, PostgresStore } from '../db/postgres-store.js';
import type { CompanyRecordsFiledUnder, PostgresCompanyRecords } from '../db/vault-records.js';
import { personSignedInOf } from './authed.js';
import { NO_ENTRY_WITH_IT, notEnteredSaid } from './entered-with-its-filing.js';
import { listAsked, READ_AT_ONCE, READ_BODY_LIMIT } from './read-at-once.js';
import { readerAskedBeyondItsKinds } from './readers-route.js';
import { companyScopeOf, scopeHere } from './request-scope.js';
import {
  CHAIN_UNREAD,
  DirectoryChainUnread,
  type DirectoryNow,
  type DirectoryOf,
  filerSeatNow
} from './seat-directory-route.js';

/** The largest body one company record may be. */
export const COMPANY_RECORD_BODY_LIMIT = '16mb';

/** What filing a company record answered: the status and the body a route sends. */
export interface FilingAnswer {
  readonly status: number;
  readonly body: Record<string, unknown>;
}

/** What filing a company record needs of the service. */
export interface FilingDeps {
  readonly records: Pick<CompanyRecordsFiledUnder, 'get' | 'file'>;
  /** What is written beside the record, in the transaction that files it. */
  readonly also?: (ops: CompanyOps) => Promise<void>;
  readonly accountOf: (accountId: string) => SealedAccount | null | Promise<SealedAccount | null>;
  /** The seat directory, against the chain now, of the company the record is filed under. */
  readonly directoryNow: () => Promise<DirectoryNow>;
}

/**
 * Files a checked record at its version, with its entry, or refuses it with the reason. The version must be the next
 * one, or the newest one sent again unchanged.
 */
const fileTheNextVersion = async (
  deps: FilingDeps,
  n: { company: string; kind: CompanyRecordKind; id: string },
  rec: SealedCompanyRecord,
  entry: ManifestEntry,
  digest: string
): Promise<FilingAnswer> => {
  const unreadable = (e: unknown): FilingAnswer => ({
    status: 502,
    body: { error: `the record could not be read: ${messageOf(e)}` }
  });
  let newest: SealedCompanyRecord | null;
  try {
    newest = await deps.records.get(n.kind, n.id);
  } catch (e) {
    return unreadable(e);
  }
  const next = (newest?.version ?? 0) + 1;
  /*
   * When the answer to the first sending was lost, the same record is sent again. The store then takes both as one
   * filing.
   */
  const sentAgain = newest?.version === rec.version && toCompanyWire(newest).digest === digest;
  const taken = `version ${rec.version} of this record is already filed. Read it again and build the change on what it holds now.`;
  if (rec.version < next && !sentAgain)
    return {
      status: 409,
      body: { refused: 'version-already-filed', kind: n.kind, id: n.id, version: rec.version, error: taken }
    };
  if (rec.version > next) {
    return {
      status: 422,
      body: {
        refused: 'not-the-next-version',
        kind: n.kind,
        id: n.id,
        version: rec.version,
        error: `the next version of this record is ${next}. Read it again and build the change on what it holds now.`
      }
    };
  }
  try {
    await deps.records.file(rec, [entry], deps.also);
  } catch (e) {
    if (e instanceof NotEntered) return { status: 409, body: { ...notEnteredSaid(e.refusal, 'Nothing was filed.') } };
    if (e instanceof Error && e.name === 'VaultPoolVersionAlreadyFiled') {
      return {
        status: 409,
        body: { refused: 'version-already-filed', kind: n.kind, id: n.id, version: rec.version, error: taken }
      };
    }
    return {
      status: 503,
      body: { error: `version ${rec.version} was not confirmed filed: ${messageOf(e)}` }
    };
  }
  return { status: 201, body: { filed: true, kind: n.kind, id: n.id, version: rec.version, digest } };
};

/** One company record version checked and filed, or refused: every route that files a company record files it here. */
export const fileCompanyRecord = async (
  deps: FilingDeps,
  person: unknown,
  n: { company: string; kind: CompanyRecordKind; id: string },
  pathVersion: unknown,
  message: unknown
): Promise<FilingAnswer> => {
  const account = await deps.accountOf(n.company);
  if (typeof person !== 'string' || account === null) return { status: 404, body: { error: 'account not found' } };
  let rec: SealedCompanyRecord;
  let digest: string;
  try {
    const version = assertWireVersionNumber(pathVersion);
    const got = fromCompanyWire(message, { ...n, version });
    rec = got.sealed;
    digest = got.wire.digest;
  } catch (e) {
    return { status: 400, body: { error: messageOf(e) } };
  }
  const filer = verifiedCompanyFiler(rec);
  if (filer === null) {
    return {
      status: 403,
      body: {
        refused: 'not-signed',
        error:
          'a company record is signed by the seat that files it, over exactly this record, and this one is not. Nothing was filed.'
      }
    };
  }
  /*
   * The entry is kept and served with the record, so any seat's device can enter a version whose entry never reached
   * the records.
   */
  const { entry } = rec;
  if (entry === undefined)
    return {
      status: 422,
      body: { refused: 'no-entry', error: `this record was not filed, because ${NO_ENTRY_WITH_IT}. Nothing was filed.` }
    };
  const carried = carriedEntryRefusal(rec);
  if (carried !== null) {
    return {
      status: 422,
      body: {
        refused: 'not-its-entry',
        error: `this record was not filed, because ${carried}. File it again from your own device. Nothing was filed.`
      }
    };
  }
  let now: DirectoryNow;
  try {
    now = await deps.directoryNow();
  } catch (e) {
    if (!(e instanceof DirectoryChainUnread)) throw e;
    return { status: 503, body: { error: CHAIN_UNREAD(e) } };
  }
  const seat = filerSeatNow(now, person, filer);
  if (typeof seat === 'string') {
    const remedy =
      seat === 'no-entry'
        ? " Set up your vault keys again on your own device: that enters your seat in the company's directory."
        : '';
    return {
      status: 403,
      body: { refused: seat, error: `this record was not filed, because ${FILING_REFUSAL[seat]}.${remedy}` }
    };
  }
  return fileTheNextVersion(deps, n, rec, entry, digest);
};

/** A version as the wire carries it, or `null` for a record never filed: how every read here answers one. */
const wireOrNone = (rec: SealedCompanyRecord | null) => (rec === null ? null : toCompanyWire(rec));

const recordAsked = z.object({ kind: z.unknown(), id: z.unknown(), every: z.boolean().optional() }).strict();

/** The records a list read names, each kind and id checked as the single routes check the path's, or why it names none. */
const recordsAsked = (body: unknown): readonly CompanyRecordAsked[] | string => {
  const entries = listAsked(body, 'records', recordAsked);
  if (entries === null) return 'this is not a list of records to read';
  try {
    return entries.map((e) => ({
      kind: assertCompanyRecordKind(e.kind),
      id: assertCompanyRecordId(e.id),
      every: e.every === true
    }));
  } catch (e) {
    return `a record named is not one this service keeps: ${messageOf(e)}`;
  }
};

export const companyRecordsRoutes = (deps: {
  readonly signedIn: express.RequestHandler;
  readonly member: express.RequestHandler;
  readonly records: Pick<PostgresCompanyRecords, 'under' | 'readsUnder'>;
  readonly store: Pick<PostgresStore, 'at'>;
  /** The company's seat directory, as every filing this server holds makes it against the chain now. */
  readonly directoryOf: DirectoryOf;
}): express.Router => {
  const router = express.Router();
  const base = '/api/accounts/:id/records/:kind/:rid';

  const named = (
    req: express.Request,
    res: express.Response
  ): { company: string; kind: CompanyRecordKind; id: string } | null => {
    try {
      return {
        company: String(req.params.id),
        kind: assertCompanyRecordKind(req.params.kind),
        id: assertCompanyRecordId(req.params.rid)
      };
    } catch (e) {
      res.status(400).json({ error: messageOf(e) });
      return null;
    }
  };
  /* What a read of one record answers: its newest version, or every version, as the wire carries them. */
  const newestOf = (kind: CompanyRecordKind, id: string, filed: SealedCompanyRecord | null) => ({
    kind,
    id,
    filed: wireOrNone(filed)
  });
  const everyOf = (kind: CompanyRecordKind, id: string, versions: readonly SealedCompanyRecord[]) => ({
    kind,
    id,
    versions: versions.map(toCompanyWire)
  });
  const unreadable = (res: express.Response, e: unknown) =>
    res.status(502).json({ error: `the record could not be read: ${messageOf(e)}` });

  router.get(base, deps.signedIn, deps.member, async (req, res) => {
    const n = named(req, res);
    if (!n) return;
    try {
      res.status(200).json(newestOf(n.kind, n.id, await deps.records.readsUnder(scopeHere(res)).get(n.kind, n.id)));
    } catch (e) {
      unreadable(res, e);
    }
  });

  router.get(`${base}/versions`, deps.signedIn, deps.member, async (req, res) => {
    const n = named(req, res);
    if (!n) return;
    try {
      res.status(200).json(everyOf(n.kind, n.id, await deps.records.readsUnder(scopeHere(res)).versions(n.kind, n.id)));
    } catch (e) {
      unreadable(res, e);
    }
  });

  router.get(`${base}/:version`, deps.signedIn, deps.member, async (req, res) => {
    const n = named(req, res);
    if (!n) return;
    let version: number;
    try {
      version = assertWireVersionNumber(req.params.version);
    } catch (e) {
      res.status(400).json({ error: messageOf(e) });
      return;
    }
    try {
      res.status(200).json({
        kind: n.kind,
        id: n.id,
        version,
        filed: wireOrNone(await deps.records.readsUnder(scopeHere(res)).at(n.kind, n.id, version))
      });
    } catch (e) {
      unreadable(res, e);
    }
  });

  /*
   * Many records in one request, each answered as a single read answers it. A reader must be granted the kind of every
   * record asked for; one that is not granted refuses the whole request.
   */
  router.post(
    '/api/accounts/:id/records/read',
    deps.signedIn,
    deps.member,
    express.json({ limit: READ_BODY_LIMIT }),
    async (req, res) => {
      const asked = recordsAsked(req.body);
      if (typeof asked === 'string') {
        res.status(400).json({
          refused: 'not-a-list',
          error: `${asked}. Name one to ${READ_AT_ONCE} of the company's records, each by its kind and id. Nothing was read.`
        });
        return;
      }
      if (
        readerAskedBeyondItsKinds(
          res,
          asked.map(({ kind, id }) => ({ store: 'company' as const, kind, id })),
          'body'
        )
      )
        return;
      try {
        const read = await deps.records.readsUnder(scopeHere(res)).readEach(asked);
        res.status(200).json({
          records: asked.map((r, i) =>
            r.every ? everyOf(r.kind, r.id, read[i] ?? []) : newestOf(r.kind, r.id, read[i]?.[0] ?? null)
          )
        });
      } catch (e) {
        unreadable(res, e);
      }
    }
  );

  router.put(
    `${base}/:version`,
    deps.signedIn,
    deps.member,
    express.json({ limit: COMPANY_RECORD_BODY_LIMIT }),
    async (req, res) => {
      const n = named(req, res);
      if (!n) return;
      /* A person is filed only through the people routes, which say what each change of a person is. */
      if (n.kind === 'person') {
        res.status(405).json({
          refused: 'not-this-route',
          error:
            'a person is filed through the people routes, as an invitation, a status, an admission or making yourself payable, and never here. Nothing was filed.'
        });
        return;
      }
      /*
       * The roster is also refused here. It changes only when a signer is admitted or gives their vault keys, through
       * `signerRoutes`.
       */
      if (n.kind === 'roster') {
        res.status(405).json({
          refused: 'not-this-route',
          error:
            "the company's roster is filed as a signer is admitted or gives their vault keys, and never here. Nothing was filed."
        });
        return;
      }
      const scope = companyScopeOf(res);
      const answer = await fileCompanyRecord(
        {
          records: deps.records.under(scope),
          accountOf: () => deps.store.at(scope).read((r) => r.getAccount()),
          directoryNow: () => deps.directoryOf(scope)
        },
        personSignedInOf(res).person,
        n,
        req.params.version,
        req.body
      );
      res.status(answer.status).json(answer.body);
    }
  );

  return router;
};
