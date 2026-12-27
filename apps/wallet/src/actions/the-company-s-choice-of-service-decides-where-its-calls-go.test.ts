/** Where an act's calls go is the company's choice of service, read from its own record, and the wallet falls back on its own, saying so in one line. */
import { TEST_MNEMONIC } from '@midnightntwrk/testkit-js';
import { DefaultForkSchedule } from '@midnightntwrk/wallet-sdk';
import { identityFromWords } from 'midnight-identity';
import { readActEnded } from 'midnight-identity/profile/act-channel';
import type { ActEnded, CalledOver, StepAt } from 'midnight-identity/profile/channel';
import type { ActIntentName, ActRequest } from 'midnight-identity/profile/request';
import { of } from 'rxjs';
import { type Hex, newSigningKeypair, unwrapKey } from 'vaults-core/core/crypto.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import { recordsKeypairFrom } from 'vaults-core/midnight/company-nonce-secret.js';
import {
  COMPANY_WRAP_ID,
  type CompanyService,
  openedWithTheCompanyKey,
  OUR_SERVICE,
  sealCompanyService
} from 'vaults-core/midnight/company-service-record.js';
import { recordKeyOf } from 'vaults-core/midnight/record-manifest.js';
import {
  type SealedCompanyRecord,
  SealedRecordWireRefused,
  signCompanyFiling,
  toCompanyWire
} from 'vaults-core/midnight/sealed-record-wire.js';
import {
  dustSpentOn,
  type Finished,
  finishedFrom,
  theFeeFor,
  withItsFeeAdded
} from 'vaults-core/testing/a-call-with-only-its-fee-added.test-support.js';
import { callsIn, type Unproven } from 'vaults-core/testing/a-transaction-the-ledger-built.test-support.js';
import { holdersAdopting } from 'vaults-core/testing/account-holders-adopting.js';
import { bodyList } from 'vaults-core/testing/answer-body.js';
import { accountAddressFrom } from 'vaults-core/testing/branded-ids.js';
import { handedOver, THE_CHAIN_IS_THE_RECORD } from 'vaults-web-shared/hand-over.js';
import { aOneSeatDirectory } from 'vaults-web-shared/testing/a-companys-records-read-here.js';
import type { DirectoryHere } from 'vaults-web-shared/vault-page-doors.js';
import { describe, expect, it, vi } from 'vitest';

import { fieldOf } from '../chain/fields-read-off-unknown-values.js';
import type { OwnWalletDoors } from '../chain/sent-straight-to-the-chain.js';
import {
  aCompanyOfOneSeat,
  anActingChannel,
  anActRequest,
  endedInto,
  judgesServing
} from './a-company-reach.test-support.js';
import { type CompanyReach } from './company-reach.js';
import { companyServiceHere, serviceFromVersions, serviceOpenerFor, versionsNamedIn } from './company-service-read.js';
import { type ActionDefinition, type ActionStep, type Held, type StepContext, StepRefused } from './definition.js';
import { feePayerOf, handOverFor, handOverMarked } from './hand-over-in-the-wallet.js';
import { facadeOf } from './own-wallet-double.test-support.js';
import { runAction } from './run.js';
import { viewOverHolders, viewsOfTheStep } from './step-views.test-support.js';
const person = identityFromWords(TEST_MNEMONIC);
const COMPANY = 'acc_choice';
const ACCOUNT = 'ac'.repeat(32);
const LEAF = 'ae'.repeat(32) as Hex;
const RECORDS_SECRET = recordsKeypairFrom(new Uint8Array(32).fill(7)).secret as Hex;
/** The company's key at epoch 0 and at epoch 1; this device holds the first alone. */
const KEY0 = '0c'.repeat(32) as Hex;
const KEY1 = '1c'.repeat(32) as Hex;
const keyAt = (epoch: number): Hex => {
  if (epoch !== 0)
    throw new Error(
      `this device holds no key of the company at epoch ${epoch}, so nothing sealed under it opens here.`
    );
  return KEY0;
};
const me = {
  signerId: LEAF,
  keyOf: (w: Parameters<typeof unwrapKey>[0]) => unwrapKey(w, RECORDS_SECRET) as Hex,
  companyCopy: openedWithTheCompanyKey(COMPANY, keyAt)
};
/** A version as filed before the company's copy existed: wrapped to the seats named alone. */
const oldForm = (rec: SealedCompanyRecord): SealedCompanyRecord => ({
  ...rec,
  wrapped: rec.wrapped.filter((w) => w.signerId !== COMPANY_WRAP_ID)
});
const signers = [{ id: LEAF, wrappingPublicKey: recordsKeypairFrom(new Uint8Array(32).fill(7)).publicKey as Hex }];
const ADA = newSigningKeypair();
const BEA = newSigningKeypair();
const OWN: CompanyService = { service: 'own', at: 'https://relay.example.com' };
const NONE: CompanyService = { service: 'none' };

const filed = (version: number, by: { secret: string }, choice: CompanyService): SealedCompanyRecord =>
  signCompanyFiling(
    sealCompanyService({ company: COMPANY, version, sealing: { key: KEY0, epoch: 0 }, choice, signers }),
    by.secret as Hex
  );
const believing =
  (...seats: { publicKey: string }[]) =>
  (filer: Hex | null) =>
    filer !== null && seats.some((s) => s.publicKey === filer)
      ? null
      : { code: 'other', says: 'not a seat this device believes' };
type Judge = Parameters<typeof serviceFromVersions>[1]['refusal'];
/** What the company's anchored records show of the record: every version they name, and whether any is withheld. */
const read = (
  served: SealedCompanyRecord[],
  refusal: Judge = believing(ADA, BEA),
  needed = 2,
  o: { named?: readonly number[]; withheld?: string | null; seatedNow?: readonly { publicKey: string }[] } = {}
) =>
  serviceFromVersions(served, {
    company: COMPANY,
    refusal,
    needed,
    me,
    named: o.named ?? served.map((r) => r.version),
    withheld: o.withheld ?? null,
    seatedNow: (filer) => (o.seatedNow ?? [ADA, BEA]).some((x) => x.publicKey === filer)
  });
const unread = (why: RegExp) => ({ unread: expect.stringMatching(why) });

const anAct = (
  fields: Record<string, string>,
  name: ActIntentName = 'approve-proposal',
  shown: unknown[] = []
): Pick<StepContext, 'intent' | 'held' | 'signal' | 'show' | 'sendStraight' | 'confirmFee'> => ({
  intent: { name, fields },
  held: { identity: person, secret: new Uint8Array(32), account: 0 },
  signal: new AbortController().signal,
  show: (words) => {
    shown.push(words);
  },
  /* The person says yes when their own DUST is offered for a fee. */
  confirmFee: async () => true,
  /* The runner's door for a call this wallet sends itself, with no read of the company to check here. */
  sendStraight: viewsOfTheStep(async () => {
    throw new Error('a hand-over reads nothing of the company here');
  }).sendStraight
});
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64');
/** The ledger's own transactions for the words a test wrote, built once each: the call, or it with its fee added. */
const callsRead = new Map<string, Unproven>();
const callOf = (t: { readonly circuit: string; readonly to: string }): Unproven => {
  const key = JSON.stringify([t.to, t.circuit]);
  const call = callsRead.get(key) ?? callsIn([[t.to, t.circuit]]);
  callsRead.set(key, call);
  return call;
};
/** A call read as the ledger's own, with its fee added when its words say one was. */
const wireOf = (raw: Uint8Array): { circuit: string; to: string; fee: boolean } => {
  const parsed: unknown = JSON.parse(Buffer.from(raw).toString());
  const circuit = fieldOf(parsed, 'circuit');
  const to = fieldOf(parsed, 'to');
  if (typeof circuit !== 'string' || typeof to !== 'string') throw new Error('the words name no call');
  return { circuit, to, fee: fieldOf(parsed, 'fee') === true };
};
/** This wallet's ledger. */
const ledger = async () => ({
  Transaction: {
    deserialize: (_s: 'signature', _p: 'proof', b: 'pre-binding' | 'binding', raw: Uint8Array) =>
      b === 'binding' ? finishedFrom(raw) : callOf(wireOf(raw))
  }
});
/* The person's wallet: no DUST of its own to pay with, and every call it sends logged. */
const aChain = (log: unknown[]) => ({
  ownWallet: () => ({
    ledger,
    signSegment: () => vi.fn<ReturnType<OwnWalletDoors['signSegment']>>(),
    facade: async () =>
      facadeOf({
        dust: {
          state: {
            subscribe: (w: { next: (s: unknown) => void }) => {
              w.next({ progress: { isConnected: true, isStrictlyComplete: () => true } });
              return { unsubscribe: () => undefined };
            }
          }
        },
        state: () => of({ activeProtocolVersion: DefaultForkSchedule.v9 }),
        adoptTransaction: finishedFrom,
        estimateTransactionFee: async (call: Finished) => dustSpentOn(call),
        balanceFinalizedTransaction: async () => {
          throw new Error('no fee is paid from this wallet');
        },
        signRecipe: async (r: unknown) => r,
        finalizeRecipe: async (r: unknown) => r,
        submitTransaction: async () => {
          log.push('sent to the chain');
        },
        revert: async () => undefined
      })
  }),
  ownServiceSend: async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    log.push({ url: input instanceof Request ? input.url : String(input), init: init ?? {} });
    return new Response('{}', { status: 200 });
  }
});
/* Our fee sponsorship: hands the call back with one DUST spend added, logging that it was asked. */
const sponsorship = (log: unknown[]) => async (tx: string) => {
  log.push('sponsored');
  return { tx: Buffer.from(withItsFeeAdded(finishedFrom(Buffer.from(tx, 'base64'))).serialize()).toString('base64') };
};
const APPROVE = { kind: 'account-call', contract: ACCOUNT, circuit: 'approve' } as const;

/** What handing one call over ended as, and whether it is said as not sent. */
const handing = async (over: ReturnType<typeof handOverFor>) => {
  const e: unknown = await handedOver(over, {
    tx: b64({ circuit: 'approve', to: ACCOUNT }),
    call: APPROVE,
    before: THE_CHAIN_IS_THE_RECORD
  }).then(
    () => null,
    (x: unknown) => x
  );
  return { refused: e === null ? null : messageOf(e), nothingWasSent: fieldOf(e, 'nothingWasSent') };
};

describe("THE CHOICE IN FORCE IS READ FROM THE COMPANY'S RECORD", () => {
  it("ours, the company's own and none are each the choice two believed seats filed", () => {
    for (const choice of [OUR_SERVICE, OWN, NONE]) {
      /* RED WHEN: a choice the company agreed on is not the one this wallet reads from its record. */
      expect(read([filed(1, ADA, choice), filed(2, BEA, choice)])).toEqual({ choice });
    }
  });

  it("one seat's choice is not applied without as many seats as a policy change needs", () => {
    /* RED WHEN: one seat's version alone sends every seat's calls to another service. */
    expect(read([filed(1, ADA, OWN)])).toMatchObject({ choice: OUR_SERVICE });
    /* RED WHEN: a version filed by a key the company's directory does not believe, and its records do not name, is counted. */
    expect(read([filed(1, BEA, OWN), filed(2, ADA, OWN)], believing(ADA), 2, { named: [2] })).toEqual({
      choice: OUR_SERVICE,
      unchosen: expect.any(String)
    });
    /* RED WHEN: a version the company's records name and this device refuses is dropped from the count instead of leaving the choice unread. */
    expect(read([filed(1, BEA, OWN), filed(2, ADA, OWN)], believing(ADA))).toEqual(
      unread(/not a seat this device believes/u)
    );
    /* RED WHEN: the number of seats needed is not the one the company's policy change needs. */
    expect(read([filed(1, ADA, OWN), filed(2, BEA, OWN)], believing(ADA, BEA), 3)).toMatchObject({
      choice: OUR_SERVICE
    });
  });

  it('a version not believed is dropped unopened; a believed version that will not open leaves the choice unread', () => {
    const notMine = (by: { secret: string }) =>
      signCompanyFiling(
        oldForm(
          sealCompanyService({
            company: COMPANY,
            version: 2,
            sealing: { key: KEY0, epoch: 0 },
            choice: OWN,
            signers: [{ id: 'someone', wrappingPublicKey: signers[0]!.wrappingPublicKey }]
          })
        ),
        by.secret as Hex
      );
    const outsider = newSigningKeypair();
    /* RED WHEN: a version no believed seat filed, which this seat cannot open, stops the company's agreed choice. */
    expect(
      read([filed(1, ADA, NONE), notMine(outsider), filed(3, BEA, NONE)], believing(ADA, BEA), 2, { named: [1, 3] })
    ).toEqual({ choice: NONE });
    /* RED WHEN: a believed version this seat cannot open is passed over, or read as our service. */
    expect(read([filed(1, ADA, OWN), notMine(BEA)])).toEqual(
      unread(/version 2 of the company's choice of service was not sealed to this seat/u)
    );
  });

  it("a removed seat's filing is not counted; a choice it agreed is then unread, never ours or an older choice", () => {
    /* RED WHEN: a seat no longer seated still counts toward the company's choice by a filing it made while seated. */
    expect(read([filed(1, ADA, OWN), filed(2, BEA, OWN)], believing(ADA, BEA), 2, { seatedNow: [BEA] })).toEqual(
      unread(/agreed by signers who are no longer seated.*A seated signer files the choice again/u)
    );
    /* RED WHEN: a seat leaving brings back an older choice, or ours, without the seated signers filing it. */
    expect(read([filed(1, BEA, NONE), filed(2, ADA, OWN)], believing(ADA, BEA), 1, { seatedNow: [BEA] })).toEqual(
      unread(/no longer seated/u)
    );
    expect(read([filed(1, ADA, OWN)], believing(ADA, BEA), 1, { seatedNow: [BEA] })).toEqual(
      unread(/no longer seated/u)
    );
    /* RED WHEN: a removed seat's ask that never reached the bar stops a company that never agreed a choice. */
    expect(read([filed(1, ADA, OWN)], believing(ADA, BEA), 2, { seatedNow: [BEA] })).toEqual({
      choice: OUR_SERVICE,
      unchosen: expect.any(String)
    });
    /* RED WHEN: the seated signers filing the agreed choice again does not bring it back into force. */
    expect(
      read([filed(1, ADA, OWN), filed(2, BEA, OWN), filed(3, BEA, OWN)], believing(ADA, BEA), 1, { seatedNow: [BEA] })
    ).toEqual({ choice: OWN });
  });
});

describe('A SIGNER SEATED AFTER THE CHOICE WAS FILED, WITH NOBODY FILING IT AGAIN', () => {
  /* Two seats filed the choice before this one was seated, sealed to them and to the company's key at epoch 0. */
  const before = [
    { id: 'f1'.repeat(32), wrappingPublicKey: recordsKeypairFrom(new Uint8Array(32).fill(9)).publicKey as Hex }
  ];
  const sealedAt = (
    key: Hex,
    epoch: number,
    version: number,
    by: { secret: string },
    choice: CompanyService
  ): SealedCompanyRecord =>
    signCompanyFiling(
      sealCompanyService({ company: COMPANY, version, sealing: { key, epoch }, choice, signers: before }),
      by.secret as Hex
    );
  /* This seat's opener as its wallet builds it: its own copy opened with its records key, the company's with the keys it holds. */
  const late = serviceOpenerFor(COMPANY, LEAF, me.keyOf, { keyAt });
  const readLate = (served: SealedCompanyRecord[]) =>
    serviceFromVersions(served, {
      company: COMPANY,
      refusal: believing(ADA, BEA),
      needed: 2,
      me: late,
      named: served.map((r) => r.version),
      withheld: null,
      seatedNow: (filer) => [ADA, BEA].some((x) => x.publicKey === filer)
    });

  it("opens the choice the bar filed with the company's key, and its calls take the company's own service path", () => {
    const service = readLate([sealedAt(KEY0, 0, 1, ADA, OWN), sealedAt(KEY0, 0, 2, BEA, OWN)]);
    /* RED WHEN: a signer seated after the bar filed the choice reads it unread, or needs a seated signer to file it again. */
    expect(service).toEqual({ choice: OWN });
    /* RED WHEN: a signer seated after the choice does not send its calls through the company's own service. */
    expect(handOverFor(anAct({}), aChain([]), service)).toMatchObject({
      path: 'company-service',
      at: 'https://relay.example.com'
    });
  });

  it('a version sealed at an epoch whose key this seat lacks reads unread, never ours, and the chain path stays open', async () => {
    const service = readLate([sealedAt(KEY0, 0, 1, ADA, OWN), sealedAt(KEY1, 1, 2, BEA, OWN)]);
    /* RED WHEN: a version this seat holds no key to open is read as a company that never chose, or as ours. */
    expect(service).toEqual(
      unread(
        /version 2 of the company's choice of service was not sealed to this seat, and this device does not hold the company's key it was sealed under/u
      )
    );
    const log: unknown[] = [];
    const over = handOverFor(anAct({}), aChain(log), service, Date.now, sponsorship(log));
    /* RED WHEN: an unread choice sends a call through our service, or stops it, when the chain can take it. */
    expect(over.path).toBe('chain');
    expect(await handing(over)).toEqual({ refused: null, nothingWasSent: undefined });
    expect(log).toEqual(['sponsored', 'sent to the chain']);
  });
});

describe('A SIGNER SEATED AFTER A CHOICE FILED IN THE OLD FORM', () => {
  /* Two seats filed the choice before this one was seated, sealed to them alone; each version after it is sealed to all three. */
  const before = [
    { id: 'f1'.repeat(32), wrappingPublicKey: recordsKeypairFrom(new Uint8Array(32).fill(9)).publicKey as Hex }
  ];
  const all = [...signers, ...before];
  const sealedTo = (
    to: typeof signers,
    version: number,
    by: { secret: string },
    choice: CompanyService
  ): SealedCompanyRecord =>
    signCompanyFiling(
      oldForm(sealCompanyService({ company: COMPANY, version, sealing: { key: KEY0, epoch: 0 }, choice, signers: to })),
      by.secret as Hex
    );
  const agreedBefore = [sealedTo(before, 1, ADA, OWN), sealedTo(before, 2, BEA, OWN)];

  it('reads the choice unread, never ours, until enough seated signers have filed it again sealed to it too', () => {
    /* RED WHEN: a version sealed before this seat was seated is read as a company that never chose, or as ours. */
    expect(read(agreedBefore)).toEqual(
      unread(/version 2 of the company's choice of service was not sealed to this seat/u)
    );
    /* RED WHEN: one seat filing the choice again is counted as agreed, below the bar. */
    expect(read([...agreedBefore, sealedTo(all, 3, ADA, OWN)])).toEqual(
      unread(/version 2 of the company's choice of service was not sealed to this seat/u)
    );
  });

  it('reads the choice the versions after the last one it cannot open agree, once they reach the bar', () => {
    /* RED WHEN: a signer seated later never reads the company's choice, however many seated signers file it again. */
    expect(read([...agreedBefore, sealedTo(all, 3, ADA, OWN), sealedTo(all, 4, BEA, OWN)])).toEqual({ choice: OWN });
    /* RED WHEN: a version this seat cannot open after the agreement is passed over, so an older agreement is read past a newer ask. */
    expect(
      read([...agreedBefore, sealedTo(all, 3, ADA, OWN), sealedTo(all, 4, BEA, OWN), sealedTo(before, 5, ADA, NONE)])
    ).toEqual(unread(/version 5 of the company's choice of service was not sealed to this seat/u));
    /* RED WHEN: a version whose copy for this seat will not open stops this seat for good, or is passed over below the bar. */
    const broken = signCompanyFiling(
      { ...sealedTo(all, 3, ADA, OWN), sealed: sealedTo(all, 3, ADA, NONE).sealed },
      ADA.secret as Hex
    );
    expect(read([...agreedBefore, broken, sealedTo(all, 4, BEA, OWN)])).toEqual(
      unread(/version 3 of the company's choice of service would not open with this seat's key/u)
    );
    expect(read([...agreedBefore, broken, sealedTo(all, 4, BEA, OWN), sealedTo(all, 5, ADA, OWN)])).toEqual({
      choice: OWN
    });
  });
});

describe('A CHOICE THE SERVICE COULD HIDE IS NOT READ AS OURS: THE SERVICE PATH IS REFUSED', () => {
  it("a version the company's records name and the service withheld leaves the choice unread", () => {
    /* RED WHEN: the whole record withheld reads as a company that never chose. */
    expect(
      read([], believing(ADA, BEA), 2, {
        named: [1, 2],
        withheld: "the company's records name version 2 of it and the service did not give it"
      })
    ).toEqual(unread(/did not give it/u));
    /* RED WHEN: a read the anchored records refuse for any reason (past a stop, not asked) is read as a company that never chose. */
    expect(
      read([], believing(ADA, BEA), 2, {
        named: [],
        withheld: "the company's records stopped at a version this device cannot get past"
      })
    ).toEqual({ unread: "the company's records stopped at a version this device cannot get past" });
    /* RED WHEN: a version withheld from the middle lets the versions around it agree. */
    expect(read([filed(1, ADA, OWN), filed(3, BEA, OWN)], believing(ADA, BEA), 2, { named: [1, 2, 3] })).toEqual(
      unread(/records name version 2 of the company's choice of service, and the service did not give it/u)
    );
    /* RED WHEN: the newest versions withheld leave an older agreement in force. */
    expect(read([filed(1, ADA, OWN), filed(2, BEA, OWN)], believing(ADA, BEA), 2, { named: [1, 2, 3, 4] })).toEqual(
      unread(/version 3/u)
    );
  });

  it('the highest version served is judged as the newest, and one that is not leaves the choice unread', () => {
    const judge: Judge = (filer, _k, _key, _read, newest) =>
      newest ? { code: 'newer-withheld', says: 'a newer version of it is withheld' } : believing(ADA, BEA)(filer);
    /* RED WHEN: the highest version served is not held to being the newest the company's records name. */
    expect(read([filed(1, ADA, OWN), filed(2, BEA, OWN)], judge)).toEqual(unread(/a newer version of it is withheld/u));
  });

  it('nothing named and nothing served is a company that never chose, which is our service', () => {
    /* RED WHEN: a company the anchored records prove never chose is sent anywhere but our service. */
    expect(read([], believing(), 2, { named: [] })).toEqual({
      choice: OUR_SERVICE,
      unchosen: expect.stringMatching(/has not chosen a service/u)
    });
  });
});

describe('READING THE CHOICE THROUGH THE PAGE', () => {
  const KEY = recordKeyOf({ store: 'company', kind: 'policy', id: 'company-service' });
  /** The company's anchored records as a directory read holds them: the versions anchored, and those entered since. */
  const anchoredAs =
    (history: readonly number[], entered: readonly number[] = []) =>
    async (): Promise<DirectoryHere> => {
      const base = await aOneSeatDirectory(COMPANY, 'p1', ADA.publicKey);
      return {
        ...base,
        records: {
          ...base.records,
          asked: { records: new Set([KEY]), kinds: new Set() },
          stopped: null,
          history: new Map(
            history.length === 0
              ? []
              : [
                  [
                    KEY,
                    history.map((version) => ({
                      version,
                      digest: 'd',
                      filedBy: ADA.publicKey,
                      batch: 1,
                      dirVersion: 1
                    }))
                  ]
                ]
          ),
          notYetAnchored: entered.map((version) => ({
            store: 'company',
            kind: 'policy',
            id: 'company-service',
            version,
            digest: 'd',
            filedBy: { publicKey: ADA.publicKey, signature: '00'.repeat(64) }
          }))
        },
        holders: { ...base.holders, approvals: 2, policyBar: null },
        dir: { ...base.dir, seats: [] },
        another: new Set()
      };
    };
  /* The record's versions as the step's view reads them: one answer for each record asked. */
  type Records = CompanyReach['records'];
  const reach = (
    records: Records,
    directory: () => Promise<DirectoryHere> = async () => {
      throw new Error('the directory could not be read');
    }
  ) => ({
    ...aCompanyOfOneSeat({
      accountId: COMPANY,
      records,
      judges: judgesServing({ directoryHereFor: () => directory })
    }),
    opener: me
  });
  /* A record of which the service holds no version: nothing in its place. */
  const notFound: Records = async (asked) => asked.map(() => null);
  const askedOf = (asked: readonly { readonly kind: string; readonly id: string; readonly every?: boolean }[]) =>
    asked.map((r) => `${r.kind}/${r.id}${r.every === true ? '/versions' : ''}`);

  it('a company the anchored records show never chose is our service, and says it has not chosen', async () => {
    const asked: string[] = [];
    const none = await companyServiceHere(
      reach(async (r) => {
        asked.push(...askedOf(r));
        return notFound(r);
      }, anchoredAs([])),
      anAct({})
    );
    /* RED WHEN: a company that never chose is sent anywhere but our service, or is not told why. */
    expect(none).toEqual({ choice: OUR_SERVICE, unchosen: expect.stringMatching(/has not chosen a service/u) });
    expect(asked).toEqual(['policy/company-service/versions']);
    expect(
      await companyServiceHere(
        reach(async () => [{ versions: [] }], anchoredAs([])),
        anAct({})
      )
    ).toEqual(none);
  });

  it('nothing served while the anchored records name a version, anchored or entered, leaves the choice unread', async () => {
    /* RED WHEN: our service answering with nothing turns a company's choice back into our service. */
    expect(await companyServiceHere(reach(notFound, anchoredAs([1, 2])), anAct({}))).toEqual(
      unread(/did not give it/u)
    );
    expect(
      await companyServiceHere(
        reach(async () => [{ versions: [] }], anchoredAs([], [1])),
        anAct({})
      )
    ).toEqual(unread(/did not give it/u));
  });

  it('the versions named are those anchored and those entered since, of this record alone', async () => {
    const { records } = await anchoredAs([1, 2], [3])();
    /* RED WHEN: a version entered and not yet anchored can be withheld without the choice being left unread. */
    expect(versionsNamedIn(records)).toEqual([1, 2, 3]);
  });

  it('a read that fails, of the record or of the anchored records, leaves the choice unread, never ours', async () => {
    /* RED WHEN: a failed read of the record is read as our service. */
    expect(
      await companyServiceHere(
        reach(async () => {
          throw Object.assign(new Error('the service answered 500'), { status: 500 });
        }, anchoredAs([])),
        anAct({})
      )
    ).toEqual({ unread: 'the service answered 500' });
    /* RED WHEN: what is said of a choice left unread ends on a sentence about filing, though nothing was being filed. */
    expect(
      await companyServiceHere(
        reach(async () => {
          throw new SealedRecordWireRefused('it names no kind');
        }, anchoredAs([])),
        anAct({})
      )
    ).toEqual({ unread: 'a sealed record on the wire was refused: it names no kind' });
    /* RED WHEN: a record read without the anchored records, which would show what was withheld, is read as our service. */
    expect(await companyServiceHere(reach(notFound), anAct({}))).toEqual({ unread: 'the directory could not be read' });
    expect(
      await companyServiceHere(
        reach(async () => [{ versions: [toCompanyWire(filed(1, ADA, OWN))] }]),
        anAct({})
      )
    ).toEqual({ unread: 'the directory could not be read' });
  });

  it('an act that may not ask the page for the record asks nothing, and is our service', async () => {
    const asked: string[] = [];
    const got = await companyServiceHere(
      reach(async (r) => {
        asked.push(...askedOf(r));
        return [{ versions: [] }];
      }),
      anAct({}, 'seat-invited')
    );
    /* RED WHEN: an act asks the page for a call its route list does not name, which stops the whole act. */
    expect(asked).toEqual([]);
    expect(got).toEqual({
      choice: OUR_SERVICE,
      unchosen: expect.stringMatching(/does not read the company's choice/u)
    });
  });
});

describe('WHERE EACH CALL GOES UNDER EACH CHOICE', () => {
  it("the way is the company's setting, never what the act names, and is never asked", () => {
    const named: Record<string, string>[] = [{}, { path: 'service' }, { path: 'chain' }];
    for (const fields of named) {
      /* RED WHEN: a page naming a way in the act sends a company's calls anywhere but where the company chose. */
      expect(handOverFor(anAct(fields), aChain([]), { choice: OUR_SERVICE }).path).toBe('chain');
      expect(handOverFor(anAct(fields), aChain([]), { choice: OWN }).path).toBe('company-service');
      expect(handOverFor(anAct(fields), aChain([]), { choice: NONE }).path).toBe('chain');
      expect(handOverFor(anAct(fields), aChain([]), { unread: 'the directory could not be read' }).path).toBe('chain');
    }
  });

  it('unread: the call goes straight to the chain, its fee sponsored, and the window says the choice could not be read, in one line', async () => {
    const log: unknown[] = [];
    const shown: unknown[] = [];
    const service = { unread: "the company's records name version 2 of it and the service did not give it" };
    /* RED WHEN: a choice that could not be read stops the call, or sends it through our service. */
    const got = await handing(
      handOverFor(anAct({}, 'approve-proposal', shown), aChain(log), service, Date.now, sponsorship(log))
    );
    expect(got).toEqual({ refused: null, nothingWasSent: undefined });
    expect(log).toEqual(['sponsored', 'sent to the chain']);
    /* RED WHEN: the window says our service was tried when it was the choice that could not be read, or says more than one line. */
    expect(shown).toEqual([{ key: 'act.fell-back.unread' }]);
  });

  it("none: the call goes straight to the chain, its fee sponsored, and nothing is said: it is the company's choice", async () => {
    const log: unknown[] = [];
    const shown: unknown[] = [];
    /* RED WHEN: a company that chose no service has a call relayed by one, or refused. */
    const got = await handing(
      handOverFor(anAct({}, 'approve-proposal', shown), aChain(log), { choice: NONE }, Date.now, sponsorship(log))
    );
    expect(got).toEqual({ refused: null, nothingWasSent: undefined });
    expect(log).toEqual(['sponsored', 'sent to the chain']);
    expect(shown).toEqual([]);
  });

  it('ours: the wallet sends the call, our service only adding its fee, and nothing is said', async () => {
    const log: unknown[] = [];
    const shown: unknown[] = [];
    /* RED WHEN: a company that chose our service has its call sent by it, or not sent by the person's own wallet. */
    expect(
      await handing(
        handOverFor(
          anAct({}, 'approve-proposal', shown),
          aChain(log),
          { choice: OUR_SERVICE },
          Date.now,
          sponsorship(log)
        )
      )
    ).toEqual({ refused: null, nothingWasSent: undefined });
    expect(log).toEqual(['sponsored', 'sent to the chain']);
    expect(shown).toEqual([]);
  });

  it("the sponsorship unable to pay, the person's wallet sends and pays, said in one line", async () => {
    const log: unknown[] = [];
    const shown: unknown[] = [];
    const chain = aChain(log);
    const paying = {
      ...chain,
      ownWallet: () => {
        const own = chain.ownWallet();
        return {
          ...own,
          facade: async () =>
            facadeOf({
              ...(await own.facade()),
              balanceFinalizedTransaction: async (call: Finished) => {
                log.push('own DUST');
                return { originalTransaction: call, balancingTransaction: theFeeFor(call) };
              }
            })
        };
      }
    };
    const down = async () => {
      log.push('sponsorship down');
      throw Object.assign(new Error('the fee payer did not pay this fee'), {
        status: 422,
        code: 'fee-not-paid',
        nothingWasSent: true
      });
    };
    const over = handOverFor(anAct({}, 'approve-proposal', shown), paying, { choice: OUR_SERVICE }, Date.now, down);
    /* RED WHEN: a payer that refuses stops a call the person's wallet can pay for, or the window says it in more than one line. */
    expect(await handing(over)).toEqual({ refused: null, nothingWasSent: undefined });
    expect(log).toEqual(['sponsorship down', 'own DUST', 'sent to the chain']);
    expect(shown).toEqual([{ key: 'act.fell-back.own-dust' }]);
  });

  it('the company is read again right before the payer is asked, and a move stops the call with no fee asked', async () => {
    const log: unknown[] = [];
    const moved = Object.assign(new Error('a signer joined'), { thisSendNotSent: true, nothingWasSent: true });
    const act: ReturnType<typeof anAct> = {
      ...anAct({}),
      sendStraight: (send) =>
        send({
          ready: async () => {
            log.push('the company read again');
            throw moved;
          },
          handedOver: () => log.push('handed over')
        })
    };
    const handed = { over: false };
    const over = handOverMarked(
      handOverFor(act, aChain(log), { choice: OUR_SERVICE }, Date.now, sponsorship(log)),
      handed
    );
    /* RED WHEN: a call proved for the signers as they were is paid for after one joined or left, and the chain refuses it. */
    expect(await handing(over)).toEqual({ refused: 'a signer joined', nothingWasSent: true });
    expect(log).toEqual(['the company read again']);
    expect(handed.over).toBe(false);
  });

  it('its own: the call with only its fee added goes to the address the company chose, and nothing else is handed to it', async () => {
    const log: (string | { url: string; init: RequestInit })[] = [];
    const over = handOverFor(anAct({}), aChain(log), { choice: OWN }, Date.now, sponsorship(log));
    /* RED WHEN: the window cannot say where the call goes. */
    expect(over).toMatchObject({ path: 'company-service', at: 'https://relay.example.com' });
    let keptBefore: number | null = null;
    await handedOver(over, {
      tx: b64({ circuit: 'approve', to: ACCOUNT }),
      call: APPROVE,
      before: async () => {
        keptBefore = log.length;
      }
    });
    /* RED WHEN: a call goes to the company's own service before our record of it is kept. */
    expect(keptBefore).toBe(0);
    /* RED WHEN: the company's own service is handed anything but the call with its fee paid, or anything that signs the person in. */
    expect(log[0]).toBe('sponsored');
    const handedTo = log.slice(1).filter((x) => typeof x !== 'string');
    expect(handedTo).toEqual(log.slice(1));
    expect(handedTo).toHaveLength(1);
    expect(handedTo[0]!.url).toBe('https://relay.example.com/relay');
    const body: unknown = JSON.parse(String(handedTo[0]!.init.body));
    expect(Object.keys(Object(body))).toEqual(['transaction']);
    const paid = finishedFrom(Buffer.from(String(fieldOf(body, 'transaction')), 'base64'));
    expect(paid.intents?.size).toBe(2);
    expect(paid.identifiers()).toEqual(
      expect.arrayContaining(callOf({ circuit: 'approve', to: ACCOUNT }).identifiers())
    );
    expect(handedTo[0]!.init.credentials).toBe('omit');
    expect(handedTo[0]!.init.referrerPolicy).toBe('no-referrer');
    /* RED WHEN: a redirect from that address re-sends the call to wherever it names. */
    expect(handedTo[0]!.init.redirect).toBe('error');
  });

  it("its own: a call that is not the step's is refused before anything is paid or reaches that address", async () => {
    const log: unknown[] = [];
    const over = handOverFor(anAct({}), aChain(log), { choice: OWN }, Date.now, sponsorship(log));
    const handed = { over: false };
    const e = await handOverMarked(over, handed).toChain!(b64({ circuit: 'cancel', to: ACCOUNT }), APPROVE).then(
      () => null,
      (x: unknown) => x
    );
    /* RED WHEN: another call than the step's rides along to the company's own service, or is paid for. */
    expect(fieldOf(e, 'nothingWasSent')).toBe(true);
    expect(log).toEqual([]);
    expect(handed.over).toBe(false);
  });

  it('its own: an address that is not a secure site address is refused before anything is paid, and nothing is sent', async () => {
    const log: unknown[] = [];
    const got = await handing(
      handOverFor(
        anAct({}),
        aChain(log),
        { choice: { service: 'own', at: 'http://relay.example.com' } },
        Date.now,
        sponsorship(log)
      )
    );
    /* RED WHEN: a call is handed to a plain http address, or its fee is paid first. */
    expect(got.refused).toMatch(/not a secure \(https\) address\. Nothing was sent/u);
    expect(got.nothingWasSent).toBe(true);
    expect(log).toEqual([]);
  });
});

describe('AN ACT THAT STOPS AFTER THE WALLET SENT A CALL ITSELF SAYS IT MAY BE ON THE CHAIN', () => {
  const NONCE = 'n-straight';
  const request: ActRequest = {
    ...anActRequest({ name: 'approve-proposal', fields: {} }, Date.now() + 20 * 60_000),
    nonce: NONCE
  };
  const held: Held = { identity: person, secret: new Uint8Array(32), account: 0 };
  /* The page: it is handed nothing to send in these acts, since every call goes straight to the chain from the wallet. */
  const aPage = () => {
    const ended: ActEnded[] = [];
    const relayed: string[] = [];
    const channel = anActingChannel({
      call: async () => 'refused',
      answer: endedInto(ended)
    });
    return { channel, ended, relayed };
  };
  const act = (steps: readonly ActionStep[]): ActionDefinition => ({
    headline: 'ask.act.headline',
    shown: async () => [],
    checks: [],
    check: async () => null,
    steps: () => steps
  });
  /* A step that sends one call under a company that chose no service, then goes on to `next`. */
  const sendsStraight = (log: unknown[], next: () => Promise<void>): ActionStep => ({
    title: { key: 'x' },
    run: async (c: StepContext) => {
      const over = handOverFor(c, aChain(log), { choice: NONE }, Date.now, sponsorship(log));
      try {
        await handedOver(over, {
          tx: b64({ circuit: 'approve', to: ACCOUNT }),
          call: APPROVE,
          before: THE_CHAIN_IS_THE_RECORD
        });
        await next();
      } catch {
        throw new StepRefused({ key: 'act.approve-proposal.why.may-be-sent' }, 'sent-and-not-seen');
      }
    }
  });

  it('a call the wallet sent, in a step that then fails, ends with it counted as perhaps sent, which the page reads', async () => {
    const log: unknown[] = [];
    const { channel, ended, relayed } = aPage();
    await runAction({
      definition: act([
        sendsStraight(log, async () => {
          throw new Error('the chain has not shown it yet');
        })
      ]),
      request,
      channel,
      held,
      stop: new AbortController().signal
    });
    expect(log).toEqual(['sponsored', 'sent to the chain']);
    expect(relayed).toEqual([]);
    /* RED WHEN: a call the wallet sent itself is counted nowhere, so the end says nothing left the wallet and the person raises it again. */
    expect(ended).toEqual([
      expect.objectContaining({
        ended: 'stopped',
        why: 'check-failed',
        unconfirmed: 1,
        refused: 'act.approve-proposal.why.may-be-sent'
      })
    ]);
    expect(readActEnded(ended[0], { nonce: NONCE, intent: 'approve-proposal' })).toMatchObject({ unconfirmed: 1 });
  });

  it('a call the wallet sent ends the act done, with nothing left unconfirmed, which the page reads', async () => {
    const log: unknown[] = [];
    const { channel, ended } = aPage();
    await runAction({
      definition: act([sendsStraight(log, async () => undefined)]),
      request,
      channel,
      held,
      stop: new AbortController().signal
    });
    /* RED WHEN: an act that ran to its end after a call the wallet sent itself ends with it unconfirmed, which the page refuses to read. */
    expect(ended).toEqual([expect.objectContaining({ ended: 'done', unconfirmed: 0 })]);
    expect(readActEnded(ended[0], { nonce: NONCE, intent: 'approve-proposal' })).not.toBeNull();
  });

  it('after a call the wallet sent itself, the window asks for no Confirm, and the act stops there', async () => {
    const log: unknown[] = [];
    const asked: unknown[] = [];
    const { channel, ended } = aPage();
    const confirmsAfter: ActionStep = {
      title: { key: 'y' },
      run: async (c: StepContext) => {
        await c.confirm([{ key: 'ask.act.headline' }]);
        log.push('confirmed');
      }
    };
    await runAction({
      definition: act([sendsStraight(log, async () => undefined), confirmsAfter]),
      request,
      channel,
      held,
      stop: new AbortController().signal,
      confirm: async (lines) => {
        asked.push(lines);
        return true;
      }
    });
    /* RED WHEN: the person is asked to confirm what to send after this wallet already sent a call, so what they approve is not what went. */
    expect(asked).toEqual([]);
    expect(log).toEqual(['sponsored', 'sent to the chain']);
    expect(ended).toEqual([expect.objectContaining({ ended: 'stopped', why: 'step-failed', step: 2, unconfirmed: 1 })]);
  });
});

describe('A COMPANY THAT CHANGED AFTER THE STEP BEGAN STOPS ITS CALL BEFORE ANYBODY IS ASKED TO PAY', () => {
  /* The service holding nothing the view did not read: no filing, and no record at any version. */
  const theDirectoryUnmoved = async (
    _at: StepAt,
    _method: string,
    path: string,
    body?: string
  ): Promise<CalledOver> => ({
    of: 'answered',
    status: 200,
    body: path.endsWith('/directory')
      ? { filings: [] }
      : { versions: bodyList(JSON.parse(body ?? '{}'), 'records').map(() => 0) }
  });
  /* One step run by the runner: it reads the company, `between` happens on the chain, then it hands one call over. */
  const aStepThatHandsOver = async (
    way: { readonly choice: CompanyService; readonly ownWalletChosen: boolean },
    between: (seats: string[]) => void
  ) => {
    const log: unknown[] = [];
    const ended: ActEnded[] = [];
    const seats = ['aa'];
    const step: ActionStep = {
      title: { key: 'x' },
      run: async (c) => {
        const view = viewOverHolders(c, COMPANY, {
          holders: async () => {
            log.push('the company read');
            return { ...holdersAdopting([]), seats: [...seats], account: accountAddressFrom(ACCOUNT) };
          }
        });
        await view.current().holders();
        between(seats);
        const over = handOverFor(
          c,
          aChain(log),
          { choice: way.choice },
          Date.now,
          sponsorship(log),
          way.ownWalletChosen
        );
        await handedOver(over, {
          tx: b64({ circuit: 'approve', to: ACCOUNT }),
          call: APPROVE,
          before: THE_CHAIN_IS_THE_RECORD
        });
      }
    };
    await runAction({
      definition: {
        headline: 'ask.act.headline',
        shown: async () => [],
        checks: [],
        check: async () => null,
        steps: () => [step]
      },
      request: anActRequest({ name: 'approve-proposal', fields: {} }, Date.now() + 20 * 60_000),
      channel: anActingChannel({ call: theDirectoryUnmoved, answer: endedInto(ended) }),
      held: { identity: person, secret: new Uint8Array(32), account: 0 },
      stop: new AbortController().signal,
      confirm: async () => {
        log.push('the person asked');
        return false;
      }
    });
    return { log, ended };
  };
  it('a person who chose to always pay is told to their step by the runner', async () => {
    const told: unknown[] = [];
    const kept = { getItem: (key: string) => (key.endsWith('always-pay-own-fees') ? 'yes' : null) };
    for (const store of [kept, { getItem: () => null }]) {
      vi.stubGlobal('localStorage', store);
      await runAction({
        definition: {
          headline: 'ask.act.headline',
          shown: async () => [],
          checks: [],
          check: async () => null,
          steps: () => [
            {
              title: { key: 'x' },
              run: async (c) => {
                told.push(c.paysOwnFees);
              }
            }
          ]
        },
        request: anActRequest({ name: 'approve-proposal', fields: {} }, Date.now() + 20 * 60_000),
        channel: anActingChannel({ call: theDirectoryUnmoved, answer: () => true }),
        held: { identity: person, secret: new Uint8Array(32), account: 0 },
        stop: new AbortController().signal,
        confirm: async () => false
      }).finally(() => vi.unstubAllGlobals());
    }
    /* RED WHEN: a fee payer is still asked for a person who chose to always pay, or the choice is taken for made. */
    expect(told).toEqual([true, false]);
  });

  const WAYS = [
    ['a fee payer asked, the call sent to the chain', { choice: OUR_SERVICE, ownWalletChosen: false }],
    ['their own wallet chosen, nobody else asked', { choice: OUR_SERVICE, ownWalletChosen: true }],
    ["the company's own service", { choice: OWN, ownWalletChosen: false }],
    ["their own wallet chosen, the company's own service", { choice: OWN, ownWalletChosen: true }]
  ] as const;

  it.each(WAYS)('%s: a seat that moved stops the call, nothing asked and nothing sent', async (_way, way) => {
    const { log, ended } = await aStepThatHandsOver(way, (seats) => seats.push('bb'));
    /* RED WHEN: a call proved for the signers as they were reaches a payer, the person's fee question, the company's service or the chain. */
    expect(log.filter((x) => x !== 'the company read')).toEqual([]);
    expect(log.length).toBeGreaterThan(1);
    expect(ended).toEqual([expect.objectContaining({ ended: 'stopped', why: 'check-failed', unconfirmed: 0 })]);
  });

  it.each(WAYS)('%s: a company that stood still is read once more, right before the asking', async (_way, way) => {
    const { log } = await aStepThatHandsOver(way, () => undefined);
    /* RED WHEN: the company is read as the send starts and again as it asks, so every call costs a read that decides nothing. */
    expect(log.slice(0, 3)).toEqual([
      'the company read',
      'the company read',
      way.ownWalletChosen ? 'the person asked' : 'sponsored'
    ]);
  });
});

describe('ONE PLACE CHOOSES WHO IS ASKED FOR A FEE', () => {
  const asks = (answer: { status: number; body: unknown }) => {
    const asked: unknown[] = [];
    const fees = {
      fee: async (company: string, body: unknown) => {
        asked.push({ company, body });
        return answer;
      }
    };
    return { asked, fees };
  };
  const call = { kind: 'account-call', contract: 'c0', circuit: 'adopt' } as const;

  it("asks our service's fee route with the finished transaction and its kind, and takes what it hands back", async () => {
    const { asked, fees } = asks({ status: 200, body: { tx: 'PAID', submitBy: 1 } });
    /* RED WHEN: the payer is asked with more than the transaction and its kind, or a seat goes without its invitation. */
    expect(await feePayerOf({ intent: { name: 'create-vault' }, fees }, 'acc_1')?.('RAW', call)).toEqual({
      tx: 'PAID'
    });
    const invitation = { id: 'inv', acceptance: 'yes' };
    await feePayerOf({ intent: { name: 'seat-invited' }, fees }, 'acc_1', invitation)?.('RAW', call);
    expect(asked).toEqual([
      { company: 'acc_1', body: { tx: 'RAW', kind: 'account-call' } },
      { company: 'acc_1', body: { tx: 'RAW', kind: 'seat', invitation } }
    ]);
  });

  it('a recovery asks our service first like every other call, and an act that lists no fee route asks nobody', () => {
    const { fees } = asks({ status: 200, body: {} });
    /* RED WHEN: a recovery's fee is always the person's own, though our service would pay it. */
    expect(feePayerOf({ intent: { name: 'recovery' }, fees }, 'acc_1')).toBeDefined();
    /* RED WHEN: an act whose list does not carry the fee route is given a payer that would stop its window. */
    expect(feePayerOf({ intent: { name: 'reader-keys' }, fees }, 'acc_1')).toBeUndefined();
    expect(feePayerOf({ intent: { name: 'recovery' } }, 'acc_1')).toBeUndefined();
  });

  it('a refusal, and an answer holding no transaction, are thrown for the send to go on without them', async () => {
    const refused = feePayerOf(
      {
        intent: { name: 'recovery' },
        ...asks({ status: 503, body: { nothingWasSent: true, error: 'busy', until: 7 } })
      },
      'a'
    );
    /* RED WHEN: the time the payer named is lost before the person is offered their own DUST. */
    await expect(refused?.('RAW', call)).rejects.toMatchObject({ status: 503, body: { until: 7 } });
    const empty = feePayerOf({ intent: { name: 'recovery' }, ...asks({ status: 200, body: {} }) }, 'a');
    await expect(empty?.('RAW', call)).rejects.toThrow(/no transaction/u);
  });
});
