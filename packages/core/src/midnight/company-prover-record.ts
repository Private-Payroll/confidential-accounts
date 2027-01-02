/** Where a company's payments are proved, as one admin chose it, kept as one of the company's own sealed records. */
import type { Hex } from '../core/crypto.js';
import { RefusedBecause } from '../core/refused-because.js';
import { serviceAddressRefusal } from './company-service-record.js';
import type { SealedCompanyRecord } from './sealed-record-wire.js';
import { COMPANY_WRAP_ID, openedFromTheSeats, sealedToTheSeats, type ServiceOpener } from './sealed-to-the-seats.js';
import type { PoolSigner } from './vault-pool.js';

/** The company record the choice is kept in: one record of the company's `policy` kind. */
export const COMPANY_PROVER_RECORD = Object.freeze({ kind: 'policy' as const, id: 'company-prover' });

/** Where payments are proved: on the device of who pays, at the company's own proof server, or at a service somebody hosts. */
export type CompanyProver =
  | { readonly prover: 'device' }
  | { readonly prover: 'own'; readonly at: string }
  | { readonly prover: 'hosted'; readonly id: string };

/** A choice that sends a payment's proof away from the device. */
export type ProvingService = Exclude<CompanyProver, { readonly prover: 'device' }>;

export const ON_THIS_DEVICE: CompanyProver = Object.freeze({ prover: 'device' as const });

/** A proving service somebody hosts for any company. */
export interface HostedProver {
  readonly id: string;
  /** The name people know it by. */
  readonly name: string;
  /** Its address on each network, by the network's id; one with none on a network cannot be chosen there yet. */
  readonly at: Readonly<Record<string, string>>;
}

/** Every hosted proving service there is to offer a company; one with no address on a network is shown there as coming soon. */
export const HOSTED_PROVERS: readonly HostedProver[] = Object.freeze([
  Object.freeze({ id: 'midnight', name: 'Midnight', at: Object.freeze({}) })
]);

/** A chosen service by the name people know it by, and its address on `network`, or null where it is not offered there. */
export const provingServiceNamed = (
  service: ProvingService,
  network: string,
  hosted: readonly HostedProver[] = HOSTED_PROVERS
): { readonly name: string; readonly at: string | null } => {
  if (service.prover === 'own') return { name: service.at, at: service.at };
  const { name = service.id, at = {} } = hosted.find((h) => h.id === service.id) ?? {};
  return { name, at: Object.hasOwn(at, network) ? at[network]! : null };
};

const HOSTED_ID = /^[a-z][a-z0-9-]{0,39}$/u;
const DIGEST = /^[0-9a-f]{64}$/u;

const keysOf = (v: Readonly<Record<string, unknown>>): string => Object.keys(v).sort().join(',');
const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object';

/**
 * The choice `value` holds, or null when it is not one a company can make. A hosted service that this build does not
 * list is still a valid choice; that it cannot be reached is said when a payment asks for it.
 */
export const companyProverOf = (value: unknown): CompanyProver | null => {
  if (!isRecord(value)) return null;
  const keys = keysOf(value);
  if (value['prover'] === 'device' && keys === 'prover') return ON_THIS_DEVICE;
  const at = value['at'];
  if (value['prover'] === 'own' && keys === 'at,prover' && typeof at === 'string' && serviceAddressRefusal(at) === null)
    return Object.freeze({ prover: 'own' as const, at });
  const id = value['id'];
  if (value['prover'] === 'hosted' && keys === 'id,prover' && typeof id === 'string' && HOSTED_ID.test(id))
    return Object.freeze({ prover: 'hosted' as const, id });
  return null;
};

/** What an admin signs when they choose. */
export interface ProverChoice {
  readonly choice: CompanyProver;
  /**
   * The chain's time at signing, in milliseconds. A service counts only when its choice is anchored soon after this.
   */
  readonly signedAt: number;
  /**
   * The digest of the version this choice replaces, or null for the first. An old choice brought back after a newer one
   * names the wrong version here, so it does not count.
   */
  readonly over: Hex | null;
}

const proverChoiceOf = (body: Readonly<Record<string, unknown>>): ProverChoice | null => {
  const { signedAt, over } = body;
  const choice = companyProverOf(body['choice']);
  if (keysOf(body) !== 'choice,over,signedAt' || choice === null) return null;
  if (typeof signedAt !== 'number' || !Number.isSafeInteger(signedAt) || signedAt <= 0) return null;
  if (over !== null && (typeof over !== 'string' || !DIGEST.test(over))) return null;
  return Object.freeze({ choice, signedAt, over });
};

const refused = (why: string, options?: ErrorOptions): RefusedBecause =>
  new RefusedBecause(`${why}.`, 'Nothing was filed or read from it.', options);

/**
 * One version of the record, sealed to each signer and once to the company's key, with its own label inside so it opens
 * as no other. Signing it is the filer's.
 * @throws RefusedBecause when it says no choice a company can make, or would be sealed to nobody.
 */
export const sealCompanyProver = (input: {
  readonly company: string;
  readonly version: number;
  readonly sealing: { readonly key: Hex; readonly epoch: number };
  readonly choice: ProverChoice;
  readonly signers: readonly PoolSigner[];
}): SealedCompanyRecord => {
  const { choice, signedAt, over } = input.choice;
  const body = proverChoiceOf({ choice, signedAt, over });
  if (body === null) throw refused('that is not a place a company can choose for its payments to be proved');
  if (input.signers.length === 0) throw refused('a choice sealed to nobody could never be opened again');
  if (input.signers.some((s) => s.id === COMPANY_WRAP_ID))
    throw refused(`no seat is named ${COMPANY_WRAP_ID}: that id is kept for the company's key`);
  return sealedToTheSeats({ ...COMPANY_PROVER_RECORD, company: input.company, version: input.version }, body, {
    purpose: 'company-service',
    sealing: input.sealing,
    seats: input.signers
  });
};

/**
 * What one version says, opened for the seat `me`.
 * @throws RefusedBecause when it does not open as this record, or says no choice a company can make.
 */
export const openCompanyProver = (rec: SealedCompanyRecord, me: ServiceOpener): ProverChoice => {
  const version = `version ${rec.version} of the company's choice of where payments are proved`;
  if (rec.kind !== COMPANY_PROVER_RECORD.kind || rec.id !== COMPANY_PROVER_RECORD.id)
    throw refused("this record is not the company's choice of where payments are proved");
  const opened = openedFromTheSeats(rec, me);
  if ('refused' in opened) {
    if (opened.refused === 'another-record') throw refused(`${version} says it is another record or version`);
    throw refused(`${version} does not open with this seat's keys`, { cause: opened.cause });
  }
  const choice = proverChoiceOf(opened.body);
  if (choice === null) throw refused(`${version} names no choice a company can make`);
  return choice;
};
