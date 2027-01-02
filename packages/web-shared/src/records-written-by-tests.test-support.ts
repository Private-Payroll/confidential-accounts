/** The test files that write on a record source, each with how and why, and the check that names any left out. */

/* Why a test writes the tree and the manifest over a record source: what it tests is the anchor, the tree or their routes, which no view stands in front of. */
const THE_ANCHORS_OWN_WRITES =
  "it files headers and enters entries through the tree and manifest doors over the company's source on purpose, as an " +
  'anchor does: what it tests is the anchor, the tree or their routes, under no view';

/* Why a test hands a device the manifest door it enters its filings through, made over a record source. */
const ENTERED_AS_A_DEVICE_ENTERS =
  "the device it runs is handed the manifest door it enters its filings through, made over the company's source, " +
  'and what it checks is what was entered';

/* How a test writes on a record source: straight on it (`direct`), or through a tree or manifest door made over it (`door`). */
type WriteOnASource = 'direct' | 'door';

export const THROUGH_A_DOOR = ' through a door';

/*
 * The test files that write straight to a record source, each with how and why. An entry for a way its file no longer
 * writes is refused as out of date.
 */
export const WRITES_ON_A_SOURCE: Readonly<
  Record<string, { readonly how: readonly WriteOnASource[]; readonly why: string }>
> = Object.freeze({
  'packages/web-shared/src/company-view.test.ts': {
    how: ['door'],
    why: "one case makes the tree door over a source to see it refuse another company's ask before anything is asked of the service"
  },
  'packages/identity/src/profile/an-action-calls-only-routes-its-intent-lists-and-the-service-answers.test.ts': {
    how: ['direct'],
    why: 'it runs each write of a source made over a recorder that answers every call with nothing, to list the routes the source asks: nothing is filed and no company is read, so no view has a check to make'
  },
  'src/server/a-company-whose-signers-change-on-the-chain.test-support.ts': {
    how: ['door'],
    why: "the chain double hands the tree and manifest doors over the company's source as an anchor's doors, so the tests run on it anchor as a device's anchor does"
  },
  'packages/web-shared/src/testing/record-tree-double.ts': {
    how: ['door'],
    why: "the record tree double files the headers it builds through a tree door over the company's source, standing in for an anchor"
  },
  'packages/web-shared/src/a-read-that-hangs-ends-at-twenty-seconds.test.ts': {
    how: ['door'],
    why: 'it makes the tree and manifest doors over a source whose transport never answers, to end a read that hangs: nothing is written'
  },
  'src/server/a-company-of-two-seats.test-support.ts': { how: ['door'], why: THE_ANCHORS_OWN_WRITES },
  'src/server/a-company-seats-its-signers-from-a-device.test.ts': { how: ['door'], why: THE_ANCHORS_OWN_WRITES },
  'src/server/a-directory-change-is-anchored-and-kept-by-the-device-that-files-it.test.ts': {
    how: ['door'],
    why: THE_ANCHORS_OWN_WRITES
  },
  'src/server/a-directory-change-is-counted-against-who-held-the-account-when-it-was-anchored.test.ts': {
    how: ['door'],
    why: THE_ANCHORS_OWN_WRITES
  },
  'src/server/a-directory-version-never-entered-is-filed-again.test.ts': {
    how: ['door'],
    why: THE_ANCHORS_OWN_WRITES
  },
  'src/server/a-read-is-proven-for-what-it-asks.test.ts': { how: ['door'], why: THE_ANCHORS_OWN_WRITES },
  'src/server/a-record-is-believed-only-as-the-anchor-holds-it.test.ts': {
    how: ['door'],
    why: THE_ANCHORS_OWN_WRITES
  },
  'src/server/a-roster-believes-a-wallet-only-as-its-seat-proves-it.test.ts': {
    how: ['door'],
    why: THE_ANCHORS_OWN_WRITES
  },
  'src/server/a-roster-entry-is-believed-on-its-own-signers-witnesses.test.ts': {
    how: ['door'],
    why: THE_ANCHORS_OWN_WRITES
  },
  'src/server/a-vault-record-whose-entry-was-lost-is-entered-again-by-its-filer.test.ts': {
    how: ['door'],
    why: THE_ANCHORS_OWN_WRITES
  },
  'src/server/a-write-is-held-to-the-waiting-entry-its-read-saw.test.ts': {
    how: ['door'],
    why: THE_ANCHORS_OWN_WRITES
  },
  'src/server/an-anchor-reads-and-writes-through-one-view-of-the-company.test.ts': {
    how: ['door'],
    why: THE_ANCHORS_OWN_WRITES
  },
  'src/server/record-manifest-route.test.ts': { how: ['door'], why: THE_ANCHORS_OWN_WRITES },
  'src/server/a-device-anchors-its-own-entry-at-a-number-it-filed.test.ts': {
    how: ['door'],
    why: THE_ANCHORS_OWN_WRITES
  },
  'src/server/where-payments-are-proved-is-one-admins-recorded-choice.test.ts': {
    how: ['door'],
    why: THE_ANCHORS_OWN_WRITES
  },
  'src/server/the-records-are-anchored-from-a-device.test.ts': { how: ['door'], why: THE_ANCHORS_OWN_WRITES },
  'src/server/the-records-are-anchored-from-a-device.test-support.ts': { how: ['door'], why: THE_ANCHORS_OWN_WRITES },
  'src/server/the-records-open-after-their-signers-change.test.ts': { how: ['door'], why: THE_ANCHORS_OWN_WRITES },
  'src/server/what-a-second-device-believes-is-what-the-anchor-holds.test.ts': {
    how: ['door'],
    why: THE_ANCHORS_OWN_WRITES
  },
  'contracts/test/a-company-vault-from-the-page.test.ts': { how: ['door'], why: ENTERED_AS_A_DEVICE_ENTERS },
  'contracts/test/a-vault-paying-through-the-page.test-support.ts': {
    how: ['door'],
    why: ENTERED_AS_A_DEVICE_ENTERS
  },
  'contracts/test/a-run-on-the-signers-devices.test-support.ts': {
    how: ['door'],
    why: ENTERED_AS_A_DEVICE_ENTERS
  },
  'contracts/test/a-vaults-committee-changes-with-its-signers.test.ts': {
    how: ['door'],
    why: ENTERED_AS_A_DEVICE_ENTERS
  },
  'src/server/a-person-invited-is-seated-on-the-chain-filed-and-anchored-and-believed-by-every-device.test.ts': {
    how: ['door'],
    why: ENTERED_AS_A_DEVICE_ENTERS
  },
  'src/server/every-filing-is-entered-in-the-company-records.test.ts': {
    how: ['door'],
    why: ENTERED_AS_A_DEVICE_ENTERS
  }
});

/** How a finding of `sourceWritesIn` writes: through a door, or straight on the source. */
export const howOf = (w: string): WriteOnASource => (w.endsWith(THROUGH_A_DOOR) ? 'door' : 'direct');

/** The writes on a record source among `writes` that no entry of `WRITES_ON_A_SOURCE` names, for their file and how they write. */
export const writesNotNamed = (writes: readonly string[]): string[] =>
  writes.filter((w) => WRITES_ON_A_SOURCE[w.split(':')[0]!]?.how.includes(howOf(w)) !== true);
