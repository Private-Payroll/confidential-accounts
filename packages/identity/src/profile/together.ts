/** Two copies of one person's details, met as one comes from a file or from another device. */
import { isFields } from '../value-checks.js';
import { type AddressShown, type Disclosure, type Grant, type Profile, type Release, sameRecipient } from './model.js';
import { isProfile } from './seal.js';

const areFields = (x: unknown): x is readonly Readonly<Record<string, unknown>>[] =>
  Array.isArray(x) && x.every(isFields);
const isRecipient = (x: unknown): boolean => isFields(x) && typeof x.origin === 'string';

/** Whether details can be read to their last line: a copy that comes from elsewhere is taken only then. */
export const isWholeProfile = (value: unknown): value is Profile =>
  isFields(value) &&
  isProfile(value) &&
  areFields(value.held) &&
  value.held.every(({ id, says, asserted }) => typeof id === 'string' && isFields(says) && isFields(asserted)) &&
  areFields(value.grants) &&
  value.grants.every(
    ({ recipient, subwallet, values, disclosures, shown }) =>
      isRecipient(recipient) &&
      typeof subwallet === 'number' &&
      Array.isArray(values) &&
      areFields(disclosures) &&
      (shown === undefined || areFields(shown))
  ) &&
  (value.releases === undefined ||
    (areFields(value.releases) && value.releases.every((r) => isRecipient(r.recipient))));

/** The lines of both, oldest first, each once; ours as it is where they have none that is new. */
function added<T extends { readonly at: number; readonly nonce: string }>(
  ours: readonly T[],
  theirs: readonly T[]
): readonly T[] {
  const news = theirs.filter((line) => !ours.some(({ at, nonce }) => at === line.at && nonce === line.nonce));
  return news.length === 0 ? ours : [...ours, ...news].sort((a, b) => a.at - b.at);
}

/** The addresses one site was shown, each with its first day and its last from both. */
function shownTogether(ours: readonly AddressShown[], theirs: readonly AddressShown[]): readonly AddressShown[] {
  let isNew = false;
  const both = ours.map((line) => {
    const other = theirs.find(({ address }) => address === line.address);
    if (other === undefined || (other.first >= line.first && other.last <= line.last)) return line;
    isNew = true;
    return { ...line, first: Math.min(line.first, other.first), last: Math.max(line.last, other.last) };
  });
  const news = theirs.filter(({ address }) => !ours.some((line) => line.address === address));
  return isNew || news.length > 0 ? [...both, ...news] : ours;
}

const isOneSite = (a: Grant, b: Grant): boolean =>
  sameRecipient(a.recipient, b.recipient) && a.subwallet === b.subwallet;

/** What one site may see stays as it is here; what it was sent and shown is added to. */
function grantTogether(ours: Grant, theirs: Grant | undefined): Grant {
  if (theirs === undefined) return ours;
  const ourShown = ours.shown ?? [];
  const disclosures: readonly Disclosure[] = added(ours.disclosures, theirs.disclosures);
  const shown = shownTogether(ourShown, theirs.shown ?? []);
  if (disclosures === ours.disclosures && shown === ourShown) return ours;
  return { ...ours, disclosures, ...(shown.length > 0 && { shown }) };
}

/**
 * Joins two copies of one person's details. The details here stay, and those that come are taken only if there are none
 * here. Every line of who was given what is added where it is missing. Answers `here` itself if nothing is new.
 */
export function profilesTogether(here: unknown, coming: unknown): unknown {
  if (!isWholeProfile(here) || !isWholeProfile(coming)) return here;
  const held = here.held.length === 0 && coming.held.length > 0 ? coming.held : here.held;
  const isHeld = (id: string): boolean => held.some((detail) => detail.id === id);
  const kept = here.grants.map((ours) =>
    grantTogether(
      ours,
      coming.grants.find((theirs) => isOneSite(ours, theirs))
    )
  );
  const news = coming.grants
    .filter((theirs) => !here.grants.some((ours) => isOneSite(ours, theirs)))
    .map((grant) => ({ ...grant, values: grant.values.filter(isHeld) }));
  const ourReleases: readonly Release[] = here.releases ?? [];
  const releases = added(ourReleases, coming.releases ?? []);
  const isNew =
    held !== here.held ||
    news.length > 0 ||
    releases !== ourReleases ||
    kept.some((grant, i) => grant !== here.grants[i]);
  if (!isNew) return here;
  const updatedAt = Math.max(here.updatedAt, coming.updatedAt);
  return { ...here, held, grants: [...kept, ...news], ...(releases.length > 0 && { releases }), updatedAt };
}
