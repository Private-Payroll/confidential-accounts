/** A company whose roster was filed again before its first anchor still anchors its first roster first, so every device believes its founding seat. */
import type { Hex } from 'vaults-core/core/crypto.js';
import { signProposalFiling } from 'vaults-core/core/proposal-filing.js';
import { sealRoster } from 'vaults-core/core/roster-record.js';
import type { SealedProposal } from 'vaults-core/core/types.js';
import {
  companyRecordEntry,
  directoryEntry,
  type ManifestEntryBody,
  proposalEntry,
  signedWithItsEntry,
  signManifestEntry
} from 'vaults-core/midnight/record-manifest.js';
import { type SealedCompanyRecord } from 'vaults-core/midnight/sealed-record-wire.js';
import { foundedOnChainHere, FOUNDING_ASKED } from 'vaults-web-shared/founding-seat-here.js';
import { describe, expect, it } from 'vitest';

import {
  ACME_STATE,
  acmeDirectoryWithItsFold,
  aCompanyOfTwoSeats,
  ADA,
  CO,
  entriesHeld,
  headersHeld,
  keptNow,
  KEY,
  readCompany,
  recordsUnder,
  sendAs
} from './a-company-of-two-seats.test-support.js';

/** Acme's roster at `version`, as Ada's device seals and signs each: one seat, hers. */
const rosterAt = (version: number): SealedCompanyRecord =>
  signedWithItsEntry(
    sealRoster(
      CO,
      {
        name: 'Acme',
        signers: [
          {
            id: 'sig_ada',
            leafCommitment: ADA.seat as Hex,
            userId: 'ada',
            name: 'ada',
            status: 'active',
            signingPublicKey: ADA.statement.signingKey as Hex,
            wrappingPublicKey: 'ab'.repeat(32) as Hex,
            role: 'admin'
          }
        ]
      },
      version,
      0,
      KEY
    ),
    ADA.signingSecret as Hex
  );
const FIRST = rosterAt(1);

const enteredByAda = async (bodies: readonly ManifestEntryBody[]) => {
  const r = await sendAs('ada')(`/api/accounts/${CO}/manifest/entries`, {
    method: 'POST',
    body: JSON.stringify({ entries: bodies.map((b) => signManifestEntry(CO, b, ADA.signingSecret as Hex)) })
  });
  expect(r.status).toBe(201);
};

let outcome: { readonly anchored: number } | Error | null = null;

aCompanyOfTwoSeats(undefined, {
  roster: () => FIRST,
  /* As on the founding device that folded its vault keys twice before anchoring: roster 2 and 3 filed and entered, then the rest. */
  beforeTheAnchor: async () => {
    for (const v of [2, 3]) {
      const rec = rosterAt(v);
      await (await recordsUnder()).put(rec);
      await enteredByAda([companyRecordEntry(rec)]);
    }
    await enteredByAda([directoryEntry((await readCompany((r) => r.directoryFilingsOf()))[0]!)]);
    await enteredByAda([companyRecordEntry(ACME_STATE)]);
    const filing = signProposalFiling(
      CO,
      {
        id: 'prp_AieC3GEx_2Jv',
        digest: 'd1'.repeat(32) as Hex,
        chainId: 'c1'.repeat(32) as Hex,
        keyEpoch: 0,
        createdAt: '2026-10-20T18:03:28.101Z',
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
    await enteredByAda([proposalEntry(CO, filing)]);
    expect((await entriesHeld(CO)).map((e) => `${e.kind}@${e.version}`)).toEqual([
      'roster@2',
      'roster@3',
      'directory@1',
      'state@1',
      'proposal@1'
    ]);
  },
  anchored: (o) => {
    outcome = o;
  }
});

describe('THE FOUNDING DEVICE ANCHORS A COMPANY WHOSE ROSTER WAS FILED AGAIN BEFORE ITS FIRST ANCHOR', () => {
  it('makes the first anchor, holding the first roster then the second then the third, and the first state', async () => {
    /* RED WHEN: a company whose roster was filed again before its first anchor can never be anchored. */
    expect(outcome).not.toBeInstanceOf(Error);
    const first = (await headersHeld(CO))[0]!;
    /* RED WHEN: the first roster is left out of the first batch, which would leave the company with no founding seat for good. */
    expect(first.changes.filter((c) => c.leaf.kind === 'roster').map((c) => c.leaf.version)).toEqual([1, 2, 3]);
    expect(first.changes.some((c) => c.leaf.kind === 'state' && c.leaf.version === 1)).toBe(true);
    /* RED WHEN: entering the first roster late makes the service serve it as the newest. */
    expect(await readCompany((r) => r.newestEnteredOf(['company:roster:signers']))).toEqual([3]);
  });

  it('is believed founded by its founding seat on every device', async () => {
    /* RED WHEN: a device reads the company's first anchor as not holding its first roster entered by its founding seat. */
    expect(foundedOnChainHere(await acmeDirectoryWithItsFold(FOUNDING_ASKED, [ADA]))).toBeNull();
  });
});
