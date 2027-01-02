/** A press again under a token already used: it goes on only with the first press's kind and details. */
import { canonical, type Hex, type Sealed, signingPublicKeyOf } from 'vaults-core/core/crypto.js';
import { type InvitationKind, type InvitationOffer, openOffer, type SignedOffer } from 'vaults-core/core/invitation.js';
import { openVendor, type VendorTerms } from 'vaults-core/core/vendor-record.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import { companyRecordEntry } from 'vaults-core/midnight/record-manifest.js';
import {
  fromCompanyWire,
  type SealedCompanyRecord,
  verifiedCompanyFiler
} from 'vaults-core/midnight/sealed-record-wire.js';

import {
  type InviteSpecs,
  type InvitingCompany,
  type InvitingSeat,
  isRecord,
  type KeptSeatInvitation
} from './invitation-refusals.js';
import { keysByPurpose } from './keys-by-purpose.js';
import { FiledNotEntered } from './record-entered-here.js';

const KIND_SAID: Readonly<Record<string, string>> = {
  employee: 'an employee',
  vendor: 'a vendor',
  signer: 'a signer',
  'super-admin': 'a super admin',
  reissue: 'a re-issued seat invitation'
};

const SAME_ASK = 'press again with the same details as the first time, or start a new invitation, which has a new link';

const lower = (x: unknown): unknown => (typeof x === 'string' ? x.toLowerCase() : x);

const isSealed = (v: unknown): v is Sealed => isRecord(v) && 'iv' in v && 'tag' in v && 'body' in v;
const asSealed = (v: unknown): Sealed => {
  if (!isSealed(v)) throw new Error('it is not a sealed offer');
  return v;
};

/**
 * Why this press asks for something else than `first` did, in its kind or in any field the first offer carries; null
 * when it is the same ask. Says what resolves it, and repeats no value.
 */
export function firstAskRefusal<K extends InvitationKind>(
  first: InvitationOffer['for'],
  kind: K,
  spec: InviteSpecs[K]
): string | null {
  if (first.kind !== kind) {
    return `the invitation already made under this link is for ${KIND_SAID[first.kind] ?? 'another kind'}, not ${KIND_SAID[kind] ?? 'this kind'}: ${SAME_ASK}`;
  }
  const s: Readonly<Record<string, unknown>> = Object.fromEntries(Object.entries(spec));
  const f: Readonly<Record<string, unknown>> = Object.fromEntries(Object.entries(first));
  let pairs: readonly (readonly [string, unknown, unknown])[];
  if (first.kind === 'employee') {
    pairs = [
      ['name', f.name, s.name],
      ['title', f.title, s.title],
      ['email', f.email ?? null, s.email ?? null],
      ['currency', f.asset, s.asset],
      ['pay', f.baseAmount, s.baseAmount],
      ['start date', f.startDate, s.startDate],
      ['end date', f.endDate, s.endDate],
      ['classification', f.classification, s.classification],
      ['address', f.address, s.address]
    ];
  } else if (first.kind === 'vendor') {
    pairs = [
      ['name', f.name, s.name],
      ['email', f.email ?? null, s.email ?? null],
      ['start date', f.startDate, s.startDate],
      ['end date', f.endDate, s.endDate],
      ['address', f.address, s.address]
    ];
  } else if (first.kind === 'signer') {
    const t = first.invited.terms;
    pairs = [
      ['name', first.name, s.name],
      ['name', t.name, s.name],
      ['role', first.role, s.role],
      ['role', t.role, s.role],
      ['address', lower(first.byAddress?.address), lower(s.address)],
      ['rights', t.vaults ?? null, Array.isArray(s.vaults) ? s.vaults.map((v) => String(v).toLowerCase()) : null],
      ['threshold', t.invite?.threshold, s.threshold]
    ];
  } else {
    return `the invitation already made under this link is ${KIND_SAID[first.kind] ?? 'of another kind'}, not ${KIND_SAID[kind] ?? 'this kind'}: ${SAME_ASK}`;
  }
  const differ = [...new Set(pairs.filter(([, a, b]) => canonical(a) !== canonical(b)).map(([what]) => what))];
  if (differ.length === 0) return null;
  const said = differ.map((w) => (w === 'rights' ? 'other rights' : `another ${w}`));
  return `the invitation already made under this link was made with ${said.join(', ')}: ${SAME_ASK}`;
}

/** The offer filed under the token, taken only when it opens with it, is this company's, the kept one, and the same ask.
 * Returns why not otherwise; the record filed with it is checked by `filedRecordEnteredHere`. */
export function openTheFiledOffer<K extends InvitationKind>(
  sealed: unknown,
  token: Hex,
  company: string,
  kind: K,
  spec: InviteSpecs[K],
  o: { readonly kept?: KeptSeatInvitation } = {}
): { readonly refused: string } | { readonly filed: SignedOffer } {
  let signed: SignedOffer;
  try {
    signed = openOffer(asSealed(sealed), token);
  } catch (e) {
    return {
      refused: `the invitation filed under this link does not open with it (${messageOf(e)}), so it is not taken as this one: start a new invitation, which has a new link`
    };
  }
  if (signed.offer.company !== company) {
    return {
      refused:
        "the invitation filed under this link is another company's, so it is not taken as this one: start a new invitation, which has a new link"
    };
  }
  if (o.kept !== undefined && signed.signature !== o.kept.offer.signature) {
    return {
      refused:
        'the invitation filed under this link is not the one this wallet kept for it, so it is not taken as this one: start a new ' +
        'invitation, which has a new link, and withdraw the proposal raised for the kept one if it is still open'
    };
  }
  const differs = firstAskRefusal(signed.offer.for, kind, spec);
  return differs === null ? { filed: signed } : { refused: differs };
}

/** Every version filed of each company record asked, and the newest version the records hold of each. */
interface FiledRecordReads {
  readonly records: (
    asked: readonly { readonly kind: 'person' | 'vendor'; readonly id: string; readonly every: true }[]
  ) => Promise<readonly unknown[]>;
  readonly newest: (
    records: readonly { readonly store: 'company'; readonly kind: string; readonly id: string }[]
  ) => Promise<readonly number[]>;
}

/**
 * Enters the record filed with an invitation if it was not entered, before a repeated press is told it is done; only
 * this seat's own. Returns why the invitation is another press's, or null; throws `FiledNotEntered` to press again.
 */
export async function filedRecordEnteredHere<K extends 'employee' | 'vendor'>(
  company: Pick<InvitingCompany, 'id' | 'viewingKey'>,
  kind: K,
  filed: SignedOffer,
  spec: InviteSpecs[K],
  seat: Pick<InvitingSeat, 'signingSecret' | 'entered'>,
  reads: FiledRecordReads
): Promise<string | null> {
  const recordKind = kind === 'employee' ? 'person' : 'vendor';
  const id = 'person' in filed.offer.for ? String(filed.offer.for.person) : '';
  const read = await reads.records([{ kind: recordKind, id, every: true }]).then(
    ([answer]) => ({
      listed: isRecord(answer) ? answer.versions : undefined,
      why: 'the service holds no version of it'
    }),
    (e: unknown) => {
      const status = isRecord(e) ? e.status : undefined;
      if (typeof status !== 'number') throw e;
      return { listed: undefined, why: `the service answered ${status}` };
    }
  );
  const listed = read.listed;
  if (!Array.isArray(listed)) {
    throw new FiledNotEntered(`the record filed with the invitation under this link could not be read (${read.why})`, {
      again: 'Press again to carry on with this same invitation.'
    });
  }
  let first: SealedCompanyRecord | undefined;
  try {
    first = listed
      .map((w) => fromCompanyWire(w, { company: company.id, kind: recordKind, id }).sealed)
      .find((r) => r.version === 1);
  } catch {
    first = undefined;
  }
  const mine = signingPublicKeyOf(seat.signingSecret).toLowerCase();
  if (first === undefined || verifiedCompanyFiler(first)?.toLowerCase() !== mine) {
    return (
      'the record filed with the invitation under this link is not one this seat filed, so it is not entered or taken as this ' +
      'one: start a new invitation, which has a new link'
    );
  }
  if (kind === 'vendor') {
    let terms: VendorTerms;
    try {
      terms = openVendor(first, keysByPurpose(company.viewingKey).at(first.keyEpoch)).terms;
    } catch {
      return (
        "the vendor entry filed with the invitation under this link does not open with the company's key, so it cannot be said " +
        'to be on these terms: start a new invitation, which has a new link'
      );
    }
    if (canonical(terms) !== canonical('terms' in spec ? spec.terms : undefined)) {
      return `the invitation already made under this link was made with other terms: ${SAME_ASK}`;
    }
  }
  let held: readonly number[];
  try {
    held = await reads.newest([{ store: 'company', kind: recordKind, id }]);
  } catch (e) {
    throw new FiledNotEntered(`what the company's records hold of it could not be read: ${messageOf(e)}`, {
      cause: e,
      again: 'Press again to carry on with this same invitation.'
    });
  }
  if ((held[0] ?? 0) < 1) await seat.entered.enter([companyRecordEntry(first)]);
  return null;
}

/** What a press again is told when the invitation under its token is closed: it can never be filed again. */
export const INVITATION_UNDER_THIS_LINK_CLOSED =
  'the invitation already filed under this link has been used, has expired or was withdrawn, ' +
  'so nothing is made or raised under it again: start a new invitation, which has a new link, and withdraw any proposal still open for it';
