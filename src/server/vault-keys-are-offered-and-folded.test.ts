/**
 * A new signer's vault keys are offered, sealed under the roster key, and folded into the roster by a seat the company believes.
 * Over real HTTP with `signer-routes.ts`: Ada and Bo are seated and believed; Cy holds a directory entry the chain does not hold.
 */
import { identityFromSecret } from 'midnight-identity';
import { signDirectoryEntry, signRecordsKey } from 'midnight-identity/profile/records-key';
import { openAccount, sealAccount } from 'vaults-core/core/account.js';
import { servedAccountOf } from 'vaults-core/core/company-records-served.js';
import { type Hex, toHex } from 'vaults-core/core/crypto.js';
import { sealRoster, signedFoundingRoster } from 'vaults-core/core/roster-record.js';
import type { VaultKeysOffer } from 'vaults-core/core/vault-keys.js';
import { openVaultKeysOffer, rosterVaultKeys, signVaultKeys, vaultKeyIndexOf } from 'vaults-core/core/vault-keys.js';
import { companyRecordEntry, signedWithItsEntry } from 'vaults-core/midnight/record-manifest.js';
import { type SealedCompanyRecord, toCompanyWire } from 'vaults-core/midnight/sealed-record-wire.js';
import { type ChainHolders, directoryEntryMade } from 'vaults-core/midnight/seat-directory.js';
import { acmeAccountOf } from 'vaults-core/testing/acme-account-of-signers.js';
import { bodyField, bodyList, bodyString } from 'vaults-core/testing/answer-body.js';
import { foldOffersHere, offerVaultKeysHere } from 'vaults-web-shared/roster-filed-here.js';
import { type RosterDoors } from 'vaults-web-shared/roster-here.js';
import { readRoutesOver } from 'vaults-web-shared/testing/service-routes-in-memory.js';
import { viewOver } from 'vaults-web-shared/testing/writes-over-a-send.js';
import { vaultKeysOfferOpened } from 'vaults-web-shared/vault-keys-offer-opened.js';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { PostgresCompanyRecords } from '../db/vault-records.js';
import { aGate } from '../testing/a-gate.js';
import { aServiceMethodOf } from '../testing/a-service-method.js';
import {
  acmeReads,
  aCompanyOfTwoSeats,
  ADA,
  ADDRESS,
  BO,
  chains,
  CO,
  entriesHeld,
  fileDatabaseOwner,
  keptNow,
  KEY,
  LABEL,
  readCompany,
  scopeOf,
  type Seat,
  seatOf,
  sendAs,
  store
} from './a-company-of-two-seats.test-support.js';
import { companyScopeOf } from './request-scope.js';
import { signerRoutes } from './signer-routes.js';

const CY = seatOf('cy', 3);
/** The statements on the file's database waiting on a lock now, as the server reports them. */
const waitingOnALock = async (): Promise<number> => {
  const [row] = await fileDatabaseOwner()<{ n: number }[]>`
    SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`;
  return row?.n ?? 0;
};
const ID: Record<string, string> = { ada: 'sgn_ada', bo: 'sgn_bo', cy: 'sgn_cy' };
const seated = (seats: Seat[]): ChainHolders => ({
  seats: { committee: seats.map((s) => s.committeeKey), threshold: 1, seats: seats.map((s) => s.seat) },
  approvals: 1,
  seatBar: 1
});

aCompanyOfTwoSeats(
  (app, deps) => {
    /* The company as a page reads it: the account record, with its newest roster record beside it. */
    app.get('/api/accounts/:id', deps.signedIn, deps.member, async (_req, res) => {
      const company = store().at(companyScopeOf(res));
      res.json({
        ...(await company.read((reads) => reads.getAccount())),
        roster: await company.read((reads) => reads.newestRoster())
      });
    });
    app.use(
      signerRoutes({
        signedIn: deps.signedIn,
        member: deps.member,
        store: store(),
        records: () => deps.records,
        directoryOf: deps.directoryOf,
        /* The chain holds every seat the company's directory chain does. */
        ledger: {
          status: async () => null,
          holdsSigner: async (_a, seat) => (chains.get(CO)?.seats.seats ?? []).includes(String(seat))
        }
      })
    );
  },
  { roster: () => acmesFirstRoster() }
);

/** Acme's signers: Ada, Bo and Cy, each under the filing key their wallet's entry names. */
function acmesSigners() {
  const signer = (s: Seat) => ({
    id: ID[s.person]!,
    leafCommitment: s.seat as Hex,
    userId: s.person,
    name: s.person,
    status: 'active' as const,
    signingPublicKey: s.statement.signingKey as Hex,
    wrappingPublicKey: 'ab'.repeat(32) as Hex,
    role: 'admin' as const
  });
  return [ADA, BO, CY].map(signer);
}

/** What a seat's wallet released for this company, and the statement it signed over the records key. */
const walletOf = (s: Seat) => ({
  companyKey: toHex(new Uint8Array(32).fill(s.n + 100)),
  recordsKey: signRecordsKey(
    identityFromSecret(new Uint8Array(32).fill(s.n)),
    LABEL,
    ADDRESS,
    new Uint8Array(32).fill(s.n + 100),
    s.seat
  )
});
/**
 * Acme's first roster, filed and anchored by Ada's founding seat. Ada has given her vault keys: her own wallet's
 * statement over her records key is in her entry, which is what her filings are believed by.
 */
function acmesFirstRoster() {
  const adas = walletOf(ADA).recordsKey;
  const withAdasKeys = acmesSigners().map((x) =>
    x.id !== ID.ada
      ? x
      : {
          ...x,
          vaultKeys: signVaultKeys(
            CO,
            ID.ada!,
            {
              committeeKey: ADA.committeeKey,
              recordsKey: adas.recordsKey as Hex,
              recordsKeyStatement: adas.signature as Hex,
              recordsKeySeat: ADA.seat as Hex
            },
            ADA.signingSecret as Hex
          )
        }
  );
  return signedFoundingRoster(CO, { name: 'Acme', signers: withAdasKeys }, KEY, ADA.signingSecret as Hex);
}

/** Acme's account, its first roster filed with it by Ada's founding seat. */
beforeAll(async () => {
  const account = acmeAccountOf(CO, acmesSigners(), ADDRESS, LABEL);
  await keptNow.account(sealAccount(account, KEY, [], 0));
  /* Cy files his entry while the chain holds his seat, and then it holds it no longer. */
  chains.set(CO, seated([ADA, BO, CY]));
  expect(
    (
      await sendAs('cy')(`/api/accounts/${CO}/directory/3`, {
        method: 'POST',
        body: JSON.stringify({ company: CO, version: 3, change: { kind: 'claim', entry: CY.entry } })
      })
    ).status
  ).toBe(201);
  chains.set(CO, seated([ADA, BO]));
});

const api = (person: string) => async (path: string, init?: RequestInit) => {
  const r = await sendAs(person)(path, {
    method: aServiceMethodOf(init),
    ...(init?.body === undefined ? {} : { body: String(init.body) })
  });
  if (r.status >= 300)
    throw Object.assign(new Error(String(bodyField(r.body, 'error') ?? r.status)), {
      status: r.status,
      body: r.body
    });
  return r.body;
};
/** One seat's device, reading and filing the roster under the filing key its entry names. */
const deviceOf = (s: Seat): RosterDoors => ({
  view: viewOver(api(s.person), CO),
  accountId: CO,
  viewingKey: KEY,
  signingSecret: s.signingSecret as Hex,
  label: LABEL,
  account: ADDRESS,
  reads: acmeReads,
  entered: s.entered
});
const offer = (s: Seat, o: { signingSecret?: Hex; signerId?: string } = {}) =>
  offerVaultKeysHere(
    CO,
    {
      signerId: o.signerId ?? ID[s.person]!,
      signingSecret: o.signingSecret ?? (s.signingSecret as Hex),
      committeeKey: s.committeeKey,
      ...walletOf(s),
      companyKey: walletOf(s).companyKey as Hex,
      entry: s.statement,
      viewingKey: KEY as Hex
    },
    viewOver(api(s.person), CO)
  );
const offers = async () => bodyList(await api('ada')(`/api/accounts/${CO}/vault-keys/offers`), 'offers');
const offeredBy = async () =>
  (await offers()).map((o) => ({ seat: bodyString(o, 'seat'), person: bodyString(o, 'person') }));
const rosterNow = async () => {
  const rec = servedAccountOf(await api('ada')(`/api/accounts/${CO}`));
  return { account: openAccount(rec, KEY), version: rec.roster?.version ?? 0 };
};
const keysOf = async (s: Seat) =>
  rosterVaultKeys((await rosterNow()).account).find((r) => r.signerId === ID[s.person])!.keys;

/** Ada's device files the roster's next version through the service's own roster route, and enters it once kept: the service's answer. */
const rosterFiledByAda = async (rec: SealedCompanyRecord, rest: { folded: string[]; index: unknown }) => {
  const r = await sendAs('ada')(`/api/accounts/${CO}/roster`, {
    method: 'POST',
    body: JSON.stringify({ roster: { version: rec.version, message: toCompanyWire(rec) }, ...rest })
  });
  if (r.status === 201) await ADA.entered.enter([companyRecordEntry(rec)]);
  return r;
};

describe("A NEW SIGNER'S VAULT KEYS, OFFERED", () => {
  it('AN OFFER IS KEPT SEALED, WITH NO WALLET KEY AND NOTHING ONLY A WALLET KEY CHECKS, AND NONE FOR A SEAT THE CHAIN DOES NOT HOLD', async () => {
    /* RED WHEN: the old body - the viewing key beside the keys, for the service to write into the roster - is taken. */
    const old = await sendAs('bo')(`/api/accounts/${CO}/vault-keys`, {
      method: 'PUT',
      body: JSON.stringify({
        viewingKey: KEY,
        committeeKey: BO.committeeKey,
        recordsKey: 'ab'.repeat(32),
        signature: 'ab'.repeat(64)
      })
    });
    expect(old.status).toBe(400);
    /* RED WHEN: an offer for a seat the chain does not hold is kept. */
    const unheld = await offer(CY).catch((e) => e);
    expect(unheld.status).toBe(409);
    expect(await offers()).toEqual([]);
    await offer(BO);
    /* RED WHEN: a signer's wallet key, or a signature only it checks, is in anything the service keeps or hands to members. */
    const kept =
      JSON.stringify(await readCompany((reads) => reads.vaultKeysOffersOf())) + JSON.stringify(await offers());
    expect(kept).not.toContain(BO.committeeKey.value.toLowerCase());
    expect(kept).not.toContain(BO.statement.signature);
    expect(kept).not.toContain(walletOf(BO).recordsKey.signature);
    expect((await offeredBy()).map((o) => `${o.seat} ${o.person}`)).toEqual([`${BO.seat} bo`]);
  });

  it('ONE OFFER IS KEPT PER SEAT, A NEW ONE REPLACING THE OLD, AND IT IS NOT READ AS THE ROSTER', async () => {
    /* An offer carrying a field beside the ones an offer has: checked, and kept without it. */
    const extra = { ...walletOf(BO) };
    await offerVaultKeysHere(
      CO,
      {
        signerId: ID.bo!,
        signingSecret: BO.signingSecret as Hex,
        committeeKey: BO.committeeKey,
        entry: BO.statement,
        ...extra,
        companyKey: extra.companyKey as Hex,
        viewingKey: KEY as Hex
      },
      viewOver(
        readRoutesOver(
          async (path, init) => {
            const taken = bodyField(JSON.parse(String(init?.body)), 'offer');
            return api('bo')(path, {
              ...init,
              body: JSON.stringify({
                offer: { ...(typeof taken === 'object' ? taken : {}), note: 'a secret a page should never send' }
              })
            });
          },
          { directory: 'empty', newest: 'none-entered' }
        ),
        CO
      )
    );
    /* RED WHEN: whatever else a client sends with an offer is kept and handed to every member. */
    expect(JSON.stringify(await offers())).not.toContain('a secret a page should never send');
    await offer(BO);
    await offer(BO);
    /* RED WHEN: a seat's offers pile up, or the service attributes one to anybody but who is signed in. */
    expect((await offeredBy()).map((o) => `${o.seat} ${o.person}`)).toEqual([`${BO.seat} bo`]);
    /* RED WHEN: an offer is written into the roster, or counted as a signer's keys, before a believed seat folds it. */
    expect(await keysOf(BO)).toBeNull();
  });
});

describe('OFFERS, FOLDED BY A SEAT THE COMPANY BELIEVES', () => {
  it('A FOLD BY A SEAT THE COMPANY DOES NOT BELIEVE IS REFUSED, AND THE OFFER STAYS OPEN', async () => {
    const before = await rosterNow();
    /* RED WHEN: a seat the chain does not hold files the roster with the offers in it; its own device refuses before sending. */
    const refused = await foldOffersHere(deviceOf(CY)).catch((e: unknown) => e);
    expect(String(bodyField(refused, 'message'))).toMatch(/may not file the company's roster.*Nothing was filed/su);
    expect((await rosterNow()).version).toBe(before.version);
    expect(await keysOf(BO)).toBeNull();
    expect(await offers()).toHaveLength(1);
  });

  it('A FOLD WHOSE INDEX IS NOT WRITTEN KEEPS NOTHING: THE ROSTER, THE OFFERS LET GO AND THE INDEX ARE ONE WRITE', async () => {
    const before = await rosterNow();
    const indexBefore = await readCompany((reads) => reads.getVaultKeyIndex());
    const under = PostgresCompanyRecords.prototype.under;
    const failing = vi.spyOn(PostgresCompanyRecords.prototype, 'under').mockImplementation(function (
      this: PostgresCompanyRecords,
      scope
    ) {
      const kept = under.call(this, scope);
      return {
        ...kept,
        file: (rec, entries, also) =>
          kept.file(rec, entries, async (ops) => {
            await also?.({ ...ops, putVaultKeyIndex: () => Promise.reject(new Error('the index write failed')) });
          })
      };
    });
    try {
      await foldOffersHere(deviceOf(ADA)).catch((e: unknown) => e);
    } finally {
      failing.mockRestore();
    }
    /* RED WHEN: the roster or the offers let go are written in a transaction of their own, so a failed index write leaves them. */
    expect((await rosterNow()).version).toBe(before.version);
    expect(await offers()).toHaveLength(1);
    expect(await readCompany((reads) => reads.getVaultKeyIndex())).toEqual(indexBefore);
  });

  it('A GOOD OFFER FOLDS INTO THE ROSTER AS ITS SIGNER SIGNED IT, AND THE OFFER IS GONE WITH THAT FILING', async () => {
    const folded = await foldOffersHere(deviceOf(ADA));
    expect(folded).toEqual({ folded: [BO.seat], refused: [] });
    /* RED WHEN: a folded offer is left open, to be folded again or read as still waiting. */
    expect(await offers()).toEqual([]);
    /* RED WHEN: the keys folded are not the ones Bo's device signed, or land in anybody else's entry. */
    const kept = await keysOf(BO);
    expect(kept?.committeeKey).toEqual(BO.committeeKey);
    expect(kept?.recordsKeySeat).toBe(BO.seat);
    expect((await keysOf(ADA))?.committeeKey).toEqual(ADA.committeeKey);
    /* The roster's next version is a record Ada's seat filed, and the index of the company's vault keys is the one made from it. */
    expect((await rosterNow()).version).toBe(2);
    /* RED WHEN: a roster filed from a device is not entered in the company's records, or as other bytes than the one kept. */
    /* The first roster was entered as Acme was founded; the version filed here is entered beside it. */
    const entered = (await entriesHeld(CO)).filter(
      (e) => e.store === 'company' && e.kind === 'roster' && e.version > 1
    );
    expect(entered.map(({ filedBy: _f, ...body }) => body)).toEqual([
      companyRecordEntry((await keptNow.at(CO).read((reads) => reads.newestRoster()))!)
    ]);
    expect(entered[0]!.filedBy.publicKey).toBe(ADA.statement.signingKey);
    /* Bo's entry keeps the directory entry his own wallet signed, beside his keys. */
    const bo = (await rosterNow()).account.signers.find((x) => x.id === ID.bo)!;
    expect(bo.directoryEntry?.statement).toEqual(BO.statement);
    /* RED WHEN: the index the service keeps carries a wallet key. */
    expect(await readCompany((reads) => reads.getVaultKeyIndex())).not.toHaveProperty('committeeKeys');
    expect(JSON.stringify(await readCompany((reads) => reads.getVaultKeyIndex()))).not.toContain(
      BO.committeeKey.value.toLowerCase()
    );
  });

  it('AN OFFER THAT DOES NOT MATCH THE ROSTER IS REFUSED, NEVER FOLDED, AND STAYS OPEN UNTIL ITS OWN SIGNER OFFERS AGAIN', async () => {
    const before = (await rosterNow()).version;
    /* Bo's wallet and filing key, offered for Ada's roster entry: the service can check only the entry, the device the roster. */
    await offer(BO, { signerId: ID.ada });
    expect(await offers()).toHaveLength(1);
    const folded = await foldOffersHere(deviceOf(ADA));
    /* RED WHEN: a device folds an offer whose own entry is not for the seat and signing key the roster holds for that signer. */
    expect(folded.folded).toEqual([]);
    expect(folded.refused.map((r) => r.seat)).toEqual([BO.seat]);
    expect((await keysOf(ADA))?.committeeKey).toEqual(ADA.committeeKey);
    /* RED WHEN: an offer a fold refused is let go, so any believed filer could drop any signer's open offer. */
    expect((await offeredBy()).map((o) => `${o.seat} ${o.person}`)).toEqual([`${BO.seat} bo`]);
    /* Nothing was folded, so nothing was filed. */
    expect((await rosterNow()).version).toBe(before);
    /* Ada's own wallet and filing key, with an entry naming Bo's seat: the service keeps no offer for a seat that is not hers. */
    const identity = identityFromSecret(new Uint8Array(32).fill(ADA.n));
    const elsewhere = signDirectoryEntry(
      identity,
      LABEL,
      ADDRESS,
      new Uint8Array(32).fill(ADA.n + 100),
      ADA.statement.signingKey,
      BO.seat
    );
    const notHers = await offerVaultKeysHere(
      CO,
      {
        signerId: ID.ada!,
        signingSecret: ADA.signingSecret as Hex,
        committeeKey: ADA.committeeKey,
        entry: elsewhere,
        companyKey: walletOf(ADA).companyKey as Hex,
        viewingKey: KEY as Hex,
        recordsKey: signRecordsKey(identity, LABEL, ADDRESS, new Uint8Array(32).fill(ADA.n + 100), BO.seat)
      },
      viewOver(api('ada'), CO)
    ).catch((e) => e);
    /* RED WHEN: one member's offer is kept for a seat the directory names only as another member's. */
    expect([notHers.status, notHers.body?.refused]).toEqual([403, 'not-your-seat']);
    /* Ada's own wallet signs an entry for her own seat naming Bo's filing key, and the keys are signed with it: the service holds them to that entry and keeps them. */
    const lent = signDirectoryEntry(
      identity,
      LABEL,
      ADDRESS,
      new Uint8Array(32).fill(ADA.n + 100),
      BO.statement.signingKey,
      ADA.seat
    );
    await offerVaultKeysHere(
      CO,
      {
        signerId: ID.ada!,
        signingSecret: BO.signingSecret as Hex,
        committeeKey: ADA.committeeKey,
        entry: lent,
        companyKey: walletOf(ADA).companyKey as Hex,
        recordsKey: walletOf(ADA).recordsKey,
        viewingKey: KEY as Hex
      },
      viewOver(api('ada'), CO)
    );
    /* RED WHEN: a device folds keys not signed by the signing key the roster keeps for that signer, or an entry for another seat. */
    const both = await foldOffersHere(deviceOf(ADA));
    expect(both.folded).toEqual([]);
    expect(both.refused.map((r) => r.seat).sort()).toEqual([ADA.seat, BO.seat].sort());
    expect((await keysOf(ADA))?.committeeKey).toEqual(ADA.committeeKey);
    expect((await offeredBy()).map((o) => o.person).sort()).toEqual(['ada', 'bo']);
    expect((await rosterNow()).version).toBe(before);
    /* Each signer offers again, from their own entry: the keys the roster already holds, folded, and both offers let go with that filing. */
    await offer(BO);
    await offer(ADA);
    expect([...(await foldOffersHere(deviceOf(ADA))).folded].sort()).toEqual([ADA.seat, BO.seat].sort());
    expect(await offers()).toEqual([]);
    expect((await rosterNow()).version).toBe(before + 1);
  });

  it('AN OFFER IS KEPT ONLY FOR THE PERSON WHOSE OWN ENTRY NAMES ITS SEAT, AND ONLY THEY REPLACE IT', async () => {
    /* Ada's own wallet signs an entry for Bo's seat under her own filing key: the directory names Bo there. */
    const identity = identityFromSecret(new Uint8Array(32).fill(ADA.n));
    const forBosSeat = signDirectoryEntry(
      identity,
      LABEL,
      ADDRESS,
      new Uint8Array(32).fill(ADA.n + 100),
      ADA.statement.signingKey,
      BO.seat
    );
    const squat = await offerVaultKeysHere(
      CO,
      {
        signerId: ID.bo!,
        signingSecret: ADA.signingSecret as Hex,
        committeeKey: ADA.committeeKey,
        entry: forBosSeat,
        companyKey: walletOf(ADA).companyKey as Hex,
        viewingKey: KEY as Hex,
        recordsKey: signRecordsKey(identity, LABEL, ADDRESS, new Uint8Array(32).fill(ADA.n + 100), BO.seat)
      },
      viewOver(api('ada'), CO)
    ).catch((e) => e);
    /* RED WHEN: a member is kept an offer for a seat the directory names as another person's, with no open offer in the way. */
    expect([squat.status, squat.body?.refused]).toEqual([403, 'not-your-seat']);
    expect(await offers()).toEqual([]);
    /* Bo's offer is open; Bo replaces it himself, and nobody else does. */
    await offer(BO);
    const replaced = await sendAs('ada')(`/api/accounts/${CO}/vault-keys`, {
      method: 'PUT',
      body: JSON.stringify({ offer: (await offers())[0] })
    });
    /* RED WHEN: another member's copy of Bo's own offer is kept, attributed to them, for a seat the directory names only as Bo's. */
    expect([replaced.status, bodyField(replaced.body, 'refused')]).toEqual([403, 'not-your-seat']);
    expect((await offeredBy()).map((o) => o.person)).toEqual(['bo']);
    await offer(BO);
    expect((await offeredBy()).map((o) => o.person)).toEqual(['bo']);
    await foldOffersHere(deviceOf(ADA));
    expect(await offers()).toEqual([]);
  });

  it("AN OFFER A FILING SAYS IT FOLDED IS LET GO ONLY WHEN THE FILING'S INDEX HOLDS ITS KEYS", async () => {
    /* Bo offers again the keys the roster already holds for him: a waiting slot, open until a filing that holds them. */
    await offer(BO);
    expect(await offers()).toHaveLength(1);
    const now = await rosterNow();
    const file = async (index: ReturnType<typeof vaultKeyIndexOf>) => {
      const version = (await keptNow.at(CO).read((reads) => reads.newestRoster()))!.version + 1;
      const rec = signedWithItsEntry(
        sealRoster(CO, { name: 'Acme', signers: now.account.signers }, version, 0, KEY),
        ADA.signingSecret as Hex
      );
      const r = await rosterFiledByAda(rec, { folded: [BO.seat], index });
      expect(r.status).toBe(201);
    };
    /* A filing that names Bo's offer as folded, with an index that does not hold his keys. */
    const held = vaultKeyIndexOf({ id: CO, signers: now.account.signers });
    const bosRecordsKey = (await keysOf(BO))!.recordsKey;
    await file({ ...held, readers: held.readers.filter((r) => r !== bosRecordsKey) });
    /* RED WHEN: the service lets go an offer the filing names but does not hold. */
    expect(await offers()).toHaveLength(1);
    await file(held);
    /* RED WHEN: an offer the filing holds is left open. */
    expect(await offers()).toEqual([]);
  });

  it('AN OFFER WHOSE OWN ENTRY IS FOR ANOTHER SEAT THAN THE ROSTER HOLDS FOR ITS SIGNER IS REFUSED BY THE SERVICE, AND BY A DEVICE IF THE SERVICE KEPT IT', async () => {
    /* Bo's own keys and records-key statement, beside an entry Bo's wallet signed for Ada's seat under his own filing key. */
    const identity = identityFromSecret(new Uint8Array(32).fill(BO.n));
    const forAda = signDirectoryEntry(
      identity,
      LABEL,
      ADDRESS,
      new Uint8Array(32).fill(BO.n + 100),
      BO.statement.signingKey,
      ADA.seat
    );
    const ask = {
      signerId: ID.bo!,
      signingSecret: BO.signingSecret as Hex,
      committeeKey: BO.committeeKey,
      entry: forAda,
      companyKey: walletOf(BO).companyKey as Hex,
      recordsKey: walletOf(BO).recordsKey,
      viewingKey: KEY as Hex
    };
    const refused = await offerVaultKeysHere(CO, ask, viewOver(api('bo'), CO)).catch((e) => e);
    /* RED WHEN: the service keeps an offer for a seat its directory names as another person's. */
    expect([refused.status, refused.body?.refused]).toEqual([403, 'not-your-seat']);
    expect(await offers()).toEqual([]);
    /* A service that kept it anyway: the device that folds holds it to the roster, which the service cannot change. */
    let sent: { offer: VaultKeysOffer } | null = null;
    await offerVaultKeysHere(
      CO,
      ask,
      viewOver(
        readRoutesOver(
          async (_path, init) => {
            sent = JSON.parse(String(init?.body));
            return {};
          },
          { directory: 'empty', newest: 'none-entered' }
        ),
        CO
      )
    );
    await keptNow.vaultKeysOffer(CO, { ...sent!.offer, person: 'bo' });
    /* RED WHEN: a device folds an offer whose own entry is not for the seat the roster holds for that signer, and keeps that entry as theirs. */
    expect((await foldOffersHere(deviceOf(ADA))).refused.map((r) => r.seat)).toEqual([ADA.seat]);
    const bo = (await rosterNow()).account.signers.find((x) => x.id === ID.bo)!;
    expect(bo.directoryEntry?.statement).toEqual(BO.statement);
    await keptNow.vaultKeysOffersGone(CO, [{ seat: ADA.seat, person: 'bo' }]);
  });

  it('AN OFFER NO KEY THIS DEVICE HOLDS OPENS IS REFUSED FOR THE REASON THE SHARED OPENING STEP GIVES, AND STAYS OPEN', async () => {
    await offerVaultKeysHere(
      CO,
      {
        signerId: ID.bo!,
        signingSecret: BO.signingSecret as Hex,
        committeeKey: BO.committeeKey,
        ...walletOf(BO),
        companyKey: walletOf(BO).companyKey as Hex,
        entry: BO.statement,
        viewingKey: 'd4'.repeat(32) as Hex
      },
      viewOver(api('bo'), CO)
    );
    const kept = (await readCompany((reads) => reads.vaultKeysOffersOf())).find(
      (o) => o.seat === BO.seat
    )! as VaultKeysOffer;
    const why = vaultKeysOfferOpened(CO, kept, KEY as Hex, LABEL, ADDRESS);
    expect(typeof why).toBe('string');
    const before = (await rosterNow()).version;
    const folded = await foldOffersHere(deviceOf(ADA));
    /* RED WHEN: the fold gives a reason of its own for an offer it cannot open, so the page's readiness and the fold can part on one offer. */
    expect(folded).toEqual({ folded: [], refused: [{ seat: BO.seat, why: `the offer is refused: ${why}.` }] });
    expect((await rosterNow()).version).toBe(before);
    await keptNow.vaultKeysOffersGone(CO, [{ seat: BO.seat, person: 'bo' }]);
  });

  it("AN OFFER IS NEVER FOLDED INTO AN ENTRY REFUSED FOR GOOD: THE VERSION FILED NEXT TAKES THE SIGNER'S ENTRY FROM AN OLDER VERSION", async () => {
    /* Ada's seat files Bo's entry naming another person: every device refuses that entry, for good. */
    const now = await rosterNow();
    const honestBo = now.account.signers.find((x) => x.id === ID.bo)!;
    const version = (await keptNow.at(CO).read((reads) => reads.newestRoster()))!.version + 1;
    const signers = now.account.signers.map((x) => (x.id === ID.bo ? { ...x, userId: 'mallory' } : x));
    const rec = signedWithItsEntry(
      sealRoster(CO, { name: 'Acme', signers }, version, 0, KEY),
      ADA.signingSecret as Hex
    );
    expect((await rosterFiledByAda(rec, { folded: [], index: vaultKeyIndexOf({ id: CO, signers }) })).status).toBe(201);
    await offer(BO);
    const folded = await foldOffersHere(deviceOf(ADA));
    expect(folded.folded).toEqual([BO.seat]);
    const bo = () => rosterNow().then((r) => r.account.signers.filter((x) => x.id === ID.bo));
    /* RED WHEN: a device folds an offer into an entry it does not believe, and files that entry on as if it did. */
    expect((await bo()).map((x) => x.userId)).toEqual([honestBo.userId]);
    expect((await keptNow.at(CO).read((reads) => reads.newestRoster()))!.version).toBe(version + 1);
    expect(await offers()).toEqual([]);
    /* Bo's vault keys rewritten by Ada's seat: the fold that follows carries his own keys from the version before, never Ada's. */
    const adas = walletOf(ADA).recordsKey;
    const rewritten = (await rosterNow()).account.signers.map((x) =>
      x.id === ID.bo
        ? {
            ...x,
            vaultKeys: signVaultKeys(
              CO,
              ID.bo!,
              {
                committeeKey: BO.committeeKey,
                recordsKey: adas.recordsKey as Hex,
                recordsKeyStatement: adas.signature as Hex,
                recordsKeySeat: BO.seat as Hex
              },
              ADA.signingSecret as Hex
            )
          }
        : x
    );
    const v2 = version + 2;
    const rec2 = signedWithItsEntry(
      sealRoster(CO, { name: 'Acme', signers: rewritten }, v2, 0, KEY),
      ADA.signingSecret as Hex
    );
    expect(
      (await rosterFiledByAda(rec2, { folded: [], index: vaultKeyIndexOf({ id: CO, signers: rewritten }) })).status
    ).toBe(201);
    await offer(BO);
    expect((await foldOffersHere(deviceOf(ADA))).folded).toEqual([BO.seat]);
    /* RED WHEN: a fold writes into an entry the device refuses for anything but the witness the offer brings. */
    expect((await bo()).map((x) => x.vaultKeys?.signature)).not.toContain(
      rewritten.find((x) => x.id === ID.bo)!.vaultKeys!.signature
    );
    expect(await offers()).toEqual([]);
  });

  it('AN OFFER FOR A NEW SIGNER IS NOT FOLDED WHEN THE ENTRY IT WOULD MAKE IS NOT ONE THE DEVICE BELIEVES', async () => {
    /* Dee is admitted at a seat the chain holds; her own device has not filed her directory entry, so nothing proves her wallet yet. */
    const DEE = seatOf('dee', 4);
    const now = await rosterNow();
    const deeEntry = {
      ...now.account.signers.find((x) => x.id === ID.bo)!,
      id: 'sgn_dee',
      name: 'dee',
      userId: 'dee',
      leafCommitment: DEE.seat as Hex,
      signingPublicKey: DEE.statement.signingKey as Hex,
      vaultKeys: null,
      directoryEntry: null
    };
    const signers = [...now.account.signers, deeEntry];
    const version = (await keptNow.at(CO).read((reads) => reads.newestRoster()))!.version + 1;
    const rec = signedWithItsEntry(
      sealRoster(CO, { name: 'Acme', signers }, version, 0, KEY),
      ADA.signingSecret as Hex
    );
    chains.set(CO, seated([ADA, BO, DEE]));
    try {
      expect((await rosterFiledByAda(rec, { folded: [], index: vaultKeyIndexOf({ id: CO, signers }) })).status).toBe(
        201
      );
      /* An offer for Dee's seat signed by Bo's wallet, which already signed Bo's entry: a service that kept it, as one could. */
      const bos = identityFromSecret(new Uint8Array(32).fill(BO.n));
      const entry = signDirectoryEntry(
        bos,
        LABEL,
        ADDRESS,
        new Uint8Array(32).fill(BO.n + 100),
        DEE.statement.signingKey,
        DEE.seat
      );
      let sent: { offer: VaultKeysOffer } | null = null;
      await offerVaultKeysHere(
        CO,
        {
          signerId: 'sgn_dee',
          signingSecret: DEE.signingSecret as Hex,
          committeeKey: BO.committeeKey,
          entry,
          companyKey: walletOf(BO).companyKey as Hex,
          recordsKey: signRecordsKey(bos, LABEL, ADDRESS, new Uint8Array(32).fill(BO.n + 100), DEE.seat),
          viewingKey: KEY as Hex
        },
        viewOver(
          readRoutesOver(
            async (_path, init) => {
              sent = JSON.parse(String(init?.body));
              return {};
            },
            { directory: 'empty', newest: 'none-entered' }
          ),
          CO
        )
      );
      await keptNow.vaultKeysOffer(CO, { ...sent!.offer, person: 'dee' });
      const folded = await foldOffersHere(deviceOf(ADA));
      /* RED WHEN: a fold makes an entry the device itself would refuse - a wallet no opening proves for her seat - and files it. */
      expect(folded.folded).toEqual([]);
      expect(folded.refused.map((r) => r.seat)).toEqual([DEE.seat]);
      expect((await keptNow.at(CO).read((reads) => reads.newestRoster()))!.version).toBe(version);
    } finally {
      await keptNow.vaultKeysOffersGone(CO, [{ seat: DEE.seat, person: 'dee' }]);
      chains.set(CO, seated([ADA, BO]));
    }
  });
});

describe('VAULT KEYS ARE KEPT FOR ANY ENTRY THE PERSON FILED FOR THE SEAT, NEVER BY WHICH ENTRY CAME FIRST', () => {
  it("a member's entry filed first on a newcomer's seat does not stop the newcomer's vault keys being kept, and the squatter's own keys for their own seat are kept too", async () => {
    /* Dee is a newcomer, seated on the chain; before her device files her entry, Bo files one for her seat under his own wallet and filing key. */
    const DEE = seatOf('dee', 5);
    const acme = (await readCompany((reads) => reads.getAccount()))!;
    await keptNow.account({ ...acme, memberUserIds: [...acme.memberUserIds, 'dee'] });
    chains.set(CO, seated([ADA, BO, DEE]));
    try {
      const file = async (person: string, entry: unknown) => {
        const version = (await readCompany((reads) => reads.directoryFilingsOf())).length + 1;
        return sendAs(person)(`/api/accounts/${CO}/directory/${version}`, {
          method: 'POST',
          body: JSON.stringify({ company: CO, version, change: { kind: 'claim', entry } })
        });
      };
      const bosWallet = identityFromSecret(new Uint8Array(32).fill(BO.n));
      const bosForDees = directoryEntryMade({
        company: CO,
        person: 'bo',
        committeeKey: BO.committeeKey,
        opening: DEE.opening,
        signingSecret: BO.signingSecret as Hex,
        viewingKey: KEY,
        signed: signDirectoryEntry(
          bosWallet,
          LABEL,
          ADDRESS,
          new Uint8Array(32).fill(BO.n + 100),
          BO.statement.signingKey,
          DEE.seat
        )
      });
      expect((await file('bo', bosForDees)).status).toBe(201);
      expect((await file('dee', DEE.entry)).status).toBe(201);
      /* Bo offers keys for Dee's seat first, under the entry he filed on it. */
      await offerVaultKeysHere(
        CO,
        {
          signerId: 'sgn_dee',
          signingSecret: BO.signingSecret as Hex,
          committeeKey: BO.committeeKey,
          viewingKey: KEY as Hex,
          entry: signDirectoryEntry(
            bosWallet,
            LABEL,
            ADDRESS,
            new Uint8Array(32).fill(BO.n + 100),
            BO.statement.signingKey,
            DEE.seat
          ),
          companyKey: walletOf(BO).companyKey as Hex,
          recordsKey: signRecordsKey(bosWallet, LABEL, ADDRESS, new Uint8Array(32).fill(BO.n + 100), DEE.seat)
        },
        viewOver(api('bo'), CO)
      );
      /* RED WHEN: the service takes the first entry, or the first offer, for the seat as its holder, so the squatter keeps Dee's keys out. */
      await offer(DEE, { signerId: 'sgn_dee' });
      /* RED WHEN: a person who filed an entry on another seat is refused keys for their own, by person alone. */
      await offer(BO);
      expect((await offeredBy()).map((o) => `${o.seat} ${o.person}`).sort()).toEqual(
        [`${BO.seat} bo`, `${DEE.seat} bo`, `${DEE.seat} dee`].sort()
      );
    } finally {
      chains.set(CO, seated([ADA, BO]));
    }
  });

  it('TWO ROSTERS FILED AT ONCE UNDER ONE VERSION: ONE IS KEPT, AND THE OTHER IS ANSWERED BY NAME AS A VERSION ALREADY FILED', async () => {
    const now = await rosterNow();
    const version = (await keptNow.at(CO).read((reads) => reads.newestRoster()))!.version + 1;
    const index = vaultKeyIndexOf({ id: CO, signers: now.account.signers });
    const rosterNamed = (name: string) =>
      signedWithItsEntry(
        sealRoster(CO, { name, signers: now.account.signers }, version, 0, KEY),
        ADA.signingSecret as Hex
      );
    /* Both filings read the same next version while the company's head row is held, so both reach the write. */
    const gate = aGate();
    const locked = aGate();
    const held = store()
      .at(await scopeOf())
      .write(async () => {
        locked.open();
        await gate.shut;
      });
    await locked.shut;
    const filing = [rosterNamed('Acme'), rosterNamed('Acme Ltd')].map((rec) =>
      sendAs('ada')(`/api/accounts/${CO}/roster`, {
        method: 'POST',
        body: JSON.stringify({ roster: { version, message: toCompanyWire(rec) }, folded: [], index })
      })
    );
    while ((await waitingOnALock()) < 2) await new Promise((done) => setTimeout(done, 10));
    gate.open();
    await held;
    const answers = await Promise.all(filing);
    /* RED WHEN: the filing that lost the race is answered 503, as if the store could not be reached. */
    expect(answers.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(bodyField(answers.find((r) => r.status === 409)!.body, 'refused')).toBe('version-already-filed');
    expect((await keptNow.at(CO).read((reads) => reads.newestRoster()))!.version).toBe(version);
  });
});

describe("AN OFFER ACROSS A CHANGE OF THE COMPANY'S KEY", () => {
  it("NO OFFER IS SEALED AND NONE IS FOLDED WHILE THE COMPANY'S KEY IS BEING CHANGED", async () => {
    const { CompanyKeyBeingChanged } = await import('vaults-web-shared/company-key-here.js');
    /* The company's keys after a signer's removal is carried out on the chain, before the key they held is replaced. */
    const paused = {
      epoch: 0,
      key: KEY as Hex,
      newest: 0,
      keyAt: (): Hex => KEY as Hex,
      sealing: () => {
        throw new CompanyKeyBeingChanged("the company's key is being changed");
      }
    };
    chains.set(CO, seated([ADA, BO]));
    await offer(BO);
    const kept = JSON.stringify(await readCompany((reads) => reads.vaultKeysOffersOf()));
    /* RED WHEN: an offer is sealed without asking whether sealing is paused, so the signer who left reads it. */
    await expect(
      offerVaultKeysHere(
        CO,
        {
          signerId: ID.bo!,
          signingSecret: BO.signingSecret as Hex,
          committeeKey: BO.committeeKey,
          ...walletOf(BO),
          companyKey: walletOf(BO).companyKey as Hex,
          entry: BO.statement,
          viewingKey: paused
        },
        viewOver(api('bo'), CO)
      )
    ).rejects.toThrow(CompanyKeyBeingChanged);
    expect(JSON.stringify(await readCompany((reads) => reads.vaultKeysOffersOf()))).toBe(kept);
    const version = (await keptNow.at(CO).read((reads) => reads.newestRoster()))!.version;
    /* RED WHEN: a fold files the roster's next version while sealing is paused. */
    await expect(foldOffersHere({ ...deviceOf(ADA), viewingKey: paused })).rejects.toThrow(CompanyKeyBeingChanged);
    expect((await keptNow.at(CO).read((reads) => reads.newestRoster()))!.version).toBe(version);
  });

  it('ONE MADE BEFORE THE CHANGE IS STILL FOLDED AFTER IT, AND ONE MADE AFTER IS SEALED UNDER THE KEY IN FORCE', async () => {
    const key1 = toHex(new Uint8Array(32).fill(0x6d)) as Hex;
    /* A staying seat's keys after one change of the key: the new one in force, the founding key reached through it. */
    const after = {
      epoch: 1,
      key: key1,
      newest: 1,
      keyAt: (e: number): Hex => {
        if (e === 0) return KEY as Hex;
        if (e === 1) return key1;
        throw new Error(`no key at epoch ${e}`);
      },
      sealing: () => ({ key: key1, epoch: 1 })
    };
    chains.set(CO, seated([ADA, BO]));
    await offer(BO);
    /* RED WHEN: an offer made before the change, sealed under the founding key, is refused once the key changes. */
    expect((await foldOffersHere({ ...deviceOf(ADA), viewingKey: after })).folded).toEqual([BO.seat]);
    /* RED WHEN: the roster version a fold files after the change is sealed at the epoch of a key the signer who left holds. */
    expect((await keptNow.at(CO).read((reads) => reads.newestRoster()))!.keyEpoch).toBe(1);
    await offerVaultKeysHere(
      CO,
      {
        signerId: ID.bo!,
        signingSecret: BO.signingSecret as Hex,
        committeeKey: BO.committeeKey,
        ...walletOf(BO),
        companyKey: walletOf(BO).companyKey as Hex,
        entry: BO.statement,
        viewingKey: after
      },
      viewOver(api('bo'), CO)
    );
    const kept = (await readCompany((reads) => reads.vaultKeysOffersOf())).find(
      (o) => o.seat === BO.seat
    )! as VaultKeysOffer;
    /* RED WHEN: an offer made after the change is sealed under the founding key, which the signer who left still holds. */
    expect(typeof openVaultKeysOffer(CO, kept, key1)).toBe('object');
    expect(typeof openVaultKeysOffer(CO, kept, KEY as Hex)).toBe('string');
  });
});
