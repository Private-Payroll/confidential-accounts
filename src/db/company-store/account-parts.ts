/** The account, kept as six parts by who writes them, and read back whole. */
import type { Sql } from 'postgres';
import { z } from 'zod';

import type { SealedAccount } from '../../core/types.js';
import type { CompanyScope, CompanyWrite } from '../company-store.js';
import { bodyOf, writeVersioned } from './versioned.js';

export type AccountPart = 'members' | 'pendingSigners' | 'readers' | 'deploy' | 'keys' | 'profile';

const TABLES: Readonly<Record<AccountPart, string>> = {
  members: 'company_members',
  pendingSigners: 'company_pending_signers',
  readers: 'company_readers',
  deploy: 'company_deploy',
  keys: 'company_keys',
  profile: 'company_profile'
};

interface KeptReaders {
  readonly sequence: number;
}
const readersShape = z.object({ readers: z.object({ sequence: z.number() }).optional() });
type Kept = SealedAccount & { readonly readers?: KeptReaders };

/** The fields of the account its profile part holds. */
export type AccountProfile = Omit<
  SealedAccount,
  | 'memberUserIds'
  | 'pendingSigners'
  | 'contractAddress'
  | 'addressSource'
  | 'wrappedKeys'
  | 'inboxPublicKey'
  | 'keyEpoch'
>;

/** The versions of an account's parts, as they were read. */
export type PartVersions = Readonly<Record<AccountPart, number>>;

const PARTS = Symbol('the versions of the account parts read');
const n = z.number().int().positive();
const partVersions = z.object({ members: n, pendingSigners: n, readers: n, deploy: n, keys: n, profile: n });

/**
 * The version of each part of an account as it was read, which a part's writer names.
 * @throws when the account was not read from the store.
 */
export const partVersionsOf = (a: SealedAccount): PartVersions => {
  const v = partVersions.safeParse(Reflect.get(a, PARTS));
  if (!v.success) {
    throw new Error(
      'this account was not read from the store, so the versions its parts build on are not known. Read it, then write naming them.'
    );
  }
  return v.data;
};

/** The fields of an account its profile part holds. */
export const profileOf = (a: Kept): AccountProfile => {
  const {
    memberUserIds: _members,
    pendingSigners: _pending,
    readers: _readers,
    contractAddress: _address,
    addressSource: _source,
    wrappedKeys: _wrapped,
    inboxPublicKey: _inbox,
    keyEpoch: _epoch,
    ...profile
  } = a;
  return profile;
};

/** Each part's body as it is kept. */
export const partsOf = (a: Kept): Readonly<Record<AccountPart, object>> => {
  const {
    memberUserIds,
    pendingSigners,
    readers,
    contractAddress,
    addressSource,
    wrappedKeys,
    inboxPublicKey,
    keyEpoch
  } = a;
  const profile = profileOf(a);
  return {
    members: memberUserIds,
    pendingSigners,
    readers: readers === undefined ? {} : { readers },
    deploy: { contractAddress, addressSource },
    keys: { wrappedKeys, inboxPublicKey, keyEpoch },
    profile
  };
};

const columnsOf = (part: AccountPart, body: object): Readonly<Record<string, number | null>> =>
  part === 'readers' ? { sequence: readersShape.safeParse(body).data?.readers?.sequence ?? null } : {};

const companyRows = z.array(z.object({ company: z.string() }));

const isPart = (k: string): k is AccountPart => k in TABLES;

const keepTheLabel = async (s: CompanyWrite, label: unknown): Promise<void> => {
  await s.sql`DELETE FROM company_labels WHERE company = ${s.company}`;
  if (typeof label !== 'string' || label !== label.toLowerCase()) return;
  const [held] = companyRows.parse(
    await s.sql`
    INSERT INTO company_labels (label, company) VALUES (${label}, ${s.company})
    ON CONFLICT (label) DO UPDATE SET label = EXCLUDED.label RETURNING company`
  );
  if (held?.company !== s.company) {
    throw new Error(`the company label ${label} is another company's, so this company was not written.`);
  }
};

/**
 * Writes one part of an account on the version of it that was read, and returns the version written.
 * @throws VersionMoved when the part moved.
 */
export const writePart = async (s: CompanyWrite, part: AccountPart, body: object, builtOn: number): Promise<number> => {
  const written = await writeVersioned(
    s,
    { table: TABLES[part], keys: {}, columns: columnsOf(part, body) },
    body,
    builtOn
  );
  if (part === 'profile') await keepTheLabel(s, 'companyLabel' in body ? body.companyLabel : undefined);
  return written;
};

/** Writes every part as `partsOf` splits it, each on the version read or new; readers it does not carry are left as kept. */
export const writeEveryPart = async (s: CompanyWrite, a: Kept, read: PartVersions | null): Promise<void> => {
  const parts = partsOf(a);
  for (const part of Object.keys(TABLES).filter(isPart)) {
    if (part === 'readers' && read !== null && a.readers === undefined) continue;
    await writePart(s, part, parts[part], read?.[part] ?? 0);
  }
};

/** Writes every part of a new account; a retry of the same account returns the first answer. */
export const createAccount = async (s: CompanyWrite, a: SealedAccount): Promise<void> => {
  if (a.id !== s.company)
    throw new Error(
      `account ${a.id} is written only in its own company's scope, not ${s.company}'s. Nothing was written.`
    );
  await writeEveryPart(s, a, null);
};

const versionCol = z.number().int().positive();
const accountRow = z.array(
  z.object({
    fv: versionCol,
    fb: bodyOf<AccountProfile>(
      'account profile',
      z.object({ id: z.string(), createdAt: z.string(), signerCount: z.number() })
    ),
    mv: versionCol,
    mb: z.array(z.string()),
    pv: versionCol,
    pb: bodyOf<SealedAccount['pendingSigners']>(
      'pending signers',
      z.array(z.object({ id: z.string(), userId: z.string() }))
    ),
    rv: versionCol,
    rb: bodyOf<{ readonly readers?: KeptReaders }>('readers part', readersShape),
    dv: versionCol,
    db: bodyOf<Pick<SealedAccount, 'contractAddress' | 'addressSource'>>('deploy part', z.object({})),
    kv: versionCol,
    kb: bodyOf<Pick<SealedAccount, 'wrappedKeys' | 'inboxPublicKey' | 'keyEpoch'>>(
      'keys part',
      z.object({ wrappedKeys: z.array(z.unknown()), inboxPublicKey: z.string(), keyEpoch: z.number() })
    )
  })
);

/** The account as one read of its six parts, carrying each part's version and no version of its own, or null. */
export const getAccount = async (s: CompanyScope): Promise<SealedAccount | null> => {
  const [r] = accountRow.parse(
    await s.sql`
    SELECT f.version AS fv, f.body AS fb, m.version AS mv, m.body AS mb, p.version AS pv, p.body AS pb,
           r.version AS rv, r.body AS rb, d.version AS dv, d.body AS db, k.version AS kv, k.body AS kb
    FROM company_profile f
    JOIN company_members m USING (company) JOIN company_pending_signers p USING (company)
    JOIN company_readers r USING (company) JOIN company_deploy d USING (company) JOIN company_keys k USING (company)
    WHERE company = ${s.company}`
  );
  if (r === undefined) return null;
  const account: SealedAccount = { ...r.fb, ...r.db, ...r.kb, ...r.rb, memberUserIds: r.mb, pendingSigners: r.pb };
  const versions: PartVersions = {
    profile: r.fv,
    members: r.mv,
    pendingSigners: r.pv,
    readers: r.rv,
    deploy: r.dv,
    keys: r.kv
  };
  return Object.defineProperty(account, PARTS, { value: versions, enumerable: false });
};

/** The companies whose account names the person as a member or a pending signer, oldest first. */
export const companiesOfPerson = async (sql: Sql, userId: string): Promise<string[]> =>
  companyRows
    .parse(
      await sql`
      SELECT c.company FROM companies c
      WHERE EXISTS (SELECT 1 FROM company_members m WHERE m.company = c.company AND m.body @> ${sql.json([userId])})
         OR EXISTS (SELECT 1 FROM company_pending_signers p WHERE p.company = c.company AND p.body @> ${sql.json([{ userId }])})
      ORDER BY c.created_at, c.company`
    )
    .map((r) => r.company);

/** Every company that holds an account, oldest first. */
export const companiesWithAnAccount = async (sql: Sql): Promise<string[]> =>
  companyRows
    .parse(
      await sql`SELECT c.company FROM companies c JOIN company_profile f USING (company) ORDER BY c.created_at, c.company`
    )
    .map((r) => r.company);

/** The companies carrying a label, as the label is kept. */
export const companiesCarrying = async (sql: Sql, label: string): Promise<string[]> =>
  companyRows
    .parse(await sql`SELECT company FROM company_labels WHERE label = ${label.toLowerCase()}`)
    .map((r) => r.company);
