import { type CompanyKeys } from 'vaults-core/core/company-key.js';
import { type Hex, newSymmetricKey } from 'vaults-core/core/crypto.js';
import { newNonceSecret } from 'vaults-core/midnight/company-nonce-secret.js';
import type * as OnChainSeal from 'vaults-core/midnight/on-chain-seal.js';
import { directoryEntry, signManifestEntry } from 'vaults-core/midnight/record-manifest.js';
import { type Directory, directoryEntryMade, type DirectoryFiling } from 'vaults-core/midnight/seat-directory.js';
import { companyKeyHere, CompanyKeyNotHeld } from 'vaults-web-shared/company-key-here.js';
import { rotateTheCompanyKeyHere } from 'vaults-web-shared/company-key-sealed.js';
import { anchorTheRecordsHere } from 'vaults-web-shared/records-anchored-here.js';
import { recoveryRefusal } from 'vaults-web-shared/records-recovered-here.js';
import { removeSignerOnDevice } from 'vaults-web-shared/signer-removed-on-device.js';
import { throughAView } from 'vaults-web-shared/testing/anchor-doors-through-a-view.js';
import { directoryHere, directoryWithItsRecordsHere } from 'vaults-web-shared/vault-page-doors.js';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { acmeDirectoryDeps, readCompany } from './a-company-of-two-seats.test-support.js';
import {
  aCompanyWhoseSignersChange,
  ADA,
  ADDRESS,
  anchorDoorsOf,
  BO,
  CO,
  companyKeyDoorsOf,
  CY,
  deviceOf,
  KEY,
  LABEL,
  type Seat,
  seatOf,
  sendAs
} from './a-company-whose-signers-change-on-the-chain.test-support.js';

/**
 * Bo changed the company's key and sealed Ada another one; he was removed, and Ada's change replaced his. No signer who
 * stays holds his key, so it is not one to wait for: a batch Dee anchors under a key of no entry is false on every device.
 */

/* The pay key a change of the company's key seals for a seat, while a case stands in for a signer who seals another. */
const stand = vi.hoisted(() => ({ sealed: null as null | ((seat: string, key: string) => string) }));
vi.mock('vaults-core/midnight/on-chain-seal.js', async (real) => {
  const actual = await real<typeof OnChainSeal>();
  return {
    ...actual,
    sealPayKeyTo: (input: Parameters<typeof actual.sealPayKeyTo>[0]) =>
      actual.sealPayKeyTo({ ...input, key: (stand.sealed?.(input.seat, input.key) ?? input.key) as Hex })
  };
});

const DEE = seatOf('dee', 4, LABEL, ADDRESS, CO, ADA);
/** Dee's seat again, under a filing key no entry of hers names. */
const FALSE_KEY = seatOf('dee', 4, LABEL, ADDRESS, CO, ADA);

aCompanyWhoseSignersChange(2, [DEE]);

const directory = () => directoryHere(acmeDirectoryDeps([ADA, BO, DEE]));
const keysOf = async (s: Seat): Promise<CompanyKeys> =>
  companyKeyHere({
    ...companyKeyDoorsOf(s),
    accountId: CO,
    material: { signingSecret: s.signingSecret },
    records: { directory }
  });
const rotatedBy = (s: Seat, leaving: Seat) =>
  rotateTheCompanyKeyHere(
    {
      ...companyKeyDoorsOf(s),
      accountId: CO,
      material: { signingSecret: s.signingSecret },
      records: { directory },
      leaving: async () => new Set()
    },
    { leaf: leaving.seat }
  );
const removal = (leaving: Seat) => ({ viewingKey: KEY, leaf: leaving.seat, name: leaving.person });
const removalRaised = async (leaving: Seat, by: Seat) =>
  expect(await removeSignerOnDevice(deviceOf(by), removal(leaving))).toMatchObject({ state: 'waiting-for-approvals' });
const removalCarried = async (leaving: Seat, by: Seat) =>
  expect(await removeSignerOnDevice(deviceOf(by), removal(leaving))).toMatchObject({ state: 'done' });
/** Another claim on Dee's seat, sealed under a key nobody has, and entered under `by`. */
const claimedFalsely = async (by: Seat) => {
  const entry = directoryEntryMade({
    company: CO,
    person: 'dee',
    committeeKey: FALSE_KEY.committeeKey,
    signed: FALSE_KEY.statement,
    opening: FALSE_KEY.opening,
    signingSecret: FALSE_KEY.signingSecret as Hex,
    viewingKey: newSymmetricKey()
  });
  const version = (await readCompany((r) => r.directoryFilingsOf())).length + 1;
  const filing = { company: CO, version, change: { kind: 'claim' as const, entry } } satisfies DirectoryFiling;
  const filed = await sendAs('dee')(`/api/accounts/${CO}/directory/${version}`, {
    method: 'POST',
    body: JSON.stringify(filing)
  });
  expect(filed.status, JSON.stringify(filed.body)).toBe(201);
  const entered = signManifestEntry(CO, directoryEntry(filing), by.signingSecret as Hex);
  await anchorDoorsOf(DEE).manifest.enter(CO, [entered]);
};
/** The directory as Dee's own build of the page takes it: her seat holds the false key. */
const withTheFalseKey = (dir: Directory): Directory => ({
  ...dir,
  seats: dir.seats.map((x) => (x.seat === DEE.seat ? { ...x, signingKey: FALSE_KEY.statement.signingKey } : x))
});
const reading = (viewingKey: Hex | CompanyKeys) =>
  directoryWithItsRecordsHere({ ...acmeDirectoryDeps([ADA, BO, DEE]), viewingKey });

describe('A FALSE BATCH AFTER A BAD CHANGE OF THE KEY WAS REPLACED', () => {
  const held: { keys?: CompanyKeys; before?: number } = {};
  beforeAll(async () => {
    await removalRaised(CY, ADA);
    await removalCarried(CY, BO);
    /* Raised before Bo's change, while the company's records are still sealed under the key every signer holds. */
    await removalRaised(BO, ADA);
    const another = newNonceSecret();
    stand.sealed = (seat, key) => (seat === ADA.seat ? another : key);
    try {
      expect(await rotatedBy(BO, CY)).toMatchObject({ state: 'rotated', epoch: 1 });
    } finally {
      stand.sealed = null;
    }
    /* Anchored while Bo's change still stands, so its key is one a device lacks as this claim is read. */
    await claimedFalsely(DEE);
    await removalCarried(BO, DEE);
    expect(await rotatedBy(ADA, BO)).toMatchObject({ state: 'rotated', epoch: 2 });
    held.keys = await keysOf(ADA);
    const clean = await reading(held.keys);
    expect(clean.records.stopped).toBeNull();
    held.before = clean.records.reached.seq;
    await claimedFalsely(FALSE_KEY);
    /* Dee's own build of the page anchors under the false key, as if her seat's entry named it. */
    await anchorTheRecordsHere(
      throughAView({
        ...anchorDoorsOf({ ...DEE, signingSecret: FALSE_KEY.signingSecret }),
        directory: async () => {
          const here = await reading(held.keys!);
          return {
            ...here,
            dir: withTheFalseKey(here.dir),
            at: (...asked) => {
              const then = here.at(...asked);
              return then === null ? null : { ...then, dir: withTheFalseKey(then.dir) };
            }
          };
        }
      })
    );
  }, 170_000);

  it('is called false, and names the key that signed it, on a device that holds every key anybody who stays can hold', async () => {
    const { dir, records } = await reading(held.keys!);
    expect(dir.rotations?.map((r) => [r.epoch, r.replaces])).toEqual([
      [1, undefined],
      [2, 0]
    ]);
    expect(() => held.keys!.keyAt(1)).toThrow(CompanyKeyNotHeld);
    /* RED WHEN: every device waits for ever for a key nobody can give it, and nobody is told who signed the batch. */
    expect(records.stopped).toMatchObject({
      stop: 'dishonest',
      seq: held.before! + 1,
      anchoredBy: FALSE_KEY.statement.signingKey
    });
  });

  it('may be recovered past, and is still one to wait for on a device that has not opened the newest key', async () => {
    const { records } = await reading(held.keys!);
    const from = { seq: records.reached.seq, head: records.reached.head, root: records.reached.root };
    /* RED WHEN: no signer can raise or approve the recovery that is the only way on. */
    expect(
      recoveryRefusal({ reached: records.reached, stop: records.stopped, serviceUnreached: false }, from)
    ).toBeNull();
    /* RED WHEN: a device that lacks a key somebody can still give it says a batch is false. */
    expect((await reading(KEY)).records.stopped).toMatchObject({
      stop: 'unreadable',
      anchoredBy: FALSE_KEY.statement.signingKey
    });
  });
});
