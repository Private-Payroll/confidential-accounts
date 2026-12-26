/** Spending policies sealed again and filed as one batch through a step's view: checked once, sent in order, each with its entry. */
import { newSigningKeypair, newWrappingKeypair } from 'vaults-core/core/crypto.js';
import { signedWithItsEntry } from 'vaults-core/midnight/record-manifest.js';
import { type SealedCompanyRecord, toCompanyWire } from 'vaults-core/midnight/sealed-record-wire.js';
import { sealSpendingPolicy } from 'vaults-core/midnight/spending-policy-record.js';
import { VaultPoolVersionAlreadyFiled } from 'vaults-core/midnight/vault-pool.js';
import { TEST_TOKEN } from 'vaults-core/testing/assets.js';
import { beforeEach, describe, expect, it } from 'vitest';

import { companyViewFor, viewHeldOver } from './company-view.js';
import { CompanyChangedMeanwhile } from './company-view-probe.js';
import { filedTogetherThrough } from './policies-filed-together.js';
import { enteredOnThisPage, letGoOfEntered } from './record-entered-here.js';
import { type ServiceCall, serviceSource } from './records-source.js';
import type { FreshJudge } from './sealed-store-reach.js';
import { takenOrThrown } from './service-asks.js';

const COMPANY = 'acc_batch';
const POLICIES = ['a1', 'b2', 'c3'].map((p) => p.repeat(32));
const SIGNING = newSigningKeypair();
const ANOTHER_SEAT = newSigningKeypair();
const READERS = [{ id: 'aa'.repeat(32), wrappingPublicKey: newWrappingKeypair().publicKey }];
const believeAll: FreshJudge = async () => () => null;

/** A stand-in taken as the type a door asks for: it holds only what these tests read of it. */
const stoodIn = <T>(x: unknown): T => {
  const asAsked = (_x: unknown): _x is T => true;
  if (!asAsked(x)) throw new Error('never');
  return x;
};
const whyRejected = (s: PromiseSettledResult<unknown> | undefined): unknown =>
  s?.status === 'rejected' ? s.reason : null;
const TERMS = {
  bands: ['10', '20', '30', '40'].map((ceiling) => ({ ceiling, approvals: '1' })),
  periodLimit: '100',
  periodStart: '0',
  periodLength: '60'
};
const versionOf = (id: string): SealedCompanyRecord =>
  sealSpendingPolicy({
    company: COMPANY,
    id,
    version: 1,
    keyEpoch: 0,
    secrets: {
      vault: 'fa'.repeat(32),
      asset: TEST_TOKEN,
      opening: stoodIn({ terms: TERMS, blinding: '0b'.repeat(32) })
    },
    signers: READERS
  });

/*
 * The company's service: each version filed, except a policy in `refusing`, refused, and one in `takenBy`, told taken and
 * holding another seat's filing; each request kept in `asked`.
 */
const service =
  (refusing: Set<string>, asked: string[], takenBy = new Map<string, SealedCompanyRecord>()): ServiceCall =>
  async (path, init) => {
    const method = init?.method ?? 'GET';
    const body =
      init?.body === undefined
        ? undefined
        : stoodIn<{ records?: { id?: string }[]; digest?: string }>(JSON.parse(String(init.body)));
    asked.push(`${method} ${path.split('?')[0]}`);
    if (method === 'PUT') {
      const id = /\/records\/spending-policy\/([^/]+)\//u.exec(path)![1]!;
      if (refusing.has(id))
        return takenOrThrown({
          status: 409,
          body: { refused: 'not-filed', version: 1, why: 'refused here', error: 'refused' }
        });
      if (takenBy.has(id))
        return takenOrThrown({ status: 409, body: { refused: 'version-already-filed', version: 1, error: 'taken' } });
      return { filed: true, version: 1, digest: body!.digest };
    }
    if (path.endsWith('/directory')) return { filings: [] };
    if (path.endsWith('/manifest/newest')) return { versions: (body?.records ?? []).map(() => 0) };
    if (path.endsWith('/records/read')) {
      return {
        records: (body?.records ?? []).map((r) => {
          const theirs = takenBy.get(String(r.id));
          return {
            versions: theirs === undefined ? [] : [toCompanyWire(signedWithItsEntry(theirs, ANOTHER_SEAT.secret))]
          };
        })
      };
    }
    return {};
  };

/** A step's view over `call`, opened again after a write it refused, whose holders are read through `holders`. */
const stepOver = (call: ServiceCall, holders: Parameters<typeof companyViewFor>[1]['holders']) =>
  viewHeldOver((from) =>
    companyViewFor(
      serviceSource(call, COMPANY),
      {
        holders,
        onChain: async () => stoodIn({ landed: [], now: { approvals: 1 } }),
        builder: { anchorHeads: async () => stoodIn({}) }
      },
      async () => stoodIn({}),
      from
    )
  );

const HOLDERS = {
  seats: ['a'],
  approvals: 1,
  adoptedVaults: [],
  threshold: 1,
  committee: [],
  vaultThresholds: [],
  policyBar: null
};

/** One version of each policy named, filed as one batch through `step`: each one's outcome. */
const batchOf = (step: ReturnType<typeof stepOver>, ids: readonly string[]) =>
  filedTogetherThrough(COMPANY, step, SIGNING.secret, believeAll)(ids.map(versionOf));

/** The policy each entry this page keeps names: what it filed and the anchor does not hold yet. */
const keptHere = (): string[] => enteredOnThisPage(COMPANY).map((e) => e.id);
beforeEach(() => letGoOfEntered(COMPANY, () => true));

describe('spending policies sealed again, filed as one batch', () => {
  /* RED WHEN: each version of the batch is checked and sent on its own, or its entry is sent in a request of its own. */
  it('checks once, files each in order and enters each with it, reading for the check what a batch of one reads', async () => {
    const asked: string[] = [];
    let holdersRead = 0;
    const sent = await batchOf(
      stepOver(service(new Set(), asked), async () => {
        holdersRead++;
        return HOLDERS;
      }),
      POLICIES
    );
    expect(sent.map((s) => s.status)).toEqual(['fulfilled', 'fulfilled', 'fulfilled']);
    expect(asked.filter((a) => a.startsWith('PUT'))).toEqual(
      POLICIES.map((id) => `PUT /api/accounts/${COMPANY}/records/spending-policy/${id}/1`)
    );
    expect(asked.filter((a) => a.endsWith('/manifest/entries'))).toEqual([]);
    expect(keptHere()).toEqual(POLICIES);
    const one: string[] = [];
    let oneRead = 0;
    await batchOf(
      stepOver(service(new Set(), one), async () => {
        oneRead++;
        return HOLDERS;
      }),
      POLICIES.slice(0, 1)
    );
    expect(holdersRead).toBe(oneRead);
    expect(asked.filter((a) => !a.startsWith('PUT')).length).toBe(one.filter((a) => !a.startsWith('PUT')).length);
  });

  /* RED WHEN: a batch stopped part way loses what landed before the stop, sends the versions after it, or says them filed. */
  it('files what landed before a refused version, answers it and those after it as not filed, and the next batch files them', async () => {
    const asked: string[] = [];
    const refusing = new Set([POLICIES[1]!]);
    const step = stepOver(service(refusing, asked), async () => HOLDERS);
    const sent = await batchOf(step, POLICIES);
    expect(sent.map((s) => s.status)).toEqual(['fulfilled', 'rejected', 'rejected']);
    expect(String(whyRejected(sent[1]))).toMatch(/was refused and not filed/u);
    expect(String(whyRejected(sent[2]))).toMatch(/was not sent, so it is not filed/u);
    expect(asked.filter((a) => a.startsWith('PUT')).length).toBe(2);
    expect(keptHere()).toEqual([POLICIES[0]]);

    refusing.clear();
    asked.length = 0;
    const again = await batchOf(step, POLICIES.slice(1));
    expect(again.map((s) => s.status)).toEqual(['fulfilled', 'fulfilled']);
    expect(asked.filter((a) => a.startsWith('PUT')).length).toBe(2);
  });

  /* RED WHEN: a version another seat filed first is taken for this seat's own, or entered as filed by it. */
  it('answers a version another seat filed first as theirs, enters only what this seat filed, and sends nothing after it', async () => {
    const asked: string[] = [];
    const step = stepOver(
      service(new Set(), asked, new Map([[POLICIES[1]!, versionOf(POLICIES[1]!)]])),
      async () => HOLDERS
    );
    const sent = await batchOf(step, POLICIES);
    expect(sent.map((s) => s.status)).toEqual(['fulfilled', 'rejected', 'rejected']);
    expect(whyRejected(sent[1])).toBeInstanceOf(VaultPoolVersionAlreadyFiled);
    expect(asked.filter((a) => a.startsWith('PUT')).length).toBe(2);
    expect(keptHere()).toEqual([POLICIES[0]]);
  });

  /* RED WHEN: another seat's change found by the check before the batch still lets a version of it out. */
  it("sends nothing when the check before the batch finds another seat's change", async () => {
    const asked: string[] = [];
    let holders = HOLDERS;
    const step = stepOver(service(new Set(), asked), async () => holders);
    await step.current().records([{ kind: 'spending-policy', id: POLICIES[0]! }]);
    holders = { ...HOLDERS, seats: ['a', 'b'] };
    const sent = await batchOf(step, POLICIES);
    expect(sent.map((s) => s.status)).toEqual(['rejected', 'rejected', 'rejected']);
    for (const s of sent) expect(whyRejected(s)).toBeInstanceOf(CompanyChangedMeanwhile);
    expect(asked.filter((a) => a.startsWith('PUT') || a.endsWith('/manifest/entries'))).toEqual([]);
  });
});
