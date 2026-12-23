/**
 * A company's manifest and record tree on the product's server: every filing entered by the seat that filed it, every header
 * a seat anchored, served a page or a proof at a time; it makes only the checks that need no key, and every device checks all.
 */
import express from 'express';
import { type Hex, HEX64 } from 'vaults-core/core/crypto.js';
import { isManifestEntry, isTreeHeader } from 'vaults-core/core/filings-checked.js';
import type { SealedProposal, SealedRun } from 'vaults-core/core/types.js';
import {
  companyRecordEntry,
  directoryEntry,
  ENTRIES_AT_ONCE,
  entryIdOf,
  type FiledAs,
  MANIFEST_STORES,
  type ManifestEntry,
  type ManifestEntryBody,
  manifestEntryRefusal,
  proposalEntry,
  recordKeyOf,
  runEntry,
  supersededSaid,
  vaultRecordEntry
} from 'vaults-core/midnight/record-manifest.js';
import {
  HEADERS_AT_ONCE,
  proofsOf,
  PROVEN_AT_ONCE,
  treeHeaderShapeRefusal,
  treeHeaderSigned
} from 'vaults-core/midnight/record-tree.js';
import { COMPANY_RECORD_KINDS, WIRE_RECORDS } from 'vaults-core/midnight/sealed-record-wire.js';
import { filerSeatIn, FILING_REFUSAL } from 'vaults-core/midnight/seat-directory.js';
import { z } from 'zod';

import type { ManifestRefusal } from '../db/company-store/manifest.js';
import type { PostgresStore } from '../db/postgres-store.js';
import { aReaderMay, type CompanyWriteScopeOf } from '../db/scopes.js';
import type { PostgresCompanyRecords } from '../db/vault-records.js';
import { readerAskedBeyondItsKinds, readerKindsOf } from './readers-route.js';
import { companyScopeOf, readHere } from './request-scope.js';
import {
  anchoringSeatThen,
  CHAIN_UNREAD,
  DirectoryChainUnread,
  type DirectoryNow,
  type DirectoryOf,
  signerSeatNow
} from './seat-directory-route.js';
import type { VaultRecordsKept } from './vault-records-route.js';

/** What this route needs of the store. */
export type ManifestRouteStore = Pick<PostgresStore, 'at'>;

/** Where this service keeps the records an entry can name, other than the directory. */
export interface KeptRecords {
  readonly company: Pick<PostgresCompanyRecords, 'under'>;
  readonly vault: VaultRecordsKept;
  readonly runs: (scope: CompanyWriteScopeOf) => Promise<readonly SealedRun[]>;
  readonly proposals: (scope: CompanyWriteScopeOf) => Promise<readonly SealedProposal[]>;
}

const isOneOf = <K extends string>(list: readonly K[], k: string): k is K => list.some((x) => x === k);

/** The digest of what a record's filer signed and the filer's key, or null for no signed record. */
const filedAsOf = <R extends { filedBy?: { publicKey: string } }>(
  rec: R | null | undefined,
  digest: (r: R) => string
): FiledAs | null =>
  rec?.filedBy === undefined ? null : { digest: digest(rec), filedBy: rec.filedBy.publicKey.toLowerCase() };

/**
 * The record an entry names, as this service keeps it, or null when it keeps no signed record at that version; a run is kept
 * whole and changed in place, so it is the run as kept now, and a proposal is filed once.
 */
export const filedAsIn =
  (kept: KeptRecords) =>
  async (scope: CompanyWriteScopeOf, e: ManifestEntryBody): Promise<FiledAs | null> => {
    const { company } = scope;
    switch (e.store) {
      case 'company':
        if (!isOneOf(COMPANY_RECORD_KINDS, e.kind)) return null;
        return filedAsOf(
          await kept.company.under(scope).at(e.kind, e.id, e.version),
          (r) => companyRecordEntry(r).digest
        );
      case 'vault': {
        const kind = e.kind;
        if (!isOneOf(WIRE_RECORDS, kind)) return null;
        const store = kept.vault.under(scope).of(kind);
        const rec =
          store.at !== undefined
            ? await store.at(e.id, e.version)
            : ((await store.versions(e.id)).find((v) => v.version === e.version)?.sealed ?? null);
        return filedAsOf(rec, (r) => vaultRecordEntry(kind, r).digest);
      }
      case 'run':
        return filedAsOf(
          (await kept.runs(scope)).find((r) => r.id === e.id),
          (r) => runEntry(company, r, e.version).digest
        );
      case 'proposal':
        return filedAsOf(
          (await kept.proposals(scope)).find((p) => p.id === e.id),
          (p) => proposalEntry(company, p).digest
        );
      case 'directory':
        return null;
    }
  };

/** The answer to entries the store would not enter, in words that say what to do. */
const notEnteredAnswer = (
  notNext: ManifestRefusal
): { readonly status: number; readonly body: Record<string, unknown> } => {
  const { entry, why } = notNext;
  if (why === 'superseded') {
    return {
      status: 409,
      body: { refused: 'superseded', error: `${supersededSaid(entry, notNext.newest)}. Nothing was entered.` }
    };
  }
  return {
    status: 409,
    body:
      why === 'rolled-back'
        ? {
            refused: 'rolled-back',
            error:
              `the entry for version ${entry.version} of ${entry.store} record ${entry.id} names the bytes an ` +
              'earlier version of it already names, and a record never goes back to older bytes. File it as it is now, then enter that. ' +
              'Nothing was entered.'
          }
        : {
            refused: 'not-a-newer-version',
            error:
              `the entry for version ${entry.version} of ${entry.store} ` +
              `record ${entry.id} is not newer than every version the company's records name. Reload the page and file it again. Nothing was entered.`
          }
  };
};

export const recordManifestRoutes = (deps: {
  readonly signedIn: express.RequestHandler;
  readonly member: express.RequestHandler;
  readonly store: ManifestRouteStore;
  readonly directoryOf: DirectoryOf;
  /** The record an entry names, as this service keeps it (`filedAsIn`). */
  readonly filedAs: (scope: CompanyWriteScopeOf, entry: ManifestEntryBody) => Promise<FiledAs | null>;
}): express.Router => {
  const router = express.Router();
  const base = '/api/accounts/:id/manifest';

  const recordName = z
    .object({ store: z.enum(MANIFEST_STORES), kind: z.string().max(64), id: z.string().max(128) })
    .strict();

  /** The newest version entered for each record asked, 0 for none: what a filer numbers its next entry from. */
  router.post(`${base}/newest`, deps.signedIn, deps.member, express.json({ limit: '128kb' }), async (req, res) => {
    const b = z
      .object({ records: z.array(recordName).max(ENTRIES_AT_ONCE * 4) })
      .strict()
      .safeParse(req.body ?? {});
    if (!b.success) {
      res.status(400).json({
        error: `name at most ${ENTRIES_AT_ONCE * 4} records to read the newest version of. Nothing was read.`
      });
      return;
    }
    if (readerAskedBeyondItsKinds(res, b.data.records, 'proof')) return;
    res.json({ versions: await readHere(deps.store, res, (r) => r.newestEnteredOf(b.data.records.map(recordKeyOf))) });
  });

  router.post(`${base}/entries`, deps.signedIn, deps.member, express.json({ limit: '256kb' }), async (req, res) => {
    const company = String(req.params.id);
    const b = z
      .object({ entries: z.array(z.unknown()).min(1).max(ENTRIES_AT_ONCE) })
      .strict()
      .safeParse(req.body ?? {});
    if (!b.success) {
      res
        .status(400)
        .json({ error: `this is not a list of one to ${ENTRIES_AT_ONCE} entries to enter. Nothing was entered.` });
      return;
    }
    const entries: ManifestEntry[] = [];
    for (const value of b.data.entries) {
      if (!isManifestEntry(company, value)) {
        res.status(422).json({
          refused: 'not-an-entry',
          error: `this is not an entry of this company's records: ${manifestEntryRefusal(company, value)}. Nothing was entered.`
        });
        return;
      }
      entries.push(value);
    }
    let now: DirectoryNow;
    try {
      now = await deps.directoryOf(companyScopeOf(res));
    } catch (e) {
      if (!(e instanceof DirectoryChainUnread)) throw e;
      res.status(503).json({ error: CHAIN_UNREAD(e) });
      return;
    }
    const at = deps.store.at(companyScopeOf(res));
    const filings = await at.read((r) => r.directoryFilingsOf());
    for (const e of entries) {
      /* Judged by the entry's own signature and its signer's standing, whoever hands it in: a device files again what another seat signed. */
      const seat = signerSeatNow(now, e.filedBy.publicKey);
      if (typeof seat === 'string') {
        res
          .status(403)
          .json({ refused: seat, error: `this entry is not entered: ${FILING_REFUSAL[seat]}. Nothing was entered.` });
        return;
      }
      const filing = e.store === 'directory' ? filings[e.version - 1] : undefined;
      if (e.store === 'directory' && (filing === undefined || directoryEntry(filing).digest !== e.digest)) {
        res.status(422).json({
          refused: 'not-the-directory',
          error:
            "this entry is not the digest of the company's directory at the " +
            'version it names. Reload the page and anchor again. Nothing was entered.'
        });
        return;
      }
      if (e.store === 'directory') continue;
      const kept = await deps.filedAs(companyScopeOf(res), e);
      if (kept === null || kept.digest !== e.digest) {
        res.status(422).json({
          refused: 'not-the-filed-bytes',
          error:
            `this entry names version ${e.version} of ${e.store} record ${e.id}, ` +
            'and this service keeps no signed record with exactly those bytes there. File the record first, then enter it. Nothing was entered.'
        });
        return;
      }
      if (kept.filedBy !== e.filedBy.publicKey.toLowerCase()) {
        res.status(403).json({
          refused: 'not-the-filer',
          error:
            `this entry for ${e.store} record ${e.id} is signed by another seat than ` +
            'the one that filed the record. Any seat may enter a record, but only with the entry its own filer signed. Nothing was entered.'
        });
        return;
      }
    }
    const notNext = await at.write((ops) => ops.enterInManifest(entries));
    if (notNext !== null) {
      const a = notEnteredAnswer(notNext);
      res.status(a.status).json(a.body);
      return;
    }
    res.status(201).json({ entered: entries.map(entryIdOf) });
  });

  router.get(`${base}/tree/headers`, deps.signedIn, deps.member, async (req, res) => {
    const q = z
      .object({
        after: z.coerce.number().int().min(-1),
        limit: z.coerce.number().int().min(1).max(HEADERS_AT_ONCE).optional()
      })
      .safeParse({ after: req.query.after, limit: req.query.limit });
    if (!q.success) {
      res.status(400).json({
        error: `name the batch to read after (\`after\`, from -1) and at most how many to read (\`limit\`, 1 to ${HEADERS_AT_ONCE}).`
      });
      return;
    }
    res.json(await readHere(deps.store, res, (r) => r.headersPage(q.data.after, q.data.limit ?? HEADERS_AT_ONCE)));
  });

  router.post(
    `${base}/tree/headers`,
    deps.signedIn,
    deps.member,
    express.json({ limit: '512kb' }),
    async (req, res) => {
      const company = String(req.params.id);
      const b = z
        .object({ header: z.unknown(), entries: z.array(z.unknown()).max(ENTRIES_AT_ONCE).optional() })
        .strict()
        .safeParse(req.body ?? {});
      const header = b.success ? b.data.header : undefined;
      if (!isTreeHeader(company, header) || !treeHeaderSigned(header)) {
        const why = b.success ? treeHeaderShapeRefusal(company, header) : 'it carries no header';
        res.status(422).json({
          refused: 'not-a-header',
          error:
            "this is not a header of this company's records signed by who anchors it: " +
            `${why ?? 'its signature does not cover exactly it'}. Nothing was kept.`
        });
        return;
      }
      /* The entries its changes name, handed in by a device that kept them: each an entry of this company the header names. */
      const named = new Set<string>(header.changes.map((c) => c.leaf.entryId));
      const given: ManifestEntry[] = [];
      for (const e of (b.success ? b.data.entries : undefined) ?? []) {
        const not = isManifestEntry(company, e)
          ? named.has(entryIdOf(e))
            ? null
            : 'no change of the header names it'
          : manifestEntryRefusal(company, e);
        if (not !== null || !isManifestEntry(company, e)) {
          res.status(422).json({
            refused: 'not-the-headers-entry',
            error: `an entry handed in with this header is not one of its own: ${not}. Nothing was kept.`
          });
          return;
        }
        given.push(e);
      }
      let now: DirectoryNow;
      try {
        now = await deps.directoryOf(companyScopeOf(res));
      } catch (e) {
        if (!(e instanceof DirectoryChainUnread)) throw e;
        res.status(503).json({ error: CHAIN_UNREAD(e) });
        return;
      }
      /* Judged by the header's own signature and its seat as the directory stood when it was signed, whoever hands it in. */
      const seat = anchoringSeatThen(now, header.anchoredBy.publicKey, header.dirVersion);
      if (typeof seat === 'string') {
        res
          .status(403)
          .json({ refused: seat, error: `this header is not kept: ${FILING_REFUSAL[seat]}. Nothing was kept.` });
        return;
      }
      /* Each entry handed in is judged by its signer as the directory stood at the header's version, so an anchoring seat */
      /* cannot raise another record's newest version and leave every honest later version of it refused as superseded. */
      const then = now.at?.(header.dirVersion) ?? now.dir;
      for (const e of given) {
        const filer = filerSeatIn(then, e.filedBy.publicKey);
        if (typeof filer === 'string') {
          res.status(403).json({
            refused: filer,
            error: `an entry handed in with this header is not kept: ${FILING_REFUSAL[filer]}. Nothing was kept.`
          });
          return;
        }
      }
      const refused = await deps.store.at(companyScopeOf(res)).write((ops) => ops.fileTreeHeader(header, given));
      if (refused !== null && typeof refused !== 'string') {
        const { status, body } = notEnteredAnswer(refused);
        res.status(status).json(body);
        return;
      }
      if (refused !== null) {
        res.status(422).json({
          refused: 'not-the-next-header',
          error:
            `this header is not kept: ${refused}. Read the company's records ` +
            'again and anchor again. Nothing was kept.'
        });
        return;
      }
      res.status(201).json({ kept: true });
    }
  );

  router.get(`${base}/tree/pending`, deps.signedIn, deps.member, async (req, res) => {
    const q = z.object({ root: z.string().regex(HEX64) }).safeParse({ root: req.query.root });
    if (!q.success) {
      res
        .status(400)
        .json({ error: 'name the root to read the entries not yet anchored at (`root`, 64 lower-case hex digits).' });
      return;
    }
    const root: Hex = q.data.root;
    const pending = await readHere(deps.store, res, (r) => r.entriesPendingAt(root));
    if (pending === null) {
      res.status(200).json({
        refused: 'root-not-kept',
        error:
          'this service keeps no header that makes that root, so nothing can be read ' +
          "against it. Reload the page; if it happens again, the service is withholding the company's records"
      });
      return;
    }
    const reader = readerKindsOf(res);
    res.json({ entries: reader === null ? pending : pending.filter((e) => aReaderMay(reader, e, 'proof')) });
  });

  /* Every kind a company files, in each store, so a device can ask about all of them in one read. */
  const KINDS_AT_ONCE = COMPANY_RECORD_KINDS.length + WIRE_RECORDS.length + 3;
  router.post(`${base}/tree/proofs`, deps.signedIn, deps.member, express.json({ limit: '128kb' }), async (req, res) => {
    const kind = z.object({ store: z.enum(MANIFEST_STORES), kind: z.string().max(64) }).strict();
    const b = z
      .object({
        root: z.string().regex(HEX64),
        records: z.array(recordName).max(PROVEN_AT_ONCE),
        kinds: z.array(kind).max(KINDS_AT_ONCE)
      })
      .strict()
      .safeParse(req.body ?? {});
    if (!b.success) {
      res.status(400).json({
        error: `name the root to prove against and at most ${PROVEN_AT_ONCE} records and ${KINDS_AT_ONCE} kinds. Nothing was read.`
      });
      return;
    }
    if (readerAskedBeyondItsKinds(res, [...b.data.records, ...b.data.kinds], 'proof')) return;
    const given = proofsOf(await readHere(deps.store, res, (r) => r.treeForProofs(b.data)), b.data);
    if (given === null) {
      /* Answered, not failed: a root not kept here is an answer the device acts on (it reads the head again). */
      res.status(200).json({
        refused: 'root-not-kept',
        error:
          'this service keeps no header that makes that root, so nothing can be proven ' +
          "against it. Reload the page; if it happens again, the service is withholding the company's records"
      });
      return;
    }
    res.json(given);
  });

  return router;
};
