import type { DirectoryFiling } from 'vaults-core/midnight/seat-directory.js';
import { directoryChangeFiledHere } from 'vaults-web-shared/anchored-on-the-way-in.js';
import { ownEntryFiledAgain, ownEntryToFileAgain } from 'vaults-web-shared/own-entry-filed-again.js';
import { anchorTheRecordsHere } from 'vaults-web-shared/records-anchored-here.js';
import {
  carriedRemovalFinishedHere,
  type RemovalDoors,
  removeSignerOnDevice,
  retirementsOwedFiledHere,
  SeatStillHeld
} from 'vaults-web-shared/signer-removed-on-device.js';
import { throughAView } from 'vaults-web-shared/testing/anchor-doors-through-a-view.js';
import { directoryHere, directoryWithItsRecordsHere } from 'vaults-web-shared/vault-page-doors.js';
import { describe, expect, it } from 'vitest';

import { acmeDirectoryDeps, readCompany } from './a-company-of-two-seats.test-support.js';
import {
  aCompanyWhoseSignersChange,
  ADA,
  ADDRESS,
  anchorDoorsOf,
  BO,
  chains,
  CO,
  committeeKeyOfLeaf,
  CY,
  deviceOf,
  KEY,
  LABEL,
  type Seat,
  seatOf,
  seatsOnTheChain,
  sendAs
} from './a-company-whose-signers-change-on-the-chain.test-support.js';

/**
 * A removal whose wallet stopped between the chain taking the seat off and the retirement being filed. Any signer who stays
 * finishes it, however late, and a person seated again meanwhile is believed once their own wallet files their entry again.
 */

const DEE = seatOf('dee', 4, LABEL, ADDRESS, CO, ADA);
/** Cy's wallet again, on a new seat as an approver. */
const CY_AGAIN = seatOf('cy', 3, LABEL, ADDRESS, CO, ADA, undefined, 'approver');

aCompanyWhoseSignersChange(2, [DEE]);

const here = () => directoryHere(acmeDirectoryDeps([ADA, BO, DEE]));
/* The roster does not admit the seat taken again here, so the doors read the directory with the statements given to it. */
const directory = (asked?: Parameters<typeof directoryWithItsRecordsHere>[1]) =>
  directoryWithItsRecordsHere(acmeDirectoryDeps([ADA, BO, DEE]), asked);
const anchorDoors = () => ({ ...anchorDoorsOf(ADA), directory: () => directory() });
const devicePastTheRoster = (): RemovalDoors => {
  const device = deviceOf(ADA);
  return {
    ...device,
    records: { ...device.records!, directory },
    directoryChange: (change, version) => directoryChangeFiledHere(throughAView(anchorDoors()), change, version),
    anchorDirectory: () => anchorTheRecordsHere(throughAView(anchorDoors()))
  };
};
const filings = () => readCompany((r) => r.directoryFilingsOf());
const file = async (person: string, filing: DirectoryFiling): Promise<void> => {
  const r = await sendAs(person)(`/api/accounts/${CO}/directory/${filing.version}`, {
    method: 'POST',
    body: JSON.stringify(filing)
  });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
};
/** The removal of `leaving` raised by Ada and carried out by Bo, whose wallet stops before it files the retirement. */
const cutAsItLands = async (leaving: Seat): Promise<void> => {
  const remove = { viewingKey: KEY, leaf: leaving.seat, name: leaving.person };
  expect(await removeSignerOnDevice(deviceOf(ADA), remove)).toMatchObject({ state: 'waiting-for-approvals' });
  const cut = {
    ...deviceOf(BO),
    directoryChange: async () => {
      throw new Error('the wallet was closed');
    }
  };
  await expect(removeSignerOnDevice(cut, remove)).rejects.toThrow(/the wallet was closed/u);
  expect(seatsOnTheChain()).not.toContain(leaving.seat);
  expect((await here()).dir.seats.find((x) => x.seat === leaving.seat)?.retired).toBeNull();
};

describe('A REMOVAL CUT AS THE CHAIN TOOK THE SEAT OFF', () => {
  it('is finished from the wallet of a signer who stays, and one the chain still seats is not', async () => {
    await expect(carriedRemovalFinishedHere(deviceOf(ADA), KEY, DEE.seat)).rejects.toBeInstanceOf(SeatStillHeld);
    await cutAsItLands(DEE);
    /* RED WHEN: a removal the chain carried out has no way to be finished once the press that carried it out ended. */
    expect(await carriedRemovalFinishedHere(deviceOf(ADA), KEY, DEE.seat)).toMatchObject({ state: 'done' });
    const now = await here();
    expect(now.dir.seats.find((x) => x.seat === DEE.seat)?.retired).not.toBeNull();
    expect(now.records.directory.has(now.dir.version)).toBe(true);
  });

  it('leaves the person seated again believed by nobody, until the retirement is filed late and their wallet files their entry again', async () => {
    await cutAsItLands(CY);
    const held = chains.get(CO)!;
    committeeKeyOfLeaf.set(CY_AGAIN.seat, CY_AGAIN.committeeKey);
    chains.set(CO, {
      ...held,
      seats: {
        ...held.seats,
        seats: [...held.seats.seats, CY_AGAIN.seat],
        committee: [...held.seats.committee, CY_AGAIN.committeeKey]
      }
    });
    const version = (await filings()).length + 1;
    await file('cy', { company: CO, version, change: { kind: 'claim', entry: CY_AGAIN.entry } });
    await anchorTheRecordsHere(throughAView(anchorDoors()));
    const mine = CY_AGAIN.statement.signingKey;
    const stuck = await here();
    expect(stuck.dir.seats.some((x) => x.seat === CY_AGAIN.seat)).toBe(false);
    /* Nothing to file again yet: the former seat still stands in the way. */
    expect(ownEntryToFileAgain(stuck, await filings(), mine)).toBeNull();

    /* RED WHEN: a signer who stays has nothing that files a retirement this late. */
    expect(await retirementsOwedFiledHere(devicePastTheRoster(), KEY, stuck)).toEqual({ filed: [CY.seat], left: [] });
    const retired = await here();
    expect(retired.dir.seats.some((x) => x.seat === CY_AGAIN.seat)).toBe(false);
    const view: Parameters<typeof ownEntryFiledAgain>[0] = {
      current: () => ({
        filings,
        list: async () => [],
        write: async (writes) => {
          for (const w of writes) if (w.to === 'directory') await file('cy', w.filing);
          return [];
        }
      })
    };
    expect(await ownEntryFiledAgain(view, retired, mine)).toBe(true);
    await anchorTheRecordsHere(throughAView(anchorDoors()));
    const mended = await here();
    /* RED WHEN: the person is seated on the chain, counted in the approvals needed, and believed by no device. */
    expect(mended.dir.seats.find((x) => x.seat === CY_AGAIN.seat)).toMatchObject({ role: 'approver', retired: null });
    /* RED WHEN: every press files the entry once more. */
    expect(await ownEntryFiledAgain(view, mended, mine)).toBe(false);
  });
});
