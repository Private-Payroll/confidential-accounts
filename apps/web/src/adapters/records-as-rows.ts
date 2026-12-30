/** Each of a company's records, opened on this device, as the row a screen is handed. */
import { typedAddressIsShielded } from 'midnight-identity/profile/address-claim';
import { type AssetRegistry, assets } from 'vaults-core/core/assets.js';
import { classificationOn, payLineOn, payLinesOf } from 'vaults-core/core/person-record.js';
import { type RefusedEntry, type RosterEntryRefusal } from 'vaults-core/core/roster-record.js';
import type { PayrollRun, Proposal, RosterEmployee } from 'vaults-core/core/types.js';
import { privateAmount, publicAmount, type TokenAmount } from 'vaults-ui';
import { RUN_FORM, RUN_LIST } from 'vaults-web-shared/proposal-in-the-wallet.js';
import { paidPublicly } from 'vaults-web-shared/public-payment.js';
import { type VendorHere } from 'vaults-web-shared/vendors-read-here.js';

import {
  ADMIT_BY,
  type AdmitBy,
  PAID,
  type Paid,
  type PersonRow,
  type PersonStanding,
  type ProposalRow,
  type RunCurrency,
  type RunLeg,
  type RunLegRetry,
  type RunPayee,
  type RunPays,
  type RunRow,
  SERVICE,
  type SignerRow,
  STANDING
} from './company-rows.js';
import type { ProposalStanding } from './proposal-standing-on-chain.js';

/** Who an invitation is for: somebody to sign, or somebody to be paid (an employee or a vendor). Another kind of invitation is not listed. */
export const INVITED = { signer: 'signer', employee: 'employee', vendor: 'vendor' } as const;

/** An invitation sent and not yet used, withdrawn or expired. */
export interface InvitationRow {
  kind: (typeof INVITED)[keyof typeof INVITED];
  /** Who it is for, as the person who sent it named them; null when they named nobody. */
  name: string | null;
  sentAt: string;
  expiresAt: string | null;
}

/** A vendor of the company as the vendors page shows them: where they stand, how they are paid, their dates, and
 * whether a hand-over waits for a signer to admit them. */
export interface VendorRow {
  id: string;
  name: string;
  /** Where they are paid, as their entry holds it; null while it holds none. */
  address: string | null;
  standing: PersonStanding;
  handedOver: boolean;
  termsKind: 'monthly' | 'one-off';
  asset: string | null;
  /** Shown with its Public pill only when `visibilityKnown(paid)`; null for one-off terms or a token not known here. */
  monthly: TokenAmount | null;
  paid: Paid;
  startedAt: string;
  endDate: string | null;
  admittedAt: string | null;
  admitBy: AdmitBy;
  /** Why this device will not pay them; null when it will. */
  notPayable: string | null;
}

/** How a private address is written: its type, then the network if any, then the separator. */
const PRIVATE_ADDRESS = /^mn_shield-addr(?:_[a-z0-9]+)?1/;

/** How a payment to `address` is made, by how the address is written. No address, or one of neither kind, is not known,
 * and its amount is marked public, so it is never called private. */
export function paidTo(address: string | undefined): Paid {
  if (typeof address !== 'string') return PAID.notKnown;
  if (paidPublicly(address)) return PAID.publicly;
  return PRIVATE_ADDRESS.test(address.trim().toLowerCase()) ? PAID.privately : PAID.notKnown;
}

/** An amount of the token `code`, marked by how it is paid and shown with its symbol; null when the registry does not name the token. */
export function amountOf(units: bigint, code: string, paid: Paid, registry: AssetRegistry): TokenAmount | null {
  const asset = registry.find(code);
  if (asset === null) return null;
  return paid === PAID.privately
    ? privateAmount(units, asset.decimals, asset.symbol)
    : publicAmount(units, asset.decimals, asset.symbol);
}

/** The token and form a leg's key names. One keyed by its token alone was written before a run paid one form, so its
 * form is not known. */
function legOf(key: string): { asset: string; paid: Paid } {
  const at = key.indexOf(':');
  if (at < 0) return { asset: key, paid: PAID.notKnown };
  const form = key.slice(at + 1);
  return {
    asset: key.slice(0, at),
    paid: form === 'shielded' ? PAID.privately : form === 'unshielded' ? PAID.publicly : PAID.notKnown
  };
}

/** A run this device could not read, by its id and the month it was signed for where that is known. */
export const unreadRunRow = (id: string, period: string | null): RunRow => ({
  id,
  period: period ?? '',
  unread: true,
  payees: [],
  currencies: [],
  legs: [],
  unrecognised: 0
});

/** A run for a screen: its people and amounts, each token split by how it is paid. */
export function runRow(run: PayrollRun, registry: AssetRegistry = assets): RunRow {
  let unrecognised = 0;
  const payees: RunPayee[] = [];
  const sums = new Map<string, { privately: bigint; publicly: bigint; anyPrivately: boolean; anyPublicly: boolean }>();
  for (const e of run.employees ?? []) {
    const paid = paidTo(e.paidTo);
    const amount = amountOf(e.amount, e.asset, paid, registry);
    if (amount === null) unrecognised += 1;
    payees.push({ id: e.id, name: e.name, amount, paid });
    if (amount === null) continue;
    const s = sums.get(e.asset) ?? { privately: 0n, publicly: 0n, anyPrivately: false, anyPublicly: false };
    if (paid === PAID.privately) {
      s.privately += e.amount;
      s.anyPrivately = true;
    } else {
      s.publicly += e.amount;
      s.anyPublicly = true;
    }
    sums.set(e.asset, s);
  }
  const currencies: RunCurrency[] = [...sums].map(([code, s]) => ({
    code,
    symbol: registry.require(code).symbol,
    privately: s.anyPrivately ? amountOf(s.privately, code, PAID.privately, registry) : null,
    publicly: s.anyPublicly ? amountOf(s.publicly, code, PAID.publicly, registry) : null
  }));
  /* A leg's payees are counted by its leaves, one a payee. */
  const legs: RunLeg[] = Object.entries(run.payout ?? {}).map(([code, leg]) => {
    const { asset, paid } = legOf(code);
    const form = paid === PAID.privately ? RUN_FORM.shielded : paid === PAID.publicly ? RUN_FORM.unshielded : null;
    /* The people on a leg are those the wallet counts for it: their token and form, a form not named being private. */
    const onLeg =
      form === null
        ? []
        : (run.employees ?? []).filter(
            (e) => e.asset === asset && (e.form === RUN_FORM.unshielded) === (form === RUN_FORM.unshielded)
          );
    const leaves = (leg.leaves ?? []).map((l) => l.toLowerCase());
    const payForm = form === RUN_FORM.unshielded ? PAID.publicly : PAID.privately;
    const retries = (leg.retries ?? []).map((r): RunLegRetry => {
      const people = r.originalIndices.flatMap((i) => (onLeg[i] === undefined ? [] : [onLeg[i]!]));
      const theirs = r.originalIndices.flatMap((i) => (leaves[i] === undefined ? [] : [leaves[i]!]));
      return {
        proposal: r.proposalId ?? null,
        vault: r.vault,
        people: people.length,
        total: people.reduce((sum, e) => sum + e.amount, 0n),
        pays: people.map((e) => ({
          name: e.name,
          address: e.paidTo ?? null,
          amount: amountOf(e.amount, e.asset, payForm, registry)
        })),
        ...(theirs.length === r.originalIndices.length ? { leaves: theirs } : {})
      };
    });
    return {
      code,
      asset,
      symbol: registry.find(asset)?.symbol ?? null,
      paid,
      vault: leg.vault,
      payees: (leg.leaves ?? []).length,
      ...(leaves.length === 0 ? {} : { leaves }),
      ...(retries.length === 0 ? {} : { retries }),
      ...(leg.closesAt === undefined ? {} : { closesAt: BigInt(leg.closesAt) }),
      ...(leaves.length === 0 || onLeg.length !== leaves.length ? {} : { amounts: onLeg.map((e) => e.amount) }),
      proposal: run.proposalIds?.[code] ?? null,
      form,
      list: run.list ?? RUN_LIST.employees,
      people: onLeg.length,
      total: onLeg.reduce((sum, e) => sum + e.amount, 0n),
      pays: onLeg.map((e) => ({
        name: e.name,
        address: e.paidTo ?? null,
        amount: amountOf(e.amount, e.asset, form === RUN_FORM.unshielded ? PAID.publicly : PAID.privately, registry)
      }))
    };
  });
  return { id: run.id, period: run.period, payees, currencies, legs, unrecognised };
}

/** What a run's round for the leg `leg` pays, as a screen names it. */
/** A retry on a leg, as a leg of its own for the same run: the same token and form, the retry's proposal, vault, people and total. */
export const legOfRetry = (leg: RunLeg, retry: RunLegRetry): RunLeg => {
  const { retries: _retries, leaves: _leaves, unpaid: _unpaid, amounts: _amounts, closesAt: _closesAt, ...same } = leg;
  return {
    ...same,
    vault: retry.vault,
    payees: retry.people,
    proposal: retry.proposal,
    people: retry.people,
    total: retry.total,
    pays: retry.pays,
    ...(retry.leaves === undefined ? {} : { leaves: retry.leaves }),
    ...(retry.paidOnChain === undefined ? {} : { paidOnChain: retry.paidOnChain })
  };
};

function paysOf(run: PayrollRun, leg: string, registry: AssetRegistry): RunPays {
  const { asset, paid } = legOf(leg);
  return { run: run.id, period: run.period, asset, symbol: registry.find(asset)?.symbol ?? null, paid };
}

/**
 * The refusals of a roster entry whose name is still shown: the seat is no longer held, or retired, or its holder has
 * not opened the company yet. An entry not as its own wallet signed it is vouched for by nothing, its name included.
 */
const namedThoughNotBelieved = (why: RosterEntryRefusal): boolean =>
  why === 'seat-not-on-the-chain' || why === 'seat-retired' || why === 'no-entry-of-their-own';

/** A proposal for a screen. */
export function proposalRow(
  p: Proposal,
  standing: ProposalStanding,
  signers: readonly (SignerRow & { readonly signingPublicKey?: string })[],
  runs: readonly PayrollRun[],
  registry: AssetRegistry = assets,
  refused: readonly RefusedEntry[] = []
): ProposalRow {
  const retryOf = (r: PayrollRun): string | undefined =>
    Object.entries(r.payout ?? {}).find(([, l]) => (l.retries ?? []).some((x) => x.proposalId === p.id))?.[0];
  const run = runs.find((r) => Object.values(r.proposalIds ?? {}).includes(p.id) || retryOf(r) !== undefined);
  const filer =
    standing.filer === null
      ? undefined
      : signers.find(
          (s) => typeof s.signingPublicKey === 'string' && s.signingPublicKey.toLowerCase() === standing.filer
        );
  /* A filer no believed entry holds the key of: the entry the record names for the raiser, if this device refused it, says why. */
  const notBelieved = filer !== undefined ? undefined : refused.find((r) => r.signerId === p.proposedBy);
  const leg =
    run === undefined
      ? undefined
      : (Object.entries(run.proposalIds ?? {}).find(([, id]) => id === p.id)?.[0] ?? retryOf(run));
  return {
    id: p.id,
    kind: p.kind,
    status: standing.shown,
    raisedBy:
      filer?.name ?? (notBelieved !== undefined && namedThoughNotBelieved(notBelieved.why) ? notBelieved.name : null),
    raiserNotBelieved: notBelieved?.why ?? null,
    approvals: standing.approvals,
    needed: standing.needed,
    raisedAt: standing.raisedAt,
    pays: run === undefined || leg === undefined ? null : paysOf(run, leg, registry)
  };
}

interface RosterRow {
  id: string;
  name: string;
  title: string;
  asset: string;
  baseAmount: bigint;
  startDate: string;
  pay?: RosterEmployee['pay'];
  status: string;
  address: { kind: string } | null;
  handedOver?: boolean;
  classifications?: RosterEmployee['classifications'];
  endDate?: string | null;
  leavingDate?: string | null;
  admittedAt?: string | null;
  invitedAddress?: string | null;
}

/** How a payee is paid, read from the address their record holds: not set up while it holds none. */
const paidOf = (address: { readonly kind: string } | null): Paid =>
  address === null ? PAID.notSetUp : address.kind === SERVICE.shielded ? PAID.privately : PAID.publicly;

/** Whether a payee's amounts can carry a mark: with no address yet they are shown as a figure alone, and the words
 * beside it say that no address is set. */
export const visibilityKnown = (paid: Paid): boolean => paid === PAID.privately || paid === PAID.publicly;

/** The mark an amount of a payee is made with: private only when their address is, public otherwise, and never private by default. */
export const markOf = (paid: Paid): Paid => (paid === PAID.privately ? PAID.privately : PAID.publicly);

/** Where a person or vendor stands, from their record's status and whether a hand-over waits. */
const standingOfRecord = (status: string, handedOver: boolean | undefined): PersonStanding =>
  status === SERVICE.active
    ? STANDING.active
    : status === SERVICE.leaver
      ? STANDING.leaver
      : handedOver === true
        ? STANDING.waitingForCheck
        : STANDING.invited;

/** How a signer admits them: on their wallet's signed claim when they were added by an unshielded address, on the fingerprint they read out otherwise. */
const admitByOf = (invitedAddress: string | null | undefined): AdmitBy =>
  invitedAddress != null && !typedAddressIsShielded(invitedAddress) ? ADMIT_BY.claim : ADMIT_BY.fingerprint;

/** A person on the payroll for a screen. Their pay is the salary line in force on `today`, or, before they start, their first; every line and the classification history are kept for their panel. */
export function personRow(
  p: RosterRow,
  registry: AssetRegistry = assets,
  today: string = new Date().toISOString().slice(0, 10)
): PersonRow {
  const paid = paidOf(p.address);
  /* A person with no address yet is paid however they set up: their pay is marked public until then, never private, and shown without a visibility (`visibilityKnown`). */
  const form = markOf(paid);
  return {
    id: p.id,
    name: p.name,
    title: p.title,
    standing: standingOfRecord(p.status, p.handedOver),
    pay: amountOf((payLineOn(p, today) ?? payLinesOf(p)[0]!).amount, p.asset, form, registry),
    paid,
    startedAt: p.startDate,
    asset: p.asset,
    classification: classificationOn(p, today) ?? p.classifications?.[0]?.classification ?? null,
    endDate: p.endDate ?? null,
    leavingDate: p.leavingDate ?? null,
    pays: payLinesOf(p).map((l) => ({
      amount: amountOf(l.amount, p.asset, form, registry),
      from: l.from,
      madeAt: l.madeAt
    })),
    classifications: (p.classifications ?? []).map((l) => ({
      classification: l.classification,
      from: l.from,
      madeAt: l.madeAt
    })),
    admittedAt: p.admittedAt ?? null,
    admitBy: admitByOf(p.invitedAddress),
    notPayable: null
  };
}

export interface InviteRow {
  kind: string;
  name?: string;
  createdAt: string;
  expiresAt?: string;
  revokedAt?: string;
  acceptedAt?: string;
}

/** The invitations still waiting to be used, at `now`. */
export function invitationRows(rows: readonly InviteRow[], now: number): InvitationRow[] {
  return rows.flatMap((i) => {
    const kind = Object.values(INVITED).find((known) => known === i.kind);
    const waits = !i.acceptedAt && !i.revokedAt && (i.expiresAt === undefined || Date.parse(i.expiresAt) > now);
    if (kind === undefined || !waits) return [];
    const name = typeof i.name === 'string' && i.name !== '' ? i.name : null;
    return [{ kind, name, sentAt: i.createdAt, expiresAt: i.expiresAt ?? null }];
  });
}

/** The name of the ask a retire's record carries the vault it retired under, read by the code and never shown. */
const RETIRE_ASKS = 'vault';

/** The vault a carried-out retire in the company's records retired, in lower case; null for any other record. */
export const retiredBy = (p: ProposalRow): string | null => {
  const vault = p.asks?.[RETIRE_ASKS];
  return p.kind === 'retire-vault' && p.status === 'executed' && typeof vault === 'string' ? vault.toLowerCase() : null;
};

/* The companies whose pages are open, newest last: the newest is the one opening the saved keys opens too. */

/** A vendor as the vendors read answers, as a row, from the same derivations a person's row is made with; `notPayable` is the why when this device will not pay them. */
export function vendorRow(
  h: VendorHere,
  notPayable: string | null = null,
  registry: AssetRegistry = assets
): VendorRow {
  const v = h.vendor;
  const paid = paidOf(v.address);
  return {
    id: v.id,
    name: v.name,
    address: v.address?.bech32 ?? null,
    standing: standingOfRecord(v.status, h.handedOver),
    handedOver: h.handedOver === true,
    termsKind: v.terms.kind,
    asset: v.terms.kind === 'monthly' ? v.terms.asset : null,
    monthly: v.terms.kind === 'monthly' ? amountOf(v.terms.amount, v.terms.asset, markOf(paid), registry) : null,
    paid,
    startedAt: v.startDate,
    endDate: v.endDate ?? null,
    admittedAt: v.admittedAt,
    admitBy: admitByOf(v.invitedAddress),
    notPayable
  };
}
