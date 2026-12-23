/* A proposal whose entry was not kept is entered again by the device that filed it when it anchors, and by no other seat;
   one the service made up under a seat's key is never entered. */
import type { Hex } from 'vaults-core/core/crypto.js';
import { signProposalFiling } from 'vaults-core/core/proposal-filing.js';
import type { SealedProposal } from 'vaults-core/core/types.js';
import { proposalEntry } from 'vaults-core/midnight/record-manifest.js';
import { anchorTheRecordsHere } from 'vaults-web-shared/records-anchored-here.js';
import { throughAView } from 'vaults-web-shared/testing/anchor-doors-through-a-view.js';
import { describe, expect, it } from 'vitest';

import {
  aCompanyOfTwoSeats,
  ADA,
  BO,
  CO,
  entriesHeld,
  keptNow,
  served
} from './a-company-of-two-seats.test-support.js';
import { doorsOf, heldNow, newestOf } from './the-records-are-anchored-from-a-device.test-support.js';

aCompanyOfTwoSeats();

describe('ANCHORING FROM A DEVICE', () => {
  it('A PROPOSAL WHOSE ENTRY WAS NOT KEPT IS ENTERED AGAIN BY THE DEVICE THAT FILED IT WHEN IT ANCHORS, AND BY NO OTHER SEAT', async () => {
    /* Ada's device wrote a proposal down and the service kept it; its entry was never kept. */
    const filing = signProposalFiling(
      CO,
      {
        id: 'prp_notentered01',
        digest: 'd7'.repeat(32) as Hex,
        chainId: 'c7'.repeat(32) as Hex,
        keyEpoch: 0,
        createdAt: '2026-10-09T10:00:00.000Z',
        sealed: { iv: 'aa', tag: 'bb', body: 'cc' }
      },
      ADA.signingSecret as Hex
    );
    await keptNow.proposal({
      id: filing.id,
      accountId: CO,
      status: 'open',
      createdAt: filing.createdAt,
      digest: filing.digest,
      chainId: filing.chainId,
      approvalCount: 0,
      keyEpoch: 0,
      sealed: filing.sealed,
      filedBy: filing.filedBy
    } as SealedProposal);
    /* And one the service made up under Ada's key, which her seat never signed. */
    const madeUp = served(
      {
        id: 'prp_madeupbysvc1',
        accountId: CO,
        status: 'open',
        createdAt: filing.createdAt,
        digest: filing.digest,
        chainId: filing.chainId,
        approvalCount: 0,
        keyEpoch: 0,
        sealed: filing.sealed,
        filedBy: { publicKey: filing.filedBy.publicKey, signature: 'ee'.repeat(64) }
      } as SealedProposal,
      { beside: true }
    );
    const named = async () => (await entriesHeld(CO)).filter((e) => e.id === filing.id);
    await anchorTheRecordsHere(throughAView(doorsOf(BO)));
    /* RED WHEN: a seat enters a proposal another seat filed - the service refuses it, and the anchor stops on it. */
    expect(await named()).toEqual([]);
    await anchorTheRecordsHere(throughAView(doorsOf(ADA)));
    /* RED WHEN: a proposal whose entry was not kept is never entered again - it is never anchored, and its leg never believed. */
    expect((await named()).map((e) => e.filedBy.publicKey)).toEqual([ADA.statement.signingKey]);
    /* RED WHEN: a device enters a proposal its own seat's signature does not cover - the anchor would vouch for what the service made up. */
    expect(madeUp.wasRead()).toBe(true);
    expect((await entriesHeld(CO)).filter((e) => e.id === 'prp_madeupbysvc1')).toEqual([]);
    expect(newestOf(await heldNow(doorsOf(BO)), `proposal:proposal:${filing.id}`)).toEqual({
      version: 1,
      digest: proposalEntry(CO, filing).digest
    });
  });
});
