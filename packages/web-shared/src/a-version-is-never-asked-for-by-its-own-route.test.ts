/**
 * **A STORE READS A RECORD'S VERSIONS THROUGH THE COMPANY'S VIEW, NEVER BY THE ROUTE THAT GIVES ONE VERSION:** no request
 * a page's reads send is a GET of a single version; a version is taken from the list of every version.
 */
import { newSigningKeypair, newWrappingKeypair } from 'vaults-core/core/crypto.js';
import { companyWirePaths, type SealedCompanyRecord, wirePaths } from 'vaults-core/midnight/sealed-record-wire.js';
import { sealPool } from 'vaults-core/midnight/vault-pool.js';
import { bodyField, bodyList } from 'vaults-core/testing/answer-body.js';
import { describe, expect, it } from 'vitest';

import { companyViewFor, viewHeldOver } from './company-view.js';
import { aViewDoors, believeAll, NO_NOTES, noHeldRead } from './company-view.test-support.js';
import { HttpCompanyRecordStore } from './http-company-record-store.js';
import { HttpSealedPoolStore } from './http-sealed-pool-store.js';
import { type ServiceCall, serviceSource } from './records-source.js';
import { readsJoinedIn } from './sealed-store-reach.js';
import { takenOrThrown } from './service-asks.js';

const COMPANY = 'acc_one_version';
const VAULT = 'ab'.repeat(32);
const SIGNING = newSigningKeypair();
const READERS = [{ id: 'aa'.repeat(32), wrappingPublicKey: newWrappingKeypair().publicKey }];

/* The shapes of the two routes that give one version of a record: a company's record's, and a vault's. */
const ONE_VERSION = [
  new RegExp(
    `^${companyWirePaths.one(COMPANY, 'vendor', 'v1', 1).replace('/vendor/v1/1', '/[^/]+/[^/]+/[0-9]+')}$`,
    'u'
  ),
  new RegExp(
    `^${wirePaths.one(COMPANY, VAULT, 'pool', 1).replace(`/${VAULT}/`, '/[^/]+/').replace('/pool/1', '/[^/]+/[0-9]+')}$`,
    'u'
  )
];

/** The company's service as a step's view reaches it, every request kept in `log`: reads answer nothing filed, a filing is told taken. */
const loggingService =
  (log: string[]): ServiceCall =>
  async (path, init) => {
    const method = init?.method ?? 'GET';
    const body: unknown = init?.body === undefined ? undefined : JSON.parse(String(init.body));
    const records = (): unknown[] => (body === undefined ? [] : bodyList(body, 'records'));
    log.push(`${method} ${path.split('?')[0]}`);
    if (method === 'PUT')
      return takenOrThrown({ status: 409, body: { refused: 'version-already-filed', version: 1, error: 'taken' } });
    if (path.endsWith('/directory')) return { filings: [] };
    if (path.endsWith('/manifest/newest')) return { versions: records().map(() => 0) };
    if (path.endsWith('/vault-records/read')) {
      return {
        records: records().map((r) =>
          bodyField(r, 'every') === true
            ? { record: bodyField(r, 'record'), versions: [] }
            : { record: bodyField(r, 'record'), filed: null }
        )
      };
    }
    if (path.endsWith('/records/read')) {
      return {
        records: records().map((r) =>
          bodyField(r, 'every') === true
            ? { kind: bodyField(r, 'kind'), id: bodyField(r, 'id'), versions: [] }
            : { kind: bodyField(r, 'kind'), id: bodyField(r, 'id'), filed: null }
        )
      };
    }
    return {};
  };

/** The stores over a step's view of the company, opened again after a write it refused, as every step holds one. */
const storesOver = (call: ServiceCall) => {
  const holders = {
    seats: ['a'],
    approvals: 1,
    adoptedVaults: [VAULT],
    threshold: 1,
    committee: [],
    vaultThresholds: [],
    policyBar: null
  };
  const held = viewHeldOver((from) =>
    companyViewFor(
      serviceSource(call, COMPANY),
      aViewDoors(async () => holders),
      noHeldRead,
      from
    )
  );
  const joined = readsJoinedIn(held);
  return {
    company: new HttpCompanyRecordStore(COMPANY, joined, SIGNING.secret, believeAll),
    pool: new HttpSealedPoolStore('pool', joined, SIGNING.secret, believeAll)
  };
};

const vendor: SealedCompanyRecord = {
  company: COMPANY,
  kind: 'vendor',
  id: 'v1',
  version: 1,
  keyEpoch: 0,
  wrapped: [],
  sealed: { iv: '11'.repeat(12), tag: '22'.repeat(16), body: '33' }
};

/** Every request in `log` that asks for a single version of a record. */
const asksForOneVersion = (log: readonly string[]): string[] =>
  log.filter((line) => line.startsWith('GET ') && ONE_VERSION.some((shape) => shape.test(line.slice('GET '.length))));

describe("a store reads versions through the company's view, and never by the route of one version", () => {
  it('finds the route of one version in a request log, and no other read', () => {
    /* RED WHEN: this check no longer knows the route that gives one version, so it would pass whatever the stores asked. */
    expect(asksForOneVersion([`GET ${companyWirePaths.one(COMPANY, 'vendor', 'v1', 3)}`])).toHaveLength(1);
    expect(asksForOneVersion([`GET ${wirePaths.one(COMPANY, VAULT, 'pool', 2)}`])).toHaveLength(1);
    expect(
      asksForOneVersion([
        `GET ${companyWirePaths.newest(COMPANY, 'vendor', 'v1')}`,
        `GET ${companyWirePaths.versions(COMPANY, 'vendor', 'v1')}`,
        `GET ${wirePaths.newest(COMPANY, VAULT, 'pool')}`,
        `GET ${wirePaths.versions(COMPANY, VAULT, 'pool')}`,
        `PUT ${companyWirePaths.one(COMPANY, 'vendor', 'v1', 1)}`,
        `POST /api/accounts/${COMPANY}/records/read`
      ])
    ).toEqual([]);
  });

  it("reads a company's record, its list, one version of it and a version told taken without asking for one version", async () => {
    const log: string[] = [];
    const { company } = storesOver(loggingService(log));
    await company.get('vendor', 'v1');
    await company.versions('vendor', 'v1');
    await company.at('vendor', 'v1', 1);
    await company.put(vendor).catch(() => undefined);
    /* RED WHEN: the store asks the service for a single version of a company's record: a request log of one read answers it from its own list. */
    const filing = log.indexOf(`PUT ${companyWirePaths.one(COMPANY, 'vendor', 'v1', 1)}`);
    expect(filing, 'the filing was never sent').toBeGreaterThan(-1);
    expect(
      log.slice(filing).filter((l) => l === `POST /api/accounts/${COMPANY}/records/read`),
      'the taken version was not read back'
    ).toHaveLength(1);
    expect(log.filter((l) => l === `POST /api/accounts/${COMPANY}/records/read`).length).toBeGreaterThanOrEqual(3);
    expect(asksForOneVersion(log)).toEqual([]);
  });

  it("reads a vault's pool, its list and a version told taken without asking for one version", async () => {
    const log: string[] = [];
    const { pool } = storesOver(loggingService(log));
    await pool.get(VAULT);
    await pool.versions(VAULT);
    await pool.put(VAULT, sealPool(VAULT, NO_NOTES, READERS, 1, 'pool')).catch(() => undefined);
    /* RED WHEN: the store asks the service for a single version of a vault's record, in a read, a list or the read back of a taken version. */
    const filing = log.findIndex((l) => l.startsWith('PUT '));
    expect(filing, 'the filing was never sent').toBeGreaterThan(-1);
    expect(
      log.slice(filing).filter((l) => l === `POST /api/accounts/${COMPANY}/vault-records/read`),
      'the taken version was not read back'
    ).toHaveLength(1);
    expect(log.filter((l) => l === `POST /api/accounts/${COMPANY}/vault-records/read`).length).toBeGreaterThanOrEqual(
      3
    );
    expect(asksForOneVersion(log)).toEqual([]);
  });
});
