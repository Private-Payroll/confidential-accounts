// A company's signers on the product's server: its roster filed by its seats' devices, its vault keys offered, and nothing here opens it.
import express from 'express';
import { z } from 'zod';

import type { Ledger } from '../core/ledger.js';
import { ROSTER_ID } from '../core/roster-record.js';
import { type CompanyVaultKeyIndex, offerAsKept, type VaultKeysOffer } from '../core/vault-keys.js';
import { messageOf } from '../core/what-was-thrown.js';
import { type CompanyOps, partVersionsOf, type PostgresStore, profileOf, versionOf } from '../db/postgres-store.js';
import type { CompanyRecordStore } from '../midnight/sealed-record-wire.js';
import { fileCompanyRecord, type FilingAnswer } from './company-records-route.js';
import type { DirectoryNow } from './seat-directory-route.js';

/** What these routes need of the service's store. */
export type SignerRouteStore = Pick<PostgresStore, 'getAccount' | 'vaultKeysOffersOf' | 'inCompany'>;

const HEX64 = /^[0-9a-f]{64}$/u;
const low = (h: unknown): string => String(h ?? '').toLowerCase();

/** Whether the index a roster filing makes holds an offer's keys: its records key and its signing key. */
const offerIsIn = (index: CompanyVaultKeyIndex, o: VaultKeysOffer): boolean =>
  index.readers.some((r) => low(r) === low(o.recordsKey)) && index.filers.some((f) => low(f) === low(o.signingKey));
const FILED = z.object({ version: z.number().int().min(1), message: z.unknown() }).strict();
/* The index a roster filing makes: records keys and filing keys, and never a wallet key. */
const INDEX = z
  .object({
    accountId: z.string(),
    signerCount: z.number().int().min(0),
    readers: z.array(z.string()),
    filers: z.array(z.string())
  })
  .strict();

export const signerRoutes = (deps: {
  readonly signedIn: express.RequestHandler;
  readonly member: express.RequestHandler;
  readonly store: SignerRouteStore;
  readonly records: () => CompanyRecordStore;
  readonly ledger: Pick<Ledger, 'status'> & Partial<Pick<Ledger, 'holdsSigner'>>;
  readonly directoryOf: (accountId: string) => Promise<DirectoryNow>;
}): express.Router => {
  const router = express.Router();
  const json = express.json({ limit: '2mb' });
  const personOf = (req: express.Request): unknown => (req as { userId?: unknown }).userId;
  /** The company's records, a roster's version filed in one transaction with what `also` writes beside it. */
  const filingWith = (also: (ops: CompanyOps) => Promise<void>): CompanyRecordStore => {
    const records = deps.records();
    return {
      get: (c, k, i) => records.get(c, k, i),
      versions: (c, k, i) => records.versions(c, k, i),
      readEach: (c, asked) => records.readEach(c, asked),
      at: (c, k, i, v) => records.at(c, k, i, v),
      put: (rec) =>
        deps.store.inCompany(rec.company, async (ops) => {
          await ops.putCompanyRecord(rec);
          await also(ops);
        })
    };
  };
  /* The roster filed after every chain read the filing makes, with what goes with it in the transaction it is written in. */
  const fileRoster = (
    req: express.Request,
    company: string,
    filed: z.infer<typeof FILED>,
    also: (ops: CompanyOps) => Promise<void>
  ): Promise<FilingAnswer> =>
    fileCompanyRecord(
      { records: filingWith(also), accountOf: (a) => deps.store.getAccount(a), directoryOf: deps.directoryOf },
      personOf(req),
      { company, kind: 'roster', id: ROSTER_ID },
      filed.version,
      filed.message
    );
  /** The company's vault key index written on the version of it read in the same transaction. */
  const putTheIndex = async (ops: CompanyOps, index: CompanyVaultKeyIndex): Promise<void> => {
    const kept = await ops.getVaultKeyIndex();
    await ops.putVaultKeyIndex(index, kept === null ? 0 : versionOf(kept));
  };
  const holds = async (accountId: string, seat: string): Promise<boolean | null> => {
    try {
      return typeof deps.ledger.holdsSigner === 'function' ? await deps.ledger.holdsSigner(accountId, seat) : null;
    } catch {
      return null;
    }
  };

  /*
   * A new signer's vault keys, sealed on their device under the company's roster key, kept once the chain holds the seat; each
   * person's own offer is replaced only by them, so nobody's keeps another's out, and each member's device judges it.
   */
  router.put('/api/accounts/:id/vault-keys', deps.signedIn, deps.member, json, async (req, res) => {
    const b = z
      .object({ offer: z.unknown() })
      .strict()
      .safeParse(req.body ?? {});
    const person = String(personOf(req));
    const offer = b.success ? offerAsKept(b.data.offer, person) : null;
    if (offer === null) {
      res.status(400).json({
        error:
          "this is not an offer of a signer's vault keys. Vault keys are offered sealed under the company's roster key, with the seat and the filing and records keys beside them, and never with a key that opens the company. Nothing was kept."
      });
      return;
    }
    const company = String(req.params.id);
    const seat = offer.seat;
    let directory: DirectoryNow;
    try {
      directory = await deps.directoryOf(company);
    } catch (e) {
      res.status(503).json({
        error: `whose seat this is could not be read, so your vault keys are not kept yet: ${messageOf(e)}. Nothing was kept. Try again.`
      });
      return;
    }
    /* Kept for any entry this person filed for the seat: the service judges no entry, so one another member filed first keeps nobody out. */
    const forThisSeat = directory.dir.seats.filter((x) => x.seat === seat);
    if (forThisSeat.length > 0 && !forThisSeat.some((x) => x.person === person)) {
      res.status(403).json({
        refused: 'not-your-seat',
        error:
          "the company's directory holds no entry of yours for this seat, so these vault keys are not kept for it. Nothing was kept."
      });
      return;
    }
    const held = await holds(company, seat);
    if (held !== true) {
      res.status(held === null ? 503 : 409).json({
        refused: 'not-seated',
        error:
          held === null
            ? "whether the company's account holds your seat could not be read, so your vault keys are not kept yet. Nothing was kept. Try again."
            : "the company's account does not hold the seat these vault keys are for, so they are not kept. Nothing was kept."
      });
      return;
    }
    /* This person's own earlier offer for the seat is the one replaced, on the version read. */
    await deps.store.inCompany(company, async (ops) => {
      const earlier = (await ops.vaultKeysOffersOf()).find((o) => o.seat === offer.seat && o.person === offer.person);
      await ops.putVaultKeysOffer(offer, earlier === undefined ? 0 : versionOf(earlier));
    });
    res.status(201).json({ offered: true });
  });

  /* The vault keys offered and not yet folded in, for a seat's device to check and fold into the roster. */
  router.get('/api/accounts/:id/vault-keys/offers', deps.signedIn, deps.member, async (req, res) => {
    res.status(200).json({ offers: await deps.store.vaultKeysOffersOf(String(req.params.id)) });
  });

  /*
   * The roster filed by a seat the company believes; of the offers for the seats it folded, only those whose keys its index
   * holds go with it, so every other offer stays open for its own signer to replace or the next fold to take.
   */
  router.post('/api/accounts/:id/roster', deps.signedIn, deps.member, json, async (req, res) => {
    const b = z
      .object({
        roster: FILED,
        folded: z.array(z.string().regex(HEX64)),
        index: INDEX
      })
      .strict()
      .safeParse(req.body ?? {});
    const company = String(req.params.id);
    if (!b.success || b.data.index.accountId !== company) {
      res
        .status(400)
        .json({ error: 'this is not a roster to file, with the offers it folds in and its index. Nothing was filed.' });
      return;
    }
    const { folded, index } = b.data;
    const answer = await fileRoster(req, company, b.data.roster, async (ops) => {
      const gone = (await ops.vaultKeysOffersOf()).filter(
        (o) => folded.includes(o.seat.toLowerCase()) && offerIsIn(index, o)
      );
      await ops.dropVaultKeysOffers(gone.map((o) => ({ seat: o.seat, person: o.person, builtOn: versionOf(o) })));
      await putTheIndex(ops, index);
    });
    res.status(answer.status).json(answer.body);
  });

  /* A signer admitted once the chain holds their seat: the roster with them in it, filed with the member gate's plain record of them. */
  router.post('/api/accounts/:id/signers/:signerId/admit', deps.signedIn, deps.member, json, async (req, res) => {
    const b = z
      .object({
        roster: FILED,
        leaf: z.string().regex(HEX64),
        index: INDEX,
        wrap: z
          .object({ ephemeral: z.string().regex(HEX64), iv: z.string(), tag: z.string(), body: z.string() })
          .strict()
      })
      .strict()
      .safeParse(req.body ?? {});
    const company = String(req.params.id);
    const signerId = String(req.params.signerId);
    if (!b.success || b.data.index.accountId !== company) {
      res.status(400).json({
        error:
          "this is not an admission: the roster, the seat the chain holds, and the company's key wrapped to them. Nothing was filed."
      });
      return;
    }
    const before = (await deps.store.getAccount(company))!;
    if (!before.pendingSigners.some((p) => p.id === signerId)) {
      res.status(409).json({
        refused: 'not-waiting',
        error: 'that person is not waiting for a seat on this company. Reload the page. Nothing was filed.'
      });
      return;
    }
    const held = await holds(company, b.data.leaf);
    if (held !== true) {
      res.status(held === null ? 503 : 409).json({
        refused: 'not-seated',
        error:
          held === null
            ? 'whether the chain holds this seat could not be read, so nobody was admitted. Nothing was filed. Try again.'
            : 'the chain does not hold this seat yet, so nobody was admitted. Nothing was filed. Try again once it shows it.'
      });
      return;
    }
    /* How many signers the chain seats, read before the filing so nothing waits on the chain inside its transaction. */
    let seated: number | null;
    try {
      seated = (await deps.ledger.status(company))?.signerCount ?? null;
    } catch {
      seated = null;
    }
    const { wrap, index } = b.data;
    const answer = await fileRoster(req, company, b.data.roster, async (ops) => {
      const fresh = (await ops.getAccount())!;
      const read = partVersionsOf(fresh);
      const waiting = fresh.pendingSigners.find((p) => p.id === signerId);
      if (waiting?.userId && !fresh.memberUserIds.includes(waiting.userId))
        await ops.writeMembers([...fresh.memberUserIds, waiting.userId], read.members);
      await ops.writePendingSigners(
        fresh.pendingSigners.filter((p) => p.id !== signerId),
        read.pendingSigners
      );
      const wrappedKeys = [...fresh.wrappedKeys.filter((w) => w.signerId !== signerId), { signerId, ...wrap }];
      await ops.writeKeys({ wrappedKeys, inboxPublicKey: fresh.inboxPublicKey, keyEpoch: fresh.keyEpoch }, read.keys);
      await ops.writeProfile({ ...profileOf(fresh), signerCount: seated ?? fresh.signerCount + 1 }, read.profile);
      await putTheIndex(ops, index);
    });
    res.status(answer.status).json(answer.body);
  });

  return router;
};
