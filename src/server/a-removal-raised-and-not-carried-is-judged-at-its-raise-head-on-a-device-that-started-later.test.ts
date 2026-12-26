/** A removal raised and not yet carried, judged on a device whose check of the company's records starts after the raise's head. */
import type { Hex } from 'vaults-core/core/crypto.js';
import { headStepOf, treeHeaderReadable } from 'vaults-core/midnight/record-tree.js';
import type { RecordsAsked } from 'vaults-core/midnight/records-held.js';
import { pastItsBoundaryHere, RAISE_NOT_CHECKED } from 'vaults-web-shared/record-refused-here.js';
import { anchorTheRecordsHere } from 'vaults-web-shared/records-anchored-here.js';
import { heldFor, recordsHeldHere } from 'vaults-web-shared/records-held-here.js';
import {
  leavingBoundariesHere,
  type LeavingReads,
  refuseWhatALeaverFiledHere
} from 'vaults-web-shared/seats-leaving-here.js';
import { removeSignerOnDevice } from 'vaults-web-shared/signer-removed-on-device.js';
import { throughAView } from 'vaults-web-shared/testing/anchor-doors-through-a-view.js';
import { directoryHere } from 'vaults-web-shared/vault-page-doors.js';
import { describe, expect, it } from 'vitest';

import { acmeDirectoryDeps, aRecordFiledBy } from './a-company-of-two-seats.test-support.js';
import {
  aCompanyWhoseSignersChange,
  ADA,
  anchorDoorsOf,
  attestedByTheRoster,
  BO,
  CY,
  deviceOf,
  KEY
} from './a-company-whose-signers-change-on-the-chain.test-support.js';

aCompanyWhoseSignersChange();

const CYS_POLICY: RecordsAsked = { records: [{ store: 'company', kind: 'policy', id: 'pol_filed_by_cy' }] };
const cy = CY.statement.signingKey.toLowerCase() as Hex;

/** Bo's anchor doors over a service that gives no header making `head`. */
const withholding = (head: string): ReturnType<typeof anchorDoorsOf> => {
  const honest = anchorDoorsOf(BO);
  return {
    ...honest,
    tree: {
      ...honest.tree,
      headersAfter: async (c, seq, limit) => {
        const page = await honest.tree.headersAfter(c, seq, limit);
        const headers = page.headers.filter(treeHeaderReadable);
        const made = (await honest.builder.anchorHeads({ after: headers.map(headStepOf) })).after;
        return { ...page, headers: headers.filter((_, i) => String(made[i]).toLowerCase() !== head) };
      }
    }
  };
};

/** Bo's device reading the company's records through `anchor`, each read also asking for the policy Cy filed. */
const bosDevice = (anchor: ReturnType<typeof anchorDoorsOf>): LeavingReads => {
  const device = deviceOf(BO);
  const deps = { ...acmeDirectoryDeps(), attested: attestedByTheRoster(BO), anchored: heldFor(anchor) };
  return {
    ...device,
    records: {
      ...device.records!,
      directory: (asked?: RecordsAsked) => directoryHere(deps, { ...CYS_POLICY, ...asked })
    }
  };
};

describe("A REMOVAL RAISED AND NOT YET CARRIED, ON A DEVICE WHOSE CHECK OF THE COMPANY'S RECORDS STARTS AFTER ITS RAISE", () => {
  it("BO'S DEVICE WALKS BACK TO THE RAISE'S HEAD FOR CY'S BOUNDARY; WHEN THE SERVICE WITHHOLDS THAT HEAD'S HEADER IT BELIEVES NONE OF CY'S RECORDS AND SAYS SO", async () => {
    await CY.entered.enter([await aRecordFiledBy(CY, 'pol_filed_by_cy')]);
    await anchorTheRecordsHere(throughAView(anchorDoorsOf(CY)));
    const remove = { viewingKey: KEY, leaf: CY.seat, name: 'cy' };
    expect(await removeSignerOnDevice(deviceOf(ADA), remove)).toMatchObject({ state: 'waiting-for-approvals' });
    const raisedOver = (await anchorDoorsOf(BO).onChain()).landed.at(-1)!.head.toLowerCase();
    for (const id of ['pol_after_the_raise', 'pol_after_that']) {
      await BO.entered.enter([await aRecordFiledBy(BO, id)]);
      await anchorTheRecordsHere(throughAView(anchorDoorsOf(BO)));
    }

    const honest = bosDevice(anchorDoorsOf(BO));
    expect((await honest.records!.directory()).records.checkedFrom?.by).toBe('latest');
    const walked = await leavingBoundariesHere(honest, KEY, true, true);
    /* RED WHEN: a device whose check started after the raise's head does not walk back to it, so the boundary comes out empty. */
    expect([walked.boundaries.get(cy), [...walked.unchecked]]).toEqual([{ 'policy:pol_filed_by_cy': 1 }, []]);

    const withheld = bosDevice(withholding(raisedOver));
    const unread = await leavingBoundariesHere(withheld, KEY, true, true);
    /* RED WHEN: a device that cannot reach the raise's head guesses a boundary, or gives an empty one without saying why. */
    expect([unread.boundaries.get(cy), [...unread.unchecked]]).toEqual([{}, [cy]]);
    /* RED WHEN: a proposal the leaver raised is judged against a boundary this device could not work out, in other words. */
    await expect(refuseWhatALeaverFiledHere(withheld, KEY, 'prp_raised_by_cy', { filedBy: cy })).rejects.toThrow(
      RAISE_NOT_CHECKED
    );

    const told = { ...withholding(raisedOver), leaving: () => leavingBoundariesHere(withheld, KEY, false, true) };
    const read = (await recordsHeldHere(told, CYS_POLICY)).records;
    const here = { ...(await withheld.records!.directory()), records: read };
    /* RED WHEN: the records read drops the seats its leaving read could not judge, or refuses the whole read for them. */
    expect([read.stopped, [...(read.leftUnchecked ?? [])]]).toEqual([null, [cy]]);
    expect(pastItsBoundaryHere(here, cy, 'policy:pol_filed_by_cy', 1)?.says).toBe(RAISE_NOT_CHECKED);
  }, 170_000);
});
