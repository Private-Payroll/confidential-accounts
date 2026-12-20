import { describe, expect, it } from 'vitest';

import { newSigningKeypair } from '../../../src/core/crypto.js';
import { type ManifestEntry, proposalEntry, recordKeyOf, runEntry } from '../../../src/midnight/record-manifest.js';
import type { HeldVersion } from '../../../src/midnight/records-held.js';
import { signCompanyFiling, toCompanyWire } from '../../../src/midnight/sealed-record-wire.js';
import type { DirectorySeat } from '../../../src/midnight/seat-directory.js';
import { readRoutesOverSend } from '../../../src/testing/service-routes-in-memory.js';
import { storeReachOver } from '../../../src/testing/writes-over-a-send.js';
import {
  aDirectoryAfterTheKeyChanged,
  aJudgeNoting,
  aSealedProposal,
  aSealedRun,
  recordsServing
} from './a-company-after-a-key-change.test-support.js';
import { HttpCompanyRecordStore } from './http-sealed-pool-store.js';
import { openTheRoundHere } from './round-opened-here.js';
import { keptRunHere, proposalsListedHere, runRebuiltHere } from './run-rebuilt-here.js';
import {
  type DirectoryHere,
  filingRefusalCodeOf,
  judgeIn,
  listedHere,
  RecordSealedUnderAnOlderKey,
  refusedForItsKey
} from './vault-page-doors.js';

/* A record sealed under the company's key is believed only under the key in force when its batch was anchored. */
const ACC = 'acc_older_key';
const ADA = newSigningKeypair();
const ADA_SEAT: DirectorySeat = {
  seat: 'a1'.repeat(32),
  person: 'ada',
  signingKey: ADA.publicKey,
  wrappingKey: 'b1'.repeat(32),
  role: 'admin',
  retired: null
};
const ROSTER = { store: 'company', kind: 'roster', id: 'roster' } as const;
const digestOf = (n: number) => n.toString(16).padStart(2, '0').repeat(32);
const SIGNATURE = '00'.repeat(64);

/* Each version given is anchored in the batch named, or waits to be anchored when `batch` is null. */
const aCompany = (rotatedIn: number, versions: readonly { version: number; batch: number | null }[]) => {
  const history = new Map<string, HeldVersion[]>();
  const waiting: ManifestEntry[] = [];
  for (const v of versions) {
    if (v.batch === null) {
      waiting.push({
        ...ROSTER,
        version: v.version,
        digest: digestOf(v.version),
        filedBy: { publicKey: ADA.publicKey, signature: SIGNATURE }
      });
      continue;
    }
    const key = recordKeyOf(ROSTER);
    history.set(key, [
      ...(history.get(key) ?? []),
      {
        version: v.version,
        digest: digestOf(v.version),
        filedBy: ADA.publicKey.toLowerCase(),
        batch: v.batch,
        dirVersion: 3
      }
    ]);
  }
  return aDirectoryAfterTheKeyChanged({
    company: ACC,
    seats: [ADA_SEAT],
    rotatedIn,
    asked: { records: new Set([recordKeyOf(ROSTER)]), kinds: new Set() },
    history,
    waiting
  });
};

const judged = (here: DirectoryHere, version: number, sealedAt?: number) =>
  judgeIn(here)(
    ADA.publicKey,
    ROSTER.kind,
    `${ROSTER.kind}:${ROSTER.id}`,
    { ...ROSTER, version, digest: digestOf(version) },
    false,
    sealedAt
  );

describe('a record sealed under an older company key than the one in force at its batch', () => {
  it('is refused when its batch came after the change of the key was anchored', async () => {
    const here = await aCompany(2, [
      { version: 1, batch: 0 },
      { version: 2, batch: 3 }
    ]);
    /* RED WHEN: a record sealed under the key a removed signer holds, entered after the change of the key, is believed. */
    expect(judged(here, 2, 0)).toMatch(
      /sealed under a key of the company older than the one in force when it was entered/u
    );
    /* The control: the same record sealed under the key in force is believed. */
    expect(judged(here, 2, 1)).toBeNull();
    /* RED WHEN: a record sealed and anchored before the change of the key is refused once the key changes. */
    expect(judged(here, 1, 0)).toBeNull();
  });

  it('is named in a log by the code of its reason alone, as is a record no filer signed', async () => {
    const here = await aCompany(2, [
      { version: 1, batch: 0 },
      { version: 2, batch: 3 }
    ]);
    /* RED WHEN: a roster refused for being sealed under an older key is logged under another code, or under its sentence. */
    expect(filingRefusalCodeOf(judged(here, 2, 0)!)).toBe('sealed-under-an-older-key');
    const unsigned = judgeIn(here)(
      null,
      ROSTER.kind,
      `${ROSTER.kind}:${ROSTER.id}`,
      { ...ROSTER, version: 2, digest: digestOf(2) },
      false,
      1
    );
    /* RED WHEN: a record that carries no filer's signature is logged under another code. */
    expect(filingRefusalCodeOf(unsigned!)).toBe('no-signature');
    /* RED WHEN: a reason this does not know is given a code it is not. */
    expect(filingRefusalCodeOf('a sentence nothing here says')).toBe('other');
  });

  it('is believed in the very batch that anchored the change, since it was sealed before it', async () => {
    const here = await aCompany(3, [{ version: 2, batch: 3 }]);
    /* RED WHEN: the change of the key counts against records anchored in its own batch. */
    expect(judged(here, 2, 0)).toBeNull();
  });

  it('is refused while waiting to be anchored when a change of the key is already anchored', async () => {
    const here = await aCompany(2, [{ version: 2, batch: null }]);
    /* RED WHEN: a record not yet anchored, sealed under a key older than the newest anchored change, is believed. */
    expect(judged(here, 2, 0)).toMatch(/older than the one in force/u);
    expect(judged(here, 2, 1)).toBeNull();
  });

  /* Proposals listed for the company, each entered in batch 3, after the change of the key anchored in batch 2. */
  const proposal = (id: string, keyEpoch: number) => aSealedProposal(ACC, id, keyEpoch, ADA.publicKey);
  const listing = async (proposals: ReturnType<typeof proposal>[], served = proposals) => {
    const here = await aCompany(2, []);
    const at: DirectoryHere = {
      ...here,
      records: {
        ...here.records,
        asked: { records: new Set(), kinds: new Set(['proposal:proposal:']) },
        history: new Map(
          proposals.map((p) => [
            recordKeyOf({ store: 'proposal', kind: 'proposal', id: p.id }),
            [
              {
                version: 1,
                digest: proposalEntry(ACC, p).digest,
                filedBy: ADA.publicKey.toLowerCase(),
                batch: 3,
                dirVersion: 3
              }
            ]
          ])
        )
      }
    };
    return () => listedHere(at, 'proposal', served, 'proposal');
  };

  it('is left out of a list of proposals, each other one listed, and refused for itself alone, to be raised again', async () => {
    const honest = proposal('prop_good', 1);
    const stale = proposal('prop_stale', 0);
    const listed = (await listing([honest, stale]))();
    /* RED WHEN: one proposal sealed under an older key than the one in force at its batch refuses the company's whole list. */
    expect(listed.map((p) => p.id)).toEqual(['prop_good']);
    /* RED WHEN: the proposal left out is not said for itself, or is said to be filed again, which a proposal never is. */
    expect(listed.leftOut.get('prop_stale')).toMatch(/older than the one in force.*raises it again/su);
    expect(listed.leftOut.get('prop_stale')).not.toMatch(/files? it again/u);
    expect(() => refusedForItsKey(listed, 'prop_stale', 'proposal')).toThrow(RecordSealedUnderAnOlderKey);
    expect(refusedForItsKey(listed, 'prop_good', 'proposal')).toBeUndefined();
  });

  it('is refused by name when a device looks for it alone, as the run or the proposal it is, never as one the company does not hold', async () => {
    const stale = proposal('prop_stale', 0);
    const here = async (store: 'run' | 'proposal', id: string, digest: string) => {
      const base = await aCompany(2, []);
      return {
        ...base,
        records: {
          ...base.records,
          asked: { records: new Set<string>(), kinds: new Set([`${store}:${store}:`]) },
          history: new Map([
            [
              recordKeyOf({ store, kind: store, id }),
              [{ version: 1, digest, filedBy: ADA.publicKey.toLowerCase(), batch: 3, dirVersion: 3 }]
            ]
          ])
        }
      };
    };
    const run = aSealedRun(ACC, 'run_stale', 'prop_stale', ADA.publicKey);
    const runs = recordsServing({
      runs: async () => [run],
      directory: async () => here('run', 'run_stale', runEntry(ACC, run, 1).digest)
    });
    /* RED WHEN: a run looked for alone and left out for its key is said to be one the company's records do not hold. */
    await expect(keptRunHere(runs, ACC, 'run_stale', '00'.repeat(32))).rejects.toThrow(RecordSealedUnderAnOlderKey);
    await expect(runRebuiltHere(runs, ACC, 'prop_stale', '00'.repeat(32))).rejects.toThrow(RecordSealedUnderAnOlderKey);
    const proposals = {
      directory: async () => here('proposal', 'prop_stale', proposalEntry(ACC, stale).digest)
    };
    /* RED WHEN: the list of proposals a payment is made from drops what it left out, so the one looked for reads as never held. */
    const listed = await proposalsListedHere({
      ...proposals,
      proposals: async () => [stale],
      roundsOnChain: async () => ({})
    });
    expect(() => refusedForItsKey(listed, 'prop_stale', 'proposal')).toThrow(RecordSealedUnderAnOlderKey);
    /* RED WHEN: a proposal opened to be approved and left out for its key is said to be withdrawn or never held. */
    await expect(
      openTheRoundHere({ sealedProposals: async () => [stale] }, ACC, 'prop_stale', '00'.repeat(32), false, proposals)
    ).rejects.toThrow(/proposal \(prop_stale\) is not believed.*raises it again/su);
  });

  it('still refuses the whole list for a proposal served as other bytes than the records name', async () => {
    const honest = proposal('prop_good', 1);
    const changed = { ...proposal('prop_other', 1), digest: 'ab'.repeat(32) };
    /* RED WHEN: a proposal the service served as other bytes is left out quietly instead of refusing the list. */
    expect(await listing([honest, proposal('prop_other', 1)], [honest, changed])).toThrow(
      /other bytes than the company's records name/u
    );
  });

  it("is held to it only for a record sealed under the company's key, never a spending policy sealed to each reader", async () => {
    const asked: { kind: string; sealedAt: number | undefined }[] = [];
    const filed = (kind: 'roster' | 'spending-policy', id: string) =>
      signCompanyFiling(
        {
          company: ACC,
          kind,
          id,
          version: 1,
          keyEpoch: 0,
          sealed: { iv: '11'.repeat(12), tag: '22'.repeat(16), body: '33' },
          wrapped:
            kind === 'roster'
              ? []
              : [
                  {
                    signerId: 'ada',
                    wrapped: {
                      ephemeral: '44'.repeat(32),
                      iv: '55'.repeat(12),
                      tag: '66'.repeat(16),
                      body: '77'.repeat(32)
                    }
                  }
                ]
        },
        ADA.secret
      );
    const store = new HttpCompanyRecordStore(
      ACC,
      storeReachOver(
        readRoutesOverSend(
          async (path) => {
            const kind = path.includes('roster') ? 'roster' : 'spending-policy';
            const id = kind === 'roster' ? 'roster' : 'pol_1';
            return { status: 200, body: { kind, id, filed: toCompanyWire(filed(kind, id)) } };
          },
          { directory: 'empty', newest: 'none-entered' }
        ),
        ACC
      ),
      ADA.secret,
      async () => aJudgeNoting(asked)
    );
    await store.get('roster', 'roster');
    await store.get('spending-policy', 'pol_1');
    /* RED WHEN: a roster is judged without the epoch it names, or a spending policy's version is held to the key in force. */
    expect(asked).toEqual([
      { kind: 'roster', sealedAt: 0 },
      { kind: 'spending-policy', sealedAt: undefined }
    ]);
  });
});
