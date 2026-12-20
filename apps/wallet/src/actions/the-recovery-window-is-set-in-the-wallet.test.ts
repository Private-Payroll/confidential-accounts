import type { ActIntent } from 'midnight-identity/profile/request';
import { intentShapeOf, routeOf } from 'midnight-identity/profile/request';
import { describe, expect, it, vi } from 'vitest';

import { CompanyKeyBeingChanged, CompanyKeyNotHeld } from '../../../../packages/web-shared/src/company-key-here.js';
import { treeKeptInMemory } from '../../../../packages/web-shared/src/tree-kept-here.js';
import type * as VaultPageDoors from '../../../../packages/web-shared/src/vault-page-doors.js';
import { type Hex } from '../../../../src/core/crypto.js';
import { recordsKeypairFrom } from '../../../../src/midnight/company-nonce-secret.js';
import { companyRecordEntry } from '../../../../src/midnight/record-manifest.js';
import { RECOVERY_WINDOW_RANGE, sealRecoveryWindow } from '../../../../src/midnight/recovery-window-record.js';
import {
  fromCompanyWire,
  signCompanyFiling,
  toCompanyWire,
  verifiedCompanyFiler
} from '../../../../src/midnight/sealed-record-wire.js';
import { aCompanyKeyHere, HELD, judgesServing, WORDS } from './a-company-reach.test-support.js';
import {
  actDoors,
  aService,
  type Company,
  COMPANY_KEY,
  ctxOf as ctxOfAct,
  intentOf,
  keyAtZero,
  reachOf as reachOfRecord,
  type Seat,
  seatOf as seatOfCompany,
  type Service
} from './a-record-filed-from-the-wallet.test-support.js';
import { StepRefused } from './definition.js';
import type * as LeavingRead from './leaving-read-in-the-wallet.js';

/* The recovery window is set from the wallet, read back as the page reads it, over a service that keeps what is filed. */
/* The stand-in judge believes a version signed by a seat of the directory whose entry names its bytes. */
vi.mock('./leaving-read-in-the-wallet.js', async (real) => ({
  ...(await real<typeof LeavingRead>()),
  stopsFor: () => async () => null
}));
vi.mock('../../../../packages/web-shared/src/vault-page-doors.js', async (real) => {
  const actual = await real<typeof VaultPageDoors>();
  return {
    ...actual,
    judgeIn: (here: Pick<VaultPageDoors.DirectoryHere, 'dir' | 'records'>) =>
      Object.assign(
        (filer: string | null, _kind: string, _key: string, read: { version: number; digest: string }) => {
          if (filer === null || !here.dir.seats.some((x) => x.signingKey === filer.toLowerCase()))
            return 'no seat of the directory filed it';
          const entry = here.records.notYetAnchored.find((e) => e.version === read.version);
          if (entry === undefined) return 'code:not-entered';
          return entry.digest === read.digest ? null : 'code:not-the-anchored-bytes';
        },
        { withheld: () => null }
      ),
    filingRefusalCodeOf: (why: string) => (why.startsWith('code:') ? why.slice(5) : actual.filingRefusalCodeOf(why))
  };
});

const { setRecoveryWindowAction, WINDOW_STATE } = await import('./set-recovery-window.js');
const { keepRecoveryWindowHere, recoveryWindowHere } =
  await import('../../../../packages/web-shared/src/recovery-window-here.js');

const COMPANY = 'acc_window';
const RECORD = { company: COMPANY, kind: 'policy', id: 'recovery-window' } as const;
const HOUR = 3600;
const keyAt = keyAtZero;
const seatOf = (n: number, role: 'admin' | 'approver' | null) => seatOfCompany(COMPANY, n, role);
const reachOf = (me: Seat, s: Service, co: Company) => reachOfRecord(RECORD, me, s, co);
const intent = (seconds: number): ActIntent => intentOf('set-recovery-window', COMPANY, { seconds: String(seconds) });
const ctxOf = (i: ActIntent) => ctxOfAct(i, 'setting the window');
const actionFor = (me: Seat, s: Service, co: Company) =>
  setRecoveryWindowAction(actDoors(async () => reachOf(me, s, co)));
const setBy = async (me: Seat, s: Service, co: Company, seconds: number) => {
  const i = intent(seconds);
  const { ctx, told } = ctxOf(i);
  try {
    for (const step of actionFor(me, s, co).steps(i))
      if (!step.title.key.startsWith('act.upkeep.')) await step.run(ctx);
  } catch (e) {
    if (e instanceof StepRefused) return e.words;
    throw e;
  }
  return told[told.length - 1];
};
const readBy = (me: Seat, s: Service, co: Company) => recoveryWindowHere(reachOf(me, s, co));

const company = () => {
  const ada = seatOf(1, 'admin');
  const bea = seatOf(2, 'approver');
  const cal = seatOf(3, 'approver');
  const co: Company = {
    directory: [ada.entry, bea.entry, cal.entry],
    onChain: [ada.leaf, bea.leaf, cal.leaf],
    bar: 2
  };
  return { ada, bea, cal, co };
};

describe('THE RECOVERY WINDOW IS SET IN THE WALLET', () => {
  it('lists every route it asks for, and has a word for every key it says', () => {
    const shape = intentShapeOf('set-recovery-window')!;
    /* RED WHEN: the act's own list leaves out the read of the window or its filing, so it would be stopped while running. */
    expect(routeOf(shape, 'GET', `/api/accounts/${COMPANY}/records/policy/recovery-window/versions`)).not.toBeNull();
    expect(routeOf(shape, 'PUT', `/api/accounts/${COMPANY}/records/policy/recovery-window/3`)).not.toBeNull();
    expect(routeOf(shape, 'POST', `/api/accounts/${COMPANY}/manifest/entries`)).not.toBeNull();
    for (const key of [
      'headline',
      'shown.length',
      'shown.bar',
      'shown.devices',
      'check.range',
      'why.role-may-not-start',
      'why.outside-the-range',
      'why.unread'
    ]) {
      expect(WORDS[`act.set-recovery-window.${key}`], key).toBeTypeOf('string');
    }
  });

  it("an admin starts a change, one signature short of the bar waits, and an approver's signature brings it into force", async () => {
    const { ada, bea, cal, co } = company();
    const s = aService();
    /* RED WHEN: one signature, short of the seat bar, is told or read as in force. */
    expect(await setBy(ada, s, co, 2 * HOUR)).toEqual({ state: WINDOW_STATE.waiting, signed: 1, needed: 2 });
    expect(await readBy(cal, s, co)).toMatchObject({
      inForce: null,
      waiting: { seconds: 2 * HOUR, signed: 1, needed: 2 }
    });
    /* RED WHEN: a seat whose role does not file policy cannot add its signature to the change. */
    expect(await setBy(bea, s, co, 2 * HOUR)).toEqual({ state: WINDOW_STATE.inForce, signed: 2, needed: 2 });
    expect(await readBy(cal, s, co)).toMatchObject({ inForce: { seconds: 2 * HOUR, sequence: 1 }, waiting: null });
    expect(s.filed.map((r) => [r.version, verifiedCompanyFiler(r)])).toEqual([
      [1, ada.signing.publicKey],
      [2, bea.signing.publicKey]
    ]);
  });

  it('a seat whose role does not file policy starts no change, and a length past the range is refused before anything is read', async () => {
    const { ada, bea, co } = company();
    const s = aService();
    /* RED WHEN: an approver starts a change of the window. */
    expect(await setBy(bea, s, co, HOUR)).toEqual({ key: 'act.set-recovery-window.why.role-may-not-start' });
    expect(s.filed).toEqual([]);
    /* RED WHEN: a window past the top of the range is filed. */
    expect(await actionFor(ada, s, co).check(intent(RECOVERY_WINDOW_RANGE.longest + 1), HELD)).toMatchObject({
      key: 'act.set-recovery-window.why.outside-the-range'
    });
    expect(await actionFor(ada, s, co).check(intent(RECOVERY_WINDOW_RANGE.longest), HELD)).toBeNull();
  });

  /* RED WHEN: a failed read of the directory or of the service is said with the final full stop and trailing space its own words ended with, so the page's sentence reads with two stops, or the words are changed in any other way. */
  it("says why a read failed in the failure's own words, without the full stop that ended them", async () => {
    const { ada, co } = company();
    const s = aService();
    const failing = (message: string) => ({
      ...reachOf(ada, s, co),
      judges: judgesServing({
        directoryHereFor: () => async () => {
          throw new Error(message);
        }
      })
    });
    expect(await recoveryWindowHere(failing('the directory could not be read.  '))).toEqual({
      unread: 'the directory could not be read'
    });
    expect(await recoveryWindowHere(failing('the directory could not be read. Try later.'))).toEqual({
      unread: 'the directory could not be read. Try later'
    });
    expect(await recoveryWindowHere(failing('the directory could not be read'))).toEqual({
      unread: 'the directory could not be read'
    });
  });

  /* RED WHEN: the refusal for a company key being changed carries the whole message, its closing sentences included, or none of the reason. */
  it('refuses to seal while the company key is being changed, saying only why', async () => {
    const { ada, co } = company();
    const s = aService();
    const paused = {
      ...reachOf(ada, s, co),
      companyKeys: {
        ...aCompanyKeyHere(),
        keyAt,
        sealing: (): never => {
          throw new CompanyKeyBeingChanged('a removal is carried out first');
        }
      }
    };
    const i = intent(HOUR);
    const { ctx } = ctxOf(i);
    const act = setRecoveryWindowAction(actDoors(async () => paused));
    let refused: unknown = null;
    try {
      for (const step of act.steps(i)) if (!step.title.key.startsWith('act.upkeep.')) await step.run(ctx);
    } catch (e) {
      if (e instanceof StepRefused) refused = e.words;
      else throw e;
    }
    expect(refused).toEqual({
      key: 'act.set-recovery-window.why.key-being-changed',
      values: { says: 'a removal is carried out first' }
    });
  });

  it('a version sealed under a key this device lacks is unread here; one the service withholds is a failed read, never a window', async () => {
    const { ada, bea, co } = company();
    const s = aService();
    await setBy(ada, s, co, HOUR);
    const noKey = {
      ...reachOf(bea, s, co),
      companyKeys: {
        ...aCompanyKeyHere(),
        keyAt: (epoch: number): Hex => {
          throw new CompanyKeyNotHeld(epoch);
        },
        sealing: () => ({ key: COMPANY_KEY, epoch: 0 })
      }
    };
    const stranger = { ...seatOf(9, 'admin'), entry: bea.entry };
    /* RED WHEN: a version this device holds no key for is skipped, so the window reads as none and a recovery holds a length the company did not choose. */
    expect(await recoveryWindowHere({ ...noKey, opener: stranger.opener })).toMatchObject({
      unread: 'version 1 of the recovery window was sealed under a key of the company that this device does not hold',
      noKey: true
    });
    await setBy(bea, s, co, HOUR);
    s.filed.length = 1;
    /* RED WHEN: a version the company's records name is withheld by the service, and the window reads as none, or as a version with no key. */
    const withheld = await readBy(bea, s, co);
    expect(withheld).toMatchObject({
      unread: expect.stringMatching(/name version 2 of the recovery window and the service did not give it/u)
    });
    expect('noKey' in withheld).toBe(false);
  });

  it("one seat's version sealed wrong for every device does not switch the window off: it is passed over and the window in force kept", async () => {
    const { ada, bea, cal, co } = company();
    const s = aService();
    await setBy(ada, s, co, 2 * HOUR);
    await setBy(bea, s, co, 2 * HOUR);
    const bad = sealRecoveryWindow({
      company: COMPANY,
      version: 3,
      sealing: { key: '0d'.repeat(32), epoch: 0 },
      change: { sequence: 2, seconds: HOUR, signatures: [] },
      seats: [{ id: 'nobody', wrappingPublicKey: recordsKeypairFrom(new Uint8Array(32).fill(9)).publicKey }]
    });
    const wire = toCompanyWire(signCompanyFiling(bad, cal.signing.secret));
    const filedBad = fromCompanyWire(wire, { company: COMPANY, kind: 'policy', id: 'recovery-window' }).sealed;
    s.filed.push(filedBad);
    s.entered.push(3);
    s.digests.set(3, companyRecordEntry(filedBad).digest);
    /* RED WHEN: one version no device can open makes every device read the window as unread and refuse every recovery. */
    expect(await readBy(ada, s, co)).toMatchObject({ inForce: { seconds: 2 * HOUR, version: 2 }, highest: 3 });
  });

  it('the window a recovery holds is folded only from versions the records anchor up to the head read; a failed read keeps none in force where none is named', async () => {
    const { ada, bea, co } = company();
    const s = aService();
    await setBy(ada, s, co, 2 * HOUR);
    await setBy(bea, s, co, 2 * HOUR);
    /* RED WHEN: a version entered and not yet anchored is held by a recovery from the head read. */
    expect(await recoveryWindowHere(reachOf(ada, s, co), { anchoredOnly: true })).toMatchObject({
      inForce: null,
      at: { seq: 4 },
      named: []
    });
    s.anchored.set(
      'company:policy:recovery-window',
      [ada, bea].map((by, i) => ({
        version: i + 1,
        batch: i + 3,
        digest: s.digests.get(i + 1) ?? '',
        filedBy: by.signing.publicKey.toLowerCase(),
        dirVersion: 1
      }))
    );
    expect(await recoveryWindowHere(reachOf(ada, s, co), { anchoredOnly: true })).toMatchObject({
      inForce: { seconds: 2 * HOUR },
      named: [3, 4]
    });
    const kept = treeKeptInMemory();
    const empty = aService();
    empty.versionsFail = true;
    await keepRecoveryWindowHere(
      COMPANY,
      () => recoveryWindowHere(reachOf(ada, empty, co), { anchoredOnly: true }),
      kept
    );
    /* RED WHEN: a service that does not answer, where the records name no window, is kept as unread. */
    expect(await kept.windows.read(COMPANY)).toEqual({ head: 'ab'.repeat(32), seq: 4, seconds: null });
  });
});
