/**
 * A company's seat directory on the product's server: every filing kept and served whole for each device to replay, and
 * filed one checked version at a time; it holds no key that opens an entry, and judges no role, quorum or epoch.
 */
import express from 'express';
import { type CompanyLabel, readAccountAddress } from 'midnight-identity/profile/company-label';
import { seatBarOf } from 'midnight-identity/profile/records-key';
import { fromHex, type Hex, toHex } from 'vaults-core/core/crypto.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import { retiredSeatKeyOf } from 'vaults-core/midnight/commitments.js';
import { applyFiling } from 'vaults-core/midnight/directory-filing-applied.js';
import { believedDirectory } from 'vaults-core/midnight/directory-replayed.js';
import { readContractAuthority } from 'vaults-core/midnight/ledger.js';
import {
  atTheServer,
  type ChainHolders,
  type Directory,
  DIRECTORY_REFUSAL,
  type DirectoryFiling,
  DirectoryRefused,
  type DirectorySeat,
  emptyDirectory,
  filerSeatOf,
  type RetiredOnChain,
  type ServerSeatRefusal,
  signerSeatOf
} from 'vaults-core/midnight/seat-directory.js';
import { policyBarKey } from 'vaults-core/midnight/spending-policy.js';

import { storedLabelOf } from '../core/company-address.js';
import type { DirectoryRead } from '../db/invitation-at.js';
import type { PostgresStore } from '../db/postgres-store.js';
import type { CompanyScopeOf } from '../db/scopes.js';
import { personSignedInOf } from './authed.js';
import { companyScopeOf, readHere } from './request-scope.js';
import type {} from './signed-in-request.js';

/** What the chain says of a company's account, read by this server: null when it has no contract this server can read. */
export type DirectoryChainRead = (accountId: string, seats: readonly string[]) => Promise<DirectoryChainHeld | null>;

/** Who holds the account, and what it recorded for the retirement of each seat asked, as the service read it. */
export type DirectoryChainHeld = ChainHolders & { readonly retiredOnChain: RetiredOnChain };

/** What the account's contract holds, as the compiled contract reads its public state. */
export interface AccountHolds {
  readonly signerLeaves: { member(leaf: Uint8Array): boolean };
  readonly signerRoles: { member(key: Uint8Array): boolean; lookup(key: Uint8Array): Uint8Array };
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
    const retired = new Map(
      seats.map((seat) => {
        const key = fromHex(retiredSeatKeyOf(seat.toLowerCase() as Hex));
        return [
          seat.toLowerCase(),
          holds.signerRoles.member(key) ? toHex(holds.signerRoles.lookup(key)) : null
        ] as const;
      })
    );
    return {
      retiredOnChain: (seat) => retired.get(seat.toLowerCase()) ?? null,
      seats: {
        committee: read.authority.committee.map((k) => ({ tag: k.tag, value: k.value.toLowerCase() })),
        threshold: read.authority.threshold,
        seats: seats.filter((seat) => holds.signerLeaves.member(fromHex(seat as Hex)))
      },
      approvals,
      seatBar: seatBarOf(approvals, holds.thresholds.member(barKey) ? Number(holds.thresholds.lookup(barKey)) : null)
    };
  };

/** What this route needs of the store: the company's reads and writes under the scope a check made. */
export type DirectoryStore = Pick<PostgresStore, 'at'>;

/** A company's seat directory as this server believes it now, and the read of the chain it was believed against. */
export interface DirectoryNow {
  readonly dir: Directory;
  /** The directory as filed up to `version`, replayed with no chain read and without the versions the records passed over. */
  readonly at?: (version: number) => Directory;
  /** What the chain said of the account for this read; null when it has no account on a chain this server can read. */
  readonly chain: DirectoryChainHeld | null;
  /** The company's stored label, parsed; null when it was made without one. */
  readonly label: CompanyLabel | null;
}

/** The seat a filing's entry or retirement names, as a list: empty for any other change, or one out of its shape. */
const seatNamedBy = (f: DirectoryFiling | undefined): string[] => {
  const c = f?.change;
  if (c?.kind === 'claim' && typeof c.entry?.statement?.seat === 'string') return [c.entry.statement.seat];
  if (c?.kind === 'retire' && typeof c.seat === 'string' && /^[0-9a-f]{64}$/iu.test(c.seat)) return [c.seat];
  return [];
};

/** A company's directory now, read under the scope its company check made (`directoryOf` bound to the store and chain). */
export type DirectoryOf = (scope: CompanyScopeOf, also?: readonly string[]) => Promise<DirectoryNow>;

/** Thrown for a company whose stored label is present and is not a label: a broken record, never an empty directory. */
/** The chain could not be read for a company's directory now; every other failure of the read is its own. */
export class DirectoryChainUnread extends Error {
  constructor(cause: unknown) {
    super(messageOf(cause), { cause });
    this.name = 'DirectoryChainUnread';
  }
}

/**
 * The directory as the filings read make it, against this server's own read of the chain now, replayed as a device
 * replays it; the chain read covers every seat a filing names and `also`, and a read that fails throws.
 * @throws {StoredLabelUnreadable} when the company's stored label is present and is not a label.
 */
export const directoryFrom = async (
  chain: DirectoryChainRead,
  accountId: string,
  held: DirectoryRead | null,
  also: readonly string[] = []
): Promise<DirectoryNow> => {
  const label = storedLabelOf(held?.named?.companyLabel);
  const address = readAccountAddress(held?.named?.contractAddress ?? null);
  /* No label, or no account on a chain: no entry can have been signed for it. */
  if (held === null || label === null || address === null)
    return { dir: emptyDirectory(accountId), chain: null, label };
  const { filings, passed } = held;
  /*
   * A version the company's records passed over counts as no change here too, so the seat it named may file its entry
   * again.
   */
  const skipped = (v: number) => (passed.has(v) ? null : undefined);
  /* Every seat an entry or a retirement names, believed or not: which seats the chain is asked about, and nothing more. */
  const named = filings.flatMap(seatNamedBy);
  const read = await chain(accountId, [...new Set([...named, ...also])]).catch((e: unknown) => {
    throw new DirectoryChainUnread(e);
  });
  if (read === null) return { dir: emptyDirectory(accountId), chain: null, label };
  const at = (version: number) =>
    believedDirectory(
      accountId,
      filings.slice(0, Math.max(0, version)),
      label,
      address,
      atTheServer(read.retiredOnChain),
      undefined,
      skipped
    );
  const now = { approvals: read.approvals, seats: read.seats.seats, seatBar: read.seatBar };
  const dir = believedDirectory(accountId, filings, label, address, atTheServer(read.retiredOnChain), now, skipped);
  return { at, dir, chain: read, label };
};

/** The three reads `directoryFrom` makes, and the company's members, in one read of the company under `scope`. */
const directoryReadAt = (
  store: DirectoryStore,
  scope: CompanyScopeOf
): Promise<DirectoryRead & { readonly memberUserIds: string[] }> =>
  store.at(scope).read(async (r) => {
    const account = await r.getAccount();
    return {
      memberUserIds: account?.memberUserIds ?? [],
      named:
        account === null
          ? null
          : {
              companyLabel: account.companyLabel ?? null,
              contractAddress: account.contractAddress ?? null,
              keyEpoch: account.keyEpoch
            },
      filings: await r.directoryFilingsOf(),
      passed: await r.directoryPassedOver()
    };
  });

/** The directory of the company `scope` admits to, as `directoryFrom` makes it from that company's own reads. */
export const directoryOf = async (
  store: DirectoryStore,
  chain: DirectoryChainRead,
  scope: CompanyScopeOf,
  also: readonly string[] = []
): Promise<DirectoryNow> => directoryFrom(chain, scope.company, await directoryReadAt(store, scope), also);

/** The seat the signed-in person files under against `now`, or why not (`filerSeatOf`). No role is judged. */
export const filerSeatNow = (now: DirectoryNow, person: string, filer: Hex): DirectorySeat | ServerSeatRefusal =>
  filerSeatOf(now.dir, now.chain?.seats ?? null, person, filer);

/** Whether `person` holds a seat the account's contract holds now. A chain that was not read leaves it held. */
export const holdsASeatNow = (now: DirectoryNow, person: string): boolean => {
  const held = now.chain?.seats.seats.map((s) => s.toLowerCase());
  return held === undefined || now.dir.seats.some((x) => x.person === person && held.includes(x.seat.toLowerCase()));
};

/**
 * The seat whose key signed an entry, judged by that signature and the chain as it is now, never by who sends it in
 * (`signerSeatOf`).
 */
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

  router.get(base, deps.signedIn, deps.member, async (_req, res) => {
    const filings = await readHere(deps.store, res, (r) => r.directoryFilingsOf());
    res.status(200).json({ filings });
  });

  router.put(`${base}/:version`, deps.signedIn, deps.member, express.json({ limit: '64kb' }), async (req, res) => {
    const scope = companyScopeOf(res);
    const person = personSignedInOf(res).person;
    const read = await directoryReadAt(deps.store, scope);
    if (read.named === null) {
      res.status(404).json({ error: 'account not found' });
      return;
    }
    if (read.named.companyLabel === null) {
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
    const address = readAccountAddress(read.named.contractAddress);
    if (address === null) {
      res.status(409).json({ refused: 'no-account', error: DIRECTORY_REFUSAL['no-account'] });
      return;
    }
    const claimed = seatNamedBy(filing);
    let now: DirectoryNow;
    try {
      now = await directoryFrom(deps.chain, scope.company, read, claimed);
    } catch (e) {
      if (!(e instanceof DirectoryChainUnread)) throw e;
      res.status(503).json({ error: CHAIN_UNREAD(e) });
      return;
    }
    const { dir, chain } = now;
    if (chain === null || now.label === null) {
      res.status(409).json({
        refused: 'no-account',
        error:
          "this server could not read this company's account on the chain just now, so no seat can be entered. Try again in a minute; " +
          'if it keeps happening, contact support.'
      });
      return;
    }
    try {
      applyFiling(dir, filing, {
        label: now.label,
        account: address,
        chain,
        judge: atTheServer(chain.retiredOnChain),
        who: { person, members: read.memberUserIds }
      });
    } catch (e) {
      if (!(e instanceof DirectoryRefused)) throw e;
      res.status(e.code === 'not-the-next-version' ? 409 : 422).json({ refused: e.code, error: e.message });
      return;
    }
    if (!(await deps.store.at(scope).write((ops) => ops.fileDirectory(filing)))) {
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
