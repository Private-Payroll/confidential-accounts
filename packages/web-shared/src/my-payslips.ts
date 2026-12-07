/** A payee's own payslips, fetched as ciphertext and opened on this device; no request carries the payee's key. */
import type { AccountAddress, CompanyLabel } from 'midnight-identity/profile/company-label';
import { readAccountAddress, readCompanyLabel } from 'midnight-identity/profile/company-label';
import type { WalletIndexer } from 'midnight-identity/profile/unlock';

import { type AssetRegistry, assets, ledgerTokenOf } from '../../../src/core/assets.js';
import type { Hex, WrappingKeypair } from '../../../src/core/crypto.js';
import { NotYourPayslip, type OpenedPayslip, openPayslip, type SealedPayslip } from '../../../src/core/payslip-open.js';
import { PAGE_OUT_OF_DATE, PAYSLIP_PAGE_HEADER, PAYSLIP_PAGE_VERSION } from '../../../src/core/payslip-page.js';
import type { ChainReader, PayslipPayment } from './payslip-worker-client.js';
import { paidPublicly } from './public-payment.js';

/** The fetch a payslip request goes through. */
export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/** What every payslip request carries: the sign-in cookie, to this origin only, and the page's name. */
const asThisPage = (): RequestInit => ({
  credentials: 'same-origin',
  headers: { 'content-type': 'application/json', [PAYSLIP_PAGE_HEADER]: PAYSLIP_PAGE_VERSION }
});

/** Thrown when the service says this page is older than it. Never caught as one address's failure. */
class PageOutOfDate extends Error {
  constructor() {
    super(PAGE_OUT_OF_DATE);
    this.name = 'PageOutOfDate';
  }
}

/** A refusal's code and words, where its answer names them. */
const refusalOf = (body: unknown): { readonly code?: unknown; readonly error?: unknown } =>
  typeof body === 'object' && body !== null
    ? { code: 'code' in body ? body.code : undefined, error: 'error' in body ? body.error : undefined }
    : {};

const readJson = async (r: Response, doing: string): Promise<unknown> => {
  const body: unknown = await r.json().catch(() => ({}));
  if (r.ok) return body;
  const { code, error } = refusalOf(body);
  if (code === 'payslip-page-out-of-date') throw new PageOutOfDate();
  throw new Error(typeof error === 'string' ? error : `${doing} failed (${r.status})`);
};

interface MyPayslips {
  opened: OpenedPayslip[];
  /** What the service sent, still sealed. */
  sealed: SealedPayslip[];
  /** Slips of the month that this key did not open: everybody else's. */
  unopened: number;
  /** Slips that opened but name a company other than the one this key was worked out from; they are not shown. */
  refused: number;
}

/**
 * @param from the label of the company `keys` was worked out from. That
 *   company's slips are asked for, and only the ones that open with `keys` and
 *   name exactly that label inside their seal are shown.
 * @param period the month asked about, written YYYY-MM.
 */
export async function fetchMyPayslips(
  keys: WrappingKeypair,
  from: string,
  period: string,
  fetcher: Fetch = fetch
): Promise<MyPayslips> {
  const address = readCompanyLabel(from);
  if (address === null) throw new Error("that is not a company's label, so no payslips were asked for.");
  if (!/^[0-9]{4}-(0[1-9]|1[0-2])$/u.test(period))
    throw new Error('that is not a month written YYYY-MM, so no payslips were asked for.');
  const answered = await readJson(
    await fetcher(
      `/api/payslips?company=${encodeURIComponent(address)}&period=${encodeURIComponent(period)}`,
      asThisPage()
    ),
    "fetching the company's payslips"
  );
  if (!Array.isArray(answered))
    throw new Error("the company's payslips were answered with something that is not a list.");
  const sealed: SealedPayslip[] = answered;
  const opened: OpenedPayslip[] = [];
  let unopened = 0;
  let refused = 0;
  for (const entry of sealed) {
    let slip: OpenedPayslip;
    try {
      slip = openPayslip(entry, keys.secret);
    } catch (e) {
      if (!(e instanceof NotYourPayslip)) throw e;
      unopened += 1;
      continue;
    }
    if (slip.issuedBy !== address) {
      refused += 1;
      continue;
    }
    opened.push(slip);
  }
  return { opened, sealed, unopened, refused };
}

/**
 * What the company's account records about one payslip, as the payee's wallet's indexer reports it: `'paid'` only when
 * read and held, `'not-yet'` only when read, not held and its window still open, and `'cannot-tell'` otherwise.
 */
type OnTheChain = 'paid' | 'not-yet' | 'cannot-tell';

/**
 * Asks, on this device and never of this service, whether each slip with a receipt is in its company's payments.
 * @param nowSeconds this device's clock, in seconds, used only to stop saying "not yet" once a window has closed.
 * @returns each slip given, keyed by the slip itself: two companies can each hold a run of the same id.
 */
export async function paymentsOnTheChain(
  slips: OpenedPayslip[],
  reader: ChainReader | null,
  indexer: WalletIndexer | null,
  confirmed: (slip: OpenedPayslip) => boolean,
  nowSeconds: number = Math.floor(Date.now() / 1000),
  registry: AssetRegistry = assets,
  openedFor?: Iterable<string>
): Promise<Map<OpenedPayslip, OnTheChain>> {
  return (await readTheChain(slips, reader, indexer, confirmed, nowSeconds, registry, openedFor)).chain;
}

/** One slip's payment as this device knows it, its token the ledger's for the slip's asset, or `null` ("cannot tell"). */
const paymentOf = (s: OpenedPayslip, registry: AssetRegistry): PayslipPayment | null => {
  const r = s.receipt;
  const paidTo = s.payslip.paidTo;
  if (r === null || typeof paidTo !== 'string' || typeof s.payslip.amount !== 'bigint') return null;
  /* A public payment is asked about in its own form: a value built in the other form was never recorded, and would
   * read "not yet" for a payment that was made. */
  const form = paidPublicly(paidTo) ? 'unshielded' : 'shielded';
  try {
    return {
      paidTo,
      token: ledgerTokenOf(s.payslip.asset, form, registry) as Hex,
      amount: s.payslip.amount.toString(),
      nonce: r.nonce,
      blinding: r.blinding
    };
  } catch {
    return null;
  }
};

/** Account addresses as a receipt names them: lower case, and nothing that is not one. */
const openedAddresses = (list: Iterable<string | null>): Set<string> => {
  const out = new Set<string>();
  for (const a of list) {
    const tidy = readAccountAddress(a);
    if (tidy !== null) out.add(tidy);
  }
  return out;
};

const confirmedSafely = (confirmed: (slip: OpenedPayslip) => boolean, s: OpenedPayslip): boolean => {
  try {
    return confirmed(s) === true;
  } catch {
    return false;
  }
};

/* The same read, and whether it could be made at all. Only an account in `openedFor`, which the payee's wallet read
 * the label off, named by a receipt with that same label, is read: a receipt is the service's word. */
async function readTheChain(
  slips: OpenedPayslip[],
  reader: ChainReader | null,
  indexer: WalletIndexer | null,
  /** Whether the payee's own wallet confirmed it holds the address this slip was paid to. */
  confirmed: (slip: OpenedPayslip) => boolean,
  nowSeconds: number = Math.floor(Date.now() / 1000),
  /** The assets this page knows, the same registry the service pays from. */
  registry: AssetRegistry = assets,
  openedFor?: Iterable<string>
): Promise<{ chain: Map<OpenedPayslip, OnTheChain>; couldNotRead: boolean }> {
  const out = new Map<OpenedPayslip, OnTheChain>();
  let couldNotRead = false;
  const opened = openedAddresses(openedFor ?? []);
  const byCompany = new Map<string, { slip: OpenedPayslip; payment: PayslipPayment }[]>();
  for (const s of slips) {
    if (!s.receipt) continue;
    const company = s.receipt.company;
    /* A contract this page did not open for the company is never read, whatever else is known,
     * and nor is one the receipt says belongs to a company other than the one the slip names. */
    if (
      company === null ||
      !opened.has(company) ||
      s.receipt.label === null ||
      s.receipt.label !== (s.issuedBy ?? null)
    ) {
      out.set(s, 'cannot-tell');
      continue;
    }
    if (reader === null || indexer === null) {
      couldNotRead = true;
      out.set(s, 'cannot-tell');
      continue;
    }
    /* An address the wallet did not confirm is never asked about: nothing read for it could be "not yet". */
    const payment = confirmedSafely(confirmed, s) ? paymentOf(s, registry) : null;
    if (payment === null) {
      out.set(s, 'cannot-tell');
      continue;
    }
    byCompany.set(company, [...(byCompany.get(company) ?? []), { slip: s, payment }]);
  }
  for (const [company, asked] of byCompany) {
    const mine = asked.map((a) => a.slip);
    let recorded: boolean[] | null;
    try {
      recorded = await reader!.recorded(
        indexer!,
        company,
        asked.map((a) => a.payment)
      );
    } catch {
      recorded = null;
    }
    mine.forEach((s, i) => {
      const r = recorded?.[i];
      if (recorded === null || typeof r !== 'boolean') {
        couldNotRead = true;
        out.set(s, 'cannot-tell');
        return;
      }
      if (r) {
        out.set(s, 'paid');
        return;
      }
      const until = s.receipt!.until;
      out.set(s, until !== null && nowSeconds < until ? 'not-yet' : 'cannot-tell');
    });
  }
  return { chain: out, couldNotRead };
}

/** A company's label with the account the service says carries it now; the payee's wallet checks the label against it. */
export async function payslipAddressesFor(
  company: string,
  fetcher: Fetch = fetch
): Promise<{ label: CompanyLabel; account: AccountAddress | null }[]> {
  const r = await fetcher(`/api/payslips/addresses?company=${encodeURIComponent(company)}`, asThisPage());
  const body = await readJson(r, "asking which account carries a company's label");
  const listed = typeof body === 'object' && body !== null && 'companies' in body ? body.companies : undefined;
  const companies: unknown[] = Array.isArray(listed) ? listed : [];
  const out: { label: CompanyLabel; account: AccountAddress | null }[] = [];
  for (const c of companies) {
    const entry = typeof c === 'object' && c !== null ? c : {};
    const label = readCompanyLabel('label' in entry ? entry.label : undefined);
    if (label === null) continue;
    out.push({ label, account: readAccountAddress('account' in entry ? entry.account : undefined) });
  }
  return out;
}

/** Where this browser keeps, for one signed-in person, company labels not in their saved keys; labels are public. */
const REMEMBERED = 'payslip-companies-of:';

/** Only well-formed company labels, each once. */
export const onlyCompanyLabels = (list: unknown): CompanyLabel[] =>
  Array.isArray(list)
    ? [...new Set(list.map((a) => readCompanyLabel(a)).filter((a): a is CompanyLabel => a !== null))]
    : [];

export function rememberedCompanies(
  person: string,
  storage: Pick<Storage, 'getItem'> | null = safeStorage()
): string[] {
  try {
    const raw = storage?.getItem(REMEMBERED + person);
    return onlyCompanyLabels(raw ? JSON.parse(raw) : []);
  } catch {
    return [];
  }
}

function safeStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}
