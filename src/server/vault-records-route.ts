/** Where the server keeps a vault's sealed records, and nothing here can open one: each filing's signature is checked first, and who
 * may read or file is a required argument with no default, asked behind the sign-in; the reading device checks the key is the filer's. */
import express from 'express';
import type { Hex } from 'vaults-core/core/crypto.js';
import { messageOf, nameOf } from 'vaults-core/core/what-was-thrown.js';
import { vaultRecordEntry } from 'vaults-core/midnight/record-manifest.js';
import {
  assertWireRecord,
  assertWireVault,
  assertWireVersionNumber,
  type FiledVaultVersions,
  fromWire,
  toWire,
  type VaultRecordAsked,
  type VaultRecordsUnder,
  verifiedFiler,
  type WireFiled,
  type WireRecord,
  type WireRefusal
} from 'vaults-core/midnight/sealed-record-wire.js';
import { sealedOf, type SealedPool } from 'vaults-core/midnight/vault-pool.js';
import { z } from 'zod';

import { NotEntered } from '../db/company-store/manifest.js';
import type { CompanyWriteScopeOf } from '../db/scopes.js';
import { personSignedInOf } from './authed.js';
import { entriesSentWith, notEnteredSaid } from './entered-with-its-filing.js';
import { listAsked, READ_AT_ONCE, READ_BODY_LIMIT } from './read-at-once.js';
import { companyScopeOf } from './request-scope.js';

/** How large a filed record may be: a journal, sealed whole on every write and growing about half a kilobyte a line, keeps
 * about a hundred thousand lines (a one-megabyte body stopped a fifty-person payroll's journal in under two years). */
export const VAULT_RECORD_BODY_LIMIT = '64mb';

/** Whether this member of the checked company may read, or file, these records of this vault, answered once for the vault. */
export type MayTouchVaultRecords = (
  scope: CompanyWriteScopeOf,
  person: string,
  vault: string,
  records: readonly WireRecord[],
  act: 'read' | 'file',
  filer?: Hex
) => Promise<boolean>;

const vaultRecordAsked = z.object({ vault: z.unknown(), record: z.unknown(), every: z.boolean().optional() }).strict();

/** The vault records a list read names, each vault and record checked as the single routes check the path's, or why it names none. */
const vaultRecordsAsked = (body: unknown): readonly VaultRecordAsked[] | string => {
  const entries = listAsked(body, 'records', vaultRecordAsked);
  if (entries === null) return 'this is not a list of vault records to read';
  try {
    return entries.map((e) => ({
      vault: assertWireVault(e.vault),
      record: assertWireRecord(e.record),
      every: e.every === true
    }));
  } catch (e) {
    return `a record named is not one a vault keeps: ${messageOf(e)}`;
  }
};

/** Where the vaults' records are kept: under the company the check admitted the request to. */
export interface VaultRecordsKept {
  under(scope: CompanyWriteScopeOf): VaultRecordsUnder;
}

/** Said to a member when the vault is not kept here as their company's: which vault is never said by its address. */
const NOT_RECORDED =
  'our service has not recorded this vault as one of this company\x27s yet. If it is still being set up, press Finish on it, and it is recorded then.';

export const vaultRecordsRoutes = (deps: {
  readonly records: VaultRecordsKept;
  readonly mayTouch: MayTouchVaultRecords;
}): express.Router => {
  if (typeof deps?.mayTouch !== 'function') {
    throw new Error(
      'the vault records route is built only with an answer to who may read and file which vault\x27s records'
    );
  }
  const router = express.Router();

  const gate = async (
    req: express.Request,
    res: express.Response,
    act: 'read' | 'file',
    filing?: (vault: string, record: WireRecord) => Hex | null
  ) => {
    const person = personSignedInOf(res).person;
    let vault: string;
    let record: WireRecord;
    try {
      vault = assertWireVault(req.params.vault);
      record = assertWireRecord(req.params.record);
    } catch (e) {
      res.status(400).json({ error: messageOf(e) });
      return null;
    }
    let filer: Hex | undefined;
    if (filing) {
      const f = filing(vault, record);
      if (f === null) return null;
      filer = f;
    }
    const scope = companyScopeOf(res);
    let may: boolean;
    try {
      may = await deps.mayTouch(scope, person, vault, [record], act, filer);
    } catch (e) {
      res.status(503).json({
        error: `who may ${act} this vault\x27s records could not be decided: ${messageOf(e)}`
      });
      return null;
    }
    if (!may) {
      res.status(403).json({
        error:
          act === 'read'
            ? NOT_RECORDED
            : `${NOT_RECORDED} Or this seat may not file this vault\x27s ${record}. Nothing was filed.`
      });
      return null;
    }
    const records = deps.records.under(scope);
    return { vault, record, records, store: records.of(record) };
  };

  const unreadable = (res: express.Response, e: unknown) =>
    res.status(502).json({ error: `the record could not be read: ${messageOf(e)}` });
  /* What a read of one vault record answers: its newest version, or every version, as the wire carries them. */
  const newestOf = (record: WireRecord, sealed: SealedPool | null) => ({
    record,
    filed: sealed === null ? null : toWire(record, sealed)
  });
  const everyOf = (record: WireRecord, versions: FiledVaultVersions) => ({
    record,
    versions: versions.map((v) => toWire(record, sealedOf(v)))
  });

  router.get('/api/accounts/:id/vaults/:vault/records/:record', async (req, res) => {
    const g = await gate(req, res, 'read');
    if (!g) return;
    try {
      res.status(200).json(newestOf(g.record, await g.store.get(g.vault)));
    } catch (e) {
      unreadable(res, e);
    }
  });

  router.get('/api/accounts/:id/vaults/:vault/records/:record/versions', async (req, res) => {
    const g = await gate(req, res, 'read');
    if (!g) return;
    try {
      res.status(200).json(everyOf(g.record, await g.store.versions(g.vault)));
    } catch (e) {
      unreadable(res, e);
    }
  });

  /* One filed version, so a writer told its version is taken can read that version back without reading the whole history. */
  router.get('/api/accounts/:id/vaults/:vault/records/:record/:version', async (req, res) => {
    const g = await gate(req, res, 'read');
    if (!g) return;
    let version: number;
    try {
      version = assertWireVersionNumber(req.params.version);
    } catch (e) {
      res.status(400).json({ error: messageOf(e) });
      return;
    }
    try {
      const one = g.store.at
        ? await g.store.at(g.vault, version)
        : ((await g.store.versions(g.vault)).find((v) => v.version === version)?.sealed ?? null);
      res.status(200).json({ record: g.record, version, filed: one === null ? null : toWire(g.record, one) });
    } catch (e) {
      unreadable(res, e);
    }
  });

  /* Many vault records in one request under a company's account, each answered as its single read is; who may read is asked once
     per vault named, and one vault or record this person may not read refuses the whole request, so nothing is read. */
  router.post('/api/accounts/:id/vault-records/read', express.json({ limit: READ_BODY_LIMIT }), async (req, res) => {
    const person = personSignedInOf(res).person;
    const asked = vaultRecordsAsked(req.body);
    if (typeof asked === 'string') {
      res.status(400).json({
        refused: 'not-a-list',
        error: `${asked}. Name one to ${READ_AT_ONCE} records of the company's vaults, each by its vault and record.`
      });
      return;
    }
    const scope = companyScopeOf(res);
    const touched = [
      ...asked.reduce(
        (byVault, a) => byVault.set(a.vault, new Set([...(byVault.get(a.vault) ?? []), a.record])),
        new Map<string, ReadonlySet<WireRecord>>()
      )
    ];
    let may: boolean[];
    try {
      may = await Promise.all(
        touched.map(([vault, records]) => deps.mayTouch(scope, person, vault, [...records], 'read'))
      );
    } catch (e) {
      res.status(503).json({
        error: `who may read these vaults\x27 records could not be decided: ${messageOf(e)}. Try again in a minute.`
      });
      return;
    }
    const refused = touched.find((_, i) => may[i] !== true);
    if (refused !== undefined) {
      res.status(403).json({ error: NOT_RECORDED });
      return;
    }
    try {
      const read = await deps.records.under(scope).readEach(asked);
      res.status(200).json({
        records: asked.map((a, i) => {
          const versions = read[i] ?? [];
          return a.every
            ? everyOf(a.record, versions)
            : newestOf(a.record, versions[0] === undefined ? null : sealedOf(versions[0]));
        })
      });
    } catch (e) {
      unreadable(res, e);
    }
  });

  router.put('/api/accounts/:id/vaults/:vault/records/:record/:version', async (req, res) => {
    let version = 0;
    let sealed: ReturnType<typeof fromWire>['sealed'] | undefined;
    let digest = '';
    let signedBy: Hex | null = null;
    const g = await gate(req, res, 'file', (vault, record) => {
      try {
        version = assertWireVersionNumber(req.params.version);
        const got = fromWire(req.body, { vault, record, version });
        sealed = got.sealed;
        digest = got.wire.digest;
      } catch (e) {
        res.status(400).json({ error: messageOf(e) });
        return null;
      }
      const filer = verifiedFiler(record, sealed);
      if (filer === null) {
        res.status(403).json({
          error:
            'a filing is signed by the signer who files it, over exactly this record, its kind, its vault and ' +
            'its version, and this one is not. Nothing was filed. Sign the record with your signing key and file it again.'
        });
        return null;
      }
      signedBy = filer;
      return filer;
    });
    if (!g || sealed === undefined) return;
    /* The entry goes in the write that files the record: a filing kept without it stops every payment of its vault. */
    const sent: unknown =
      typeof req.body === 'object' && req.body !== null ? Reflect.get(req.body, 'entries') : undefined;
    const own = vaultRecordEntry(g.record, sealed);
    const given = entriesSentWith(String(req.params.id), sent, [() => ({ own, filer: signedBy })]);
    if ('why' in given) {
      const refusal: WireRefusal = { refused: 'not-filed', record: g.record, version, why: given.why };
      res.status(422).json(refusal);
      return;
    }
    /* The version this filing may take, from the newest filed: the store decides again, atomically, when it files; this answers
       the two ordinary refusals in the words both ends share before anything is sent to it. */
    let newest: SealedPool | null;
    try {
      newest = await g.store.get(g.vault);
    } catch (e) {
      unreadable(res, e);
      return;
    }
    const next = (newest?.version ?? 0) + 1;
    /* Sent again after its answer was lost: what is filed is this, and the store takes it as the one filing. */
    const sentAgain = newest?.version === version && toWire(g.record, newest).digest === digest;
    if (version < next && !sentAgain) {
      const refusal: WireRefusal = { refused: 'version-already-filed', record: g.record, version };
      res.status(409).json(refusal);
      return;
    }
    if (version > next) {
      const refusal: WireRefusal = {
        refused: 'not-the-next-version',
        record: g.record,
        version,
        why: `the next version of this record is ${next}, so nothing has been written. Read the record again and build the change on what it holds now.`
      };
      res.status(422).json(refusal);
      return;
    }
    try {
      await g.records.file(g.record, g.vault, sealed, given.entries);
    } catch (e) {
      if (e instanceof NotEntered) {
        const { error } = notEnteredSaid(e.refusal, 'Nothing was filed.');
        const refusal: WireRefusal = { refused: 'not-filed', record: g.record, version, why: error };
        res.status(422).json(refusal);
        return;
      }
      if (nameOf(e) === 'VaultPoolVersionAlreadyFiled') {
        const refusal: WireRefusal = { refused: 'version-already-filed', record: g.record, version };
        res.status(409).json(refusal);
        return;
      }
      if (nameOf(e) === 'VaultRecordRefused') {
        const refusal: WireRefusal = { refused: 'not-filed', record: g.record, version, why: messageOf(e) };
        res.status(422).json(refusal);
        return;
      }
      res.status(503).json({
        error: `version ${version} was not confirmed filed: ${messageOf(e)}`
      });
      return;
    }
    const filed: WireFiled = { filed: true, record: g.record, version, digest };
    res.status(201).json(filed);
  });

  return router;
};
