import type { ActIntent } from 'midnight-identity/profile/request';
import type { Hex } from 'vaults-core/core/crypto.js';
import {
  COMPANY_PROVER_RECORD,
  type CompanyProver,
  ON_THIS_DEVICE,
  openCompanyProver,
  sealCompanyProver
} from 'vaults-core/midnight/company-prover-record.js';
import { companyRecordEntry, recordKeyOf } from 'vaults-core/midnight/record-manifest.js';
import { type SealedCompanyRecord, signCompanyFiling } from 'vaults-core/midnight/sealed-record-wire.js';
import { companyProverHere } from 'vaults-web-shared/company-prover-here.js';
import type * as VaultPageDoors from 'vaults-web-shared/vault-page-doors.js';
import { describe, expect, it, vi } from 'vitest';

import { HELD, WORDS } from './a-company-reach.test-support.js';
import {
  actDoors,
  aService,
  type Company,
  COMPANY_KEY,
  ctxOf,
  intentOf,
  reachOf as reachOfRecord,
  type Seat,
  seatOf as seatOfCompany,
  type Service
} from './a-record-filed-from-the-wallet.test-support.js';
import type { ActionDefinition, StepEnd } from './definition.js';
import { StepRefused } from './definition.js';
import type * as LeavingRead from './leaving-read-in-the-wallet.js';

/* The choice is filed from an admin's wallet in one window over a service that keeps it, then recorded, and read again. */
/* The stand-in judge believes what the records name: what it refuses is tested over the real records elsewhere. */
vi.mock('./leaving-read-in-the-wallet.js', async (real) => ({
  ...(await real<typeof LeavingRead>()),
  stopsFor: () => async () => null
}));
vi.mock('vaults-web-shared/vault-page-doors.js', async (real) => ({
  ...(await real<typeof VaultPageDoors>()),
  judgeIn: ({ records }: Pick<VaultPageDoors.DirectoryHere, 'records'>) =>
    Object.assign(() => null, {
      refusal: () => null,
      withheld: () =>
        records.history.size + records.notYetAnchored.length === 0 ? null : 'the service gave none of it'
    })
}));
const { chooseCompanyProverAction } = await import('./choose-company-prover.js');

const COMPANY = 'acc_prover';
const RECORD = { company: COMPANY, ...COMPANY_PROVER_RECORD } as const;
const KEY = recordKeyOf({ store: 'company', ...COMPANY_PROVER_RECORD });
const OWN: CompanyProver = { prover: 'own', at: 'https://prover.example.com' };
const seatOf = (n: number, role: 'admin' | 'approver' | null = 'admin') => seatOfCompany(COMPANY, n, role);
const reachOf = (me: Seat, s: Service, co: Company) => reachOfRecord(RECORD, me, s, co);
const intent = (fields: Record<string, string>): ActIntent => intentOf('choose-company-prover', COMPANY, fields);
const askFor = (c: CompanyProver) => intent({ ...c });

const twoAdmins = () => {
  const ada = seatOf(1);
  const bea = seatOf(2);
  /* The bar a change of policy needs is two, and one admin's choice is enough all the same. */
  const co: Company = { directory: [ada.entry, bea.entry], onChain: [ada.leaf, bea.leaf], bar: 2 };
  return { ada, bea, co, s: aService() };
};

/** Records on the chain every version entered and not yet recorded, with `instead` at a number where a case names one. */
const recordAll = (s: Service, instead: readonly SealedCompanyRecord[] = []) => {
  const had = s.anchored.get(KEY) ?? [];
  const named = s.entered.map((v) => instead.find((r) => r.version === v) ?? s.filed.find((r) => r.version === v)!);
  const more = [...named, ...instead.filter((r) => !s.entered.includes(r.version))].map((rec) => ({
    version: rec.version,
    digest: companyRecordEntry(rec).digest,
    filedBy: rec.filedBy!.publicKey.toLowerCase(),
    batch: had.length,
    dirVersion: 1
  }));
  s.anchored.set(KEY, [...had, ...more]);
  s.entered.length = 0;
};

type Doors = Partial<Parameters<typeof chooseCompanyProverAction>[0]>;
const actionFor = (me: Seat, s: Service, co: Company, more: Doors = {}): ActionDefinition =>
  chooseCompanyProverAction({ ...actDoors(async () => reachOf(me, s, co)), network: 'preprod', ...more });

/** The act as `me`, its upkeep standing for `upkeep` alone: how each of its own steps ended, and what it told the page. */
const chosenBy = async (
  me: Seat,
  s: Service,
  co: Company,
  i: ActIntent,
  upkeep = () => recordAll(s),
  more: Doors = {}
) => {
  const def = actionFor(me, s, co, more);
  expect(await def.check(i, HELD)).toBeNull();
  const { ctx, told } = ctxOf(i);
  const shown: string[] = [];
  const seen = { ...ctx, show: ({ key }: { readonly key: string }) => shown.push(WORDS[key] ?? key) };
  const ends: (StepEnd | undefined)[] = [];
  for (const step of def.steps(i)) {
    if (step.title.key === 'act.upkeep.step.last') upkeep();
    if (!step.title.key.startsWith('act.upkeep.')) ends.push((await step.run(seen)) ?? undefined);
  }
  return { end: ends.at(-1), state: told.at(-1)?.['state'], ...(shown.length === 0 ? {} : { shown }) };
};
const refusedFor = async (go: Promise<unknown>) => {
  try {
    await go;
  } catch (e) {
    if (e instanceof StepRefused) return e.words;
    throw e;
  }
  throw new Error('the act was not refused');
};
const why = (key: string) => `act.choose-company-prover.why.${key}`;

/** Another version of the choice, as `me`'s wallet signed it in an act this one knows nothing of. */
const signedBy = (me: Seat, s: Service, version: number, choice: CompanyProver, over: Hex | null) =>
  signCompanyFiling(
    sealCompanyProver({
      company: COMPANY,
      version,
      sealing: { key: COMPANY_KEY, epoch: 0 },
      choice: { choice, signedAt: s.chainTime, over },
      signers: [{ id: me.leaf, wrappingPublicKey: me.entry.wrappingKey }]
    }),
    me.signing.secret
  );

describe('WHERE PAYMENTS ARE PROVED IS CHOSEN IN ONE ADMIN’S WALLET', () => {
  it("files the choice signed at the network's time over the one that stands, and ends done once it is in force", async () => {
    const { ada, bea, co, s } = twoAdmins();
    /* RED WHEN: one admin's choice waits for another signer, or the act says done before it is recorded. */
    expect(await chosenBy(ada, s, co, askFor(OWN))).toEqual({ end: 'done', state: 'in-force' });
    expect(await companyProverHere(reachOf(bea, s, co))).toMatchObject({ inForce: { choice: OWN, seat: ada.leaf } });
    /* RED WHEN: the time or the version the choice was made over is not in what is signed. */
    expect(openCompanyProver(s.filed[0]!, ada.opener)).toEqual({ choice: OWN, signedAt: s.chainTime, over: null });
    expect(await chosenBy(bea, s, co, askFor(ON_THIS_DEVICE))).toEqual({ end: 'done', state: 'in-force' });
    expect(openCompanyProver(s.filed[1]!, bea.opener).over).toBe(companyRecordEntry(s.filed[0]!).digest);
  });

  it('says it is not recorded yet, and is not over, when the records were not anchored', async () => {
    const { ada, co, s } = twoAdmins();
    /* RED WHEN: an act whose choice only waits ends done, and the page says a server is in use. */
    for (const choice of [OWN, ON_THIS_DEVICE])
      expect(await chosenBy(ada, s, co, askFor(choice), () => undefined)).toEqual({
        end: 'not-finished',
        state: 'not-recorded',
        shown: [expect.stringMatching(/Until it is, a server chosen before may still be used/u)]
      });
  });

  it('says another choice was recorded when the service recorded another at its number, or an older one above it', async () => {
    const { ada, co, s } = twoAdmins();
    const old = signedBy(ada, s, 1, OWN, null);
    s.altered.set(1, old);
    /* RED WHEN: the act ends done while the choice in force is one its admin gave up. */
    expect(await refusedFor(chosenBy(ada, s, co, askFor(ON_THIS_DEVICE), () => recordAll(s, [old])))).toEqual({
      key: why('another-recorded')
    });
    const two = twoAdmins();
    const above = signedBy(two.ada, two.s, 2, OWN, 'ab'.repeat(32));
    const both = () => {
      two.s.filed.push(above);
      recordAll(two.s, [above]);
    };
    expect(await refusedFor(chosenBy(two.ada, two.s, two.co, askFor(ON_THIS_DEVICE), both))).toEqual({
      key: why('another-recorded')
    });
    /* The device all the same: the older choice was made over one never recorded. */
    expect(await companyProverHere(reachOf(two.ada, two.s, two.co))).toMatchObject({ inForce: null });
  });

  it('two admins at once: the store takes one, and the other is told and files nothing', async () => {
    const { ada, bea, co, s } = twoAdmins();
    s.beforePut = async () => {
      s.filed.push(signedBy(bea, s, 1, ON_THIS_DEVICE, null));
      s.entered.push(1);
      s.digests.set(1, companyRecordEntry(s.filed[0]!).digest);
    };
    /* RED WHEN: the second admin's choice goes in over the first without them seeing it, or they are not told. */
    expect(await refusedFor(chosenBy(ada, s, co, askFor(OWN)))).toEqual({ key: why('filed-meanwhile') });
    expect(s.filed).toHaveLength(1);
    expect(WORDS[why('filed-meanwhile')]).toBe(
      'Another admin chose first. Yours was not filed. Look at what is chosen now, then choose again if you still want to.'
    );
  });

  it('a choice recorded more than a day after it was signed is said as too late', async () => {
    const { ada, co, s } = twoAdmins();
    const late = () => {
      s.chainTime += 25 * 60 * 60 * 1000;
      recordAll(s);
    };
    /* RED WHEN: an admin is told a server is in use while payments are proved on the device. */
    expect(await refusedFor(chosenBy(ada, s, co, askFor(OWN), late))).toEqual({ key: why('too-late') });
  });
});

describe('WHAT IS REFUSED BEFORE ANYTHING IS FILED', () => {
  it('a choice nobody can make, and a service with no address on this network', async () => {
    const { ada, co, s } = twoAdmins();
    const check = (fields: Record<string, string>) => actionFor(ada, s, co).check(intent(fields), HELD);
    /* RED WHEN: a payment's secrets could go to an address that is not one secure site, or to a service not offered yet. */
    expect(await check({ prover: 'own', at: 'http://prover.example.com' })).toMatchObject({
      key: why('not-an-address')
    });
    expect(await check({ prover: 'own' })).toMatchObject({ key: why('not-an-address') });
    expect(await check({ prover: 'hosted', service: 'midnight' })).toEqual({
      key: why('not-offered'),
      values: { service: 'Midnight' }
    });
    const none: readonly Record<string, string>[] = [
      {},
      { prover: 'x' },
      { prover: 'device', at: 'https://a.example' },
      { prover: 'own', at: OWN.at, service: 'midnight' }
    ];
    for (const fields of none) expect(await check(fields)).toEqual({ key: why('not-a-choice') });
  });

  it('a filing by a seat whose role does not file it, and by one the company does not know', async () => {
    const ada = seatOf(1);
    const bo = seatOf(2, 'approver');
    const co: Company = { directory: [ada.entry, bo.entry], onChain: [ada.leaf, bo.leaf], bar: 1 };
    const s = aService();
    /* RED WHEN: an approver files a choice every reader would refuse. */
    expect(await refusedFor(chosenBy(bo, s, co, askFor(OWN)))).toEqual({ key: why('role-may-not-file') });
    expect(await refusedFor(chosenBy(seatOf(3), s, co, askFor(OWN)))).toEqual({ key: why('seat-not-believed') });
    expect(await refusedFor(chosenBy(ada, s, { ...co, notSealing: 'a signer left' }, askFor(OWN)))).toEqual({
      key: why('key-being-changed'),
      values: { says: 'a signer left' }
    });
    expect(s.filed).toEqual([]);
  });

  it('a choice filed over versions the service did not all give', async () => {
    const { ada, co, s } = twoAdmins();
    await chosenBy(ada, s, co, askFor(OWN));
    s.filed.length = 0;
    /* RED WHEN: a next version is filed over one the service hides, whose number and digest this wallet cannot know. */
    expect(await refusedFor(chosenBy(ada, s, co, askFor(ON_THIS_DEVICE)))).toEqual({
      key: why('unread'),
      values: { says: 'the service gave none of it' }
    });
  });

  it('a server that does not answer as a proof server, asked at its address before the choice is signed', async () => {
    const { ada, co, s } = twoAdmins();
    const asked: string[] = [];
    const proverAnswers = async (at: string) => {
      asked.push(at);
      return 'it gave a web page';
    };
    /* RED WHEN: a mistyped address is signed, and the next payment sends a vault's secret to it. */
    expect(await refusedFor(chosenBy(ada, s, co, askFor(OWN), () => undefined, { proverAnswers }))).toEqual({
      key: why('not-answering'),
      values: { says: 'it gave a web page' }
    });
    expect(asked).toEqual([OWN.at]);
    expect(s.filed).toEqual([]);
    /* The device is no server, so nothing is asked. */
    await chosenBy(ada, s, co, askFor(ON_THIS_DEVICE), undefined, { proverAnswers });
    expect(asked).toHaveLength(1);
  });
});

describe('WHAT THE WINDOW SAYS BEFORE THE ADMIN SIGNS', () => {
  const saidFor = async (c: CompanyProver) => {
    const { ada, co, s } = twoAdmins();
    const shown = await actionFor(ada, s, co).shown(askFor(c));
    return shown.map((l) => WORDS[l.key] ?? `missing ${l.key}`).join('\n');
  };
  it('everything a server is given, and what it can and cannot do', async () => {
    const said = await saidFor(OWN);
    /* RED WHEN: an admin signs without reading that the server sees one of these. */
    for (const part of [
      /address of the person paid, though not their name/u,
      /the amounts beside theirs in the run and the run's total/u,
      /the vault's coins it spends and what is left of them/u,
      /unless the signer who pays chooses their own device/u,
      /the vault's secret\. That secret opens the vault's earlier private payments and deposits, and later ones until/u,
      /Whoever runs that server, or is passed what it holds, sees all of this too/u,
      /cannot take the vault's money or pay anybody the signers did not approve/u,
      /can send a payment they approved itself, join the vault's coins together, fail to prove a payment, or refuse/u
    ])
      expect(said).toMatch(part);
    expect(said).not.toMatch(/missing|counts at once|Every payment/u);
  });

  it('for the device, that a server used before keeps what it saw', async () => {
    const said = await saidFor(ON_THIS_DEVICE);
    /* RED WHEN: turning a server off reads as taking back what it was given. */
    expect(said).toMatch(/may still read what it has already seen/u);
    /* RED WHEN: choosing the device is said to count for certain before it is recorded. */
    expect(said).toMatch(/certain once it is recorded too: until then a server chosen before may still be used/u);
    expect(said).not.toMatch(/counts at once|missing|For each payment that server is given/u);
  });
});
