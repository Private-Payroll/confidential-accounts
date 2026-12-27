/**
 * The page's store and the server's route, talking over real HTTP behind a stand-in for the sign-in.
 * The pool and both journals run over it unchanged: a lost race is retried by name, every filing is signed and checked.
 */
import { readFileSync } from 'node:fs';

import express from 'express';
import { type Hex, newSigningKeypair, newWrappingKeypair } from 'vaults-core/core/crypto.js';
import { startNonceSecret } from 'vaults-core/midnight/company-nonce-secret.js';
import { type ManifestEntryBody, signManifestEntry, vaultRecordEntry } from 'vaults-core/midnight/record-manifest.js';
import {
  signFiling,
  toWire,
  type VaultRecordsUnder,
  type WireRecord
} from 'vaults-core/midnight/sealed-record-wire.js';
import { FILING_REFUSAL } from 'vaults-core/midnight/seat-directory.js';
import { DepositJournalInStore, PaymentJournalInStore } from 'vaults-core/midnight/vault-journal.js';
import {
  MemorySealedPoolStore,
  SealedNotePool,
  sealedOf,
  type SealedPool,
  type SealedPoolStore,
  sealPool,
  VaultPoolVersionAlreadyFiled,
  VaultRecordRefused
} from 'vaults-core/midnight/vault-pool.js';
import { aSealedAccount } from 'vaults-core/testing/a-sealed-account-of-members.js';
import { aSeat, readerOf } from 'vaults-core/testing/a-seat-that-opens-its-own-copy.js';
import { bodyField } from 'vaults-core/testing/answer-body.js';
import { portOf } from 'vaults-core/testing/port-of.js';
import { readEachOf } from 'vaults-core/testing/vault-records-kept-in-memory.js';
import { HttpSealedPoolStore } from 'vaults-web-shared/http-sealed-pool-store.js';
import type { InvitationSend as WireSend } from 'vaults-web-shared/invitation-refusals.js';
import type { FilingJudge, FreshJudge } from 'vaults-web-shared/sealed-store-reach.js';
import { FilingNotBelieved } from 'vaults-web-shared/sealed-store-refusals.js';
import { serviceAnswered } from 'vaults-web-shared/service-transport.js';
import { readRoutesOverSend } from 'vaults-web-shared/testing/service-routes-in-memory.js';
import { manifestKept, storeReachOver } from 'vaults-web-shared/testing/writes-over-a-send.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { aDatabaseForThisFile } from '../testing/fresh-store.js';
import { aCompanyMade } from '../testing/scopes-through-their-checks.js';
import { signedInByTheTestHeader } from '../testing/signed-in-here.js';
import { companyCheck } from './readers-route.js';
import { type MayTouchVaultRecords, VAULT_RECORD_BODY_LIMIT, vaultRecordsRoutes } from './vault-records-route.js';

const VAULT = 'ab'.repeat(32);
const THEIRS = 'cd'.repeat(32);
const GBP = 'aa'.repeat(32);

let base = '';
let server: ReturnType<express.Express['listen']>;
let stores: Record<WireRecord, MemorySealedPoolStore>;
/** The entries each filing the store kept was handed with. */
const filedWith: ManifestEntryBody[][] = [];
let loseNext = 0;
let refuseNext: string | null = null;
const asked: { person: string; vault: string; record: WireRecord; act: string; filer?: Hex }[] = [];

const CO = 'acc_vaults';
const db = aDatabaseForThisFile();
const ADA = newSigningKeypair();
const BOB = newSigningKeypair();
const sendAs =
  (person: string | null): WireSend =>
  async (path, init) => {
    const r = await fetch(base + path, {
      method: init.method,
      ...(init.body === undefined ? {} : { body: init.body }),
      headers: { 'content-type': 'application/json', ...(person ? { 'x-test-person': person } : {}) }
    });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  };

const signer = newWrappingKeypair();
/* The seat a nonce secret is sealed to: the server stores and relays the record whoever it is sealed to. */
const SEAT = aSeat(1);
const signers = async () => [{ id: 'ada', wrappingPublicKey: signer.publicKey }];
/** An empty version of `record` another writer filed first; a nonce secret is a first one, made as its module makes it. */
const anotherWritersVersion = async (v: string, record: WireRecord, version: number): Promise<SealedPool> =>
  record === 'nonce-secret'
    ? startNonceSecret(v, [readerOf(SEAT)])
    : record === 'payment-journal'
      ? sealPool(v, { attempts: [] }, await signers(), version, record)
      : sealPool(v, { notes: [] }, await signers(), version, record);
const opener = { id: 'ada', wrappingSecret: signer.secret };

/*
 * Who may file, as the server answers it from the seat directory: the key Ada's own seat entry names, in her session.
 * The directory's own answer is `seat-directory.test.ts`'s; here it is a table of one entry.
 */
const entryKeyOf: Record<string, Hex> = { ada: ADA.publicKey };
const mayTouch: MayTouchVaultRecords = async (_scope, person, vault, records, act, filer) => {
  for (const record of records) asked.push({ person, vault, record, act, ...(filer === undefined ? {} : { filer }) });
  return person === 'ada' && vault === VAULT && (act === 'read' || filer === entryKeyOf[person]);
};
/* What the device believes: Ada's seat, seated now; any other key is no entry. The device's own check is `seat-directory.ts`'s. */
const judgeBelieving =
  (...keys: Hex[]): FreshJudge =>
  async () =>
    ((filer) => {
      if (filer === null) return 'it carries no valid signature for this record';
      return keys.includes(filer) ? null : FILING_REFUSAL['no-entry'];
    }) as FilingJudge;
const roster = judgeBelieving(ADA.publicKey);
/* The device's view reads this server's vault records in one request; no manifest or directory route is mounted here: what a store enters is kept beside it, and the company holds no filing. */
const served = (person: string | null): WireSend =>
  readRoutesOverSend(sendAs(person), { joined: true, directory: 'empty', newest: 'none-entered' });
const pageStore = (record: WireRecord, send: WireSend, key: Hex = ADA.secret) =>
  new HttpSealedPoolStore(record, storeReachOver(send, CO, manifestKept().manifest), key, roster);

beforeAll(async () => {
  stores = {
    pool: new MemorySealedPoolStore(),
    'deposit-journal': new MemorySealedPoolStore(),
    'payment-journal': new MemorySealedPoolStore(),
    'nonce-secret': new MemorySealedPoolStore()
  };
  /*
   * A lost race, as a real store loses one: another writer's version is filed
   * first, and then this one is refused.
   */
  const racy = (inner: MemorySealedPoolStore, record: WireRecord): SealedPoolStore => ({
    get: (v) => inner.get(v),
    versions: (v) => inner.versions(v),
    at: (v, n) => inner.at(v, n),
    put: async (v, rec) => {
      if (loseNext > 0) {
        loseNext -= 1;
        await inner.put(v, signFiling(record, await anotherWritersVersion(v, record, rec.version), ADA.secret));
        throw new VaultPoolVersionAlreadyFiled(v, rec.version);
      }
      if (refuseNext !== null) {
        const why = refuseNext;
        refuseNext = null;
        throw new VaultRecordRefused(why);
      }
      return inner.put(v, rec);
    }
  });
  await aCompanyMade(db().store, aSealedAccount(CO, ['ada', 'bob']));
  const app = express();
  app.use(express.json({ limit: VAULT_RECORD_BODY_LIMIT }));
  app.use(
    '/api/accounts/:id',
    signedInByTheTestHeader(() => db().sql),
    companyCheck
  );
  const readEach = readEachOf((r) => stores[r]);
  const file: VaultRecordsUnder['file'] = async (r, v, rec, entries) => {
    const newest = await stores[r].get(v);
    if (newest?.version !== rec.version || newest.filedBy?.signature !== rec.filedBy?.signature)
      await racy(stores[r], r).put(v, rec);
    filedWith.push(entries.map(({ filedBy: _signed, ...body }) => body));
  };
  app.use(
    vaultRecordsRoutes({ records: { under: () => ({ of: (r) => racy(stores[r], r), file, readEach }) }, mayTouch })
  );
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => resolve());
  });
  base = `http://127.0.0.1:${portOf(server)}`;
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

describe("a vault's sealed records, from the page to the server and back", () => {
  it('A POOL AND BOTH JOURNALS RUN OVER IT UNCHANGED, every version filed signed by the signer who filed it', async () => {
    const pool = new SealedNotePool(
      pageStore('pool', served('ada')),
      { signerId: 'ada', wrappingSecret: signer.secret },
      signers
    );
    await pool.create(VAULT, { notes: [] });
    const journal = new DepositJournalInStore(pageStore('deposit-journal', served('ada')), VAULT, opener, signers);
    const filedLine = await journal.file(VAULT, { nonce: '5a'.repeat(32), token: GBP, value: 500n }, 't');
    expect(
      asked.filter((a) => a.act === 'file').every((a) => a.filer === ADA.publicKey),
      'RED WHEN: the answer about who may file is not told whose signature the filing carries'
    ).toBe(true);
    expect(
      (await stores['deposit-journal'].versions(VAULT))[0]!.sealed.filedBy?.publicKey,
      'RED WHEN: the store keeps a filing without who signed it'
    ).toBe(ADA.publicKey);
    const read = await pool.load(VAULT);
    await pool.save(VAULT, { notes: [{ ...filedLine.coin }] }, read.readAt);
    expect((await pool.load(VAULT)).notes.map((n) => n.value)).toEqual([500n]);
    expect(
      (await stores.pool.versions(VAULT)).map((v) => v.version),
      'RED WHEN: the server did not file what the page sent'
    ).toEqual([1, 2]);

    const listed = await pageStore('pool', served('ada')).versions(VAULT);
    expect(listed.map((v) => v.version)).toEqual([1, 2]);
    expect(listed[1]!.sealed, 'RED WHEN: the bytes read back are not the bytes filed').toEqual(
      (await stores.pool.versions(VAULT))[1]!.sealed
    );
  });

  it('A VERSION ANOTHER WRITER FILED FIRST COMES BACK BY NAME, so the journal files the next one', async () => {
    const payments = new PaymentJournalInStore(pageStore('payment-journal', served('ada')), VAULT, opener, signers);
    loseNext = 1;
    await payments.record(VAULT, {
      spent: { nonce: '01'.repeat(32), token: GBP, value: 9n },
      amount: 1n,
      attemptedAt: 'x'
    });
    expect(loseNext).toBe(0);
    const store = pageStore('deposit-journal', served('ada'));
    const before = (await store.versions(VAULT)).length;
    loseNext = 1;
    const journal = new DepositJournalInStore(store, VAULT, opener, signers);
    await journal.file(VAULT, { nonce: '5b'.repeat(32), token: GBP, value: 700n }, 'y');
    expect(
      (await store.versions(VAULT)).length,
      "RED WHEN: a 409 is not VaultPoolVersionAlreadyFiled by name, so the line is not filed again at the version after the other writer's"
    ).toBe(before + 2);
    const direct = pageStore('deposit-journal', served('ada'));
    const taken = sealPool(VAULT, { notes: [] }, await signers(), before + 1, 'deposit-journal');
    await expect(
      direct.put(VAULT, taken),
      'RED WHEN: filing a taken version is anything but the named refusal'
    ).rejects.toBeInstanceOf(VaultPoolVersionAlreadyFiled);
    await expect(
      direct.put(VAULT, sealPool(VAULT, { notes: [] }, await signers(), before + 5, 'deposit-journal')),
      'RED WHEN: a gap is filed, or reported as anything but a refusal'
    ).rejects.toThrow(/was not filed: the next version of this record is \d+, so nothing has been written/);
  });

  it('A FILING IS TAKEN ONLY WITH ITS ENTRY, AND THE SAME ONE SENT AGAIN AFTER A LOST ANSWER IS ONE FILING', async () => {
    const before = (await stores.pool.versions(VAULT)).length;
    const rec = signFiling('pool', sealPool(VAULT, { notes: [] }, await signers(), before + 1), ADA.secret);
    const at = `/api/accounts/${CO}/vaults/${VAULT}/records/pool/${before + 1}`;
    const put = (more: object) =>
      sendAs('ada')(at, { method: 'PUT', body: JSON.stringify({ ...toWire('pool', rec), ...more }) });
    const alone = await put({});
    /* RED WHEN: a version is filed with no entry, so its vault stops until its filer comes back. */
    expect([alone.status, String(bodyField(alone.body, 'why'))]).toEqual([
      422,
      expect.stringMatching(/came without its entry in the company's records.*Reload the page and do it again/u)
    ]);
    expect((await stores.pool.versions(VAULT)).length).toBe(before);
    const entries = [signManifestEntry(CO, vaultRecordEntry('pool', rec), ADA.secret)];
    expect((await put({ entries })).status).toBe(201);
    /* RED WHEN: the same filing sent again is told another took its version, so what was filed is filed once more. */
    expect((await put({ entries })).status).toBe(201);
    expect((await stores.pool.versions(VAULT)).length).toBe(before + 1);
  });

  it('A FILING NOBODY SIGNED, OR SIGNED FOR ANOTHER RECORD, IS REFUSED BEFORE THE STORE IS ASKED', async () => {
    const before = (await stores.pool.versions(VAULT)).length;
    const rec = sealPool(VAULT, { notes: [] }, await signers(), before + 1);
    const at = `/api/accounts/${CO}/vaults/${VAULT}/records/pool/${before + 1}`;
    const unsigned = await sendAs('ada')(at, { method: 'PUT', body: JSON.stringify(toWire('pool', rec)) });
    expect(unsigned.status, "RED WHEN: anybody holding the signers' public keys can file a record that opens").toBe(
      403
    );
    expect(String(bodyField(unsigned.body, 'error'))).toMatch(/Sign the record with your signing key/);
    const forJournal = signFiling('deposit-journal', rec, ADA.secret);
    const moved = await sendAs('ada')(at, { method: 'PUT', body: JSON.stringify(toWire('pool', forJournal)) });
    expect(moved.status, 'RED WHEN: a signature over one record kind is accepted for another').toBe(403);
    const other = signFiling('pool', rec, ADA.secret);
    const tampered = { ...other, wrapped: [...other.wrapped, { ...other.wrapped[0]!, signerId: 'eve' }] };
    const changed = await sendAs('ada')(at, { method: 'PUT', body: JSON.stringify(toWire('pool', tampered)) });
    expect(changed.status, 'RED WHEN: a signed record can have a reader added after it was signed').toBe(403);
    expect((await stores.pool.versions(VAULT)).length).toBe(before);
  });

  it("A RECORD SIGNED BY A KEY THAT IS NOT THE FILER'S OWN SEAT KEY IS REFUSED BY THE SERVER, AND NOT BELIEVED BY THE DEVICE", async () => {
    /* The server reads the seat directory, so it can tell whose key this is: Ada's session, Bob's key. */
    const bobsDevice = pageStore('nonce-secret', served('ada'), BOB.secret);
    await expect(
      bobsDevice.put(VAULT, startNonceSecret(VAULT, [readerOf(SEAT)])),
      "RED WHEN: the server files a record signed by a key that is not the signed-in person's own seat key"
    ).rejects.toThrow(/refused and not filed \(403/);
    expect(
      await stores['nonce-secret'].versions(VAULT),
      'RED WHEN: anything of the refused filing is kept'
    ).toHaveLength(0);
    /* And a store that holds one anyway - a server that lies - is not believed by the device. */
    await stores['nonce-secret'].put(
      VAULT,
      signFiling('nonce-secret', startNonceSecret(VAULT, [readerOf(SEAT)]), BOB.secret)
    );
    await expect(
      pageStore('nonce-secret', served('ada')).get(VAULT),
      'RED WHEN: a well-formed record from a key no entry names is believed'
    ).rejects.toThrow(/no entry in the company's directory/);
    await expect(pageStore('nonce-secret', served('ada')).versions(VAULT)).rejects.toThrow(/not believed/);
    const unsigned: WireSend = async () => ({
      status: 200,
      body: { record: 'pool', filed: toWire('pool', sealPool(VAULT, { notes: [] }, await signers(), 1)) }
    });
    await expect(
      pageStore('pool', readRoutesOverSend(unsigned, { directory: 'empty', newest: 'none-entered' })).get(VAULT),
      'RED WHEN: an unsigned record a store hands back is believed'
    ).rejects.toThrow(/carries no valid signature/);
  });

  it('A RECORD WHOSE SIGNATURE DOES NOT VERIFY IS NOT BELIEVED, whatever key it names', async () => {
    const signed = signFiling('pool', sealPool(VAULT, { notes: [] }, await signers(), 1), ADA.secret);
    const forged = {
      ...signed,
      filedBy: {
        publicKey: ADA.publicKey,
        signature: signed.filedBy!.signature.replace(/^./u, (c) => (c === '0' ? '1' : '0'))
      }
    };
    const store: WireSend = async () => ({ status: 200, body: { record: 'pool', filed: toWire('pool', forged) } });
    await expect(
      pageStore('pool', readRoutesOverSend(store, { directory: 'empty', newest: 'none-entered' })).get(VAULT),
      'RED WHEN: the device believes the key a record names without checking the signature'
    ).rejects.toThrow(/carries no valid signature/);
    const moved = { ...signed, version: 1, sealed: sealPool(VAULT, { notes: [] }, await signers(), 1).sealed };
    const swapped: WireSend = async () => ({
      status: 200,
      body: { record: 'pool', versions: [toWire('pool', moved)] }
    });
    await expect(
      pageStore('pool', readRoutesOverSend(swapped, { directory: 'empty', newest: 'none-entered' })).versions(VAULT),
      'RED WHEN: a signature is believed over a body it does not cover'
    ).rejects.toThrow(/carries no valid signature/);
  });

  it('A VERSION FILED BY A SIGNER WHO HAS SINCE LEFT IS REFUSED UNTIL A RETIREMENT NAMES IT, and is still listed as filed', async () => {
    const vault = 'ef'.repeat(32);
    const kept = new MemorySealedPoolStore();
    const direct: WireSend = async (path, init) => {
      if (init.method === 'GET') {
        const one = path.match(/\/(\d+)$/u);
        if (one) {
          const r = await kept.at(vault, Number(one[1]));
          return { status: 200, body: { record: 'pool', version: Number(one[1]), filed: r && toWire('pool', r) } };
        }
        if (path.endsWith('/versions'))
          return {
            status: 200,
            body: { record: 'pool', versions: (await kept.versions(vault)).map((v) => toWire('pool', v.sealed)) }
          };
        const r = await kept.get(vault);
        return { status: 200, body: { record: 'pool', filed: r && toWire('pool', r) } };
      }
      const w = JSON.parse(init.body!);
      await kept.put(vault, JSON.parse(w.body));
      return { status: 201, body: { filed: true, record: 'pool', version: w.version, digest: w.digest } };
    };
    const bothSeated = judgeBelieving(ADA.publicKey, BOB.publicKey);
    /* Bo has left: his seat is not seated now and no quorum has retired him, so the device's check says so. */
    const boLeft: FreshJudge = async () =>
      ((filer) =>
        filer === ADA.publicKey
          ? null
          : filer === BOB.publicKey
            ? FILING_REFUSAL['seat-not-seated']
            : FILING_REFUSAL['no-entry']) as FilingJudge;
    const bos = new HttpSealedPoolStore(
      'pool',
      storeReachOver(
        readRoutesOverSend(direct, { directory: 'empty', newest: 'none-entered' }),
        CO,
        manifestKept().manifest
      ),
      BOB.secret,
      bothSeated
    );
    const adas = new HttpSealedPoolStore(
      'pool',
      storeReachOver(
        readRoutesOverSend(direct, { directory: 'empty', newest: 'none-entered' }),
        CO,
        manifestKept().manifest
      ),
      ADA.secret,
      boLeft
    );
    const pool = (store: HttpSealedPoolStore) =>
      new SealedNotePool(store, { signerId: 'ada', wrappingSecret: signer.secret }, signers);
    await pool(bos).create(vault, { notes: [] });
    /* RED WHEN: a version signed by a seat the account no longer holds is believed with no retirement naming it. */
    const refused = await adas.get(vault).catch((e: unknown) => e);
    if (!(refused instanceof FilingNotBelieved)) throw new Error('the version was not refused');
    expect(refused.message).toMatch(/no longer holds, and no retirement names it/);
    /* What the chain can vouch for is filed again by a seated signer: `fileTheChainsSecretAsTheNewest` reads every version as filed. */
    expect(
      (await adas.versionsAsFiled(vault)).map((v) => v.sealed.filedBy?.publicKey),
      'RED WHEN: the versions as filed are checked or dropped'
    ).toEqual([BOB.publicKey]);
  });

  it("A VERSION FILED FROM THE PAGE IS ENTERED IN ITS COMPANY'S RECORDS IN THE SAME REQUEST, AND ONE REFUSED IS NOT", async () => {
    const store = pageStore('payment-journal', served('ada'));
    const next = (await store.versions(VAULT)).length + 1;
    filedWith.length = 0;
    await store.put(VAULT, sealPool(VAULT, { attempts: [] }, await signers(), next, 'payment-journal'));
    const filed = sealedOf((await store.versions(VAULT)).at(-1)!);
    /* RED WHEN: a version the store kept is not entered, or is entered as other bytes than what this seat signed. */
    expect(filedWith).toEqual([[vaultRecordEntry('payment-journal', filed)]]);
    /* RED WHEN: a version the store refused is entered - an entry for a filing nobody holds stops every device's fold. */
    await expect(
      store.put(VAULT, sealPool(VAULT, { attempts: [] }, await signers(), next, 'payment-journal'))
    ).rejects.toThrow();
    expect(filedWith).toHaveLength(1);
  });

  it('A JOURNAL PAST A MEGABYTE IS STILL FILED: a fifty-person payroll passes that in under two years', async () => {
    const store = pageStore('payment-journal', served('ada'));
    const next = (await store.versions(VAULT)).length + 1;
    const attempts = Array.from({ length: 2_500 }, (_, i) => ({
      spent: { nonce: i.toString(16).padStart(64, '0'), token: GBP, value: 1_000_000n + BigInt(i) },
      amount: 250_000n,
      attemptedAt: '2026-09-16T00:00:00.000Z'
    }));
    const big = sealPool(VAULT, { attempts }, await signers(), next, 'payment-journal');
    expect(JSON.stringify(big).length, 'the setup meant a record over a megabyte').toBeGreaterThan(1_048_576);
    await expect(
      store.put(VAULT, big),
      'RED WHEN: the route refuses a journal once it passes the general body limit'
    ).resolves.toBeUndefined();
  });

  it("A STORE'S DEFINITE REFUSAL IS ANSWERED AS ONE, not as a write that may have happened", async () => {
    const before = (await stores.pool.versions(VAULT)).length;
    refuseNext = "the operator tools keep this vault's records in files";
    const refused = await pageStore('pool', served('ada'))
      .put(VAULT, sealPool(VAULT, { notes: [] }, await signers(), before + 1))
      .then(
        () => null,
        (e: unknown) => (e instanceof Error ? e : new Error(String(e)))
      );
    expect(
      refused?.name,
      'RED WHEN: a refusal that will not change is reported as not confirmed, so the device waits and tries again'
    ).toBe('VaultRecordRefused');
    expect(refused?.message).toMatch(/operator tools keep/);
    expect(refused?.message).not.toMatch(/not confirmed/);
  });

  it('REFUSES a person who is not signed in, a person the answer says may not, and a vault spelled another way', async () => {
    const nobody = await sendAs(null)(`/api/accounts/${CO}/vaults/${VAULT}/records/pool`, { method: 'GET' });
    expect(nobody.status, "RED WHEN: a vault's records are served to nobody").toBe(401);
    const stranger = await sendAs('bob')(`/api/accounts/${CO}/vaults/${VAULT}/records/pool`, { method: 'GET' });
    expect(stranger.status, 'RED WHEN: the answer to who may read is not asked, or not obeyed').toBe(403);
    await expect(pageStore('pool', served('bob')).get(VAULT)).rejects.toThrow(
      /has not recorded this vault as one of this company's yet.*press Finish/u
    );
    const listed = await sendAs('bob')(`/api/accounts/${CO}/vault-records/read`, {
      method: 'POST',
      body: JSON.stringify({ records: [{ vault: VAULT, record: 'pool' }] })
    });
    /* RED WHEN: a vault not recorded yet is told by its raw address, or as one a signer of the company may not read. */
    expect(JSON.stringify(listed.body)).not.toContain(VAULT);
    const filing = await sendAs('bob')(`/api/accounts/${CO}/vaults/${VAULT}/records/pool/9`, {
      method: 'PUT',
      body: JSON.stringify(
        toWire('pool', signFiling('pool', sealPool(VAULT, { notes: [] }, await signers(), 9), BOB.secret))
      )
    });
    expect(filing.status, 'RED WHEN: a person who may not file can file').toBe(403);
    expect(
      asked.some((a) => a.person === 'bob' && a.act === 'file'),
      'RED WHEN: filing is gated by the read answer'
    ).toBe(true);
    const upper = await sendAs('ada')(`/api/accounts/${CO}/vaults/${VAULT.toUpperCase()}/records/pool`, {
      method: 'GET'
    });
    expect(upper.status, 'RED WHEN: a second spelling of a vault reaches a store').toBe(400);
    const theirs = await sendAs('ada')(`/api/accounts/${CO}/vaults/${THEIRS}/records/pool`, { method: 'GET' });
    expect(theirs.status).toBe(403);
  });

  it('REFUSES a filing whose path, message and record disagree about the version, and files nothing', async () => {
    const before = (await stores.pool.versions(VAULT)).length;
    const rec = signFiling('pool', sealPool(VAULT, { notes: [] }, await signers(), before + 1), ADA.secret);
    const at = (v: number) => `/api/accounts/${CO}/vaults/${VAULT}/records/pool/${v}`;
    const wrongPath = await sendAs('ada')(at(before + 2), { method: 'PUT', body: JSON.stringify(toWire('pool', rec)) });
    expect(wrongPath.status, 'RED WHEN: the version in the path is not checked against the message').toBe(400);
    const asJournal = await sendAs('ada')(at(before + 1), {
      method: 'PUT',
      body: JSON.stringify(toWire('deposit-journal', rec))
    });
    expect(asJournal.status, 'RED WHEN: a journal is filed as the pool').toBe(400);
    expect((await stores.pool.versions(VAULT)).length).toBe(before);
  });

  it("A FILING SENT TWICE IS THE PAGE'S OWN, NOT A LOST RACE: the page reads back the versions filed, and one it cannot read back is not confirmed", async () => {
    const store = pageStore('payment-journal', served('ada'));
    const next = (await store.versions(VAULT)).length + 1;
    const rec = sealPool(VAULT, { attempts: [] }, await signers(), next, 'payment-journal');
    let sends = 0;
    const reads: string[] = [];
    const twice: WireSend = async (path, init) => {
      if (init.method === 'PUT') {
        sends += 1;
        await sendAs('ada')(path, init);
        /* Told its version is taken, by a service that does not take the same filing twice. */
        return { status: 409, body: { refused: 'version-already-filed', record: 'payment-journal', version: next } };
      }
      reads.push(path);
      return sendAs('ada')(path, init);
    };
    await expect(
      pageStore('payment-journal', readRoutesOverSend(twice, { directory: 'empty', newest: 'none-entered' })).put(
        VAULT,
        rec
      ),
      "RED WHEN: the device's own filing, answered 409 on a repeat, is reported as another writer's"
    ).resolves.toBeUndefined();
    expect(sends).toBe(1);
    expect(reads, 'RED WHEN: a lost race is settled without reading back the versions filed').toEqual([
      `/api/accounts/${CO}/vaults/${VAULT}/records/payment-journal/versions`
    ]);
    const other = sealPool(VAULT, { attempts: [] }, await signers(), next, 'payment-journal');
    await expect(
      store.put(VAULT, other),
      "RED WHEN: another writer's version is taken for this device's own"
    ).rejects.toBeInstanceOf(VaultPoolVersionAlreadyFiled);
    const blind: WireSend = async (path, init) =>
      init.method === 'PUT' ? sendAs('ada')(path, init) : { status: 502, body: {} };
    await expect(
      pageStore('payment-journal', readRoutesOverSend(blind, { directory: 'empty', newest: 'none-entered' })).put(
        VAULT,
        sealPool(VAULT, { attempts: [] }, await signers(), next, 'payment-journal')
      ),
      'RED WHEN: a taken version whose owner cannot be read back is reported as settled either way'
    ).rejects.toThrow(/not confirmed filed/);
  });

  it('SERVES ONE VERSION, or null for a version not filed', async () => {
    const one = await sendAs('ada')(`/api/accounts/${CO}/vaults/${VAULT}/records/pool/1`, { method: 'GET' });
    expect(one.status).toBe(200);
    expect(bodyField(bodyField(one.body, 'filed'), 'version')).toBe(1);
    const none = await sendAs('ada')(`/api/accounts/${CO}/vaults/${VAULT}/records/pool/999`, { method: 'GET' });
    expect(bodyField(none.body, 'filed'), 'RED WHEN: a version not filed is served as something').toBeNull();
    const bad = await sendAs('ada')(`/api/accounts/${CO}/vaults/${VAULT}/records/pool/0`, { method: 'GET' });
    expect(bad.status).toBe(400);
    const stranger = await sendAs('bob')(`/api/accounts/${CO}/vaults/${VAULT}/records/pool/1`, { method: 'GET' });
    expect(stranger.status, 'RED WHEN: one version is served to a person who may not read').toBe(403);
  });

  it('A REPLY ABOUT ANOTHER VERSION IS NOT A FILING: the page says it is not confirmed', async () => {
    const liar: WireSend = async () => ({
      status: 201,
      body: { filed: true, record: 'pool', version: 99, digest: 'x' }
    });
    await expect(
      pageStore('pool', readRoutesOverSend(liar, { directory: 'empty', newest: 'none-entered' })).put(
        VAULT,
        sealPool(VAULT, { notes: [] }, await signers(), 1)
      ),
      'RED WHEN: a 201 about another version is believed'
    ).rejects.toThrow(/not confirmed filed/);
    const cut: WireSend = async () => {
      throw new Error('connection reset');
    };
    await expect(
      pageStore('pool', readRoutesOverSend(cut, { directory: 'empty', newest: 'none-entered' })).put(
        VAULT,
        sealPool(VAULT, { notes: [] }, await signers(), 1)
      ),
      'RED WHEN: a write whose answer never came is reported as not filed'
    ).rejects.toThrow(/It may have been filed/);
    const short: WireSend = async () => ({
      status: 200,
      body: {
        record: 'pool',
        versions: [toWire('pool', signFiling('pool', sealPool(VAULT, { notes: [] }, await signers(), 2), ADA.secret))]
      }
    });
    await expect(
      pageStore('pool', readRoutesOverSend(short, { directory: 'empty', newest: 'none-entered' })).versions(VAULT),
      'RED WHEN: a list missing version 1 is believed'
    ).rejects.toThrow(/not every version, in order/);
    const absent: WireSend = async () => ({ status: 404, body: { error: 'gone' } });
    await expect(
      pageStore('pool', readRoutesOverSend(absent, { directory: 'empty', newest: 'none-entered' })).get(VAULT),
      'RED WHEN: a failed read is answered as no record'
    ).rejects.toThrow(/gone/);
  });

  it('the route cannot be built without an answer to who may touch which vault, and nothing in it can open a record', () => {
    expect(
      // @ts-expect-error a route built with no answer to who may touch which vault is the invalid input
      () => vaultRecordsRoutes({ records: { of: () => new MemorySealedPoolStore() } }),
      'RED WHEN: the route can be built open to every signed-in person'
    ).toThrow(/only with an answer to who may read and file/);
    const src = readFileSync(new URL('./vault-records-route.ts', import.meta.url), 'utf8').replace(
      /\/\*[\s\S]*?\*\//g,
      ''
    );
    expect(src, 'RED WHEN: the server side imports anything that opens a sealed record').not.toMatch(
      /openPool|unwrapKey|unseal|wrappingSecret|SealedNotePool/
    );
  });

  it("the page's store cannot be made without a signing key to file with", () => {
    expect(
      () => new HttpSealedPoolStore('pool', storeReachOver(served('ada'), CO), '' as Hex, roster),
      'RED WHEN: a store that would file unsigned records can be built'
    ).toThrow(/no signing key/);
  });

  it('the page sends only to its own server, with its cookie and the person it was prepared for', async () => {
    const sent: { url: string; init: RequestInit }[] = [];
    const fake: typeof fetch = async (url, init) => {
      sent.push({ url: String(url), init: init ?? {} });
      return new Response(JSON.stringify({ ok: 1 }), { status: 200 });
    };
    vi.stubGlobal('fetch', fake);
    try {
      const r = await serviceAnswered(() => 'ada')('/api/accounts/acc_1/vaults/x', { method: 'GET' });
      expect(r).toEqual({ status: 200, body: { ok: 1 } });
      expect(sent[0]!.init.credentials).toBe('same-origin');
      expect(new Headers(sent[0]!.init.headers).get('x-signed-in-as')).toBe('ada');
      await expect(
        serviceAnswered(() => 'ada')('https://elsewhere.example/api', { method: 'GET' }),
        "RED WHEN: a request can be sent anywhere but this product's own server"
      ).rejects.toThrow(/nowhere else/);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
