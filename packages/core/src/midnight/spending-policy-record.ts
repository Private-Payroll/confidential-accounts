/**
 * The opening of a vault's spending policy, a company record sealed to each signer because the chain holds only a
 * commitment to it. Believed only when it makes the commitment on the chain, or the one a proposal names.
 */
import type { PolicyOpening } from 'vaults-contracts/witnesses';

import {
  canonical,
  fromHex,
  type Hex,
  newSymmetricKey,
  parseCanonical,
  seal,
  toHex,
  unseal,
  unwrapKey,
  wrapKey
} from '../core/crypto.js';
import { becauseOf, RefusedBecause } from '../core/refused-because.js';
import { messageOf } from '../core/what-was-thrown.js';
import type { SealedCompanyRecord } from './sealed-record-wire.js';
import { paddedToABucket, type PoolSigner } from './vault-pool.js';

/**
 * The leg named by a run that is not a retry: thirty-two zero bytes. Every run is raised with the salt
 * `retrySaltOf(leg, fresh)`; a retry names the root of the leg whose people it pays again.
 */
export const NO_LEG = (): Uint8Array => new Uint8Array(32);

/**
 * What a charge says about the run it retries. While the original leg's charge still stands in this period, its retries
 * are charged nothing more, and what the retries take together is held to the leg's total.
 */
export interface RetryOfALeg {
  /** The leg's root. */
  leg: Uint8Array;
  /** The leg's top node and total, which its root commits to. */
  legTop: bigint;
  legTotal: bigint;
}

/**
 * The last four arguments of `clearRun`, in its order: the leg (none when the run is not a retry), the fresh half of
 * the run's salt, and the leg's top node and total. Every caller takes that order from here.
 */
export const retryArgsOf = (fresh: Uint8Array, retry?: RetryOfALeg): [Uint8Array, Uint8Array, bigint, bigint] =>
  retry === undefined ? [NO_LEG(), fresh, 0n, 0n] : [retry.leg, fresh, retry.legTop, retry.legTotal];

/** How many bands a policy has. The contract's `Vector<4, Band>`. */
export const POLICY_BANDS = 4;

/** Refuses terms the contract could not open, with a sentence saying why. */
const refuseUnusableTerms = (terms: PolicyOpening['terms']): void => {
  if (terms.bands.length !== POLICY_BANDS) {
    throw new Error(`a spending policy has exactly ${POLICY_BANDS} bands; this one has ${terms.bands.length}`);
  }
  if (terms.periodLength <= 0n) {
    throw new Error('a spending policy needs periods of at least one second, or no run could ever fit inside one');
  }
};

/** Refuses a policy the contract could not open, with a sentence saying why. */
export const refuseAnUnusablePolicy = (policy: PolicyOpening): void => {
  refuseUnusableTerms(policy.terms);
  if (policy.blinding.length !== 32) {
    throw new Error(
      "this device's copy of the spending policy is damaged; get the current policy again from a signer who holds it"
    );
  }
};

/** When period `period` of `policy` starts and ends, in seconds since the Unix epoch. */
export const periodWindowOf = (policy: PolicyOpening, period: bigint): { from: bigint; until: bigint } => {
  refuseAnUnusablePolicy(policy);
  const from = policy.terms.periodStart + period * policy.terms.periodLength;
  return { from, until: from + policy.terms.periodLength };
};

/**
 * The period that holds a run's whole window, or null when the window opens before the policy's first period or crosses
 * into the next one. A run the chain could not charge is refused here, before a fee is paid.
 */
export const periodOf = (policy: PolicyOpening, window: { opensAt: bigint; closesAt: bigint }): bigint | null => {
  refuseAnUnusablePolicy(policy);
  if (window.opensAt < policy.terms.periodStart) return null;
  const period = (window.opensAt - policy.terms.periodStart) / policy.terms.periodLength;
  return window.closesAt <= periodWindowOf(policy, period).until ? period : null;
};

/**
 * The period lengths a page offers, in seconds. The chain takes any length, so a policy set elsewhere with another
 * length is shown in days by `policyPeriodNamed` and never refused.
 */
export const POLICY_PERIODS = Object.freeze([
  { id: 'week', seconds: 604_800n },
  { id: 'two-weeks', seconds: 1_209_600n },
  { id: 'four-weeks', seconds: 2_419_200n },
  { id: 'year', seconds: 31_536_000n }
] as const);

export type PolicyPeriodId = (typeof POLICY_PERIODS)[number]['id'];

const SECONDS_A_DAY = 86_400;

/** A period's length as a page names it: its id when it is on the list, otherwise its length in days as it is. */
export const policyPeriodNamed = (seconds: bigint): { readonly id: PolicyPeriodId } | { readonly days: number } => {
  const listed = POLICY_PERIODS.find((p) => p.seconds === seconds);
  return listed === undefined ? { days: Number(seconds) / SECONDS_A_DAY } : { id: listed.id };
};

/** One band, as it travels: decimal digits. */
export interface PolicyBandOnTheWire {
  readonly ceiling: string;
  readonly approvals: string;
}

/** A policy's opening, as it travels and as it is sealed: decimal digits, and the blinding as hexadecimal. */
export interface PolicyOpeningOnTheWire {
  readonly terms: {
    readonly bands: readonly PolicyBandOnTheWire[];
    readonly periodLimit: string;
    readonly periodStart: string;
    readonly periodLength: string;
  };
  readonly blinding: string;
}

/** What one version of the record holds: the vault, the currency and the policy's opening. */
export interface SpendingPolicySecrets {
  readonly vault: Hex;
  /** The account's own code for the currency, as hexadecimal: what the contract's asset witness answers with. */
  readonly asset: Hex;
  readonly opening: PolicyOpeningOnTheWire;
}

/** The record kind, as the company's records name it. */
export const SPENDING_POLICY_KIND = 'spending-policy' as const;

const HEX64 = /^[0-9a-f]{64}$/u;
const DIGITS = /^[0-9]{1,39}$/u;

/** Why a policy could not be read on this device. Nothing is built on it. */
export class PolicyNotOpenedHere extends RefusedBecause {
  constructor(why: string, options?: { cause?: unknown }) {
    super(why, 'Nothing was built or sent.', options);
    this.name = 'PolicyNotOpenedHere';
  }
}

const digitsOf = (what: string, v: unknown): bigint => {
  if (typeof v !== 'string' || !DIGITS.test(v))
    throw new PolicyNotOpenedHere(`The spending policy's ${what} is not a whole number.`);
  return BigInt(v);
};

/** A policy's terms, written the one way they travel. */
export const policyTermsToWire = (t: PolicyOpening['terms']): PolicyOpeningOnTheWire['terms'] => ({
  bands: t.bands.map((b) => ({ ceiling: b.ceiling.toString(), approvals: b.approvals.toString() })),
  periodLimit: t.periodLimit.toString(),
  periodStart: t.periodStart.toString(),
  periodLength: t.periodLength.toString()
});

/** A policy's opening, made ready to travel and to be sealed. */
export const policyOpeningToWire = (o: PolicyOpening): PolicyOpeningOnTheWire => ({
  terms: policyTermsToWire(o.terms),
  blinding: toHex(o.blinding)
});

/** The fields of something read off the wire, none of them checked, or null when it holds none. */
const fieldsOf = (w: unknown): Readonly<Record<string, unknown>> | null =>
  typeof w === 'object' && w !== null ? Object.fromEntries(Object.entries(w)) : null;

/** A policy's terms as the contract takes them, refused unless the contract could open them. */
export const policyTermsFromWire = (w: unknown): PolicyOpening['terms'] => {
  const t = fieldsOf(w);
  if (t === null || !Array.isArray(t.bands)) {
    throw new PolicyNotOpenedHere('This is not a spending policy: it has no bands.');
  }
  const terms: PolicyOpening['terms'] = {
    bands: t.bands.map((b: Partial<PolicyBandOnTheWire> | null, i) => ({
      ceiling: digitsOf(`band ${i + 1} ceiling`, b?.ceiling),
      approvals: digitsOf(`band ${i + 1} approvals`, b?.approvals)
    })),
    periodLimit: digitsOf('limit per period', t.periodLimit),
    periodStart: digitsOf("first period's start", t.periodStart),
    periodLength: digitsOf('period length', t.periodLength)
  };
  try {
    refuseUnusableTerms(terms);
  } catch (e) {
    throw new PolicyNotOpenedHere(`${messageOf(e)}.`, { cause: e });
  }
  return terms;
};

/** A policy's opening as the contract takes it, refused unless every part is what the contract can open. */
export const policyOpeningFromWire = (w: unknown): PolicyOpening => {
  const o = fieldsOf(w);
  if (o === null) throw new PolicyNotOpenedHere('This is not a spending policy.');
  const terms = policyTermsFromWire(o.terms);
  if (typeof o.blinding !== 'string' || !HEX64.test(o.blinding)) {
    throw new PolicyNotOpenedHere(
      "This spending policy's blinding is not thirty-two bytes, so it opens no commitment."
    );
  }
  return { terms, blinding: fromHex(o.blinding) };
};

/** Sealed inside every version, so that a version filed under another record or number does not open as this one. */
interface PolicyLabel {
  readonly record: typeof SPENDING_POLICY_KIND;
  readonly company: string;
  readonly id: string;
  readonly version: number;
}
const LABEL = '$label';

/**
 * Seals one version of a vault's spending policy to the signers. The key is made here and not kept; only its wrapped
 * copies are returned. The record is not signed yet: the store that files it signs it with this device's seat.
 */
export const sealSpendingPolicy = (input: {
  readonly company: string;
  /** The key the chain keeps this vault's policy for this currency under. */
  readonly id: Hex;
  readonly version: number;
  readonly keyEpoch: number;
  readonly secrets: SpendingPolicySecrets;
  readonly signers: readonly PoolSigner[];
}): SealedCompanyRecord => {
  if (!HEX64.test(input.id))
    throw new PolicyNotOpenedHere(
      'A spending policy is filed under the key the chain keeps it under, and this is not one.'
    );
  if (input.signers.length === 0) {
    throw new PolicyNotOpenedHere(
      'A spending policy sealed to nobody could never be opened again, so it was not sealed.'
    );
  }
  policyOpeningFromWire(input.secrets.opening);
  const key = newSymmetricKey();
  const label: PolicyLabel = {
    record: SPENDING_POLICY_KIND,
    company: input.company,
    id: input.id,
    version: input.version
  };
  return {
    company: input.company,
    kind: SPENDING_POLICY_KIND,
    id: input.id,
    version: input.version,
    keyEpoch: input.keyEpoch,
    sealed: seal(
      paddedToABucket(
        canonical({
          vault: input.secrets.vault.toLowerCase(),
          asset: input.secrets.asset.toLowerCase(),
          opening: input.secrets.opening,
          [LABEL]: label
        })
      ),
      key
    ),
    wrapped: input.signers.map((s) => ({ signerId: s.id, wrapped: wrapKey(key, s.wrappingPublicKey) }))
  };
};

/** One version opened with this signer's own wrapping secret, refused unless it is exactly the record it is filed as. */
export const openSpendingPolicy = (
  rec: SealedCompanyRecord,
  me: { readonly signerId: string; readonly wrappingSecret: Hex }
): { readonly secrets: SpendingPolicySecrets; readonly opening: PolicyOpening } => {
  if (rec.kind !== SPENDING_POLICY_KIND) throw new PolicyNotOpenedHere('This record is not a spending policy.');
  const mine = rec.wrapped.find((w) => w.signerId === me.signerId);
  if (mine === undefined) {
    throw new PolicyNotOpenedHere(
      'This spending policy was not sealed to you: you were seated after it was set. Ask a signer ' +
        'who holds it to set it again, or to give you a copy.'
    );
  }
  let body: Record<string, unknown>;
  try {
    body = parseCanonical<Record<string, unknown>>(unseal(rec.sealed, unwrapKey(mine.wrapped, me.wrappingSecret)));
  } catch (e) {
    throw new PolicyNotOpenedHere(
      'This spending policy would not open with your key, so it is damaged or not yours to open.',
      { cause: e }
    );
  }
  const label = fieldsOf(body?.[LABEL]);
  if (
    label?.record !== SPENDING_POLICY_KIND ||
    label.company !== rec.company ||
    label.id !== rec.id ||
    label.version !== rec.version
  ) {
    throw new PolicyNotOpenedHere(
      'What is sealed inside this spending policy says it is another record or another version ' +
        'than the one it is filed as, so it is not believed.'
    );
  }
  if (
    typeof body.vault !== 'string' ||
    !HEX64.test(body.vault) ||
    typeof body.asset !== 'string' ||
    !HEX64.test(body.asset)
  ) {
    throw new PolicyNotOpenedHere('This spending policy does not say which vault and currency it is for.');
  }
  const opening = policyOpeningFromWire(body.opening);
  return { secrets: { vault: body.vault, asset: body.asset, opening: policyOpeningToWire(opening) }, opening };
};

/** The newest version filed for this vault and currency whose opening makes `commitment`. One that opens to anything
 * else is passed over; when none does, the policy is refused, never guessed. */
export const policyOpeningFor = async (
  versions: readonly SealedCompanyRecord[],
  me: { readonly signerId: string; readonly wrappingSecret: Hex },
  want: { readonly vault: Hex; readonly asset: Hex; readonly commitment: Hex },
  commitmentOf: (opening: PolicyOpeningOnTheWire) => Hex | Promise<Hex>
): Promise<{ readonly secrets: SpendingPolicySecrets; readonly opening: PolicyOpening; readonly version: number }> => {
  const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();
  const reasons: string[] = [];
  for (const rec of [...versions].sort((a, b) => b.version - a.version)) {
    let opened: ReturnType<typeof openSpendingPolicy>;
    try {
      opened = openSpendingPolicy(rec, me);
    } catch (e) {
      reasons.push(becauseOf(e));
      continue;
    }
    if (!same(opened.secrets.vault, want.vault) || !same(opened.secrets.asset, want.asset)) continue;
    if (!same(await commitmentOf(opened.secrets.opening), want.commitment)) continue;
    return { ...opened, version: rec.version };
  }
  throw new PolicyNotOpenedHere(
    "None of the company's records of this vault's spending policy opens the policy the chain " +
      'holds for it, so this device cannot say what the policy is. A signer who may set spending policies and can read it re-seals it from their own device, or changes its terms.' +
      (reasons.length === 0 ? '' : ` (${reasons[0]})`)
  );
};
