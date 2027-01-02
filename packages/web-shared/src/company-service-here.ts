/* The company's choice of service, read the same way for the wallet and the page: each version judged against the
 * directory this device believes. A choice that cannot be read whole is said as unread, never taken as ours. */
import { canonical, type Hex, unwrapKey } from 'vaults-core/core/crypto.js';
import { becauseOf } from 'vaults-core/core/refused-because.js';
import {
  COMPANY_SERVICE_RECORD,
  type CompanyService,
  openCompanyService,
  openedWithTheCompanyKey,
  type ServiceInForce,
  serviceInForce,
  type ServiceOpener,
  type ServiceVersion
} from 'vaults-core/midnight/company-service-record.js';
import { companyRecordEntry, recordKeyOf } from 'vaults-core/midnight/record-manifest.js';
import {
  fromCompanyWire,
  type SealedCompanyRecord,
  verifiedCompanyFiler
} from 'vaults-core/midnight/sealed-record-wire.js';
import { companyRecordKey } from 'vaults-core/midnight/seat-directory.js';

import type { companyJudges } from './company-judges.js';
import type { CompanyKeyHere } from './company-key-here.js';
import type { FilingRefusal } from './record-refused-here.js';
import type { CompanyRecordAsked } from './records-source.js';
import { type DirectoryHere, judgeIn, seatNotBelievedHere } from './vault-page-doors.js';

type DirectoryHereFor = ReturnType<typeof companyJudges>['directoryHereFor'];

/** What a read of the company's choice of service is handed: the wallet's company reach, or the page's own doors. */
export interface ServiceReach {
  readonly accountId: string;
  /** The company's records, read through its view: every version of a record asked with `every`. */
  readonly records: (asked: readonly CompanyRecordAsked[]) => Promise<readonly unknown[]>;
  readonly judges: { readonly directoryHereFor: DirectoryHereFor };
  readonly label: Parameters<DirectoryHereFor>[1];
  readonly account: Parameters<DirectoryHereFor>[2];
  readonly companyKeys: CompanyKeyHere;
  readonly roster: Parameters<DirectoryHereFor>[4];
  readonly opener: ServiceOpener;
}

/** How this seat opens a version of the choice: its own copy with `keyOf`, and the company's copy with `keyAt`, which
 * throws for an epoch this device holds no key for. The keys stay with the caller. */
export const serviceOpenerFor = (
  accountId: string,
  signerId: string,
  keyOf: ServiceOpener['keyOf'],
  companyKeys: Pick<CompanyKeyHere, 'keyAt'>
): ServiceOpener => ({
  signerId,
  keyOf,
  companyCopy: openedWithTheCompanyKey(accountId, (epoch) => companyKeys.keyAt(epoch))
});

/** The opener of a page that holds the device's signer for the company (`deviceSignerFrom`), not a seat's own secret: its
 * copy is opened with that signer's wrapping key, here and nowhere else on the page. */
export const serviceOpenerOfSigner = (
  accountId: string,
  me: { readonly signerId: string; readonly wrappingSecret: Hex },
  companyKeys: Pick<CompanyKeyHere, 'keyAt'>
): ServiceOpener =>
  serviceOpenerFor(accountId, me.signerId, (wrapped) => unwrapKey(wrapped, me.wrappingSecret) as Hex, companyKeys);

/** The company's choice of service as read, or why it could not be read whole. */
export type ServiceRead = ServiceInForce | { readonly unread: string };

const whyOf = (e: unknown): string => becauseOf(e).replace(/\.\s*$/u, '');

/** Every version of the company's choice of service its anchored records name: those anchored, and those entered since. */
export const versionsNamedIn = (
  records: Pick<DirectoryHere['records'], 'history' | 'notYetAnchored'>
): readonly number[] => {
  const key = recordKeyOf({ store: 'company', ...COMPANY_SERVICE_RECORD });
  return [
    ...(records.history.get(key) ?? []).map((v) => v.version),
    ...records.notYetAnchored.filter((e) => recordKeyOf(e) === key).map((e) => e.version)
  ];
};

/** Why the company's records say the record was withheld; a judge that cannot say is taken as withholding it. */
const withheldIn = (
  judge: ReturnType<typeof judgeIn>,
  read: { readonly store: 'company'; readonly kind: string; readonly id: string }
): string | null =>
  judge.withheld === undefined
    ? "this wallet cannot tell which versions the company's records hold"
    : judge.withheld(read);

/** The versions of the company's choice of service this seat counts, read as `companyServiceHere` reads them, for
 * an act that files the next version: it seals and counts from what this returns. Any read that fails is unread. */
export async function companyServiceFiledHere(r: ServiceReach): Promise<ServiceFiled | ServiceUnread> {
  const { kind, id } = COMPANY_SERVICE_RECORD;
  try {
    const answered = await r.records([{ kind, id, every: true }]);
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the service's answer, whose versions are each checked below
    const [b] = answered as readonly ({ versions?: unknown } | null | undefined)[];
    const served = Array.isArray(b?.versions)
      ? b!.versions.map((m) => fromCompanyWire(m, { company: r.accountId, kind, id }).sealed)
      : [];
    const here = (await r.judges.directoryHereFor(
      r.accountId,
      r.label,
      r.account,
      r.companyKeys,
      r.roster
    )({ records: [{ store: 'company', kind, id }] })) as DirectoryHere;
    const judge = judgeIn(here);
    const named = versionsNamedIn(here.records);
    return serviceVersionsFrom(served, {
      company: r.accountId,
      refusal: judge.refusal,
      needed: here.holders.policyBar ?? here.holders.approvals,
      me: r.opener,
      named,
      withheld: served.length === 0 ? withheldIn(judge, { store: 'company', kind, id }) : null,
      seatedNow: (filer) => {
        const seat = here.dir.seats.find((x) => x.signingKey.toLowerCase() === filer.toLowerCase());
        return seat !== undefined && seatNotBelievedHere(here, seat) === null;
      }
    });
  } catch (e) {
    return { unread: whyOf(e) };
  }
}

/** The versions of the company's choice of service a seat counts, the seats a choice needs, and the highest served. */
export interface ServiceFiled {
  readonly versions: readonly ServiceVersion[];
  readonly needed: number;
  /** The highest version served, believed or not: the next version filed is the one after it. */
  readonly highest: number;
  /** The highest version served when no entry in the company's records names it: not counted, and filed over. */
  readonly unentered?: SealedCompanyRecord;
}

/** The choice could not be read whole. `fileOver` is what this seat counts, set only when filing the next version is
 * what resolves it. */
export interface ServiceUnread {
  readonly unread: string;
  readonly fileOver?: ServiceFiled;
}

/** What `serviceVersionsFrom` is given beside the versions served. */
interface ServiceReadDoors {
  readonly company: string;
  readonly refusal: (
    filer: Hex | null,
    kind: 'policy',
    recordKey: string,
    read: ReturnType<typeof companyRecordEntry>,
    newest: boolean,
    sealedAt?: number
  ) => FilingRefusal | null;
  readonly needed: number;
  readonly me: ServiceOpener;
  /** Every version the company's anchored records name, anchored or entered since. */
  readonly named: readonly number[];
  /** Why the anchored records say a version was withheld, or null. */
  readonly withheld: string | null;
  /** Whether the seat that signs with this key is one this device believes seated now. */
  readonly seatedNow: (filer: Hex) => boolean;
}

/** The choice in force among the versions served (`serviceVersionsFrom`), or why it cannot be read whole. */
export function serviceFromVersions(served: readonly SealedCompanyRecord[], d: ServiceReadDoors): ServiceRead {
  const filed = serviceVersionsFrom(served, d);
  return 'unread' in filed ? { unread: filed.unread } : serviceInForce(filed.versions, filed.needed);
}

const NO_LONGER_AGREED =
  "the company's choice of service was agreed by signers who are no longer seated, and the signers " +
  'seated now have not filed it as many times as it needs, so it is not read as ours. A seated signer files the choice again';

/**
 * The versions this seat counts, or why the choice cannot be read in full. If the anchored records name a version and
 * this device refuses it, the choice is unread, so a service cannot hide a filing from the count.
 */
export function serviceVersionsFrom(
  served: readonly SealedCompanyRecord[],
  d: ServiceReadDoors
): ServiceFiled | ServiceUnread {
  const { kind, id } = COMPANY_SERVICE_RECORD;
  if (d.withheld !== null) return { unread: d.withheld };
  const given = new Set(served.map((rec) => rec.version));
  const named = new Set(d.named);
  const missing = [...named].sort((a, b) => a - b).find((v) => !given.has(v));
  if (missing !== undefined) {
    return {
      unread: `the company's records name version ${missing} of the company's choice of service, and the service did not give it`
    };
  }
  const highest = Math.max(0, ...served.map((rec) => rec.version));
  let versions: ServiceVersion[] = [];
  /* The same versions with those of seats no longer seated, to tell a choice once agreed from one never agreed. */
  let all: ServiceVersion[] = [];
  let passedOver: string | null = null;
  let unentered: { readonly rec: SealedCompanyRecord; readonly why: string } | null = null;
  for (const rec of [...served].sort((a, b) => a.version - b.version)) {
    const filer = verifiedCompanyFiler(rec);
    const ours = rec.company === d.company && rec.kind === kind && rec.id === id;
    const refused = ours
      ? d.refusal(
          filer,
          kind,
          companyRecordKey(kind, id),
          companyRecordEntry(rec),
          rec.version === highest,
          rec.keyEpoch
        )
      : { code: 'other', says: 'it is filed for another record' };
    let left = false;
    if (refused !== null) {
      const { code, says } = refused;
      if (rec.version === highest && code === 'not-entered' && !named.has(rec.version)) {
        unentered = { rec, why: says };
        continue;
      }
      if (rec.version === highest && code !== 'seat-not-seated' && code !== 'role-may-not-file')
        return { unread: says };
      if (!named.has(rec.version) || code === 'past-its-boundary' || code === 'role-may-not-file') continue;
      if (code !== 'seat-not-seated') return { unread: says };
      left = true;
    }
    if (filer === null) continue;
    left ||= !d.seatedNow(filer);
    let choice: CompanyService;
    try {
      choice = openCompanyService(rec, d.me);
    } catch (e) {
      all = [];
      if (left) continue;
      passedOver = whyOf(e);
      versions = [];
      continue;
    }
    all.push({ version: rec.version, filer, choice });
    if (!left) versions.push({ version: rec.version, filer, choice });
  }
  const filed: ServiceFiled = {
    versions,
    needed: d.needed,
    highest,
    ...(unentered === null ? {} : { unentered: unentered.rec })
  };
  const seated = serviceInForce(versions, d.needed);
  if (passedOver !== null && seated.unchosen !== undefined) return { unread: passedOver, fileOver: filed };
  const once = serviceInForce(all, d.needed);
  if (
    once.unchosen === undefined &&
    (seated.unchosen !== undefined || canonical(once.choice) !== canonical(seated.choice))
  ) {
    return { unread: NO_LONGER_AGREED, fileOver: filed };
  }
  if (unentered !== null) return { unread: unentered.why, fileOver: filed };
  return filed;
}
