/**
 * One company of two seats, and a stranger's company, over real HTTP: the directory, record, invitation and people routes
 * behind a stand-in sign-in and member gate, every entry signed by a real wallet's committee key. */

import express from 'express';
import { identityFromSecret } from 'midnight-identity';
import { committeeKeyFor } from 'midnight-identity/profile/committee-key';
import type { CompanyLabel } from 'midnight-identity/profile/company-label';
import { type JoinCode, signJoinCode } from 'midnight-identity/profile/join-code';
import { signDirectoryEntry, signRecordsKey } from 'midnight-identity/profile/records-key';
import type { Sql } from 'postgres';
import { newStateBlinding, sealState } from 'vaults-core/core/account.js';
import { companyKeyOfPayKey } from 'vaults-core/core/company-key.js';
import { type Hex, newSigningKeypair } from 'vaults-core/core/crypto.js';
import { isManifestEntry, isTreeHeader } from 'vaults-core/core/filings-checked.js';
import { signedFoundingState } from 'vaults-core/core/founding-state.js';
import { invitationIdOf, newInvitationToken, type SeatByAddressChange } from 'vaults-core/core/invitation.js';
import type { SignerRole } from 'vaults-core/core/roles.js';
import { sealRoster } from 'vaults-core/core/roster-record.js';
import { inboxPublicKey } from 'vaults-core/core/sealed-records.js';
import { invitedSeatRightsOf, scopeOfRole } from 'vaults-core/core/seat-rights.js';
import type { SealedAccount, SealedProposal } from 'vaults-core/core/types.js';
import { assetBlindingOf } from 'vaults-core/midnight/commitments.js';
import {
  companyRecordEntry,
  type ManifestEntry,
  type ManifestEntryBody,
  signManifestEntry
} from 'vaults-core/midnight/record-manifest.js';
import type { TreeHeader } from 'vaults-core/midnight/record-tree.js';
import type { RecordsAsked } from 'vaults-core/midnight/records-held.js';
import { retirementDigestOf } from 'vaults-core/midnight/retirement-digest.js';
import {
  type CompanyRecordKind,
  type PersonStanding,
  type SealedCompanyRecord,
  signCompanyFiling,
  toCompanyWire,
  type WireRecord
} from 'vaults-core/midnight/sealed-record-wire.js';
import type {
  ChainHolders,
  DirectoryEntry,
  DirectoryFiling,
  RetireChange
} from 'vaults-core/midnight/seat-directory.js';
import { directoryEntryMade } from 'vaults-core/midnight/seat-directory.js';
import { MemorySealedPoolStore, type SealedPoolStore } from 'vaults-core/midnight/vault-pool.js';
import { bodyField } from 'vaults-core/testing/answer-body.js';
import { accountAddressFrom, companyLabelFrom } from 'vaults-core/testing/branded-ids.js';
import { portOf } from 'vaults-core/testing/port-of.js';
import { keptInMemory } from 'vaults-core/testing/vault-records-kept-in-memory.js';
import type { InvitationSend, InvitingCompany, InvitingSeat } from 'vaults-web-shared/invitation-refusals.js';
import { recordsEnteredFor } from 'vaults-web-shared/record-entered-here.js';
import { anchorTheRecordsHere } from 'vaults-web-shared/records-anchored-here.js';
import { manifestServiceOf, serviceSource, treeServiceOf } from 'vaults-web-shared/records-source.js';
import { throughAView } from 'vaults-web-shared/testing/anchor-doors-through-a-view.js';
import { leavesOfTheContract, seatOpenedFor } from 'vaults-web-shared/testing/directory-seats.js';
import { invitedAsRaised, invitedLeafOfTheTestChain } from 'vaults-web-shared/testing/invitation-approved.js';
import {
  aChainAnchor,
  anchoredOver,
  anchorFunctions,
  anchorSentInATest,
  heldBy
} from 'vaults-web-shared/testing/record-tree-double.js';
import { wrappedForTheDatabase } from 'vaults-web-shared/testing/sealed-records.js';
import { theWalletSends } from 'vaults-web-shared/testing/the-persons-wallet-sends.js';
import { foundingRecordsOver } from 'vaults-web-shared/testing/writes-over-a-send.js';
import {
  type DirectoryHere,
  directoryHere,
  type DirectoryHereDeps,
  type DirectoryRead,
  directoryWithItsRecordsHere
} from 'vaults-web-shared/vault-page-doors.js';
import { afterAll, beforeAll, expect, onTestFinished, vi } from 'vitest';

import { type CompanyReads, CompanyReadsAt, type ReaderReads, ReaderReadsAt } from '../db/company-at.js';
import type { CompanyOps } from '../db/company-store/operations.js';
import { type PostgresStore } from '../db/postgres-store.js';
import type { CompanyWriteScopeOf } from '../db/scopes.js';
import type { PostgresCompanyRecords } from '../db/vault-records.js';
import { aServiceMethodOf } from '../testing/a-service-method.js';
import { everyRowOf } from '../testing/an-account-harness.js';
import { anchorCallOf } from '../testing/an-anchor-call-as-a-test-chain-reads-it.js';
import { aDatabaseForThisFile } from '../testing/fresh-store.js';
import { keptNowIn } from '../testing/kept-now.js';
import { theMembersScope } from '../testing/scopes-through-their-checks.js';
import { signedInByTheTestHeader } from '../testing/signed-in-here.js';
import { companyRecordsRoutes } from './company-records-route.js';
import { invitationRoutes } from './invitations-route.js';
import { peopleRoutes } from './people-route.js';
import { companyCheck } from './readers-route.js';
import { filedAsIn, recordManifestRoutes } from './record-manifest-route.js';
import { type DirectoryChainRead, type DirectoryOf, directoryOf, seatDirectoryRoutes } from './seat-directory-route.js';
import { companyVaultAt, mayFileUnderTheirSeat, mountVaultRecords } from './vault-records-authority.js';
import { type VaultRecordsKept } from './vault-records-route.js';

export const CO = 'acc_invites';
export const OTHER = 'acc_invites_other';
export const LABEL = companyLabelFrom(`co_${'a7'.repeat(32)}`);
export const OTHER_LABEL = companyLabelFrom(`co_${'a8'.repeat(32)}`);
export const ADDRESS = accountAddressFrom('b7'.repeat(32));
export const OTHER_ADDRESS = accountAddressFrom('b8'.repeat(32));
/** The company's first pay key, and its first company key derived from it, as its founding seat's device makes them. */
export const FIRST_PAY_KEY = `${'2a'.repeat(31)}00` as Hex;
export const KEY = companyKeyOfPayKey(FIRST_PAY_KEY);
export const ORIGIN = 'https://payroll.example';

export interface Seat extends InvitingSeat {
  person: string;
  seat: string;
  entry: DirectoryEntry;
  n: number;
}
/** Every header a device asked a request to carry, with its address: the transport here sends fixed headers, so what a device asked for is read here. */
export const headersAsked: { readonly path: string; readonly headers: string }[] = [];

/**
 * A device signed in as `person`, reading the service's answers as the page's
 * own `api` does: a refusal throws, with the service's words.
 */
export const apiAs =
  (person: string) =>
  async (path: string, init?: RequestInit): Promise<unknown> => {
    if (init?.headers !== undefined) headersAsked.push({ path, headers: JSON.stringify(init.headers) });
    const r = await sendAs(person)(path, {
      method: aServiceMethodOf(init),
      ...(init?.body === undefined ? {} : { body: String(init.body) })
    });
    if (r.status >= 300)
      throw Object.assign(new Error(String(bodyField(r.body, 'error') ?? r.status)), {
        status: r.status,
        body: r.body
      });
    return r.body;
  };

/**
 * A seat of `company`, invited by the seat `invitedBy` signs with at `role`; a company's founding seat is invited by
 * nobody. Its leaf commits to the rights `role` gives on every vault, or to `scope` where a case gives one.
 */
export const seatOf = (
  person: string,
  n: number,
  label = LABEL,
  address = ADDRESS,
  company = CO,
  invitedBy?: { readonly signingSecret: string },
  scope?: Hex,
  role: SignerRole = 'admin'
): Seat => {
  const identity = identityFromSecret(new Uint8Array(32).fill(n));
  const signing = newSigningKeypair();
  const committeeKey = committeeKeyFor(identity, label) as { tag: string; value: string };
  /* The seat as a seating device makes it: its leaf commits to this wallet key, and its opening shows that. */
  const { seat, opening } = seatOpenedFor(committeeKey, n, scope ?? (role === 'admin' ? undefined : scopeOfRole(role)));
  const statement = signDirectoryEntry(
    identity,
    label,
    address,
    new Uint8Array(32).fill(n + 100),
    signing.publicKey,
    seat
  );
  return {
    n,
    person,
    seat,
    signingSecret: signing.secret,
    committeeKey,
    statement,
    opening,
    held: {
      role,
      retired: false,
      rights: role === 'admin' ? { every: true as const } : invitedSeatRightsOf({ role }, scopeOfRole(role))
    },
    /* Its proof sealed under the company's viewing key, which every member's device here holds. */
    entry: directoryEntryMade({
      company,
      person,
      committeeKey,
      signed: statement,
      opening,
      signingSecret: signing.secret,
      viewingKey: KEY,
      ...(invitedBy === undefined
        ? {}
        : {
            invited: invitedAsRaised(
              {
                company,
                invitation: invitationIdOf(newInvitationToken()),
                person,
                name: person,
                role,
                leaf: seat as Hex
              },
              invitedBy.signingSecret as Hex
            )
          })
    }),
    /* Every filing this seat makes is entered in its company's records, over the manifest route mounted below. */
    entered: recordsEnteredFor(manifestServiceOf(serviceSource(apiAs(person), company)), company, signing.secret)
  };
};
export const ADA = seatOf('ada', 1);
/** Bo, invited by Ada's seat as an approver, unless the company a test sets up seats him at another role (`seatBoAs`). */
export const BO = seatOf('bo', 2, LABEL, ADDRESS, CO, ADA, undefined, 'approver');
/**
 * Bo invited by Ada's seat at `role` instead, for every case of a test file: called as its module is loaded, before
 * the company is set up, since a seat's role is the one its invitation gives and nothing changes it later.
 */
export const seatBoAs = (role: SignerRole): void => {
  Object.assign(BO, seatOf('bo', 2, LABEL, ADDRESS, CO, ADA, undefined, role));
};
export const EVE = seatOf('eve', 9, OTHER_LABEL, OTHER_ADDRESS, OTHER);

const accountOf = (id: string, members: string[], label: CompanyLabel, address: string): SealedAccount =>
  ({
    id,
    createdAt: 'now',
    keyEpoch: 0,
    threshold: 1,
    signerCount: 2,
    memberUserIds: members,
    pendingSigners: [],
    wrappedKeys: [],
    inboxPublicKey: inboxPublicKey(KEY, id),
    sealedRoster: { iv: '', tag: '', body: '' },
    sealedPolicy: { iv: '', tag: '', body: '' },
    companyLabel: label,
    contractAddress: address
  }) as SealedAccount;

export const ACME: InvitingCompany = {
  id: CO,
  name: 'Acme',
  label: LABEL,
  account: ADDRESS,
  keyEpoch: 0,
  viewingKey: KEY
};
/** The company's inbox under its only key: what an offer made here names, worked out on the device. */
export const ACME_INBOX = inboxPublicKey(KEY, CO);

const held = aDatabaseForThisFile();
/** The store the routes are mounted on, on this file's own database: read it inside a test or a hook. */
export const store = (): PostgresStore => held().store;
/** A proposal a service serves that the store does not keep, until `stop` is called. */
export interface Serving {
  readonly stop: () => void;
  /** Whether any read of the service was answered with it. */
  readonly wasRead: () => boolean;
}
interface Served {
  readonly p: SealedProposal;
  readonly beside: boolean;
  reads: number;
}
const serving: Served[] = [];
let rosterServing: (() => SealedCompanyRecord | null) | null = null;
const readOfCompany = CompanyReadsAt.prototype.read;
const readOfReader = ReaderReadsAt.prototype.read;
/** The reads of a company with the proposals a test serves put in place of, or beside, the ones it keeps. */
const withServed = <
  R extends {
    getAccount(): Promise<SealedAccount | null>;
    listProposals(): Promise<SealedProposal[]>;
    getProposal?(id: string): Promise<SealedProposal | null>;
    newestRoster(): Promise<SealedCompanyRecord | null>;
  }
>(
  reads: R
): R => {
  const read = (x: Served): SealedProposal => {
    x.reads += 1;
    return x.p;
  };
  const companyOf = async (): Promise<string | undefined> => (await reads.getAccount())?.id;
  const getProposal = reads.getProposal;
  return {
    ...reads,
    ...(rosterServing === null ? {} : { newestRoster: async () => rosterServing!() }),
    ...(getProposal === undefined
      ? {}
      : {
          getProposal: async (id: string) => {
            const c = await companyOf();
            const x = serving.filter((y) => y.p.accountId === c && y.p.id === id).at(-1);
            return x === undefined ? getProposal(id) : read(x);
          }
        }),
    listProposals: async () => {
      const c = await companyOf();
      return [
        ...(await reads.listProposals()).map((k) => {
          const x = serving.filter((y) => !y.beside && y.p.id === k.id).at(-1);
          return x === undefined ? k : read(x);
        }),
        ...serving.filter((y) => y.beside && y.p.accountId === c).map(read)
      ];
    }
  };
};
/* Spied again whenever a test restored every mock, so what is served is never silently dropped. */
const servingReads = (): void => {
  if (vi.isMockFunction(CompanyReadsAt.prototype.read)) return;
  vi.spyOn(CompanyReadsAt.prototype, 'read').mockImplementation(function <T>(
    this: CompanyReadsAt,
    fn: (reads: CompanyReads) => Promise<T>
  ) {
    return readOfCompany.call(this, (reads) => fn(withServed(reads)));
  });
  vi.spyOn(ReaderReadsAt.prototype, 'read').mockImplementation(function <T>(
    this: ReaderReadsAt,
    fn: (reads: ReaderReads) => Promise<T>
  ) {
    return readOfReader.call(this, (reads) => fn(withServed(reads)));
  });
};
/** The service answering every read of the newest roster with what `read` returns or throws, until `stop` is called. */
export const rosterServedAs = (read: () => SealedCompanyRecord | null): { readonly stop: () => void } => {
  servingReads();
  rosterServing = read;
  return {
    stop: () => {
      rosterServing = null;
    }
  };
};
/**
 * The service serving `p` in place of the filing it keeps under that id until the test ends, or beside the proposals it
 * keeps until the file ends, so a case served beside is a test file of its own; the store itself keeps neither.
 */
export const served = (p: SealedProposal, how: { readonly beside?: boolean } = {}): Serving => {
  servingReads();
  const x: Served = { p, beside: how.beside === true, reads: 0 };
  serving.push(x);
  const stop = (): void => {
    if (serving.includes(x)) serving.splice(serving.indexOf(x), 1);
  };
  if (!x.beside) onTestFinished(stop);
  return { stop, wasRead: () => x.reads > 0 };
};
/** This file's database, for a case that takes out what a lost write or a restore from an older copy loses. */
export const fileDatabase = (): Sql => held().sql;
/** This file's database as its tables' owner, for a case that reads or removes rows outside any scope. */
export const fileDatabaseOwner = (): Sql => held().owner;
/** The headers of a company's record tree this file's store keeps, in the order kept. */
export const headersHeld = async (company: string): Promise<TreeHeader[]> =>
  (
    await held().owner<{ body: unknown }[]>`SELECT body FROM tree_headers WHERE company = ${company} ORDER BY ordinal`
  ).map((r) => {
    if (!isTreeHeader(company, r.body)) throw new Error('a header the store keeps is not a header of the company');
    return r.body;
  });
/** The entries of a company's records this file's store keeps, in the order entered. */
export const entriesHeld = async (company: string): Promise<ManifestEntry[]> =>
  (
    await held().owner<
      { body: unknown }[]
    >`SELECT body FROM manifest_entries WHERE company = ${company} ORDER BY ordinal`
  ).map((r) => {
    if (!isManifestEntry(company, r.body)) throw new Error('an entry the store keeps is not an entry of the company');
    return r.body;
  });
/** Every row this file's database holds, as text: what a test asserts the service never keeps. */
export const everyRowHeld = (): Promise<string> => everyRowOf(held().owner);
/** The company's records - its roster and its people among them - as the server keeps them, on the same database. */
export const peopleRecords = (): PostgresCompanyRecords => held().records;
/** A test's own writes of what this file's store holds, each over the version kept now (or as a new row). */
export const keptNow = keptNowIn(store);
const MEMBER_OF: Readonly<Record<string, string>> = { [CO]: 'ada', [OTHER]: 'eve' };
const scopes = new Map<string, Promise<CompanyWriteScopeOf>>();
/** The scope the company check makes for a member of `company`, one per company kept in this file. */
export const scopeOf = (company = CO): Promise<CompanyWriteScopeOf> => {
  const member = MEMBER_OF[company];
  if (member === undefined) throw new Error(`no member of ${company} is known here.`);
  const kept = scopes.get(company) ?? theMembersScope(held().sql, member, company);
  scopes.set(company, kept);
  return kept;
};
/** Reads and writes `company` through the scope its member's check makes. */
export const writeCompany = async <T>(fn: (ops: CompanyOps) => Promise<T>, company = CO): Promise<T> =>
  store()
    .at(await scopeOf(company))
    .write(fn);
/** Reads `company` through the scope its member's check makes. */
export const readCompany = async <T>(fn: (reads: CompanyReads) => Promise<T>, company = CO): Promise<T> =>
  store()
    .at(await scopeOf(company))
    .read(fn);
/** The records of `company`, read and filed under the scope its member's check makes. */
export const recordsUnder = async (company = CO) => peopleRecords().under(await scopeOf(company));
/** The person `id` as `company`'s records hold them now: their newest version, or null. */
export const newestPerson = async (id: string, company = CO): Promise<SealedCompanyRecord | null> =>
  (await recordsUnder(company)).get('person', id);
/** Every version of the person `id` that `company`'s records hold, oldest first. */
export const personVersions = async (id: string, company = CO): Promise<readonly SealedCompanyRecord[]> =>
  (await recordsUnder(company)).versions('person', id);
/**
 * A company record `seat` files as its device does: the next version of `id`, signed and kept where the service keeps the
 * company's records, and the entry naming it. A policy by default, which an admin files; an approver files a proposal. */
export const aRecordFiledBy = async (
  seat: Pick<Seat, 'person' | 'seat' | 'signingSecret'>,
  id: string,
  kind: CompanyRecordKind = 'policy',
  company = CO
): Promise<ManifestEntryBody> => {
  const version = (await (await recordsUnder(company)).versions(kind, id)).length + 1;
  const rec = signCompanyFiling(
    {
      company,
      kind,
      id,
      version,
      keyEpoch: 0,
      sealed: { iv: id, tag: String(version), body: seat.person },
      wrapped: wrappedForTheDatabase(kind, seat.seat),
      /* A person's record says where they stand beside its seal. */
      ...(kind === 'person' ? { facts: { status: 'pending' as const } } : {})
    },
    seat.signingSecret as Hex
  );
  await (await recordsUnder(company)).put(rec);
  return companyRecordEntry(rec);
};
/** A version of a person a seat's device files at `path`, with its entry: the service's answer. */
export const personFiledBy = async (seat: Seat, path: string, rec: SealedCompanyRecord) => {
  const entry = signManifestEntry(rec.company, companyRecordEntry(rec), seat.signingSecret as Hex);
  return sendAs(seat.person)(path, {
    method: 'POST',
    body: JSON.stringify({ person: toCompanyWire({ ...rec, entry }) })
  });
};
/** The next version of the person `id`, written by the service itself and signed by no seat: what no device may believe. */
export const aVersionNoSeatSigned = async (id: string, status: PersonStanding): Promise<void> => {
  const newest = (await newestPerson(id))!;
  const { filedBy: _signature, ...unsigned } = newest;
  await (await recordsUnder()).put({ ...unsigned, version: newest.version + 1, facts: { ...newest.facts!, status } });
};
/** Each vault's records as the server keeps them, one store per kind of vault record. */
const vaultStores = new Map<WireRecord, SealedPoolStore>();
export const vaultStoreOf = (record: WireRecord): SealedPoolStore =>
  vaultStores.get(record) ?? vaultStores.set(record, new MemorySealedPoolStore()).get(record)!;
/** The records above, each filed with its entry in the company's own database, as the service files the two. */
export const vaultRecords: VaultRecordsKept = keptInMemory(vaultStoreOf, (scope: CompanyWriteScopeOf, entries) =>
  store()
    .at(scope)
    .write((ops) => ops.enterWithItsFiling(entries))
);
export const metered: string[] = [];
export const refusals: string[] = [];
/** Every request any device sent: its method, its path and its body. */
export const wire: string[] = [];
/** Who signed in for each request the service was sent, in order: `null` for one sent signed out. */
export const askedBy: (string | null)[] = [];
/** The people whose devices a test says never open the app: a request sent as one of them throws before it is sent. */
export const offline = new Set<string>();
let base = '';
let chain: ChainHolders | null = null;
/** An account as a test's chain holds it: `policyBar` is the approvals a policy change needs, null while none is set. */
export type HoldersInATest = ChainHolders & { readonly policyBar?: number | null };
/** The approvals a policy change needs on `h`: the ones held, or, where a test set only the seat bar, the bar above the threshold. */
export const policyBarHeld = (h: HoldersInATest): number | null =>
  h.policyBar !== undefined && Math.max(h.approvals, h.policyBar ?? 0) === h.seatBar
    ? h.policyBar
    : h.seatBar > h.approvals
      ? h.seatBar
      : null;
/** The chain as the server reads it, each company's account on its own once both are set up; `chain` while they are. */
export const chains = new Map<string, HoldersInATest | null>();
/** The chain as it holds each account now, every seat: what a wallet reads whole through its own indexer. */
const chainNow = (id: string): ChainHolders | null => {
  const c = chains.has(id) ? chains.get(id)! : chain;
  return c === null ? null : { ...c };
};
/** The digest each account recorded for a seat's retirement as it carried that seat's removal, by seat. */
export const retiredOnTheChain = new Map<string, string>();
const recordedFor = (seat: string): string | null => retiredOnTheChain.get(seat.toLowerCase()) ?? null;
/** `change` as the chain carried its seat's removal: the account stops holding the seat and records the retirement's digest. */
export const carriedOnTheChain = <C extends RetireChange>(company: string, change: C): C => {
  const { statement, threshold } = change;
  const before = chainNow(company);
  if (before !== null) {
    const off = {
      ...before,
      seats: { ...before.seats, seats: before.seats.seats.filter((x) => x.toLowerCase() !== change.seat.toLowerCase()) }
    };
    if (chains.has(company)) chains.set(company, off);
    else chain = off;
  }
  retiredOnTheChain.set(change.seat.toLowerCase(), retirementDigestOf(company, change.seat, { statement, threshold }));
  return change;
};
/*
 * The server's read of who holds each account, as the service's own read of the contract answers it: of the seats it is
 * asked about only, those an entry names and those a route asks of. The server never opens an entry, so it needs no leaf.
 */
export const chainRead: DirectoryChainRead = async (id, asked) => {
  const c = chainNow(id);
  const of = new Set(asked.map((x) => x.toLowerCase()));
  return c === null
    ? null
    : {
        ...c,
        seats: { ...c.seats, seats: c.seats.seats.filter((x) => of.has(x.toLowerCase())) },
        retiredOnChain: (seat) => (of.has(seat.toLowerCase()) ? recordedFor(seat) : null)
      };
};

/** Mounts the vault record routes over these stores as the server mounts them, its authority's checks and all. */
export const mountTheVaultRecords = (app: express.Express): void =>
  mountVaultRecords(app, {
    signedIn: signedInByTheTestHeader(fileDatabase),
    member: companyCheck,
    records: vaultRecords,
    /* Every vault this company's chain holds is pinned to its own account, as the indexer of these tests answers. */
    accountOf: async () => ADDRESS,
    vaultOf: (scope, vault) => companyVaultAt(store())(scope, vault),
    mayFileUnder: mayFileUnderTheirSeat((scope) => directoryOf(store(), chainRead, scope))
  });

/** A device signed in as `person`; the directory route takes PUT, so a POST to it is sent as one. */
export function sendAs(person: string | null): InvitationSend {
  return async (path, init) => {
    const method = path.includes('/directory/') ? 'PUT' : init.method;
    if (person !== null && offline.has(person))
      throw new Error(`${person}'s device was asked to send ${method} ${path}, and ${person} never opened the app.`);
    wire.push(`${method} ${path} ${init.body ?? ''}`);
    askedBy.push(person);
    const r = await fetch(base + path, {
      method,
      ...(init.body === undefined ? {} : { body: init.body }),
      headers: { 'content-type': 'application/json', ...(person ? { 'x-test-person': person } : {}) }
    });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  };
}
export const fromAda = sendAs('ada');

/** The anchor Acme's account holds on the test's chain, moved on by its own `anchorHeadOf`, each call kept with its holders. */
export const acmeHeldNow = () => {
  const c = chains.has(CO) ? chains.get(CO)! : chain;
  if (c === null) throw new Error('the test has the company on no chain');
  return heldBy(c);
};
/**
 * Acme held by more than one key while `go` runs, with no run vouching for a head, so a device new to it checks its
 * records from the first header; put back as it was after. */
export const heldByMoreThanOneKey = async <T>(go: () => Promise<T>): Promise<T> => {
  const was = chains.get(CO)!;
  chains.set(CO, { ...was, approvals: 2, seatBar: 2 });
  try {
    return await go();
  } finally {
    chains.set(CO, was);
  }
};
/** The time the test's chain sets for the next block: the test's own clock unless a test sets another. */
export const acmeClock = { now: (): number => Date.now() };
export const acmeChain = aChainAnchor(acmeHeldNow, () => acmeClock.now());
/** Acme's records as a seat's device holds them: the test chain's anchors, and the tree the service serves. */
const acmeAnchored: DirectoryHereDeps['anchored'] = (directory, asked) =>
  anchoredOver(apiAs('ada'), CO, acmeChain.read)(directory, asked);

/**
 * The seat each invitation by address took on the test's chain, by its proposal: the seatings a device's vault worker
 * reads from the account's history (`seatingsIn`). Written by the test chain's `seatInvited` stand-in.
 */
export const seatsTakenByInvitation = new Map<string, string>();

const { identityOfAChange } = await import('vaults-web-shared/governed-call-builder.js');
const { seatsInvitedIn } = await import('vaults-web-shared/seats-invited-in.js');
const { pureCircuits } = await import('vaults-contracts/account');

export const acmeReads = {
  /* What the account recorded for each seat's retirement, as a device's own wallet reads it. */
  retiredOnChain: async (seats: readonly string[]) => new Map(seats.map((s) => [s, recordedFor(s)] as const)),
  /*
   * The seat each invitation by address took, as the account's history shows it, looked up as a device's vault worker
   * looks it up: one identity that is not thirty-two bytes refuses the whole ask.
   */
  invitedSeats: async (proposals: readonly string[]) => {
    const taken: Record<string, string | null> = Object.fromEntries(
      seatsInvitedIn(
        [...seatsTakenByInvitation].map(([proposal, leaf]) => ({ proposal: proposal.toLowerCase(), leaf })),
        proposals
      )
    );
    /* A seat this file's company was set up with, invited as its proposal raised it, was taken as that invitation names. */
    return Object.fromEntries(Object.entries(taken).map(([p, leaf]) => [p, leaf ?? invitedLeafOfTheTestChain(p)]));
  },
  /* A proposal's identity, as a device's vault worker makes it with the account's own functions. */
  proposalIdentity: async (change: SeatByAddressChange, salt: string) =>
    identityOfAChange({ accountPure: pureCircuits }, change, salt),
  /** Acme's records as the head the test's chain holds them, over the tree routes mounted below. */
  get anchored() {
    return acmeAnchored;
  },
  /* Acme's viewing key, which every member's device here holds and opens each entry's proof with. */
  viewingKey: KEY,
  filings: () => readCompany((r) => r.directoryFilingsOf()),
  /* What a device's vault worker makes of each entry's opening, with the account's own compiled `signerLeaf`. */
  leaves: leavesOfTheContract,
  holders: async () => {
    const c = chainNow(CO);
    if (c === null) throw new Error('the test has the company on no chain');
    return {
      ...c.seats,
      approvals: c.approvals,
      vaultThresholds: [],
      policyBar: policyBarHeld(c),
      seatBar: c.seatBar,
      adoptedVaults: [],
      founding: ADA.seat,
      foundingCommittee: [ADA.committeeKey],
      account: ADDRESS
    };
  }
};

/* A seat's wallet statement of its records key is a fixed fact of the seat, so it is made the first time it is read and kept: deriving the wallet identity costs seconds over a test's many directory reads. */
const recordsKeyStatements = new Map<string, ReturnType<typeof signRecordsKey>>();
const recordsKeyStatementOf = (s: Seat): ReturnType<typeof signRecordsKey> => {
  let made = recordsKeyStatements.get(s.seat);
  if (made === undefined) {
    made = signRecordsKey(
      identityFromSecret(new Uint8Array(32).fill(s.n)),
      LABEL,
      ADDRESS,
      new Uint8Array(32).fill(s.n + 100),
      s.seat
    );
    recordsKeyStatements.set(s.seat, made);
  }
  return made;
};

/**
 * Acme's seat directory as a seat's device believes it, read afresh at each call: every filing the service holds, the
 * chain as the test sets it, and the wallets' own statements of `attestedBy`'s records keys. */
export const acmeDirectoryDeps = (attestedBy: readonly Seat[] = [ADA, BO]): DirectoryHereDeps => ({
  accountId: CO,
  label: LABEL,
  ...acmeReads,
  anchored: acmeAnchored,
  attested: async () =>
    attestedBy.map((s) => ({
      committeeKey: s.committeeKey,
      statement: recordsKeyStatementOf(s)
    }))
});
/** Acme's directory, with its records for what a read asks, as a device whose roster carries the statements of `attestedBy` reads it. */
export const acmeDirectoryAttestedBy =
  (attestedBy: readonly Seat[]): DirectoryRead =>
  (asked) =>
    directoryHere(acmeDirectoryDeps(attestedBy), asked);
export const acmeDirectory: DirectoryRead = acmeDirectoryAttestedBy([ADA, BO]);
/** Acme's directory with the records it was replayed with, stopped or not: what an anchoring device reads (`directoryWithItsRecordsHere`). */
export const acmeDirectoryWithItsFold = (
  asked?: RecordsAsked,
  attestedBy: readonly Seat[] = [ADA, BO]
): Promise<DirectoryHere> => directoryWithItsRecordsHere(acmeDirectoryDeps(attestedBy), asked);

export const DANAS_ADDRESS = `mn_shield-addr_test1${'q'.repeat(60)}`;
/** Dana's payee code, as her own wallet signs it for a company. */
export const danasCode = (label: CompanyLabel = LABEL, person = 'dana', address = DANAS_ADDRESS): JoinCode =>
  signJoinCode(identityFromSecret(new Uint8Array(32).fill(77)), label, person, {
    kind: 'payee',
    address,
    payslipKey: 'ab'.repeat(32)
  });
export const DANA = {
  name: 'Dana Whitfield',
  email: 'dana@acme.co',
  title: 'Engineer',
  asset: 'TEST',
  baseAmount: 620000n,
  classification: 'full-time' as const,
  startDate: '2026-10-01'
};

/** What a file mounting routes of its own beside these is handed: the same gates, records and directory. */
export interface MountedBeside {
  readonly signedIn: express.RequestHandler;
  readonly member: express.RequestHandler;
  readonly records: PostgresCompanyRecords;
  readonly directoryOf: DirectoryOf;
}

/** What Acme is founded with: its first roster and first state, each signed by Ada's seat; a file may give its own of either. */
export interface AcmeFounding {
  readonly roster?: () => SealedCompanyRecord;
  readonly state?: () => SealedCompanyRecord;
  /** What a file does with Acme's first roster and state kept and not yet anchored, as a device may before its first anchor. */
  readonly beforeTheAnchor?: () => Promise<void>;
  /** Given, Acme's first anchor is attempted and what came of it handed here, instead of failing the file's setup when it is refused. */
  readonly anchored?: (outcome: { readonly anchored: number } | Error) => void;
}

/** The chain at one block where `who` reads only the account: every other part of it is refused by name. */
export const onlyTheAccountAtABlock = (account: string, who: string) => ({
  account,
  get blockHash(): string {
    throw new Error(`${who} reads no block hash`);
  },
  get accountState(): string {
    throw new Error(`${who} reads no account state`);
  },
  get parameters(): string {
    throw new Error(`${who} reads no ledger parameters`);
  }
});

/** Acme's first state, as Ada's founding device made and signed it. */
export const ACME_STATE = signedFoundingState(
  CO,
  sealState({ entries: [] }, newStateBlinding(assetBlindingOf, FIRST_PAY_KEY), KEY, 0),
  ADA.signingSecret as Hex
);

/**
 * Acme founded on the test's chain from Ada's device while hers is its only seat: her first roster and state kept, entered
 * with her directory entry, and anchored as the company's first batch. */
const foundAcme = async (founding: AcmeFounding): Promise<void> => {
  const roster =
    founding.roster?.() ??
    signCompanyFiling(
      sealRoster(
        CO,
        {
          name: 'Acme',
          signers: [
            {
              id: 'sig_ada',
              leafCommitment: ADA.seat as Hex,
              userId: 'ada',
              name: 'ada',
              status: 'active',
              signingPublicKey: ADA.statement.signingKey as Hex,
              wrappingPublicKey: 'ab'.repeat(32) as Hex,
              role: 'admin'
            }
          ]
        },
        1,
        0,
        KEY
      ),
      ADA.signingSecret as Hex
    );
  const records = await recordsUnder();
  await records.put(roster);
  await records.put(founding.state?.() ?? ACME_STATE);
  await founding.beforeTheAnchor?.();
  const anchoring = anchorTheRecordsHere(
    throughAView({
      accountId: CO,
      material: {
        signingSecret: ADA.signingSecret as Hex,
        blinding: '22'.repeat(32) as Hex,
        scope: '33'.repeat(32) as Hex
      },
      manifest: manifestServiceOf(serviceSource(apiAs('ada'), CO)),
      tree: treeServiceOf(serviceSource(apiAs('ada'), CO)),
      directory: () => acmeDirectoryWithItsFold({}, [ADA]),
      directoryFilings: () => readCompany((r) => r.directoryFilingsOf()),
      onChain: acmeChain.onChain,
      service: {
        foundingRecords: foundingRecordsOver(apiAs('ada'), CO),
        sealedProposals: (company) => readCompany((r) => r.listProposals(), company),
        /* Only the account is read on the way to the first anchor. */
        callState: async () => onlyTheAccountAtABlock(ADDRESS, "Acme's founding anchor")
      },
      handOver: theWalletSends(async (tx) => {
        const call = anchorCallOf(tx);
        acmeChain.move(call.previous, call.batch, call.held, call.tag);
      }),
      builder: { ...anchorFunctions, anchor: anchorSentInATest }
    })
  );
  if (founding.anchored === undefined) {
    await anchoring;
    return;
  }
  founding.anchored(await anchoring.catch((e: unknown) => (e instanceof Error ? e : new Error(String(e)))));
};

/** How long a company's setting up may take: every seat entered and its records anchored, on the file's own database. */
export const SET_UP_WITHIN_MS = 60_000;

/**
 * Mounts the routes before the file's tests run, enters the three seats and closes the server after; `beside` mounts a
 * file's own routes behind the same gates, and Acme is founded from Ada's device before Bo's seat is held. */
export function aCompanyOfTwoSeats(
  beside?: (app: express.Express, deps: MountedBeside) => void,
  founding: AcmeFounding = {}
): void {
  let server: ReturnType<express.Express['listen']>;
  beforeAll(async () => {
    await keptNow.account(accountOf(CO, ['ada', 'bo'], LABEL, ADDRESS));
    await keptNow.account(accountOf(OTHER, ['eve'], OTHER_LABEL, OTHER_ADDRESS));
    const app = express();
    const signedIn = signedInByTheTestHeader(() => held().sql);
    const member = companyCheck;
    const kept = peopleRecords();
    app.use(seatDirectoryRoutes({ signedIn, member, store: store(), chain: chainRead }));
    app.use(
      companyRecordsRoutes({
        signedIn,
        member,
        records: kept,
        store: store(),
        directoryOf: (scope) => directoryOf(store(), chainRead, scope)
      })
    );
    app.use(
      invitationRoutes({
        signedIn,
        member,
        store: store(),
        records: () => kept,
        directoryOf: (scope, also) => directoryOf(store(), chainRead, scope, also),
        directoryChain: chainRead,
        meterOffer: async (req) => {
          metered.push(String(req.params.id));
          return true;
        },
        recordRefusal: (method, path, status, kind) => {
          refusals.push(`${status} ${method} ${path} ${kind}`);
        }
      })
    );
    app.use(
      peopleRoutes({
        signedIn,
        member,
        store: store(),
        records: () => kept,
        directoryOf: (scope) => directoryOf(store(), chainRead, scope)
      })
    );
    /* The invitation list, as the whole server serves it, for an admitting device. */
    app.get('/api/accounts/:id/invites', signedIn, member, async (req, res) => {
      res.json(
        (await readCompany((r) => r.listInvites(), String(req.params.id))).map(
          ({ token: _t, acceptanceHash: _a, offer: _o, handover: _h, ...rest }) => rest
        )
      );
    });
    app.use(
      recordManifestRoutes({
        signedIn,
        member,
        store: store(),
        directoryOf: (scope) => directoryOf(store(), chainRead, scope),
        filedAs: filedAsIn({
          company: kept,
          vault: vaultRecords,
          runs: (scope) =>
            store()
              .at(scope)
              .read((r) => r.listRuns()),
          proposals: (scope) =>
            store()
              .at(scope)
              .read((r) => r.listProposals())
        })
      })
    );
    beside?.(app, { signedIn, member, records: kept, directoryOf: (scope) => directoryOf(store(), chainRead, scope) });
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => resolve());
    });
    base = `http://127.0.0.1:${portOf(server)}`;
    const seated = (seats: Seat[]): ChainHolders => ({
      seats: { committee: seats.map((s) => s.committeeKey), threshold: 1, seats: seats.map((s) => s.seat) },
      approvals: 1,
      seatBar: 1
    });
    /* Ada founds Acme alone: her entry, then her first roster and state anchored while hers is the account's only seat. */
    chain = seated([ADA]);
    expect(
      (
        await sendAs('ada')(`/api/accounts/${CO}/directory/1`, {
          method: 'POST',
          body: JSON.stringify({
            company: CO,
            version: 1,
            change: { kind: 'claim', entry: ADA.entry }
          } satisfies DirectoryFiling)
        })
      ).status
    ).toBe(201);
    await foundAcme(founding);
    chain = seated([ADA, BO]);
    expect(
      (
        await sendAs('bo')(`/api/accounts/${CO}/directory/2`, {
          method: 'POST',
          body: JSON.stringify({
            company: CO,
            version: 2,
            change: { kind: 'claim', entry: BO.entry }
          } satisfies DirectoryFiling)
        })
      ).status
    ).toBe(201);
    chain = seated([EVE]);
    expect(
      (
        await sendAs('eve')(`/api/accounts/${OTHER}/directory/1`, {
          method: 'POST',
          body: JSON.stringify({ company: OTHER, version: 1, change: { kind: 'claim', entry: EVE.entry } })
        })
      ).status
    ).toBe(201);
    chain = seated([ADA, BO]);
    chains.set(CO, seated([ADA, BO]));
    chains.set(OTHER, seated([EVE]));
  }, SET_UP_WITHIN_MS);
  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));
}
