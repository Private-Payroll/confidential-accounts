/** A proposal a seat raised and anchored before its own removal was raised, approved from a device that stays. */
import { governOnDevice } from 'vaults-web-shared/company-change-on-device.js';
import { anchorTheRecordsHere } from 'vaults-web-shared/records-anchored-here.js';
import { removeSignerOnDevice } from 'vaults-web-shared/signer-removed-on-device.js';
import { throughAView } from 'vaults-web-shared/testing/anchor-doors-through-a-view.js';
import { describe, expect, it } from 'vitest';

import {
  aCompanyWhoseSignersChange,
  ADA,
  anchorDoorsOf,
  BO,
  CY,
  deviceOf,
  KEY
} from './a-company-whose-signers-change-on-the-chain.test-support.js';

aCompanyWhoseSignersChange();

const raiseTo = (threshold: string) => ({
  viewingKey: KEY,
  change: { kind: 'threshold' as const, threshold },
  summary: `Require ${threshold} approvals`,
  body: { newThreshold: Number(threshold) }
});

const LEAVER_REFUSED = /raised by a signer whose removal is raised/u;

describe('A PROPOSAL A SEAT RAISED BEFORE ITS OWN REMOVAL WAS RAISED, ON A DEVICE THAT STAYS', () => {
  it("IS APPROVED FROM BO'S DEVICE, WHICH READS CY'S BOUNDARY FROM CY'S RECORDS AT THE RAISE; ONE CY RAISED AFTER IS REFUSED", async () => {
    const before = await governOnDevice(deviceOf(CY), { ...raiseTo('2'), stopBeforeCarry: true });
    expect(before.state).toBe('ready-to-carry');
    await anchorTheRecordsHere(throughAView(anchorDoorsOf(CY)));
    const remove = { viewingKey: KEY, leaf: CY.seat, name: 'cy' };
    expect(await removeSignerOnDevice(deviceOf(ADA), remove)).toMatchObject({ state: 'waiting-for-approvals' });

    /* RED WHEN: the leaving read works Cy's boundary out over a read that holds no proposal, so everything Cy raised is past it. */
    await expect(
      governOnDevice(deviceOf(BO), { ...raiseTo('2'), approveOnly: String(before.round!.chainId) })
    ).resolves.toMatchObject({ state: 'done' });

    /* Cy raises another after the raise; his own device sends it and then refuses to approve it. */
    await expect(governOnDevice(deviceOf(CY), raiseTo('3'))).rejects.toThrow(LEAVER_REFUSED);
    await anchorTheRecordsHere(throughAView(anchorDoorsOf(CY)));
    /* RED WHEN: a proposal the leaver raised and anchored after their removal was raised is approved from a staying device. */
    await expect(governOnDevice(deviceOf(BO), raiseTo('3'))).rejects.toThrow(LEAVER_REFUSED);
  }, 170_000);
});
