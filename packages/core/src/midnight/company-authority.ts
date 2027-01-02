/**
 * Who holds the maintenance rules of a company's account and vaults, as the chain says, and how one contract's
 * committee update is made. The chain checks only signatures, so nothing here may claim the company's approval.
 */
import { type CommitteeUpdateLedger, committeeUpdateOf } from 'midnight-identity/profile/committee-sign';
import { whyNotInstallable } from 'midnight-identity/profile/request';

import { type AuthorityRead, type AuthorityShape, compareAuthority } from './contract-authority-read.js';
import type { MaintenanceSignature } from './maintenance-plan.js';
import { type Committee, type CommitteeKey, idOf } from './vault-committee.js';

/* ------------------------------------------------------------- the seats */

/** One seat on a contract's committee, as the chain holds it. */
export interface Seat {
  readonly key: CommitteeKey;
  /** Whether this key is on the company's committee as it stands now. */
  readonly onTheCompanysCommittee: boolean;
}

export type ContractKind = 'account' | 'vault';

/** What a company is shown about one of its contracts. */
export interface ContractAuthorityView {
  readonly contract: ContractKind;
  readonly address: string;
  /** Whether the chain answered, and the answer could be read. */
  readonly read: AuthorityRead['state'];
  readonly seats: readonly Seat[];
  readonly threshold: number | null;
  /** How many times this contract's rules have been changed. */
  readonly changes: string | null;
  readonly shape: AuthorityShape | null;
  /** `true` only when the chain carries exactly the company's committee. */
  readonly heldByTheCompany: boolean;
  /** Who holds it, in words, naming how many seats are held by keys the company's committee does not have. */
  readonly why: string;
}

/** One contract's authority as a company reads it, against the committee holding the company's account now. */
export function authorityView(
  contract: ContractKind,
  read: AuthorityRead,
  committee: Committee | null
): ContractAuthorityView {
  const base = { contract, address: read.address, read: read.state };
  if (read.state !== 'read') {
    return {
      ...base,
      seats: [],
      threshold: null,
      changes: null,
      shape: null,
      heldByTheCompany: false,
      why: `the chain could not be asked who holds this ${contract}'s rules: ${read.why}`
    };
  }
  const current = new Set((committee?.committee ?? []).map(idOf));
  const seats = read.authority.committee.map((k) => ({
    key: { tag: k.tag, value: k.value },
    onTheCompanysCommittee: current.has(idOf(k))
  }));
  const outside = seats.filter((s) => !s.onTheCompanysCommittee).length;
  const verdict =
    committee === null
      ? null
      : compareAuthority(read, {
          committee: committee.committee.map((k) => ({ ...k })),
          threshold: committee.threshold
        });
  const held = verdict?.verdict === 'agree';
  const why =
    read.authority.shape === 'anyone'
      ? `ANYBODY can change this ${contract}'s rules: its threshold is ${read.authority.threshold}, so a change ` +
        'needs no signature at all.'
      : held
        ? `the company's committee holds this ${contract}: ${committee!.committee.length} key(s), ` +
          `${committee!.threshold} of them needed to change its rules.`
        : committee === null
          ? `this ${contract} is held by ${seats.length} key(s) not known to be your super admins': no committee known to be ` +
            "the company's holds its account."
          : outside > 0
            ? `${outside} seat(s) on this ${contract} are held by a key that is not on the company's committee now. ` +
              'Whoever holds those keys can still sign changes to its rules, alone or with others, until the ' +
              `${contract} is changed.`
            : `this ${contract} is not held by the company's committee as it stands now: ${verdict!.why}`;
  return {
    ...base,
    seats,
    threshold: read.authority.threshold,
    changes: String(read.authority.counter),
    shape: read.authority.shape,
    heldByTheCompany: held,
    why
  };
}

/* ------------------------------------------------ one update, as the wallet signs it */

/** A committee update as the ledger's class makes it: the bytes signed over, and a copy with one more signature. */
interface SignableUpdate {
  readonly dataToSign: Uint8Array;
  addSignature(index: bigint, signature: MaintenanceSignature): SignableUpdate;
}

/** The ledger a committee update is put together and checked with. `@midnightntwrk/ledger-v9` satisfies it. */
export interface CommitteeChangeLedger extends CommitteeUpdateLedger {
  verifySignature(
    key: { readonly tag: string; readonly value: string },
    data: Uint8Array,
    signature: { readonly tag: string; readonly value: string }
  ): boolean;
  Intent: { new: (ttl: Date) => { addMaintenanceUpdate(update: unknown): unknown } };
  Transaction: { fromParts(network: string, guaranteed: undefined, fallible: undefined, intent: unknown): unknown };
}

/** One signature on a contract's update: the place on the committee holding the contract now, and what was signed there. */
export interface PlaceSignature {
  readonly index: number;
  readonly signature: MaintenanceSignature;
}

/** Whether `signature` is `key`'s over `data`; one the ledger cannot read is not. */
function verifies(
  L: Pick<CommitteeChangeLedger, 'verifySignature'>,
  key: CommitteeKey,
  data: Uint8Array,
  signature: MaintenanceSignature
): boolean {
  try {
    return L.verifySignature({ tag: key.tag, value: key.value }, data, { tag: signature.tag, value: signature.value });
  } catch {
    /* The ledger throws on a key or signature it cannot read, which signs nothing. */
    return false;
  }
}

/** The signatures that count on one update: each verifies over `data` under its place's key on `holders`, the
 * committee on the chain now, one per place in rising order, which is the only order the ledger takes. */
export function signaturesThatCount(
  L: Pick<CommitteeChangeLedger, 'verifySignature'>,
  data: Uint8Array,
  holders: readonly CommitteeKey[],
  signatures: readonly PlaceSignature[]
): PlaceSignature[] {
  const byPlace = new Map<number, MaintenanceSignature>();
  for (const s of signatures) {
    if (!Number.isSafeInteger(s.index) || s.index < 0 || byPlace.has(s.index)) continue;
    const key = holders[s.index];
    if (key === undefined) continue;
    if (verifies(L, key, data, s.signature)) byPlace.set(s.index, { tag: s.signature.tag, value: s.signature.value });
  }
  return [...byPlace].sort(([a], [b]) => a - b).map(([index, signature]) => ({ index, signature }));
}

/* ----------------------------------------------- a committee changed after */

/** How far the signing of one contract's committee update is, from the signatures that verify at the chain's own counter. */
export interface CommitteeSignaturesCounted {
  readonly have: number;
  readonly required: number;
  readonly indexesSigned: number[];
  /** The signatures that count, one per place, in increasing order of place. */
  readonly counted: PlaceSignature[];
}

interface CommitteeChangeAsked {
  readonly read: AuthorityRead;
  readonly to: Committee;
  readonly signatures: readonly PlaceSignature[];
  readonly label: string;
}

/** The update to `to` with the signatures that count on it. Refuses what `buildCommitteeChange` says it refuses. */
function signedUpdateOf(
  L: CommitteeChangeLedger,
  input: CommitteeChangeAsked
): CommitteeSignaturesCounted & { readonly update: SignableUpdate } {
  const { read } = input;
  if (read.state !== 'read') {
    throw new Error(
      `the chain could not be asked who holds ${input.label}'s rules (${read.why}), so nothing was built.`
    );
  }
  const notInstallable = whyNotInstallable({ committee: input.to.committee, threshold: input.to.threshold });
  if (notInstallable !== null) throw new Error(`the committee will not be changed: ${notInstallable}`);
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the ledger's own class, of which only this part is used
  let update = committeeUpdateOf(L, {
    address: read.address,
    counter: read.authority.counter,
    to: { committee: input.to.committee.map((k) => ({ tag: k.tag, value: k.value })), threshold: input.to.threshold }
  }) as unknown as SignableUpdate;
  const counted = signaturesThatCount(L, update.dataToSign, read.authority.committee, input.signatures);
  for (const s of counted) update = update.addSignature(BigInt(s.index), s.signature);
  return {
    update,
    counted,
    have: counted.length,
    required: read.authority.threshold,
    indexesSigned: counted.map((s) => s.index)
  };
}

/** The signatures that count on one contract's committee update, with every refusal of `buildCommitteeChange`, and no transaction. */
export function committeeSignaturesCounted(
  L: CommitteeChangeLedger,
  input: CommitteeChangeAsked
): CommitteeSignaturesCounted {
  const { have, required, indexesSigned, counted } = signedUpdateOf(L, input);
  return { have, required, indexesSigned, counted };
}

/**
 * One contract's update to the committee `to`, built unproven once the signatures that verify reach the contract's
 * threshold on the chain now. No signer list or approval bar is read: only its own committee decides who may change it.
 */
export function buildCommitteeChange(
  L: CommitteeChangeLedger,
  input: CommitteeChangeAsked & { readonly network: string; readonly ttl: Date }
): CommitteeSignaturesCounted & { readonly unproven: unknown | null } {
  const { update, ...signed } = signedUpdateOf(L, input);
  return {
    ...signed,
    unproven:
      signed.have >= signed.required
        ? L.Transaction.fromParts(
            input.network,
            undefined,
            undefined,
            L.Intent.new(input.ttl).addMaintenanceUpdate(update)
          )
        : null
  };
}
