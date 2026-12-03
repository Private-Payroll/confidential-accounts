/**
 * A company's seat directory on the product's server: every filing kept and served whole for each device to replay, and
 * filed one checked version at a time; it holds no key that opens an entry, and judges no role, quorum or epoch.
 */
import express from 'express';
import { type CompanyLabel, readAccountAddress } from 'midnight-identity/profile/company-label';
import { seatBarOf } from 'midnight-identity/profile/records-key';

import { fromHex, type Hex } from '../core/crypto.js';
import { messageOf } from '../core/what-was-thrown.js';
import type { PostgresStore } from '../db/postgres-store.js';
import { readContractAuthority } from '../midnight/ledger.js';
import {
  applyFiling,
  AT_THE_SERVER,
  believedDirectory,
  type ChainHolders,
  type Directory,
  DIRECTORY_REFUSAL,
  type DirectoryFiling,
  type DirectoryRefusalCode,
  DirectoryRefused,
  directoryReplayed,
  type DirectorySeat,
  emptyDirectory,
  filerSeatOf,
  refiledRefusalOf,
  type ServerSeatRefusal,
  signerSeatOf
} from '../midnight/seat-directory.js';
import { policyBarKey } from '../midnight/spending-policy.js';

/** What the chain says of a company's account, read by this server: null when it has no contract this server can read. */
export type DirectoryChainRead = (accountId: string, seats: readonly string[]) => Promise<ChainHolders | null>;

/** What the account's contract holds, as the compiled contract reads its public state. */
export interface AccountHolds {
  readonly signerLeaves: { member(leaf: Uint8Array): boolean };
  readonly threshold: bigint;
  /** Each vault's own approvals, and the approvals a policy change needs under the account's own `policyBarKey`. */
  readonly thresholds: { member(key: Uint8Array): boolean; lookup(key: Uint8Array): bigint };
}

/**
 * This server's own read of the chain for a company's directory, from one read of the account's contract state; null with
 * no account or no state there. A read that fails, or a state with no committee this server can read, throws.
 */
export const directoryChainFromTheContract =
  (deps: {
    /** The company's account address on the chain, or null when it has none. */
    readonly addressOf: (accountId: string) => Promise<string | null>;
    /** The account's contract state, as the chain's indexer serves it. */
    readonly contractState: (address: string) => Promise<unknown>;
    /** The compiled contract's reader of that state's public data. */
    readonly readLedger: (data: unknown) => AccountHolds;
  }): DirectoryChainRead =>
  async (accountId, seats) => {
    const address = await deps.addressOf(accountId);
    if (address === null) return null;
    let state: unknown;
    const read = await readContractAuthority(async (a) => (state = await deps.contractState(a)), address);
    if (read.state === 'absent') return null;
    if (read.state !== 'read') throw new Error(read.why);
    const holds = deps.readLedger(
      typeof state === 'object' && state !== null && 'data' in state ? state.data : undefined
    );
    const barKey = fromHex(policyBarKey());
    const approvals = Number(holds.threshold);
    return {
      seats: {
        committee: read.authority.committee.map((k) => ({ tag: k.tag, value: k.value.toLowerCase() })),
        threshold: read.authority.threshold,
        seats: seats.filter((seat) => holds.signerLeaves.member(fromHex(seat as Hex)))
      },
      approvals,
      seatBar: seatBarOf(approvals, holds.thresholds.member(barKey) ? Number(holds.thresholds.lookup(barKey)) : null)
    };
  };

/** What this route needs of the store. */
export type DirectoryStore = Pick<
  PostgresStore,
  'getAccount' | 'directoryFilingsOf' | 'fileDirectory' | 'directoryPassedOver'
>;

/** A company's seat directory as this server believes it now, and the read of the chain it was believed against. */
export interface DirectoryNow {
  readonly dir: Directory;
  /** The directory as filed up to `version`, replayed with no chain read and without the versions the records passed over. */
  readonly at?: (version: number) => Directory;
  /** What the chain said of the account for this read; null when it has no account on a chain this server can read. */
  readonly chain: ChainHolders | null;
  /** Whether a quorum's change filed again as the next version is believed here now, by the rule a device's replay applies. */
  readonly refiledRefusal?: (filing: DirectoryFiling) => DirectoryRefusalCode | null;
}

/**
 * The directory as every filing this server holds makes it, against this server's own read of the chain now, replayed as a
 * device replays it; the read covers every seat a filing names and `also`, and a read that fails throws.
 */
export const directoryOf = async (
  store: DirectoryStore,
  chain: DirectoryChainRead,
  accountId: string,
  also: readonly string[] = []
): Promise<DirectoryNow> => {
  const account = await store.getAccount(accountId);
  const label = account?.companyLabel ?? null;
  const address = readAccountAddress(account?.contractAddress ?? null);
  /* No label, or no account on a chain: no entry can have been signed for it. */
  if (label === null || address === null) return { dir: emptyDirectory(accountId), chain: null };
  const filings = await store.directoryFilingsOf(accountId);
  /* A version the company's records passed over is replayed as no change here too, so its seat may file its entry again. */
  const passed = await store.directoryPassedOver(accountId);
  const skipped = (v: number) => (passed.has(v) ? null : undefined);
  /* Every seat an entry names, believed or not: which seats the chain is asked about, and nothing more. */
  const named = filings.flatMap((f) =>
    f?.change?.kind === 'claim' && typeof f.change.entry?.statement?.seat === 'string'
      ? [f.change.entry.statement.seat]
      : []
  );
  const read = await chain(accountId, [...new Set([...named, ...also])]);
  if (read === null) return { dir: emptyDirectory(accountId), chain: null };
  const at = (version: number) =>
    believedDirectory(
      accountId,
      filings.slice(0, Math.max(0, version)),
      label as CompanyLabel,
      address,
      AT_THE_SERVER,
      undefined,
      skipped
    );
  const now = { approvals: read.approvals, seats: read.seats.seats, seatBar: read.seatBar };
  const replayed = directoryReplayed(accountId, filings, label as CompanyLabel, address, AT_THE_SERVER, now, skipped);
  return {
    at,
    dir: replayed.dir,
    chain: read,
    refiledRefusal: (filing) => refiledRefusalOf(replayed.replay, filing, now)
  };
};

/** The seat the signed-in person files under against `now`, or why not (`filerSeatOf`). No role is judged. */
export const filerSeatNow = (now: DirectoryNow, person: string, filer: Hex): DirectorySeat | ServerSeatRefusal =>
  filerSeatOf(now.dir, now.chain?.seats ?? null, person, filer);

/** The seat whose key signed an entry, judged by that signature and the chain now, never by who hands it in (`signerSeatOf`). */
export const signerSeatNow = (now: DirectoryNow, signer: Hex): DirectorySeat | ServerSeatRefusal =>
  signerSeatOf(now.dir, now.chain?.seats ?? null, signer);

/**
 * The seat that anchored a header, as the directory stood at the version the header names, whoever hands it in; its role,
 * retirement and the chain then are each device's to judge.
 */
export const anchoringSeatThen = (
  now: DirectoryNow,
  anchoredBy: Hex,
  dirVersion: number
): DirectorySeat | ServerSeatRefusal =>
  (now.at?.(dirVersion) ?? now.dir).seats.find((x) => x.signingKey === anchoredBy.toLowerCase()) ?? 'no-entry';

/** What a route answers when the chain could not be read, so who may file could not be decided. */
export const CHAIN_UNREAD = (e: unknown): string =>
  `whether this filing may be made could not be decided, because the chain could not be read: ${messageOf(e)}`;

/* A body filed as the version its path names; its change's shape is the filing's own check (`applyFiling`) to make. */
const isFiledAs = (given: unknown, version: number): given is DirectoryFiling =>
  typeof given === 'object' && given !== null && 'version' in given && given.version === version;

export const seatDirectoryRoutes = (deps: {
  readonly signedIn: express.RequestHandler;
  readonly member: express.RequestHandler;
  readonly store: DirectoryStore;
  readonly chain: DirectoryChainRead;
}): express.Router => {
  const router = express.Router();
  const base = '/api/accounts/:id/directory';

  router.get(base, deps.signedIn, deps.member, async (req, res) => {
    res.status(200).json({ filings: await deps.store.directoryFilingsOf(String(req.params.id)) });
  });

  router.put(`${base}/:version`, deps.signedIn, deps.member, express.json({ limit: '64kb' }), async (req, res) => {
    const accountId = String(req.params.id);
    const person = (req as { userId?: unknown }).userId;
    const account = await deps.store.getAccount(accountId);
    if (typeof person !== 'string' || account === null) {
      res.status(404).json({ error: 'account not found' });
      return;
    }
    const label = account.companyLabel ?? null;
    if (label === null) {
      res.status(409).json({
        refused: 'no-label',
        error: 'this company was made without a label, so no wallet can sign an entry for it. Create a new company.'
      });
      return;
    }
    const filing: unknown = req.body;
    const version = Number(req.params.version);
    if (!isFiledAs(filing, version)) {
      res
        .status(400)
        .json({ refused: 'not-a-change', error: 'the version in the path and the version filed are not the same.' });
      return;
    }
    const address = readAccountAddress(account.contractAddress ?? null);
    if (address === null) {
      res.status(409).json({ refused: 'no-account', error: DIRECTORY_REFUSAL['no-account'] });
      return;
    }
    const claimed =
      filing.change?.kind === 'claim' && typeof filing.change.entry?.statement?.seat === 'string'
        ? [filing.change.entry.statement.seat]
        : [];
    let now: DirectoryNow;
    try {
      now = await directoryOf(deps.store, deps.chain, accountId, claimed);
    } catch (e) {
      res.status(503).json({ error: CHAIN_UNREAD(e) });
      return;
    }
    const { dir, chain } = now;
    if (chain === null) {
      res.status(409).json({
        refused: 'no-account',
        error:
          "this server could not read this company's account on the chain just now, so no seat can be entered. Try again in a minute; " +
          'if it keeps happening, contact support.'
      });
      return;
    }
    try {
      /* A quorum's change filed again is filed only as a device's replay would believe it. */
      const again =
        filing.signedAt === undefined
          ? null
          : now.refiledRefusal === undefined
            ? 'not-a-change'
            : now.refiledRefusal(filing);
      if (again !== null) throw new DirectoryRefused(again);
      applyFiling(dir, filing, {
        label: label as CompanyLabel,
        account: address,
        chain,
        judge: AT_THE_SERVER,
        who: { person, members: account.memberUserIds }
      });
    } catch (e) {
      if (!(e instanceof DirectoryRefused)) throw e;
      res.status(e.code === 'not-the-next-version' ? 409 : 422).json({ refused: e.code, error: e.message });
      return;
    }
    if (!(await deps.store.fileDirectory(accountId, filing))) {
      res.status(409).json({
        refused: 'not-the-next-version',
        error: 'another filing took that version first. Read the directory again.'
      });
      return;
    }
    res.status(201).json({ filed: true, version });
  });

  return router;
};
