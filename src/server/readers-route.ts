// The readers a company's signers put in force, as the service keeps them, and the member gate that lets them read.
import express from 'express';

import { READER_PURPOSES } from '../core/roles.js';
import type { SealedAccount } from '../core/types.js';
import { partVersionsOf, type PostgresStore, VersionMoved } from '../db/postgres-store.js';
import { HEX64 } from '../midnight/directory-change-shape.js';
import {
  entriesDigestOf,
  type GrantEntry,
  grantsChangeCounted,
  grantsChangeRefusal,
  kindsAReaderFetches,
  narrowsOnly,
  readersMessage,
  readersNamedIn
} from '../midnight/grants-record.js';
import { type ManifestEntryBody, recordKeyOf } from '../midnight/record-manifest.js';
import { DIRECTORY, FOUNDING_RECORDS } from '../midnight/records-held.js';
import type { CompanyRecordKind } from '../midnight/sealed-record-wire.js';
import type { SeatSignature } from '../midnight/seat-directory.js';
import { barReadable } from '../midnight/seat-quorum.js';
import { CHAIN_UNREAD, type DirectoryNow } from './seat-directory-route.js';
import type {} from './signed-in-request.js';

/**
 * The readers the service keeps for a company: the change they come from, their ids, the kinds each may fetch, and the
 * entries a later narrowing is judged against. Kept without kinds, its readers fetch nothing until handed in again.
 */
export interface ReadersKept {
  readonly sequence: number;
  readonly userIds: readonly string[];
  readonly kinds?: Readonly<Record<string, readonly CompanyRecordKind[]>>;
  readonly granted?: readonly GrantEntry[];
}

/** A company's account record as the service keeps it, with its readers beside its members. */
export type AccountWithReaders = SealedAccount & { readonly readers?: ReadersKept };

/** What the readers route needs of the store: the account read, and its readers part written on the version read. */
export type ReadersStore = Pick<PostgresStore, 'getAccount' | 'writeReaders'>;

/** A company's account record as it is served, without the readers the gate keeps or the kinds each reads. */
export const withoutReaders = <T extends object>(account: T) => {
  const { readers: _kept, ...served } = account as T & { readers?: unknown };
  return served;
};

/** The readers the service keeps for a company, none when it keeps none. */
export const readersOf = (account: AccountWithReaders | null | undefined): readonly string[] =>
  account?.readers?.userIds ?? [];

/**
 * The reads a reader's device makes for what its grant names, and nothing else; never the invitations, the people, a
 * vault's records or any route that hands names or emails in plain.
 */
const READER_ROUTES: readonly {
  readonly method: string;
  readonly path: RegExp;
  readonly store?: 'run' | 'proposal';
}[] = [
  { method: 'GET', path: /^\/api\/accounts\/[^/]+$/u },
  { method: 'GET', path: /^\/api\/accounts\/[^/]+\/records\/([^/]+)\/([^/]+)(?:\/versions|\/[0-9]+)?$/u },
  { method: 'POST', path: /^\/api\/accounts\/[^/]+\/records\/read$/u },
  { method: 'GET', path: /^\/api\/accounts\/[^/]+\/runs$/u, store: 'run' },
  { method: 'GET', path: /^\/api\/accounts\/[^/]+\/proposals$/u, store: 'proposal' },
  { method: 'GET', path: /^\/api\/accounts\/[^/]+\/directory$/u },
  { method: 'POST', path: /^\/api\/accounts\/[^/]+\/manifest\/newest$/u },
  { method: 'POST', path: /^\/api\/accounts\/[^/]+\/manifest\/tree\/proofs$/u },
  { method: 'GET', path: /^\/api\/accounts\/[^/]+\/manifest\/tree\/(?:pending|headers)$/u }
];

/** The kinds of record a company's reader may fetch, none when the service keeps none for it. */
export const kindsOf = (account: AccountWithReaders | null | undefined, userId: string): readonly string[] => {
  const kinds = account?.readers?.kinds;
  return kinds !== undefined && Object.hasOwn(kinds, userId) ? (kinds[userId] ?? []) : [];
};

/** Where the member gate leaves the kinds of an admitted reader for the route it passes to; a member has none left. */
const READER_KINDS = 'readerKinds';

/** The kinds the reader this request was admitted for may fetch, or null when a member of the company asks. */
export const readerKindsOf = (res: express.Response): readonly string[] | null => {
  const kinds: unknown = res.locals[READER_KINDS];
  return Array.isArray(kinds) ? kinds.filter((k): k is string => typeof k === 'string') : null;
};

/* The records every reader's wallet proves to judge the company's roster, by exact name, whatever its grant reads. */
const PROVEN_BY_EVERY_READER: ReadonlySet<string> = new Set([DIRECTORY, ...FOUNDING_RECORDS].map(recordKeyOf));

/**
 * Whether a reader whose grant reads these kinds may be served this record's proof or body. The directory's and the
 * founding records' proofs pass by name, as every reader's wallet proves them to judge the roster.
 */
type ManifestName = Pick<ManifestEntryBody, 'store' | 'kind' | 'id'>;
export type ReaderAsks = 'proof' | 'body';
export const aReaderMay = (kinds: readonly string[], r: ManifestName, asks: ReaderAsks): boolean => {
  if (asks === 'proof' && (r.store === 'directory' || PROVEN_BY_EVERY_READER.has(recordKeyOf(r)))) return true;
  return r.store !== 'vault' && (r.store === 'company' || r.kind === r.store) && kinds.includes(r.kind);
};

/**
 * Whether a request is one of the reads this reader may make, judged on the path it was routed by, mount and all; the
 * query is never part of that path.
 */
const aReadersRead = (req: express.Request, kinds: readonly string[]): boolean => {
  const path = req.baseUrl + req.path;
  return READER_ROUTES.some((r) => {
    if (r.method !== req.method) return false;
    const m = r.path.exec(path);
    if (m === null) return false;
    const kind = r.store ?? m[1];
    return kind === undefined || aReaderMay(kinds, { store: r.store ?? 'company', kind, id: m[2] ?? '' }, 'body');
  });
};

/* Every kind some purpose a reader can be granted reads: a name outside it is never served to any reader. */
const KINDS_A_GRANT_CAN_READ: readonly string[] = kindsAReaderFetches([
  ...new Set(Object.values(READER_PURPOSES).flat())
]);

/**
 * Refuses a reader that asks the manifest for a name outside its grant's kinds, saying what clears it, and answers
 * whether it did; a member is never refused here.
 */
export const readerAskedBeyondItsKinds = (
  res: express.Response,
  asked: readonly (Omit<ManifestName, 'id'> & { readonly id?: string })[],
  asks: ReaderAsks
): boolean => {
  const kinds = readerKindsOf(res);
  const beyond = kinds === null ? undefined : asked.find((r) => !aReaderMay(kinds, { ...r, id: r.id ?? '' }, asks));
  if (beyond === undefined) return false;
  res.status(403).json({
    refused: 'not-a-kind-read',
    error:
      `a reader of this company is served only records of the kinds its grant reads, and this asks for ${beyond.store} records ` +
      `of kind ${beyond.kind}. Nothing was read. Ask only for the kinds the grant names` +
      (aReaderMay(KINDS_A_GRANT_CAN_READ, { ...beyond, id: beyond.id ?? '' }, asks)
        ? ", or the company's signers grant a purpose that reads this kind, from their wallets."
        : '.')
  });
  return true;
};

/**
 * The member gate: a member passes on every route, a kept reader only on the reads its grant needs, with its kinds left
 * for the route; anyone else is told the account is not found.
 */
export const memberOrReaderReading =
  (
    isMember: (accountId: string, userId: string) => boolean | Promise<boolean>,
    accountOf: (accountId: string) => AccountWithReaders | null | Promise<AccountWithReaders | null>
  ): express.RequestHandler =>
  (req, res, next) => {
    const id = String(req.params.id);
    const user = req.userId ?? '';
    const gate = async (): Promise<void> => {
      if (user !== '' && (await isMember(id, user))) {
        next();
        return;
      }
      const account = user === '' ? null : await accountOf(id);
      const kinds = kindsOf(account, user);
      if (readersOf(account).includes(user) && aReadersRead(req, kinds)) {
        res.locals[READER_KINDS] = [...kinds];
        next();
        return;
      }
      res.status(404).json({ error: 'account not found' });
    };
    gate().catch((e: unknown) => {
      next(e);
    });
  };

const NAME = /^[A-Za-z0-9._:@-]{1,128}$/u;
const MOST_READERS = 256;

/** A list of readers as a signer's wallet hands it in. */
interface ReadersList {
  readonly sequence: number;
  readonly readers: string[];
  readonly entries: string;
  readonly granted: GrantEntry[];
  readonly signatures: SeatSignature[];
}

/** The list handed in, or why it is not one: a change's number, the readers in order each once, the entries' digest, the entries, signatures. */
const listOf = (b: unknown): ReadersList | string => {
  if (
    typeof b !== 'object' ||
    b === null ||
    !('sequence' in b) ||
    typeof b.sequence !== 'number' ||
    !Number.isSafeInteger(b.sequence) ||
    b.sequence < 1
  )
    return 'it names no change of the read grants';
  const { sequence } = b;
  const readers = 'readers' in b ? b.readers : undefined;
  if (
    !Array.isArray(readers) ||
    readers.length > MOST_READERS ||
    !readers.every((r) => typeof r === 'string' && NAME.test(r)) ||
    readers.some((r, i, all) => i > 0 && !(String(all[i - 1]) < String(r)))
  )
    return 'its readers are not person ids in order, each once';
  const entries = 'entries' in b ? b.entries : undefined;
  if (typeof entries !== 'string' || !HEX64.test(entries)) return "it carries no digest of the grants' entries";
  const granted = 'granted' in b ? b.granted : undefined;
  if (
    !Array.isArray(granted) ||
    granted.length > MOST_READERS ||
    grantsChangeRefusal({ sequence, entries: granted }) !== null
  )
    return 'it carries no entries of the grants in the one shape a grant is held in';
  const signatures = 'signatures' in b ? b.signatures : undefined;
  if (!Array.isArray(signatures)) return 'it carries no signatures';
  return { sequence, readers, entries, granted, signatures };
};

/** Whether the entries handed in are the ones the signed digest and the list of readers name. */
const theSignedEntries = (granted: readonly GrantEntry[], readers: readonly string[], entries: string): boolean =>
  entriesDigestOf(granted) === entries.toLowerCase() && readersNamedIn(granted).join(',') === readers.join(',');

/** An answer refusing a list, with its status. */
interface Refusal {
  readonly status: number;
  readonly body: Readonly<Record<string, unknown>>;
}

/** Why a list is not kept against the chain read now, or null when signatures of seats the chain holds reach its seat bar. */
const refusedAtTheBar = async (
  directoryOf: (accountId: string) => Promise<DirectoryNow>,
  id: string,
  list: ReadersList,
  kept: ReadersKept | undefined
): Promise<Refusal | null> => {
  let now: DirectoryNow;
  try {
    now = await directoryOf(id);
  } catch (e) {
    return { status: 503, body: { error: CHAIN_UNREAD(e) } };
  }
  const chain = now.chain;
  if (chain === null) {
    return {
      status: 503,
      body: { error: CHAIN_UNREAD(new Error('the company has no account on the chain the service can read')) }
    };
  }
  const { sequence, readers, entries, granted, signatures } = list;
  const narrows = kept?.granted !== undefined && sequence > kept.sequence && narrowsOnly(kept.granted, granted);
  const n = grantsChangeCounted(
    now.dir.seats,
    readersMessage(id, sequence, readers, entries.toLowerCase()),
    signatures,
    (seat) => chain.seats.seats.includes(seat.seat),
    narrows
  );
  if (typeof n === 'string') {
    return {
      status: 422,
      body: {
        refused: 'not-signed',
        error:
          'a signature on this list of readers does not verify, or one key signed it twice, so it was not kept. Each signer signs the change again from their wallet.'
      }
    };
  }
  if (!barReadable(chain)) {
    return {
      status: 503,
      body: {
        error:
          'the chain was read without the approvals a change of who is seated needs, so no signature on this list of readers was counted and it was not kept. Hand it in again.'
      }
    };
  }
  const bar = Number(chain.seatBar);
  if (n < bar) {
    return {
      status: 403,
      body: {
        refused: 'below-quorum',
        error: `this list of readers is signed by ${n} of the seats the account holds, and a change of who reads needs ${bar}, as a change of who is seated does. It is kept once the other signers sign it in their own wallets.`
      }
    };
  }
  return null;
};

/** The route a signer's wallet hands the readers of the grants in force to, with the signatures that put them in force. */
export const readersRoutes = (deps: {
  readonly signedIn: express.RequestHandler;
  readonly member: express.RequestHandler;
  readonly store: ReadersStore;
  /** The company's seat directory against the chain now (`seat-directory-route.ts` `directoryOf`). */
  readonly directoryOf: (accountId: string) => Promise<DirectoryNow>;
}): express.Router => {
  const router = express.Router();
  router.post(
    '/api/accounts/:id/readers',
    deps.signedIn,
    deps.member,
    express.json({ limit: '128kb' }),
    async (req, res) => {
      const id = String(req.params.id);
      const list = listOf(req.body);
      if (typeof list === 'string') {
        res.status(400).json({
          refused: 'not-a-list',
          error: `this list of readers was not kept, because ${list}. Hand it in again from a signer's wallet.`
        });
        return;
      }
      const { sequence, readers, entries, granted } = list;
      if (!theSignedEntries(granted, readers, entries)) {
        res.status(422).json({
          refused: 'not-the-signed-entries',
          error:
            "the entries handed in with this list of readers are not the ones its signatures name, so it was not kept. Hand it in again from a signer's wallet, as the wallet files it."
        });
        return;
      }
      const account: AccountWithReaders | null = await deps.store.getAccount(id);
      if (account === null) {
        res.status(404).json({ error: 'account not found' });
        return;
      }
      const kept = account.readers;
      const sameList = kept !== undefined && sequence === kept.sequence && kept.userIds.join(',') === readers.join(',');
      if (sameList && kept?.kinds !== undefined) {
        res.status(200).json({ kept: true, sequence });
        return;
      }
      if (kept !== undefined && sequence <= kept.sequence && !sameList) {
        res.status(409).json({
          refused: 'not-a-later-change',
          error: `the service already keeps the readers of change ${kept.sequence} of the read grants, so an earlier or the same change with other readers is not kept. Hand in the readers of the grants in force now.`
        });
        return;
      }
      const refused = await refusedAtTheBar(deps.directoryOf, id, list, kept);
      if (refused !== null) {
        res.status(refused.status).json(refused.body);
        return;
      }
      const kinds = Object.fromEntries(granted.map((e) => [e.person, kindsAReaderFetches(e.purposes)]));
      try {
        await deps.store.writeReaders(
          id,
          { sequence, userIds: [...readers], kinds, granted: [...granted] },
          partVersionsOf(account).readers
        );
      } catch (e) {
        if (!(e instanceof VersionMoved)) throw e;
        const moved: AccountWithReaders | null = await deps.store.getAccount(id);
        res.status(409).json({
          refused: 'readers-changed',
          sequence: moved?.readers?.sequence ?? null,
          error: `the readers of this company changed to change ${moved?.readers?.sequence ?? 'none'} of the read grants while this list was checked, so it was not kept. Hand in the readers of the grants in force now.`
        });
        return;
      }
      res.status(201).json({ kept: true, sequence });
    }
  );
  return router;
};
