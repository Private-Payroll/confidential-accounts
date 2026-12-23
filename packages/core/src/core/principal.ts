import type { PayeeAddress } from '../midnight/payee-address.js';
import type { Hex } from './crypto.js';

/**
 * No product path imports this module (only principal.test.ts), so `mayHoldMoney` and `payableAddress` are not enforced here.
 * The product refuses an unpayable person where a run's payments are built: `factsOfThePaid` in run-legs.ts.
 */
/**
 * A principal: a company and a person are one kind of thing, a set of factors, a rule for how many, and one address,
 * so 'my laptop and my passkey admit my new phone' is the same operation as a company voting a key in.
 */

/** One way of proving you are you. Never a wallet: a wallet supplies value keys, never authority. */
export type FactorKind =
  /** Secrets derived from an argon2id stretch of a password. Exists today. */
  | 'password'
  /** Secrets generated on, and never leaving, one device. */
  | 'device'
  /** Secrets unlocked by WebAuthn PRF. Sequenced AFTER recovery. */
  | 'passkey'
  /** A wallet the person already has. Supplies VALUE keys only — never authority. */
  | 'wallet'
  /** A durable secret the person placed somewhere themselves. */
  | 'recovery-code';

export interface Factor {
  id: string;
  kind: FactorKind;
  /** What the person calls it. "My laptop", not a fingerprint. */
  label: string;
  enrolledAt: string;
  /** ed25519. Its blinded commitment is what becomes a signer leaf. */
  signingPublicKey: Hex;
  /** x25519. What a viewing key is wrapped to. */
  wrappingPublicKey: Hex;
  // The blinding is not here: it lives on the device only, since a blinding plus a leaf maps the leaf to its person.
}

/** Two numbers, not one: getting in is not changing who can get in, or one stolen factor enrols the thief's device. */
export interface Rules {
  /** How many factors are needed to act. A person should not need two to read their own payslip. */
  toAct: number;
  /** How many are needed to ADMIT A NEW FACTOR. Never lower than `toAct`. */
  toAdmit: number;
}

export interface Principal {
  id: string;
  factors: readonly Factor[];
  rules: Rules;
  /** Where money reaches them: `null` until their own device or wallet produces one, never chosen by whoever is paying. */
  address: PayeeAddress | null;
}

/** One factor may admit a second; from two onwards it takes two. */
export const admitRuleFor = (factorCount: number): number => Math.min(2, Math.max(1, factorCount));

/**
 * Which kinds carry authority, read by every rule. `wallet` does not, and must not be counted by anything deciding whether
 * a principal can act: `[laptop, wallet]` would read as two factors while the real quorum is one.
 */
export const AUTHORITY_KINDS: ReadonlySet<FactorKind> = new Set<FactorKind>([
  'password',
  'device',
  'passkey',
  'recovery-code'
]);

export const carriesAuthority = (f: Factor): boolean => AUTHORITY_KINDS.has(f.kind);

/** The default a new principal starts with: one factor, able to add a second. */
export const startingRules = (factorCount = 1): Rules => ({ toAct: 1, toAdmit: admitRuleFor(factorCount) });

/** The factors that can actually satisfy a rule. Every count below uses this one. */
const authority = (p: { factors: readonly Factor[] }): readonly Factor[] => p.factors.filter(carriesAuthority);

const check = (ok: boolean, message: string) => {
  if (!ok) throw new Error(message);
};

/** The only way to make one: a principal that broke these invariants could not be paid, recover, or be kept from takeover. */
export function principal(p: {
  id: string;
  factors: readonly Factor[];
  rules: Rules;
  address?: PayeeAddress | null;
}): Principal {
  const { id, factors, rules } = p;
  check(!!id, 'a principal needs an id');
  check(factors.length > 0, 'a principal with no factors has no way in and cannot be recovered by anybody');

  const ids = new Set(factors.map((f) => f.id));
  check(ids.size === factors.length, 'two factors share an id, so one of them is invisible');

  /* Two factors sharing a signing key are one: a threshold weakened in silence, so it is refused. */
  const keys = new Set(factors.map((f) => f.signingPublicKey));
  check(keys.size === factors.length, 'two factors have the same signing key, which counts twice and protects once');

  /* Counted in factors that can act: a wallet supplies an address and no authority. */
  const acting = authority({ factors }).length;
  check(acting > 0, 'a principal whose only factors are wallets has no way to act at all');
  check(Number.isInteger(rules.toAct) && rules.toAct >= 1, 'the rule to act must be at least one');
  check(
    rules.toAct <= acting,
    `the rule to act is ${rules.toAct} and there are ${acting} factors that can act, ` +
      'so nothing could ever be approved'
  );
  check(Number.isInteger(rules.toAdmit) && rules.toAdmit >= 1, 'the rule to admit a factor must be at least one');
  check(
    rules.toAdmit <= acting,
    `the rule to admit is ${rules.toAdmit} and there are ${acting} factors that can act, ` +
      'so no new factor could ever be added and a lost one could never be replaced'
  );
  check(
    rules.toAdmit >= rules.toAct,
    'admitting a new factor must never be easier than acting, or one stolen factor ' +
      'lets somebody add their own and take the account'
  );
  check(
    rules.toAdmit >= admitRuleFor(acting),
    `with ${acting} factors that can act, admitting a new one must take at least ` +
      `${admitRuleFor(acting)} — one factor may admit a second, and from two onwards ` +
      'it takes two'
  );

  return Object.freeze({
    id,
    factors: Object.freeze([...factors]),
    rules: Object.freeze({ ...rules }),
    address: p.address ?? null
  });
}

/** Enrols a factor. The rule tightens as the second one arrives, and never loosens. */
export function admitFactor(p: Principal, factor: Factor): Principal {
  const factors = [...p.factors, factor];
  return principal({
    ...p,
    factors,
    rules: {
      ...p.rules,
      toAdmit: Math.max(p.rules.toAdmit, admitRuleFor(authority({ factors }).length))
    }
  });
}

/** Removes a factor, refusing to leave the principal unable to meet its own rules, which would lock its money out for good. */
export function removeFactor(p: Principal, factorId: string): Principal {
  const factors = p.factors.filter((f) => f.id !== factorId);
  check(factors.length !== p.factors.length, `there is no factor "${factorId}" to remove`);
  const left = authority({ factors }).length;
  check(left > 0, 'removing the last factor that can act would lock this account for good');
  check(
    left >= p.rules.toAdmit,
    `removing it would leave ${left} factors that can act against a rule of ${p.rules.toAdmit} ` +
      'to admit a new one, so no replacement could ever be added'
  );
  return principal({ ...p, factors });
}

/** Whether a set of factor ids satisfies each rule. Ids, so a duplicate cannot count twice. */
const distinct = (p: Principal, factorIds: readonly string[]): number => {
  /* Only factors that can act count. A wallet presented as proof proves nothing. */
  const known = new Set(authority(p).map((f) => f.id));
  return new Set(factorIds.filter((id) => known.has(id))).size;
};
export const canAct = (p: Principal, factorIds: readonly string[]): boolean => distinct(p, factorIds) >= p.rules.toAct;
export const canAdmit = (p: Principal, factorIds: readonly string[]): boolean =>
  distinct(p, factorIds) >= p.rules.toAdmit;

/** The security ladder. Rung 4 is not modelled and never returned, so nothing reads as fully secured. */
export type Rung = 1 | 2 | 3;

export function securityRung(p: Principal): Rung {
  /* Wallets are excluded: a factor that cannot act cannot be a rung. */
  const acting = authority(p);
  const codes = acting.filter((f) => f.kind === 'recovery-code').length;
  const rest = acting.length - codes;
  if (rest >= 2) return 3;
  if (codes >= 1 && rest >= 1) return 2;
  return 1;
}

/**
 * A principal on rung 1 may exist and may not hold money: one device and a rule of one cannot recover.
 * Gated at the money rather than at creation; not wired into company creation.
 */
export const mayHoldMoney = (p: Principal): boolean => securityRung(p) >= 2;

/** The address a payee is paid at, throwing rather than answering null because every caller is about to move money. */
export function payableAddress(p: Principal): PayeeAddress {
  /* This does not tell an address with no working way in: that needs where the address came from and whether a factor
   * was ever used. */
  check(
    p.address !== null,
    `${p.id} has no address yet. It has to come from their own device or wallet — ` +
      'an address typed in on their behalf can pay them into a coin they can never see'
  );
  return p.address!;
}
