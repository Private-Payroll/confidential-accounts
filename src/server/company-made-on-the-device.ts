/**
 * A company its founding signer's device made, checked and recorded: this service makes nothing for it, refuses a creation
 * that carries a secret or does not fit together, and records the rest.
 */
import { type CompanyLabel, readCompanyLabel } from 'midnight-identity/profile/company-label';
import { z } from 'zod';

import { isAccountId, isSignerId } from '../core/account.js';
import type { CompanyFounded } from '../core/company-founding.js';
import { canonical } from '../core/crypto.js';
import { foundingStateRefusal } from '../core/founding-state.js';
import type { Ledger } from '../core/ledger.js';
import { isSignerRole, type SignerRole } from '../core/roles.js';
import { foundingRosterRefusal, ROSTER_ID } from '../core/roster-record.js';
import type { AccountOpeningRecord } from '../core/types.js';
import { RowTaken } from '../db/company-store/row-taken.js';
import { CompanyAlreadyKept, type PostgresStore } from '../db/postgres-store.js';
import { companyAccessIn, type SignedIn } from '../db/scopes.js';
import type { CompanyRecordsFiledUnder, PostgresCompanyRecords } from '../db/vault-records.js';
import type { SealedCompanyRecord } from '../midnight/sealed-record-wire.js';

const HEX64 = /^[0-9a-f]{64}$/u;

/**
 * Refuses by name, on a chain, a creation that does not name the founding signer's committee key; null otherwise (the
 * simulated ledger keeps its own creation).
 */
export function serverCreationRefusal(wiring: string, foundingKey: unknown): { code: string; error: string } | null {
  if (wiring === 'simulated' || foundingKey !== undefined) return null;
  return {
    code: 'created-from-the-founding-signers-browser',
    error:
      "on a chain, a company is created from its founding signer's browser, held by their own key from its first " +
      "transaction, and this service deploys no company's account. Nothing was created."
  };
}

/* The names a company's secrets go by, refused by name wherever they appear, so a page that sends one is told which. */
const SECRETS_BY_NAME = [
  'signingSecret',
  'wrappingSecret',
  'blinding',
  'salt',
  'viewingKey',
  'assetBlinding',
  'payoutSeeds',
  'payRecordKey',
  'secrets',
  'seed'
] as const;

/** The first secret's name a value carries anywhere inside it, or null. */
export function secretCarried(value: unknown, seen = new Set<unknown>()): string | null {
  if (typeof value !== 'object' || value === null || seen.has(value)) return null;
  seen.add(value);
  for (const [k, v] of Object.entries(value)) {
    if ((SECRETS_BY_NAME as readonly string[]).includes(k)) return k;
    const inner = secretCarried(v, seen);
    if (inner !== null) return inner;
  }
  return null;
}

export const HEX_64 = z.string().regex(HEX64);
/** Sealed under a key this service does not hold: a nonce, an empty tag (it rides inside the body), and the body. */
const SEALED = z
  .object({
    iv: z.string().regex(/^[0-9a-f]{24}$/u),
    tag: z.literal(''),
    body: z.string().regex(/^(?:[0-9a-f]{2})+$/u)
  })
  .strict();

/* The shape of what a founding signer's device sends to make a company; every object is strict, so nothing else is carried. */
const FOUNDED = z
  .object({
    seat: z
      .object({
        signerId: z.string().refine(isSignerId),
        signingPublicKey: HEX_64,
        wrappingPublicKey: HEX_64,
        leaf: HEX_64
      })
      .strict(),
    account: z
      .object({
        id: z.string().refine(isAccountId),
        createdAt: z.iso.datetime(),
        keyEpoch: z.literal(0),
        signerCount: z.literal(1),
        memberUserIds: z.array(z.string()).length(1),
        pendingSigners: z.tuple([]),
        wrappedKeys: z.array(SEALED.extend({ signerId: z.string(), ephemeral: HEX_64 }).strict()).length(1),
        inboxPublicKey: HEX_64,
        sealedPolicy: SEALED,
        contractAddress: z.null(),
        addressSource: z.null(),
        companyLabel: z.string(),
        wiring: z.null()
      })
      .strict(),
    /* The first roster, the founding signer's entry only, signed by the founding seat. Checked by `foundingRosterRefusal`. */
    roster: z
      .object({
        company: z.string(),
        kind: z.literal('roster'),
        id: z.literal(ROSTER_ID),
        version: z.literal(1),
        keyEpoch: z.literal(0),
        sealed: SEALED,
        wrapped: z.tuple([]),
        filedBy: z.object({ publicKey: HEX_64, signature: z.string().regex(/^[0-9a-f]{128}$/u) }).strict()
      })
      .strict(),
    /* The first state, signed by the founding seat as the company's state record. Checked by `foundingStateRefusal`. */
    state: z
      .object({
        company: z.string(),
        kind: z.literal('state'),
        id: z.literal('0'),
        version: z.literal(1),
        keyEpoch: z.literal(0),
        sealed: SEALED,
        wrapped: z.tuple([]),
        filedBy: z.object({ publicKey: HEX_64, signature: z.string().regex(/^[0-9a-f]{128}$/u) }).strict()
      })
      .strict()
  })
  .strict();

/** The whole request, on a chain: what the founding signer's wallet gave, and what their device made. */
const MADE_ON_THE_DEVICE = z
  .object({
    name: z.string().min(1),
    signers: z.array(z.object({ name: z.string().min(1), role: z.custom<SignerRole>(isSignerRole) }).strict()),
    threshold: z.number().int(),
    companyLabel: z.string(),
    foundingKey: z.object({ tag: z.literal('schnorr'), value: HEX_64 }).strict(),
    founding: FOUNDED
  })
  .strict();

export interface MadeOnTheDeviceDeps {
  readonly store: Pick<PostgresStore, 'at' | 'makeCompany'>;
  readonly ledger: Pick<Ledger, 'wiring' | 'takesCompaniesFromTheirFoundingSigner'>;
  /** The company's signed records, where its first state is filed: the only copy of it kept. */
  readonly records: Pick<PostgresCompanyRecords, 'under'>;
}

type Answer = { readonly status: number; readonly body: Record<string, unknown> };
const refused = (status: number, code: string, error: string): Answer => ({ status, body: { code, error } });

/*
 * Files the first version of a company record once; the same record sent again is already there. False when a different
 * first version is kept: it is never written over.
 */
async function fileTheFirstVersion(
  records: Pick<CompanyRecordsFiledUnder, 'get' | 'put'>,
  rec: SealedCompanyRecord
): Promise<boolean> {
  const already = await records.get(rec.kind, rec.id);
  if (already !== null) return canonical(already) === canonical(rec);
  try {
    await records.put(rec);
  } catch (e) {
    /* Another creation of the same company filed it between the read and the write: the same record is no refusal. */
    const now = await records.get(rec.kind, rec.id);
    if (now === null) throw e;
    return canonical(now) === canonical(rec);
  }
  return true;
}

/** What a creation request carries once read, or its refusal: one carrying any secret is refused before anything is read. */
export function madeOnTheDevice(
  body: unknown
): Answer | { b: z.infer<typeof MADE_ON_THE_DEVICE>; label: CompanyLabel } {
  const secret = secretCarried(body);
  if (secret !== null) {
    return refused(
      400,
      'a-secret-was-sent',
      `this creation carries "${secret}". A company's secrets are made on its founding signer's device and never leave ` +
        'it, so it is refused and nothing was created. Treat what was sent as disclosed, and make the company again.'
    );
  }
  if (typeof body === 'object' && body !== null && !('founding' in body)) {
    return refused(
      409,
      'made-on-the-founding-signers-device',
      "on a chain, a company is made on its founding signer's device: its secrets are made there and only what they " +
        'seal is sent here. This creation carries none of it, so nothing was created.'
    );
  }
  const parsed = MADE_ON_THE_DEVICE.safeParse(body);
  if (!parsed.success) {
    const where = parsed.error.issues[0]?.path.join('.') || 'the request';
    return refused(
      400,
      'not-a-company-made-on-the-device',
      `this is not a company as its founding signer's device makes one (${where} is not what it must be). Nothing was created.`
    );
  }
  const b = parsed.data;
  if (b.signers.length !== 1 || b.threshold !== 1) {
    return refused(
      400,
      'founded-with-its-founding-signer-only',
      'a company is created with its founding signer only, at a threshold of one; every other signer joins by ' +
        'invitation, their seat made on their own device. Nothing was created.'
    );
  }
  const label = readCompanyLabel(b.companyLabel);
  if (label === null) return refused(400, 'not-a-company-label', 'that is not a company label. Nothing was created.');
  return { b, label };
}

/** Why a company's parts do not fit together, the person creating it and the label the wallet drew; null when they do. */
function misfitOf(f: z.infer<typeof FOUNDED>, userId: string, label: CompanyLabel): string | null {
  const misfit =
    f.account.memberUserIds[0] !== userId
      ? 'its one seat is not held by the person creating it'
      : f.account.companyLabel !== label
        ? 'it names a label other than the one the wallet drew'
        : f.account.wrappedKeys[0]!.signerId !== f.seat.signerId
          ? "its viewing key is wrapped to a seat other than the founding signer's"
          : /^0+$/u.test(f.seat.leaf)
            ? 'its seat is no seat'
            : foundingStateRefusal(f.state, f.account.id, f.seat.signingPublicKey) !== null
              ? `its first state is not one its founding seat signed for it (${foundingStateRefusal(f.state, f.account.id, f.seat.signingPublicKey)})`
              : foundingRosterRefusal(f.roster, f.account.id, f.seat.signingPublicKey) !== null
                ? `its first roster is not one its founding seat signed for it (${foundingRosterRefusal(f.roster, f.account.id, f.seat.signingPublicKey)})`
                : null;
  return misfit;
}

/** Thrown inside a creation's write when its id was opened by another, so nothing of this creation is kept. */
class AlreadyOpened extends Error {
  constructor(id: string) {
    super(`company ${id} was already opened by another creation, so nothing of this one was kept.`);
    this.name = 'AlreadyOpened';
  }
}

/**
 * The answer to a company already kept under this id that the person creating it is a member of: made, when it is this
 * one, with its roster filed if it was not. Null when they are no member of a company under this id.
 */
async function keptAlready(
  deps: MadeOnTheDeviceDeps,
  f: CompanyFounded,
  opening: AccountOpeningRecord,
  signed: SignedIn
): Promise<Answer | null> {
  const access = companyAccessIn(signed, f.account.id);
  if (access.seat !== 'member') return null;
  const { already, held } = await deps.store
    .at(access.scope)
    .read(async (r) => ({ already: await r.getAccount(), held: await r.getAccountOpening() }));
  if (already === null) return null;
  const sameAccount = canonical({ ...already, wiring: null }) === canonical(f.account);
  if (!sameAccount || held === null || canonical(held) !== canonical(opening)) {
    return refused(409, 'company-taken', 'a different company is already recorded under that id. Nothing was created.');
  }
  /* A creation whose answer was lost after the company was recorded and before its roster was: the roster is filed now. */
  const records = deps.records.under(access.scope);
  if (!(await fileTheFirstVersion(records, f.state))) {
    return refused(409, 'company-taken', 'a different first state is already kept under that id. Nothing was created.');
  }
  if (!(await fileTheFirstVersion(records, f.roster))) {
    return refused(
      409,
      'company-taken',
      'a different first roster is already kept under that id. Nothing was created.'
    );
  }
  return { status: 200, body: { account: { id: f.account.id }, state: 'made' } };
}

/**
 * Records a company its founding signer's device made, after checking its parts fit together, the person and the label;
 * a request carrying any secret is refused before anything is read.
 * @param signIn the sign-in check for the person creating it, run again after a creation that failed.
 */
export async function recordTheCompanyMadeOnTheDevice(
  deps: MadeOnTheDeviceDeps,
  signIn: () => Promise<SignedIn>,
  body: unknown
): Promise<Answer> {
  const read = madeOnTheDevice(body);
  if ('status' in read) return read;
  const { b, label } = read;
  const signed = await signIn();
  const misfit = misfitOf(b.founding, signed.person.person, label);
  if (misfit !== null) {
    return refused(
      422,
      'the-company-does-not-fit',
      `the company sent does not fit together: ${misfit}. Nothing was created.`
    );
  }
  /* The label was just checked equal to the one read, so the account carries it as a company label. */
  const f: CompanyFounded = { ...b.founding, account: { ...b.founding.account, companyLabel: label } };
  const id = f.account.id;
  const opening: AccountOpeningRecord = {
    accountId: id,
    foundingKey: b.foundingKey,
    foundingLeaf: f.seat.leaf,
    companyLabel: label
  };
  const kept = await keptAlready(deps, f, opening, signed);
  if (kept !== null) return kept;
  if (deps.ledger.takesCompaniesFromTheirFoundingSigner !== true) {
    return refused(
      503,
      'made-on-the-founding-signers-device',
      "this deployment keeps no state for a company made on its founding signer's device. Nothing was created."
    );
  }
  /* The company, its opening, its first state and its first roster are kept together or not at all. */
  try {
    await deps.store.makeCompany(id, async (ops) => {
      await ops.createAccount({ ...f.account, wiring: deps.ledger.wiring });
      if (!(await ops.recordAccountOpening(opening))) throw new AlreadyOpened(id);
      await ops.putCompanyRecord(f.state);
      await ops.putCompanyRecord(f.roster);
    });
  } catch (e) {
    if (e instanceof RowTaken && e.is('company_labels_pkey')) {
      return refused(409, 'company-label-taken', 'another company has that label. Nothing was created.');
    }
    /* Another creation may have kept this company meanwhile: the person's membership is read afresh to see it. */
    const again = await signIn();
    const taken = e instanceof AlreadyOpened || e instanceof CompanyAlreadyKept;
    if (!taken && companyAccessIn(again, id).seat !== 'member') throw e;
    return (
      (await keptAlready(deps, f, opening, again)) ??
      refused(409, 'company-taken', 'a different company is already recorded under that id. Nothing was created.')
    );
  }
  return { status: 201, body: { account: { id }, state: 'made' } };
}

/**
 * Creates a company as the ledger this service runs on allows: on a chain only as its founding signer's device made it,
 * recorded as sent; null on the simulated ledger, which keeps its own creation.
 */
export async function aCompanyCreatedOnTheLedger(
  deps: MadeOnTheDeviceDeps,
  signIn: () => Promise<SignedIn>,
  body: unknown
): Promise<Answer | null> {
  if (deps.ledger.wiring === 'simulated') return null;
  const foundingKey = typeof body === 'object' && body !== null && 'foundingKey' in body ? body.foundingKey : undefined;
  const notHere = serverCreationRefusal(deps.ledger.wiring, foundingKey);
  if (notHere !== null) return { status: 409, body: notHere };
  return recordTheCompanyMadeOnTheDevice(deps, signIn, body);
}
