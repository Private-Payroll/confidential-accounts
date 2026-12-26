/** A payroll run as a seat's device seals and signs it whole, so the service opens none of it and changes no part.
 * Pure: the page and the service both import it. */
import { canonical, type Hex, sign, signingPublicKeyOf, verify } from './crypto.js';
import { canonicalPeriod } from './run-legs.js';
import type { SealedRun } from './types.js';

const DOMAIN = 'confidential-accounts/run-filing/v1';

/** A run as it is kept, before it is signed. */
export type RunToFile = Omit<SealedRun, 'wiring' | 'filedBy'>;

/** A run as it is filed: kept, and signed by the seat that filed it. */
export type SignedRunFiling = RunToFile & { readonly filedBy: { readonly publicKey: Hex; readonly signature: Hex } };

/**
 * The run as it is kept, without who wrote it, who signed it, or the word a list serves it with for which ledger
 * wrote it (the service's, never signed): what the signature and the run's entry in the company's records cover.
 */
type NotSigned = { readonly wiring?: unknown; readonly filedBy?: unknown; readonly provenance?: unknown };

const keptPart = <T extends Partial<RunToFile>>(r: T & NotSigned) => {
  const { wiring: _wiring, filedBy: _filedBy, provenance: _provenance, ...kept } = r;
  return kept;
};

const messageOver = (company: string, r: Partial<RunToFile> & NotSigned): string =>
  canonical({ domain: DOMAIN, company, run: keptPart(r) });

/** The bytes a seat signs for a run it files for `company`. */
export const runFilingMessage = (company: string, r: RunToFile): string => messageOver(company, r);

/** A run, signed by the seat whose signing secret this is. */
export const signRunFiling = (company: string, r: RunToFile, signingSecret: Hex): SignedRunFiling => ({
  ...keptPart(r),
  filedBy: {
    publicKey: signingPublicKeyOf(signingSecret),
    signature: sign(runFilingMessage(company, keptPart(r)), signingSecret)
  }
});

/** Whether two runs are one filing: the same run, signed by the same seat; who wrote it or serves it is not compared. */
export const sameRunFiling = (
  company: string,
  a: SealedRun | SignedRunFiling,
  b: SealedRun | SignedRunFiling
): boolean => {
  const filed = (r: SealedRun | SignedRunFiling): string =>
    canonical({
      run: runFilingMessage(company, r),
      filedBy: { publicKey: r.filedBy?.publicKey, signature: r.filedBy?.signature }
    });
  return filed(a) === filed(b);
};

export const RUN_ID = /^run_[A-Za-z0-9_-]{12}$/u;

/**
 * Every field a run is filed with beside its seal, and `provenance`, the word a list of runs is served with for
 * which ledger wrote each. Anything else - a person, a key, a label - is refused, never kept.
 */
const RUN_FILING_FIELDS: ReadonlySet<string> = new Set([
  'id',
  'accountId',
  'period',
  'status',
  'proposalIds',
  'settledAt',
  'payslips',
  'keyEpoch',
  'sealed',
  'filedBy',
  'wiring',
  'provenance'
]);
const PROVENANCES: readonly unknown[] = ['chain', 'simulated', 'unknown'];

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const onlyFields = (v: Record<string, unknown>, allowed: readonly string[]): boolean =>
  Object.keys(v).every((k) => allowed.includes(k));

/** Why `p` is not a payslip as a run is filed with one (sealed slip, wrapped key, sealed receipt, nothing that says whose
 * it is), or null. */
const payslipRefusal = (p: unknown): string | null => {
  if (!isObject(p) || !isObject(p.wrapped) || !isObject(p.slip)) return 'carries no sealed slip';
  if (!onlyFields(p, ['wrapped', 'slip', 'receipt'])) return 'carries something beside its sealed slip and receipt';
  if (p.receipt !== undefined && (!isObject(p.receipt) || !onlyFields(p.receipt, ['wrapped', 'sealed']))) {
    return 'carries a receipt with something beside its ciphertext';
  }
  return null;
};

/** Why `f` is not a run a seat of `company` filed whole, signed over exactly its fields, with ciphertext alone beside
 * what names it; null when it is. */
export const runFilingRefusal = (company: string, f: unknown): string | null => {
  if (typeof f !== 'object' || f === null) return 'it is not a run';
  const r = f as Partial<SignedRunFiling>;
  if (typeof r.id !== 'string' || !RUN_ID.test(r.id)) return "it does not carry a run's name";
  if (r.accountId !== company) return 'it is a run of another company';
  if (typeof r.period !== 'string') return 'it does not say which month it pays';
  try {
    if (canonicalPeriod(r.period) !== r.period) return 'its month is not written as a month';
  } catch {
    return 'its month is not written as a month';
  }
  if (r.status !== 'draft' && r.status !== 'proposed' && r.status !== 'settled')
    return 'it does not say where it stands';
  if (typeof r.keyEpoch !== 'number' || !Number.isInteger(r.keyEpoch) || r.keyEpoch < 0) {
    return 'it does not say which key it is sealed under';
  }
  const s = r.sealed as { iv?: unknown; tag?: unknown; body?: unknown } | undefined;
  if (
    typeof s !== 'object' ||
    s === null ||
    typeof s.iv !== 'string' ||
    typeof s.tag !== 'string' ||
    typeof s.body !== 'string'
  ) {
    return 'it carries no sealed numbers';
  }
  if (!Array.isArray(r.payslips)) return 'it carries no payslips';
  const beside = Object.keys(r).filter((k) => !RUN_FILING_FIELDS.has(k));
  if (beside.length > 0)
    return `it carries ${beside.sort().join(', ')} beside its seal, which a run is never filed with`;
  if ('provenance' in r && !PROVENANCES.includes((r as { provenance?: unknown }).provenance))
    return 'it says which ledger wrote it in no word a run is served with';
  for (const p of r.payslips as unknown[]) {
    const why = payslipRefusal(p);
    if (why !== null) return `a payslip ${why}`;
  }
  if (
    r.proposalIds !== undefined &&
    (!Array.isArray(r.proposalIds) || r.proposalIds.some((p) => typeof p !== 'string'))
  ) {
    return 'its proposals are not a list of names';
  }
  const by = r.filedBy as Partial<SignedRunFiling['filedBy']> | undefined;
  if (typeof by?.publicKey !== 'string' || typeof by.signature !== 'string') return 'it is not signed';
  let ok: boolean;
  try {
    ok = verify(messageOver(company, r), by.signature, by.publicKey);
  } catch {
    ok = false;
  }
  return ok ? null : 'its signature does not cover exactly this run for this company';
};
