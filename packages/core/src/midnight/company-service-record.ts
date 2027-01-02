/** Which service the company's calls go through, kept as one of the company's own sealed records. */
import { canonical, type Hex } from '../core/crypto.js';
import { RefusedBecause } from '../core/refused-because.js';
import type { SealedCompanyRecord } from './sealed-record-wire.js';
import {
  COMPANY_WRAP_ID,
  companyCopyOpenedFor,
  type NotOpened,
  openedFromTheSeats,
  sealedToTheSeats,
  type ServiceOpener
} from './sealed-to-the-seats.js';
import type { PoolSigner } from './vault-pool.js';

export { COMPANY_WRAP_ID, type ServiceOpener } from './sealed-to-the-seats.js';

/** The company record the choice is kept in: one record of the company's `policy` kind. */
export const COMPANY_SERVICE_RECORD = Object.freeze({ kind: 'policy' as const, id: 'company-service' });

/** What a company chose: our service, its own service at an address, or none. */
export type CompanyService =
  { readonly service: 'ours' } | { readonly service: 'own'; readonly at: string } | { readonly service: 'none' };

export const OUR_SERVICE: CompanyService = Object.freeze({ service: 'ours' as const });

/** The longest address a company's own service may be named by. */
const MOST_ADDRESS = 255;

/**
 * Why `value` cannot be the address of a company's own service, or null when it can. It must be a site's https address
 * and nothing more, written by name, never as a number or as this device.
 */
export function serviceAddressRefusal(value: unknown): string | null {
  if (typeof value !== 'string' || value.length === 0) return "no address was named for the company's own service";
  if (value.length > MOST_ADDRESS)
    return `the address of the company's own service is longer than ${MOST_ADDRESS} characters`;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return `"${value}" is not a web address`;
  }
  if (url.protocol !== 'https:') return `"${value}" is not a secure (https) address`;
  if (url.username !== '' || url.password !== '')
    return `"${value}" carries a sign-in, and the address of a service carries none`;
  const host = url.hostname.toLowerCase().replace(/\.$/u, '');
  if (host.startsWith('[') || /^[0-9.]+$/u.test(host) || host === 'localhost' || host.endsWith('.localhost')) {
    return `"${value}" is named by a number or as this device, and a company's own service is named by its site's name`;
  }
  if (url.origin !== value) return `"${value}" is more than a site's address: name the site alone, as ${url.origin}`;
  return null;
}

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object';

/** The choice `value` says, or null when it says no choice a company can make. */
export const companyServiceOf = (value: unknown): CompanyService | null => {
  if (!isRecord(value)) return null;
  const v = value;
  const keys = Object.keys(v).sort().join(',');
  if ((v.service === 'ours' || v.service === 'none') && keys === 'service')
    return Object.freeze({ service: v.service });
  if (
    v.service === 'own' &&
    keys === 'at,service' &&
    typeof v.at === 'string' &&
    serviceAddressRefusal(v.at) === null
  ) {
    return Object.freeze({ service: 'own' as const, at: v.at });
  }
  return null;
};

/** Refused before anything was sealed or read from it. */
export class CompanyServiceRefused extends RefusedBecause {
  constructor(why: string, options?: { cause?: unknown }) {
    super(`${why}.`, 'Nothing was filed or read from it.', options);
    this.name = 'CompanyServiceRefused';
  }
}

const NOT_A_SEAT = `no seat is named ${COMPANY_WRAP_ID}: that id is kept for the company's key`;

/**
 * One version of the record, sealed under a key made for it and wrapped to each signer and once to the company's key,
 * with its own label inside so it opens as no other. Signing it is the filer's.
 */
export const sealCompanyService = (input: {
  readonly company: string;
  readonly version: number;
  /** The company's key to seal under now, and its epoch. */
  readonly sealing: { readonly key: Hex; readonly epoch: number };
  readonly choice: CompanyService;
  readonly signers: readonly PoolSigner[];
}): SealedCompanyRecord => {
  const choice = companyServiceOf(input.choice);
  if (choice === null) {
    const at = 'at' in input.choice ? input.choice.at : undefined;
    throw new CompanyServiceRefused(serviceAddressRefusal(at) ?? "that is not our service, the company's own or none");
  }
  if (input.signers.length === 0)
    throw new CompanyServiceRefused('a choice sealed to nobody could never be opened again');
  if (input.signers.some((s) => s.id === COMPANY_WRAP_ID)) throw new CompanyServiceRefused(NOT_A_SEAT);
  return sealedToTheSeats({ ...COMPANY_SERVICE_RECORD, company: input.company, version: input.version }, choice, {
    purpose: 'company-service',
    sealing: input.sealing,
    seats: input.signers
  });
};

/** Opens the company's copy of a version's key with the company's key at `epoch`, as `keyAt` gives it (it throws for a key not held). */
export const openedWithTheCompanyKey = companyCopyOpenedFor('company-service');

const notOpened = (
  rec: SealedCompanyRecord,
  me: ServiceOpener,
  opened: { readonly refused: NotOpened; readonly cause?: unknown }
): CompanyServiceRefused => {
  const version = `version ${rec.version} of the company's choice of service`;
  if (opened.refused === 'another-record')
    return new CompanyServiceRefused(`${version} says it is another record or version`);
  if (opened.refused === 'not-sealed-to-this-seat')
    return new CompanyServiceRefused(`${version} was not sealed to this seat`);
  return new CompanyServiceRefused(
    rec.wrapped.some((w) => w.signerId === me.signerId)
      ? `${version} would not open with this seat's key`
      : `${version} was not sealed to this seat, and this device does not hold the company's key it was sealed under`,
    { cause: opened.cause }
  );
};

/** The choice one version holds, opened for the seat `me`; throws `CompanyServiceRefused` when it does not open as this record. */
export const openCompanyService = (rec: SealedCompanyRecord, me: ServiceOpener): CompanyService => {
  if (rec.kind !== COMPANY_SERVICE_RECORD.kind || rec.id !== COMPANY_SERVICE_RECORD.id)
    throw new CompanyServiceRefused("this record is not the company's choice of service");
  if (me.signerId === COMPANY_WRAP_ID) throw new CompanyServiceRefused(NOT_A_SEAT);
  if (rec.wrapped.filter((w) => w.signerId === COMPANY_WRAP_ID).length > 1)
    throw new CompanyServiceRefused(
      `version ${rec.version} of the company's choice of service carries more than one copy for the company's key`
    );
  const opened = openedFromTheSeats(rec, me);
  if ('refused' in opened) throw notOpened(rec, me, opened);
  const choice = companyServiceOf(opened.body);
  if (choice === null)
    throw new CompanyServiceRefused(
      `version ${rec.version} of the company's choice of service names no choice a company can make`
    );
  return choice;
};

/** One version as this device read it: who filed it, if a seat it believes did, and what it asks. */
export interface ServiceVersion {
  readonly version: number;
  /** The signing key of the seat that filed it, or null when this device does not believe a seat did. */
  readonly filer: string | null;
  readonly choice: CompanyService;
}

/** The choice in force and why, or our service and why no other choice is. */
export interface ServiceInForce {
  readonly choice: CompanyService;
  /** Set when no choice is in force, so calls go through our service: says why. */
  readonly unchosen?: string;
}

/**
 * The choice in force: the newest one filed unchanged by `needed` different believed seats, in versions that follow one
 * another. A version that asks for something else starts a new count.
 */
export function serviceInForce(versions: readonly ServiceVersion[], needed: number): ServiceInForce {
  const bar = Math.max(1, Math.floor(needed));
  let agreed: CompanyService | null = null;
  let asked: string | null = null;
  let by = new Set<string>();
  for (const v of [...versions].sort((a, b) => a.version - b.version)) {
    if (v.filer === null) continue;
    const said = canonical(v.choice);
    if (said !== asked) {
      asked = said;
      by = new Set();
    }
    by.add(v.filer.toLowerCase());
    if (by.size >= bar) agreed = v.choice;
  }
  if (agreed !== null) return { choice: agreed };
  return {
    choice: OUR_SERVICE,
    unchosen:
      versions.length === 0
        ? 'the company has not chosen a service, so its calls go through ours'
        : `no choice of service has been filed by the ${bar} seat${bar === 1 ? '' : 's'} a change of policy needs, so the company's calls go through ours`
  };
}

/** The choice the newest believed versions ask, and how many different seats have filed it, unchanged, one after another. */
export interface ServiceAsked {
  readonly choice: CompanyService;
  readonly by: number;
  /** The number of seats it needs to be in force: as many as a change of policy needs, and at least one. */
  readonly needed: number;
}

/** What the newest believed version asks, counted as `serviceInForce` counts; null when no believed seat filed a version. */
export function serviceAsked(versions: readonly ServiceVersion[], needed: number): ServiceAsked | null {
  const bar = Math.max(1, Math.floor(needed));
  let asked: { said: string; choice: CompanyService; by: Set<string> } | null = null;
  for (const v of [...versions].sort((a, b) => a.version - b.version)) {
    if (v.filer === null) continue;
    const said = canonical(v.choice);
    if (asked === null || said !== asked.said) asked = { said, choice: v.choice, by: new Set() };
    asked.by.add(v.filer.toLowerCase());
  }
  return asked === null ? null : { choice: asked.choice, by: asked.by.size, needed: bar };
}
