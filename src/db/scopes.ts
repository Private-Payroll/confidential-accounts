/** The scopes a caller hands the store, each made only by the check in this file that admits the caller to it. */
import type { SignatureCheck } from 'midnight-identity/profile/committee-sign';
import { changesAt, signaturesAt } from 'vaults-core/core/committee-kept.js';
import type { Hex } from 'vaults-core/core/crypto.js';
import { ROSTER_ID } from 'vaults-core/core/roster-record.js';
import type { Invite, SealedAccount, SealedRun, User } from 'vaults-core/core/types.js';
import type { AuthorityRead } from 'vaults-core/midnight/ledger.js';
import { type ManifestEntryBody, recordKeyOf } from 'vaults-core/midnight/record-manifest.js';
import { DIRECTORY, FOUNDING_RECORDS } from 'vaults-core/midnight/records-held.js';
import type { SealedCompanyRecord } from 'vaults-core/midnight/sealed-record-wire.js';
import { signedBySuperAdmin, type SuperAdminAsks } from 'vaults-core/midnight/super-admin-request.js';
import { type CommitteeKey, sameCommitteeKey } from 'vaults-core/midnight/vault-committee.js';

import type { WhyNotLive } from '../core/sessions.js';
import type { CompanyStore, CompanyWrite } from './company-store.js';
import { deployOf, getAccount, type Membership, membershipOf } from './company-store/account-parts.js';
import { getCommitteeSignatures, listSuperAdminChanges } from './company-store/committee.js';
import { invitationIn } from './company-store/invites.js';
import { runsOfPeriod } from './company-store/proposals-runs.js';
import { bySession, liveSessionIn, whyNotIn } from './company-store/sessions.js';
import { getUser, getUserByWalletKey, insertUser } from './company-store/users.js';
import { VersionMoved, versionOf } from './company-store/versioned.js';
import { companyRecordsIn } from './vault-records.js';

const CHECKED = Symbol('made by a check in scopes.ts');

const refuseUnchecked = (made: symbol, what: string): void => {
  if (made !== CHECKED) throw new Error(`a ${what} scope is made only by the check that admits it, so none was made.`);
};

class CompanyScopeOf<W extends boolean = boolean> {
  private readonly scope = 'company';
  constructor(
    made: symbol,
    readonly company: string,
    readonly writes: W
  ) {
    refuseUnchecked(made, this.scope);
    Object.freeze(this);
  }
}

class ReaderScopeOf {
  private readonly scope = 'reader';
  constructor(
    made: symbol,
    readonly company: string,
    readonly kinds: readonly string[]
  ) {
    refuseUnchecked(made, this.scope);
    Object.freeze(this);
  }
}

class PersonScopeOf {
  private readonly scope = 'person';
  constructor(
    made: symbol,
    readonly person: string
  ) {
    refuseUnchecked(made, this.scope);
    Object.freeze(this);
  }
}

class InvitationScopeOf {
  private readonly scope = 'invitation';
  constructor(
    made: symbol,
    readonly token: string
  ) {
    refuseUnchecked(made, this.scope);
    Object.freeze(this);
  }
}

export type { CompanyScopeOf, InvitationScopeOf, PersonScopeOf, ReaderScopeOf };

/** A company scope that may also write. */
export type CompanyWriteScopeOf = CompanyScopeOf<true>;

const companyScope = <W extends boolean>(company: string, writes: W) => new CompanyScopeOf(CHECKED, company, writes);

/** Whether a value is a company scope a check made; a cast or a look-alike object is not. */
export const isCompanyScope = (x: unknown): x is CompanyScopeOf => x instanceof CompanyScopeOf;

/** Whether a value is a reader's scope a check made. */
export const isReaderScope = (x: unknown): x is ReaderScopeOf => x instanceof ReaderScopeOf;

/** Whether a value is a person's scope a check made. */
export const isPersonScope = (x: unknown): x is PersonScopeOf => x instanceof PersonScopeOf;

/** Whether a value is an invitation's scope a check made. */
export const isInvitationScope = (x: unknown): x is InvitationScopeOf => x instanceof InvitationScopeOf;

/** Whether a company scope may write. */
export const isWriteScope = (scope: CompanyScopeOf): scope is CompanyWriteScopeOf => scope.writes;

const PROVEN_BY_EVERY_READER: ReadonlySet<string> = new Set([DIRECTORY, ...FOUNDING_RECORDS].map(recordKeyOf));

/** What a reader asks of a record: its proof, or its body. */
export type ReaderAsks = 'proof' | 'body';

/** Whether a reader whose grant reads `kinds` may have this record's proof or body. */
export const aReaderMay = (
  kinds: readonly string[],
  r: Pick<ManifestEntryBody, 'store' | 'kind' | 'id'>,
  asks: ReaderAsks
): boolean => {
  if (asks === 'proof' && (r.store === 'directory' || PROVEN_BY_EVERY_READER.has(recordKeyOf(r)))) return true;
  return r.store !== 'vault' && (r.store === 'company' || r.kind === r.store) && kinds.includes(r.kind);
};

/** Where a person sits in one company: a member, a reader with the kinds its grant reads, a pending signer, or none. */
export type CompanyAccess =
  | { readonly seat: 'member'; readonly scope: CompanyWriteScopeOf }
  | { readonly seat: 'reader'; readonly kinds: readonly string[] }
  | { readonly seat: 'pending' }
  | { readonly seat: 'none' };

const accessIn = (rows: readonly Membership[], company: string): CompanyAccess => {
  const own = rows.filter((r) => r.company === company);
  if (own.some((r) => r.seat === 'member')) return { seat: 'member', scope: companyScope(company, true) };
  const reader = own.find((r) => r.seat === 'reader');
  if (reader !== undefined) return { seat: 'reader', kinds: reader.kinds };
  return own.some((r) => r.seat === 'pending') ? { seat: 'pending' } : { seat: 'none' };
};

/** A signed-in request: its person, their user row and their own rows of every company's members, signers and readers. */
class SignedIn {
  private readonly scope = 'sign-in';
  constructor(
    made: symbol,
    readonly person: PersonScopeOf,
    readonly user: User,
    readonly membership: readonly Membership[]
  ) {
    refuseUnchecked(made, this.scope);
    Object.freeze(this);
  }
}

export type { SignedIn };

const signedInMade = (signed: SignedIn): SignedIn => {
  if (!(signed instanceof SignedIn))
    throw new Error('this was not a sign-in the sign-in check made, so no scope was made.');
  return signed;
};

/** Why a token signs nobody in; a live session whose person has no user row names that person. */
export type NotSignedIn =
  { readonly refused: WhyNotLive } | { readonly refused: 'no-such-user'; readonly person: string };

/** The person a live session's token names, read with their user row and their membership in one transaction. */
export const signedIn = (store: CompanyStore, token: string, now = new Date()): Promise<SignedIn | NotSignedIn> => {
  return bySession(store, token, async (s, hash): Promise<SignedIn | NotSignedIn> => {
    const found = await liveSessionIn(s.sql, hash, now);
    if (found === null) return { refused: await whyNotIn(s.sql, hash) };
    const person = new PersonScopeOf(CHECKED, found);
    const own = await s.asPerson(person);
    const user = await getUser(own);
    if (user === null) return { refused: 'no-such-user', person: found };
    return new SignedIn(CHECKED, person, user, Object.freeze((await membershipOf(own)).map((m) => Object.freeze(m))));
  });
};

/** What a signed-in request may do in one company, from the rows its sign-in read. */
export const companyAccessIn = (signed: SignedIn, company: string): CompanyAccess =>
  accessIn(signedInMade(signed).membership, company);

/** A reader's scope for one read, made only when the reader's grant reads what the request asks for. */
export const readerScopeOf = (signed: SignedIn, company: string): ReaderScopeOf | null => {
  const access = companyAccessIn(signed, company);
  return access.seat === 'reader' ? new ReaderScopeOf(CHECKED, company, access.kinds) : null;
};

/** What a pending signer is served of the company they wait to join: its account and its newest roster. */
export interface AccountAwaited {
  readonly account: SealedAccount;
  readonly roster: SealedCompanyRecord | null;
}

/** The account a signed-in pending signer waits to join, read only when they are that company's pending signer. */
export const accountAwaited = async (
  store: CompanyStore,
  signed: SignedIn,
  company: string
): Promise<AccountAwaited | null> => {
  if (companyAccessIn(signed, company).seat !== 'pending') return null;
  return store.readIn(companyScope(company, false), async (s) => {
    const account = await getAccount(s);
    if (account === null) return null;
    return { account, roster: (await companyRecordsIn(s, 'roster', ROSTER_ID, 'newest'))[0] ?? null };
  });
};

/** Why a request signed by a super admin's key is not let in. */
export type SuperAdminRefused = 'not-found' | 'no-company' | 'not-signed' | 'chain-unread' | 'not-a-super-admin';

/** What the super admin check reads outside the store: the company's account address and who holds it on the chain. */
export interface SuperAdminChain {
  readonly addressOf: (company: string) => Promise<Hex | null>;
  readonly authorityOf: (address: Hex) => Promise<AuthorityRead>;
  readonly signatureCheck: () => Promise<SignatureCheck>;
}

/**
 * Lets a super admin's signed request into a company: its key holds the company's account on the chain, or a change
 * kept here at the chain's counter names it joining.
 */
export const superAdminScopeOf = async (
  store: CompanyStore,
  person: PersonScopeOf,
  company: string,
  asks: SuperAdminAsks,
  chain: SuperAdminChain
): Promise<
  { readonly scope: CompanyWriteScopeOf } | { readonly refused: SuperAdminRefused; readonly why?: string }
> => {
  const reading = companyScope(company, false);
  if ((await store.readIn(reading, getAccount)) === null) return { refused: 'not-found' };
  const address = await chain.addressOf(company);
  if (address === null) return { refused: 'no-company' };
  if (!signedBySuperAdmin(await chain.signatureCheck(), company, person.person, address, asks))
    return { refused: 'not-signed' };
  const read = await chain.authorityOf(address);
  if (read.state !== 'read') return { refused: 'chain-unread', why: read.why };
  const holds = (committee: readonly CommitteeKey[]) => committee.some((k) => sameCommitteeKey(k, asks.key));
  if (holds(read.authority.committee)) return { scope: companyScope(company, true) };
  const { counter } = read.authority;
  const kept = await store.readIn(reading, async (s) => [
    ...(signaturesAt(await getCommitteeSignatures(s, address), counter)?.proposed.map((p) => p.to.committee) ?? []),
    ...changesAt(await listSuperAdminChanges(s), address, counter).map((c) => c.change.committee)
  ]);
  return kept.some(holds) ? { scope: companyScope(company, true) } : { refused: 'not-a-super-admin' };
};

/** The runs of a period in the one company a label names; nothing else of that company is read. */
export const runsUnderLabel = async (store: CompanyStore, label: string, period: string): Promise<SealedRun[]> => {
  const company = await store.companyOfLabel(label);
  return company === null ? [] : store.readIn(companyScope(company, false), (s) => runsOfPeriod(s, period));
};

/** The account address the company a label names records, with where it came from; nothing else of it is read. */
export const accountUnderLabel = async (
  store: CompanyStore,
  label: string
): Promise<{ readonly contractAddress: string | null; readonly addressSource: string | null } | null> => {
  const company = await store.companyOfLabel(label);
  return company === null ? null : store.readIn(companyScope(company, false), deployOf);
};

/** An invitation its link opened: the scope of its token and the invitation as it stands. */
export interface InvitationOpened {
  readonly scope: InvitationScopeOf;
  readonly invite: Invite;
}

/** Opens the invitation a token names, revoked or not; null when no company holds an invitation under that token. */
export const openInvitation = async (store: CompanyStore, token: string): Promise<InvitationOpened | null> => {
  const scope = new InvitationScopeOf(CHECKED, token);
  const invite = await store.readInvitation(scope, (s) => invitationIn(s, token));
  return invite === null ? null : { scope, invite };
};

/**
 * Makes a company and hands back the scope of the company made.
 * @throws CompanyAlreadyKept when the company is already kept, so no scope is made for a company that exists.
 */
export const makeCompany = async <T>(
  store: CompanyStore,
  company: string,
  fn: (s: CompanyWrite) => Promise<T>
): Promise<{ readonly made: T; readonly scope: CompanyWriteScopeOf }> => ({
  made: await store.inNewCompany(company, fn),
  scope: companyScope(company, true)
});

/** A person a wallet key names: their user row and their scope. */
export interface PersonOfWalletKey {
  readonly user: User;
  readonly person: PersonScopeOf;
}

/**
 * The person a wallet key signs in as, read by that key alone; call it only once the wallet's signature is verified.
 * @returns null when no person carries the key.
 */
export const personOfWalletKey = (store: CompanyStore, walletKey: string): Promise<PersonOfWalletKey | null> =>
  store.lookupBy('app.wallet_key', walletKey, async (s) => {
    const user = await getUserByWalletKey(s.sql, s.key);
    return user === null ? null : { user, person: new PersonScopeOf(CHECKED, user.id) };
  });

/**
 * Makes a person's user row and hands back the scope of the person made.
 * @throws VersionMoved when the person is already kept; RowTaken when another person holds the wallet key.
 */
export const makePerson = async (store: CompanyStore, user: User): Promise<PersonScopeOf> => {
  const person = new PersonScopeOf(CHECKED, user.id);
  await store.asPersonIn(person, async (s) => {
    if (await insertUser(s, user)) return;
    const kept = await getUser(s);
    throw new VersionMoved('users', 0, kept === null ? null : versionOf(kept));
  });
  return person;
};
