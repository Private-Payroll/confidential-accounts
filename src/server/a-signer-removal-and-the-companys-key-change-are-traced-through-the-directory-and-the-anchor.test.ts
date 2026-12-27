import { payoutSeedOfPayKey } from 'vaults-core/core/company-key.js';
import { fromHex, type Hex } from 'vaults-core/core/crypto.js';
import { purposeKey, PURPOSES } from 'vaults-core/core/sealed-records.js';
import { recordsKeypairFrom } from 'vaults-core/midnight/company-nonce-secret.js';
import type { ManifestEntryBody } from 'vaults-core/midnight/record-manifest.js';
import { headStepOf, treeHeaderReadable } from 'vaults-core/midnight/record-tree.js';
import type { RecordsAsked } from 'vaults-core/midnight/records-held.js';
import { assertCompanyRecordKind, COMPANY_RECORD_KINDS } from 'vaults-core/midnight/sealed-record-wire.js';
import { companyRecordKey, FILING_REFUSAL } from 'vaults-core/midnight/seat-directory.js';
import { changeThresholdOnDevice } from 'vaults-web-shared/company-change-on-device.js';
import { CompanyKeyBeingChanged, companyKeyHere, CompanyKeyNotHeld } from 'vaults-web-shared/company-key-here.js';
import { rotateTheCompanyKeyHere } from 'vaults-web-shared/company-key-sealed.js';
import { installErrorSink, type SinkPost, type SinkWindow } from 'vaults-web-shared/error-sink.js';
import { pastItsBoundaryHere, RAISE_NOT_CHECKED } from 'vaults-web-shared/record-refused-here.js';
import { anchorTheRecordsHere } from 'vaults-web-shared/records-anchored-here.js';
import { recordsHeldHere } from 'vaults-web-shared/records-held-here.js';
import { seatsLeavingHere } from 'vaults-web-shared/seats-leaving-here.js';
import { removeSignerOnDevice } from 'vaults-web-shared/signer-removed-on-device.js';
import { throughAView } from 'vaults-web-shared/testing/anchor-doors-through-a-view.js';
import { type DirectoryHere, judgeIn } from 'vaults-web-shared/vault-page-doors.js';
import { describe, expect, it, vi } from 'vitest';

import { aRecordFiledBy, headersAsked, keptNow, wire } from './a-company-of-two-seats.test-support.js';
import {
  aCompanyWhoseSignersChange,
  ADA,
  anchorDoorsOf,
  aPolicyFiledBy,
  BO,
  CO,
  companyKeyDoorsOf,
  CY,
  deviceOf,
  directoryOf,
  events,
  everyRowHeld,
  KEY,
  policyReadBy,
  recordsReadBy,
  recordsSecretOf,
  type Seat,
  seatsOnTheChain,
  sentToTheChain,
  walletOf
} from './a-company-whose-signers-change-on-the-chain.test-support.js';

/**
 * A signer is removed and the company's key changed from the devices of those who stay, traced through the directory and the anchor.
 * Every request goes through one recorded `fetch`; the second half reads every request, anchor order, held record and error text for any key.
 */

type Seen = { readonly url: string; readonly headers: string; readonly body: string };
const seen: Seen[] = [];
const realFetch = globalThis.fetch;
vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
  seen.push({
    url: String(input),
    headers: JSON.stringify(Object.fromEntries(new Headers(init?.headers).entries())),
    body: init?.body === undefined ? '' : String(init.body)
  });
  return realFetch(input, init);
});

aCompanyWhoseSignersChange();

const EVERY_POLICY: RecordsAsked = { kinds: [{ store: 'company', kind: 'spending-policy' }] };
const EVERY_KIND: RecordsAsked = {
  kinds: COMPANY_RECORD_KINDS.map((kind) => ({ store: 'company' as const, kind })),
  everyPending: true
};
const STAYING: readonly Seat[] = [ADA, BO];

/** Every error text and refusal the devices produced in the trace, as written. */
const said: string[] = [];
const sayOf = (e: unknown): string => (e instanceof Error ? `${e.name}: ${e.message}` : JSON.stringify(e));

const forHex = (hex: string): string[] => {
  const h = hex.toLowerCase().replace(/^0x/u, '');
  return [h, Buffer.from(h, 'hex').toString('base64')];
};
/** A body's `tx` is the order a device handed its builder, in base64: its text is read too. */
const readable = (text: string): string[] => {
  const out = [text];
  for (const m of text.matchAll(/"tx":"([A-Za-z0-9+/=]{16,})"/gu))
    out.push(Buffer.from(m[1]!, 'base64').toString('utf8'));
  return out;
};
/** The names of the secrets that appear in any of `texts`, in hex or base64. */
const foundIn = (texts: readonly string[], secrets: ReadonlyMap<string, string>): string[] => {
  const all = texts.flatMap(readable).map((t) => t.toLowerCase());
  return [...secrets]
    .filter(([, v]) => v.length >= 32 && forHex(v).some((f) => all.some((t) => t.includes(f.toLowerCase()))))
    .map(([n]) => n);
};

describe("A SIGNER REMOVED AND THE COMPANY'S KEY CHANGED, TRACED FROM THE SIGNERS' DEVICES THROUGH THE DIRECTORY AND THE ANCHOR", () => {
  it("CY IS RETIRED AND TAKEN OFF THE CHAIN, BO'S DEVICE CHANGES THE KEY AND ANCHORS IT, CY SEALS AND OPENS NOTHING AFTER IT, AND ADA AND BO READ, RAISE AND APPROVE UNDER THE NEW KEY", async () => {
    await CY.entered.enter([await aRecordFiledBy(CY, 'pol_filed_by_cy')]);
    expect((await anchorTheRecordsHere(throughAView(anchorDoorsOf(CY)))).anchored).toBeGreaterThan(0);
    expect(await aPolicyFiledBy(CY, [ADA, BO, CY])).toBe(1);
    events.length = 0;
    const remove = { viewingKey: KEY, leaf: CY.seat, name: 'cy' };

    expect(await removeSignerOnDevice(deviceOf(ADA, { changesTheKey: true }), remove)).toMatchObject({
      state: 'waiting-for-approvals'
    });
    const carried = await removeSignerOnDevice(deviceOf(BO, { changesTheKey: true }), remove);
    /* RED WHEN: the device that finishes a removal does not change the company's key, or files the change of the key before the retirement is anchored. */
    expect(carried).toMatchObject({ state: 'done', rotation: { state: 'rotated', epoch: 1, version: 5 } });
    expect(events).toEqual([
      'anchored',
      'chain propose',
      'chain approve',
      `chain removeSignerAndSetThreshold removing ${CY.seat}`,
      'directory 4 retire',
      'anchored',
      'directory 5 rotate',
      'anchored'
    ]);
    expect(seatsOnTheChain()).toEqual([ADA.seat, BO.seat]);

    for (const s of STAYING) {
      const here = await directoryOf(s)();
      expect(here.dir.seats.find((x) => x.seat === CY.seat)!.retiredAt, s.person).toBe(4);
      /* RED WHEN: a change of the key filed after a retirement is not anchored with the company's records, so a device would not believe it. */
      expect(
        here.dir.rotations?.map((r) => [r.version, r.epoch]),
        s.person
      ).toEqual([[5, 1]]);
      expect(here.records.directory.has(5), s.person).toBe(true);
    }

    /* RED WHEN: the change of the key is wrapped to the signer who left, so they would open the new key. */
    const rotation = (await keptNow.at(CO).read((r) => r.directoryFilingsOf())).at(-1)!;
    if (rotation.change.kind !== 'rotate') throw new Error('the newest filing is not a change of the key');
    expect(rotation.change.wraps.map((w) => w.seat).sort()).toEqual([ADA.seat, BO.seat].sort());

    /* The signer who left. */
    const leaving = companyKeyDoorsOf(CY);
    const theirs = await companyKeyHere({
      ...leaving,
      accountId: CO,
      material: { signingSecret: CY.signingSecret },
      records: deviceOf(CY).records!
    });
    /* RED WHEN: the signer who left holds the new key, or is let to seal a record under the key in force. */
    expect(theirs.epoch).toBe(0);
    expect(theirs.newest).toBe(1);
    expect(theirs.notSealing).not.toBeNull();
    try {
      theirs.sealing();
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(CompanyKeyBeingChanged);
      said.push(sayOf(e));
    }
    try {
      theirs.keyAt(1);
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(CompanyKeyNotHeld);
      said.push(sayOf(e));
    }
    const again = await rotateTheCompanyKeyHere({
      ...leaving,
      accountId: CO,
      material: { signingSecret: CY.signingSecret },
      records: deviceOf(CY).records!,
      leaving: async () => new Set<string>()
    });
    expect(again).toMatchObject({ state: 'not-this-seat' });
    said.push(JSON.stringify(again));

    /* Every kind of record the signer who left files after the change: the service refuses to enter it, and a device that was handed it anyway refuses it. */
    const filer = CY.statement.signingKey as Hex;
    const here = await directoryOf(BO)(EVERY_KIND);
    /* Bo's device checks the records from the latest head, which the removal's raise came before: it walks back to the raise's head. */
    expect(here.records.checkedFrom?.by).toBe('latest');
    expect(here.records.leftUnchecked).toBeUndefined();
    const handedOver: ManifestEntryBody[] = [];
    for (const kind of COMPANY_RECORD_KINDS) {
      const entry = await aRecordFiledBy(CY, `late_${kind}`, kind);
      /* RED WHEN: the service enters a record of any kind that a signer filed after they were taken off the chain. */
      const refused = await CY.entered.enter([entry]).catch((e: unknown) => e);
      expect(String(refused instanceof Error ? (refused.cause ?? refused) : refused), kind).toMatch(
        /seat the company's account no longer holds/u
      );
      said.push(sayOf(refused));
      handedOver.push(entry);
    }
    const handed = {
      ...here,
      records: {
        ...here.records,
        notYetAnchored: handedOver.map((e) => ({ ...e, filedBy: { publicKey: filer, signature: '' } }))
      }
    };
    for (const entry of handedOver) {
      const why = judgeIn(handed)(
        filer,
        assertCompanyRecordKind(entry.kind),
        companyRecordKey(assertCompanyRecordKind(entry.kind), entry.id),
        { store: 'company', kind: entry.kind, id: entry.id, digest: entry.digest, version: 1 },
        true
      );
      /* RED WHEN: a device believes a record of any kind filed by a signer who left, after they left. */
      expect(why, entry.kind).toBe(FILING_REFUSAL['past-its-boundary']);
      said.push(why!);
    }
    expect(handedOver.map((e) => e.kind)).toEqual([...COMPANY_RECORD_KINDS]);

    /* The signers who stay. */
    const staying = new Map<string, Awaited<ReturnType<typeof companyKeyHere>>>();
    for (const s of STAYING) {
      const doors = {
        ...companyKeyDoorsOf(s),
        accountId: CO,
        material: { signingSecret: s.signingSecret },
        records: deviceOf(s).records!
      };
      const keys = await companyKeyHere(doors);
      staying.set(s.person, keys);
      /* RED WHEN: a signer who stays does not hold the new key, or cannot lead back from it to the key the company began with. */
      expect([keys.epoch, keys.newest, keys.notSealing], s.person).toEqual([1, 1, null]);
      expect(keys.keyAt(0), s.person).toBe(KEY);
      expect(keys.payKey, s.person).not.toBeNull();
      expect(keys.payKeys.size, s.person).toBe(2);
      expect(await seatsLeavingHere(deviceOf(s), keys)).toEqual(new Set());
    }
    expect(staying.get('ada')!.key).toBe(staying.get('bo')!.key);
    expect(staying.get('ada')!.key).not.toBe(KEY);

    for (const s of STAYING) {
      const keys = staying.get(s.person)!;
      /* RED WHEN: a record the company holds from before the change no longer opens on a signer who stays. */
      expect((await recordsReadBy(s, EVERY_POLICY)).records.stopped, s.person).toBeNull();
      expect(await policyReadBy(s, keys).catch((e: unknown) => e), s.person).toMatchObject({
        state: 'set',
        version: 1
      });
    }

    /* A policy filed after the change opens on the other signer who stays. It is filed by the test support, so which seats it is sealed to and at which epoch are chosen here, and are pinned where the product's own filer is driven. */
    expect(await aPolicyFiledBy(BO, [ADA, BO])).toBe(2);
    expect((await anchorTheRecordsHere(throughAView(anchorDoorsOf(BO)))).anchored).toBeGreaterThan(0);
    /* RED WHEN: a policy filed after the change of the key and sealed to the seats that stay does not open on a signer who stays. */
    expect(await policyReadBy(ADA, staying.get('ada')!).catch((e: unknown) => e)).toMatchObject({
      state: 'set',
      version: 2
    });

    /* A proposal raised under the new key by one signer who stays is approved by the other. */
    expect(
      (await changeThresholdOnDevice(deviceOf(ADA), { viewingKey: staying.get('ada')!, newThreshold: 2, seated: 2 }))
        .state
    ).toBe('done');
    expect((await keptNow.at(CO).read((r) => r.listProposals())).at(-1)!.keyEpoch).toBe(1);
    const raised = await changeThresholdOnDevice(deviceOf(BO), {
      viewingKey: staying.get('bo')!,
      newThreshold: 1,
      seated: 2
    });
    expect(raised.state).toBe('waiting-for-approvals');
    const proposal = (await keptNow.at(CO).read((r) => r.listProposals())).at(-1)!;
    /* RED WHEN: a proposal raised after the change of the key is sealed under the key the company began with. */
    expect(proposal.keyEpoch).toBe(1);
    /* RED WHEN: a signer who stays cannot open and approve a proposal the other raised under the new key, so the change is never carried. */
    expect(
      await changeThresholdOnDevice(deviceOf(ADA), { viewingKey: staying.get('ada')!, newThreshold: 1, seated: 2 })
    ).toMatchObject({ state: 'done' });
    expect((await keptNow.at(CO).read((r) => r.getProposal(proposal.id)))!.status).toBe('executed');
  }, 170_000);

  it('NO ADDRESS, HEADER, BODY OR ORDER THE DEVICES SENT, NOTHING THE SERVICE HOLDS AND NO ERROR TEXT CARRIES A KEY OF THE COMPANY AT ANY EPOCH, A KEY MADE FROM IT, THE INBOX SECRET OR A SECRET A WALLET HOLDS', async () => {
    const keys = await companyKeyHere({
      ...companyKeyDoorsOf(ADA),
      accountId: CO,
      material: { signingSecret: ADA.signingSecret },
      records: deviceOf(ADA).records!
    });
    const companyKeys = [0, 1].map((e) => [e, keys.keyAt(e)] as const);
    const secrets = new Map<string, string>();
    for (const [e, k] of companyKeys) {
      secrets.set(`the company's key at epoch ${e}`, k);
      for (const p of PURPOSES) secrets.set(`the ${p} key made from the key at epoch ${e}`, purposeKey(k, CO, p));
    }
    expect([keys.epoch, keys.payKey === null]).toEqual([1, false]);
    secrets.set('the pay key at epoch 1', keys.payKey!);
    secrets.set('the payout seed at epoch 1', payoutSeedOfPayKey(keys.payKey!));
    for (const s of [ADA, BO, CY]) {
      const w = walletOf(s);
      secrets.set(`${s.person}'s wallet key`, w.companyKey);
      secrets.set(`${s.person}'s records secret`, recordsSecretOf(s));
      secrets.set(`${s.person}'s records key secret`, recordsKeypairFrom(fromHex(w.companyKey)).secret);
      secrets.set(`${s.person}'s signing secret`, s.signingSecret);
    }
    expect(secrets.size).toBeGreaterThan(20);
    /* RED WHEN: a secret comes back empty or short, so the scan would skip it and pass for a key it never looked for. */
    for (const [name, value] of secrets) expect(value, name).toMatch(/^[0-9a-f]{32,}$/iu);

    expect(seen.length).toBeGreaterThanOrEqual(wire.length);
    expect(wire.length).toBeGreaterThan(20);
    expect(sentToTheChain.length).toBeGreaterThan(0);
    const held = [await everyRowHeld()];
    expect(held.join('').length).toBeGreaterThan(1000);

    /* RED WHEN: a device sends the service the company's key at any epoch, a key made from it, the inbox secret or a secret its wallet holds, in an address, a header or a body, or in the order it hands its builder. */
    expect(foundIn([...seen.flatMap((s) => [s.url, s.headers, s.body]), ...wire], secrets), 'a request').toEqual([]);
    expect(foundIn(sentToTheChain, secrets), 'an order handed to the anchor stand-in').toEqual([]);
    /* RED WHEN: the service is left holding a key of the company in the clear, whatever request put it there. */
    expect(foundIn(held, secrets), 'what the service holds').toEqual([]);
    /* RED WHEN: a device asks a request to carry a header the transport here does not send, or a key in one. */
    expect(headersAsked).toEqual([]);
    expect(
      foundIn(
        headersAsked.map((h) => h.headers),
        secrets
      ),
      'a header asked for'
    ).toEqual([]);

    /* RED WHEN: an error text a device reports carries a key of the company. */
    expect(said.length).toBeGreaterThan(5);
    expect(foundIn(said, secrets), 'an error text').toEqual([]);
    const posted: SinkPost[] = [];
    const window: SinkWindow = {
      addEventListener: () => undefined,
      fetch: async () => ({ ok: true }),
      location: { href: 'https://payroll.example/company' },
      setTimeout: (fn: () => void) => {
        fn();
        return 0;
      },
      console: { error: () => undefined, warn: () => undefined }
    };
    installErrorSink(window, (b) => posted.push(b));
    for (const t of said) window.console.error(t);
    expect(posted.length).toBeGreaterThan(0);
    expect(
      foundIn(
        posted.flatMap((p) => p.entries.map((e) => e.message)),
        secrets
      ),
      'what the error sink sends'
    ).toEqual([]);
    /* RED WHEN: the error sink sends a key that an error text carried, unredacted. */
    posted.length = 0;
    window.console.error(`boom ${keys.key}`);
    expect(posted.flatMap((p) => p.entries.map((e) => e.message)).join('')).not.toContain(keys.key);
    expect(posted.length).toBe(1);
  });

  it("A DEVICE WHOSE SERVICE KEEPS NO HEADER AT THE HEAD CY'S REMOVAL WAS RAISED OVER BELIEVES NONE OF CY'S RECORDS AND SAYS SO, AND ITS READ IS NOT REFUSED", async () => {
    const honest = anchorDoorsOf(BO);
    const raised = (await honest.onChain()).removals[CY.seat]!.at(-1)!.head.toLowerCase();
    const withholding: typeof honest = {
      ...honest,
      tree: {
        ...honest.tree,
        headersAfter: async (c, seq, limit) => {
          const page = await honest.tree.headersAfter(c, seq, limit);
          const headers = page.headers.filter(treeHeaderReadable);
          const made = (await honest.builder.anchorHeads({ after: headers.map(headStepOf) })).after;
          return { ...page, headers: headers.filter((_, i) => String(made[i]).toLowerCase() !== raised) };
        }
      }
    };
    const cy = CY.statement.signingKey.toLowerCase() as Hex;
    const directory = await directoryOf(BO)();
    const cysVersions = (records: DirectoryHere['records']) =>
      [...records.history].flatMap(([key, versions]) =>
        key.startsWith('company:')
          ? versions
              .filter((v) => v.filedBy.toLowerCase() === cy)
              .map(
                (v) =>
                  pastItsBoundaryHere({ ...directory, records }, cy, key.slice('company:'.length), v.version)?.says ??
                  null
              )
          : []
      );
    const kept = (await recordsHeldHere(honest, EVERY_POLICY)).records;
    expect(cysVersions(kept)).toEqual([null]);

    const read = (await recordsHeldHere(withholding, EVERY_POLICY)).records;
    /* RED WHEN: a device that cannot walk back to the raise's head refuses the whole read, guesses a boundary, or believes the leaver's records without one. */
    expect([read.checkedFrom?.by, read.stopped]).toEqual(['latest', null]);
    expect([...(read.leftUnchecked ?? [])]).toEqual([cy]);
    expect(cysVersions(read)).toEqual([RAISE_NOT_CHECKED]);
  });

  it("THE SCAN FINDS A KEY IN HEX, IN BASE64 AND IN AN ORDER'S TEXT", () => {
    const k = 'ab'.repeat(32);
    const secrets = new Map([['k', k]]);
    /* RED WHEN: the scan stops reading hex, base64 or the text inside an order, so a key sent in one of them would pass. */
    expect(foundIn([`/x?q=${k}`], secrets)).toEqual(['k']);
    expect(foundIn([JSON.stringify({ h: Buffer.from(k, 'hex').toString('base64') })], secrets)).toEqual(['k']);
    expect(
      foundIn([JSON.stringify({ tx: Buffer.from(JSON.stringify({ order: { k } })).toString('base64') })], secrets)
    ).toEqual(['k']);
    expect(
      foundIn(
        [JSON.stringify({ tx: Buffer.from(JSON.stringify({ order: { k: 'cd'.repeat(32) } })).toString('base64') })],
        secrets
      )
    ).toEqual([]);
  });
});
