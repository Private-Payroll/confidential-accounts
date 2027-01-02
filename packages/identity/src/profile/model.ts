import { toBase64Url } from '../passkey/bytes.js';
import type { Registry } from './attributes.js';
import type { AccountAddress, CompanyLabel } from './company-label.js';
import type { AttributeName } from './definition.js';
import { check } from './definition.js';
import type { AskKind } from './request.js';

/** A person's own facts, who says each of them, what each site was shown, and which keys were given. */

/** Who says a fact is so. A record without a source has no value of this type. */
export type Assertion =
  | {
      readonly by: 'self';
      /**
       * Who had signed it before the person changed it: a signature is over the old text, so the change drops it. Null for
       * a fact that nobody ever signed.
       */
      readonly formerly: { readonly issuer: string; readonly issuedAt: number } | null;
    }
  | {
      readonly by: 'issuer';
      /** Who signed it. An opaque identifier; nothing here knows any provider. */
      readonly issuer: string;
      readonly signature: string;
      /** A mark that says verified is never shown without this date beside it. */
      readonly issuedAt: number;
      /** Null: the issuer set no expiry. */
      readonly expiresAt: number | null;
      /** Where the issuer can be asked again, since a recovery does not bring the profile back; null when it gave no way. */
      readonly reachableAt: string | null;
    }
  | {
      /**
       * This wallet worked it out from its own keys, as it does an address. Which subwallet it came from is never added:
       * it would travel in the signed payload, and sites could compare it.
       */
      readonly by: 'wallet';
    };

/** Whether an issued record has gone stale, as at a moment. */
export const isExpired = (assertion: Assertion, now: number): boolean =>
  assertion.by === 'issuer' && assertion.expiresAt !== null && now >= assertion.expiresAt;

/** Whether this wallet worked the record out; one that was is never in `held`, so it is never looked up there. */
export const wasDerived = (assertion: Assertion): boolean => assertion.by === 'wallet';

/**
 * What a record says: a value, or a result that somebody proved about an attribute. The second has no value to hold, so
 * nobody's document has to be kept or made up.
 */
export type Says =
  | { readonly of: 'value'; readonly value: string }
  | { readonly of: 'predicate'; readonly predicate: string; readonly result: boolean };

/** One record the wallet holds. */
export interface Held {
  readonly id: string;
  /** The attribute this is about, which the wallet may hold no value for. */
  readonly about: AttributeName;
  readonly says: Says;
  /** The person's own word for it: "work", "personal". May be empty. */
  readonly label: string;
  readonly asserted: Assertion;
  /** Which version of the definition it was stored under, so an older one stays readable. */
  readonly definitionVersion: number;
}

/** Everything one account holds. */
export interface Profile {
  readonly schema: 'midnight-identity/profile/v1';
  readonly held: readonly Held[];
  readonly grants: readonly Grant[];
  /** Every key given, and to whom. Absent from a profile kept before a key could be given; `releasesOf` reads it. */
  readonly releases?: readonly Release[];
  readonly updatedAt: number;
}

export interface Recipient {
  /** As the browser saw it, never as the page claims. */
  readonly origin: string;
  readonly name: string;
  readonly rdns: string;
}

/** What one site may see from one subwallet, and what it was shown. It names values and not attributes: a person may hold two. */
export interface Grant {
  readonly recipient: Recipient;
  /** Which subwallet this is about. */
  readonly subwallet: number;
  readonly values: readonly string[];
  readonly madeAt: number;
  /** Only ever added to. */
  readonly disclosures: readonly Disclosure[];
  /** The private addresses it was shown, one line each however often it asks. Absent where none was. */
  readonly shown?: readonly AddressShown[];
}

/** That a site was shown a private address of this wallet, on the first day and on the last. */
export interface AddressShown {
  readonly address: string;
  readonly first: number;
  readonly last: number;
}

/**
 * What was sent, as it was when it was sent: the content, never a pointer to a value that may have changed since. For a
 * value that this wallet worked out, `id` is the attribute's name and is never looked up.
 */
export interface Sent {
  readonly id: string;
  readonly about: AttributeName;
  readonly says: Says;
  readonly asserted: Assertion;
}

/** The exact bytes that were signed, kept beside the fields read from them; `recheck` holds the two together. */
export interface SignedBytes {
  /** Base64url of exactly what was signed, never serialised again. */
  readonly bytes: string;
  readonly signature: string;
  readonly verifyingKey: string;
  /** Always said, never left to a default. */
  readonly scheme: 'schnorr';
}

export interface Disclosure {
  readonly at: number;
  readonly nonce: string;
  /** Which kind of ask this was, so a sign-in is never told as sending nothing. Null: kept before there was more than one. */
  readonly kind: AskKind | null;
  readonly sent: readonly Sent[];
  /** Declining an optional attribute is a normal answer. */
  readonly declined: readonly AttributeName[];
  /** Null: kept by a wallet that did not keep the bytes. Nothing written now may leave them out. */
  readonly signed: SignedBytes | null;
}

/** What `recordDisclosure` accepts: the kind and the signed bytes are required. A key given is a `Release` instead. */
export type NewDisclosure = Omit<Disclosure, 'signed' | 'kind'> & {
  readonly signed: SignedBytes;
  readonly kind: Exclude<AskKind, 'unlock'>;
};

/**
 * That a key was given. Neither the key nor anything made from it is here, a hash included: that would let a guess be
 * confirmed. No subwallet is named either, because the key does not depend on one.
 */
export interface Release {
  readonly at: number;
  readonly nonce: string;
  /** The origin the browser saw, and the words the site used of itself. */
  readonly recipient: Recipient;
  /** The label of the company whose records the key opens. An early row holds its account's address here instead. */
  readonly company: string;
  /** The account the ask named as carrying that label, or null; absent from a row kept before accounts were. */
  readonly account?: string | null;
}

/** Every key this profile says was given; none where the field is absent. */
export const releasesOf = (profile: Profile): readonly Release[] => profile.releases ?? [];

/**
 * Whether this wallet chose the label of a new company. Choosing one writes down a release for a label that has no
 * account yet, and a company may be finished here for no other label.
 */
export function drewTheLabelFor(profile: Profile, company: CompanyLabel): boolean {
  return releasesOf(profile).some((r) => r.company === company && (r.account ?? null) === null);
}

/**
 * Every site this company's key was given to, in the order it was first given. It is read to warn and never to make a
 * key, so losing it costs a warning and no access.
 */
export const originsFor = (
  profile: Profile,
  company: CompanyLabel,
  account: AccountAddress | null
): readonly string[] => {
  const seen: string[] = [];
  for (const release of releasesOf(profile)) {
    /* The label and the account together, because a label on another account
     * is another company to the person, and the warning is for the person. */
    if (release.company !== company || (release.account ?? null) !== account) continue;
    if (!seen.includes(release.recipient.origin)) seen.push(release.recipient.origin);
  }
  return Object.freeze(seen);
};

/** Whether the bytes that were signed are kept, so a disclosure could be shown to match a published hash of them. */
export const anchorable = (disclosure: Disclosure): boolean => disclosure.signed !== null;

export type ProfileFailure =
  | 'not-in-vocabulary'
  | 'value-refused'
  | 'only-one-allowed'
  | 'no-such-value'
  | 'not-self-assertable'
  | 'issuer-not-accepted'
  | 'a-claim-has-no-text'
  | 'issued-without-a-date';

export class ProfileError extends Error {
  readonly code: ProfileFailure;
  constructor(code: ProfileFailure, message: string) {
    super(message);
    this.name = 'ProfileError';
    this.code = code;
  }
}

const newId = (): string => toBase64Url(crypto.getRandomValues(new Uint8Array(12)));

export const emptyProfile = (now: number): Profile =>
  Object.freeze({
    schema: 'midnight-identity/profile/v1' as const,
    held: Object.freeze([]),
    grants: Object.freeze([]),
    releases: Object.freeze([]),
    updatedAt: now
  });

const withHeld = (profile: Profile, held: readonly Held[], now: number): Profile =>
  Object.freeze({ ...profile, held: Object.freeze([...held]), updatedAt: now });

const definitionFor = (registry: Registry, about: AttributeName) => {
  const definition = registry.definitionOf(about);
  if (!definition) {
    throw new ProfileError(
      'not-in-vocabulary',
      `'${about}' is not an attribute this wallet knows. The vocabulary is ours and a ` + 'requester cannot add to it.'
    );
  }
  return definition;
};

/** Adds a fact the person typed, checked by its definition's own rule. @throws ProfileError */
export function selfAssert(
  profile: Profile,
  registry: Registry,
  about: AttributeName,
  typed: string,
  label: string,
  now: number
): Profile {
  const definition = definitionFor(registry, about);
  if (!definition.selfAssertable) {
    throw new ProfileError(
      'not-self-assertable',
      definition.source === 'derived'
        ? /* Nobody states a value this wallet works out, so the person is not sent to look for someone who does. */
          `${definition.render.label} is not something anybody states. This wallet works it ` +
            'out from your own keys when a company asks for it, and which wallet you choose ' +
            'is what decides the answer.'
        : `${definition.render.label} is not something you can state about yourself: it has ` +
            'to come from whoever is in a position to say it.'
    );
  }
  const checked = check(definition, typed);
  if ('says' in checked) throw new ProfileError('value-refused', checked.says);

  const already = profile.held.filter((h) => h.about === about);
  if (!definition.multiple && already.length > 0) {
    throw new ProfileError(
      'only-one-allowed',
      `you hold one ${definition.render.label.toLowerCase()}; change it rather than adding ` + 'a second.'
    );
  }
  const held: Held = Object.freeze({
    id: newId(),
    about,
    says: Object.freeze({ of: 'value' as const, value: checked.value }),
    label: label.trim(),
    asserted: Object.freeze({ by: 'self' as const, formerly: null }),
    definitionVersion: definition.version
  });
  return withHeld(profile, [...profile.held, held], now);
}

/** Adds a record somebody else signed: a value, or a result about an attribute this wallet may hold no value for. @throws ProfileError */
export function recordIssued(
  profile: Profile,
  registry: Registry,
  about: AttributeName,
  says: Says,
  label: string,
  asserted: Extract<Assertion, { by: 'issuer' }>,
  now: number
): Profile {
  const definition = definitionFor(registry, about);
  if (!Number.isFinite(asserted.issuedAt)) {
    throw new ProfileError(
      'issued-without-a-date',
      'an issued record carries the date it was issued, or it is not evidence.'
    );
  }
  const accepted = definition.acceptedIssuers;
  if (accepted === null) {
    throw new ProfileError(
      'issuer-not-accepted',
      definition.source === 'derived'
        ? /* A kept copy of a value this wallet works out would be wrong as soon as another subwallet is chosen. */
          `nothing may be issued about ${definition.render.label.toLowerCase()}; it is ` +
            'worked out from your own keys and is not a fact anybody signs.'
        : `nothing may be issued about ${definition.render.label.toLowerCase()}; it is ` +
            'something you state yourself.'
    );
  }
  if (accepted !== 'any' && !accepted.includes(asserted.issuer)) {
    throw new ProfileError(
      'issuer-not-accepted',
      `this wallet does not accept records about ${definition.render.label.toLowerCase()} ` + `from ${asserted.issuer}.`
    );
  }
  /* A result has no text to check. */
  if (says.of === 'value') {
    const checked = check(definition, says.value);
    if ('says' in checked) throw new ProfileError('value-refused', checked.says);
  }
  const held: Held = Object.freeze({
    id: newId(),
    about,
    says: Object.freeze({ ...says }),
    label: label.trim(),
    asserted: Object.freeze({ ...asserted }),
    definitionVersion: definition.version
  });
  return withHeld(profile, [...profile.held, held], now);
}

/**
 * Changes a value. One that an issuer signed becomes the person's own word, since the signature was over the old text; what
 * was already sent is not touched.
 *
 * @throws ProfileError
 */
export function editValue(profile: Profile, registry: Registry, id: string, typed: string, now: number): Profile {
  const existing = profile.held.find((h) => h.id === id);
  if (!existing) throw new ProfileError('no-such-value', 'there is no such value to change.');
  if (existing.says.of !== 'value') {
    throw new ProfileError(
      'a-claim-has-no-text',
      'that is a claim somebody proved about you, not something with text in it. It cannot ' +
        'be edited, it can only be proved again.'
    );
  }
  const definition = definitionFor(registry, existing.about);
  const checked = check(definition, typed);
  if ('says' in checked) throw new ProfileError('value-refused', checked.says);

  const asserted: Assertion =
    existing.asserted.by === 'issuer'
      ? Object.freeze({
          by: 'self' as const,
          formerly: Object.freeze({
            issuer: existing.asserted.issuer,
            issuedAt: existing.asserted.issuedAt
          })
        })
      : existing.asserted;

  const next: Held = Object.freeze({
    ...existing,
    says: Object.freeze({ of: 'value' as const, value: checked.value }),
    asserted
  });
  return withHeld(
    profile,
    profile.held.map((h) => (h.id === id ? next : h)),
    now
  );
}

/** Changes the person's own word for a value; who says it stays as it was. @throws ProfileError */
export function relabel(profile: Profile, id: string, label: string, now: number): Profile {
  const existing = profile.held.find((h) => h.id === id);
  if (!existing) throw new ProfileError('no-such-value', 'there is no such value to label.');
  return withHeld(
    profile,
    profile.held.map((h) => (h.id === id ? Object.freeze({ ...h, label: label.trim() }) : h)),
    now
  );
}

/** Removes a value from what is held and from what each site may see. What was sent stays in the history. @throws ProfileError */
export function forgetValue(profile: Profile, id: string, now: number): Profile {
  if (!profile.held.some((h) => h.id === id)) {
    throw new ProfileError('no-such-value', 'there is no such value to remove.');
  }
  return Object.freeze({
    ...profile,
    held: Object.freeze(profile.held.filter((h) => h.id !== id)),
    grants: Object.freeze(
      profile.grants.map((g) =>
        Object.freeze({
          ...g,
          values: Object.freeze(g.values.filter((v) => v !== id))
        })
      )
    ),
    updatedAt: now
  });
}

/** Whether two are one site: the origin the browser saw, and the name the page gives itself. */
export const sameRecipient = (a: Recipient, b: Recipient): boolean => a.origin === b.origin && a.rdns === b.rdns;

const grantOf = (profile: Profile, recipient: Recipient, subwallet: number): Grant | undefined =>
  profile.grants.find((g) => sameRecipient(g.recipient, recipient) && g.subwallet === subwallet);

/** Changes the one grant of a site and a subwallet, or adds it. */
function withGrant(
  profile: Profile,
  recipient: Recipient,
  subwallet: number,
  now: number,
  change: (grant: Grant) => Grant
): Profile {
  const existing = grantOf(profile, recipient, subwallet);
  const grant = Object.freeze(
    change(
      existing ?? {
        recipient,
        subwallet,
        values: Object.freeze([]),
        madeAt: now,
        disclosures: Object.freeze([])
      }
    )
  );
  const grants = existing ? profile.grants.map((g) => (g === existing ? grant : g)) : [...profile.grants, grant];
  return Object.freeze({ ...profile, grants: Object.freeze(grants), updatedAt: now });
}

/** Remembers what a site may see. It ticks a box in advance and never stands in for the press. @throws ProfileError */
export function grantTo(
  profile: Profile,
  recipient: Recipient,
  subwallet: number,
  values: readonly string[],
  now: number
): Profile {
  for (const id of values) {
    if (!profile.held.some((h) => h.id === id)) {
      throw new ProfileError('no-such-value', `nothing held here has the id '${id}'.`);
    }
  }
  return withGrant(profile, recipient, subwallet, now, (grant) => ({
    ...grant,
    recipient,
    values: Object.freeze([...values])
  }));
}

/** Adds what was sent to a site's history: what left and when, never what the site still holds. */
export function recordDisclosure(
  profile: Profile,
  recipient: Recipient,
  subwallet: number,
  disclosure: NewDisclosure,
  now: number
): Profile {
  return withGrant(profile, recipient, subwallet, now, (grant) => ({
    ...grant,
    disclosures: Object.freeze([...grant.disclosures, Object.freeze(disclosure)])
  }));
}

const DAY_MS = 86_400_000;
const dayOf = (ms: number): number => Math.floor(ms / DAY_MS);

/**
 * Notes that a site was shown a private address of this subwallet: one line for each address, its last day renewed. Shown
 * again on a day already noted, the profile is answered as it is.
 */
export function recordAddressShown(
  profile: Profile,
  recipient: Recipient,
  subwallet: number,
  address: string,
  now: number
): Profile {
  const shown = grantOf(profile, recipient, subwallet)?.shown ?? [];
  const line = shown.find((s) => s.address === address);
  if (line !== undefined && dayOf(line.last) >= dayOf(now)) return profile;
  const renewed: AddressShown = Object.freeze({ address, first: line?.first ?? now, last: now });
  return withGrant(profile, recipient, subwallet, now, (grant) => ({
    ...grant,
    shown: Object.freeze(line === undefined ? [...shown, renewed] : shown.map((s) => (s === line ? renewed : s)))
  }));
}

/** Adds that a key was given. It touches no grant: a key changes what a site can do, not what it may be shown. */
export function recordRelease(profile: Profile, release: Release, now: number): Profile {
  return Object.freeze({
    ...profile,
    releases: Object.freeze([...releasesOf(profile), Object.freeze(release)]),
    updatedAt: now
  });
}

export interface Stale {
  readonly recipient: Recipient;
  readonly subwallet: number;
  readonly about: AttributeName;
  /** What they were given. */
  readonly theyHold: Says;
  /** What it says now, or null once the person has removed it. */
  readonly itNowSays: Says | null;
  readonly sentAt: number;
}

const saysDiffer = (a: Says, b: Says): boolean =>
  a.of !== b.of ||
  (a.of === 'value' && b.of === 'value' && a.value !== b.value) ||
  (a.of === 'predicate' && b.of === 'predicate' && (a.predicate !== b.predicate || a.result !== b.result));

/** What was sent and has changed since. The wallet can name it, and can neither update it there nor take it back. */
export function changed(profile: Profile): readonly Stale[] {
  const now = new Map(profile.held.map((h) => [h.id, h.says] as const));
  const out: Stale[] = [];
  for (const grant of profile.grants) {
    for (const disclosure of grant.disclosures) {
      for (const sent of disclosure.sent) {
        /* It was never held, so it cannot have changed. */
        if (wasDerived(sent.asserted)) continue;
        const current = now.get(sent.id) ?? null;
        if (current === null || saysDiffer(sent.says, current)) {
          out.push(
            Object.freeze({
              recipient: grant.recipient,
              subwallet: grant.subwallet,
              about: sent.about,
              theyHold: sent.says,
              itNowSays: current,
              sentAt: disclosure.at
            })
          );
        }
      }
    }
  }
  return Object.freeze(out);
}

/** Every record about one attribute, in the order they were added. */
export const heldAbout = (profile: Profile, about: AttributeName): readonly Held[] =>
  profile.held.filter((h) => h.about === about);

export const heldById = (profile: Profile, id: string): Held | null => profile.held.find((h) => h.id === id) ?? null;
