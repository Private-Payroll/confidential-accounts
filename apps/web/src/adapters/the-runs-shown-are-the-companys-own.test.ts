// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  kr,
  load,
  NIGHT,
  OTHER_VK,
  PRIVATE_ADDRESS,
  putTheStandInsBack,
  ROUTE,
  sealedRun,
  VK
} from './company-records.test-support.js';
import { aViewOf } from './page-view.test-support.js';

/* The runs a signer is shown are those the company's records name and a seat filed: one the service hides, or serves as other
 * than it was filed, is said to be there and not readable, and nothing it was served with is shown. */
beforeEach(putTheStandInsBack);
afterEach(() => {
  vi.unstubAllEnvs();
});

const [OCTOBER, NOVEMBER] = ['run_0000000000r1', 'run_0000000000r2'];
const PAYS_ANA = [{ id: 'e1', name: 'Ana', asset: NIGHT.code, amount: 5n, paidTo: PRIVATE_ADDRESS }];
const october = () => sealedRun(OCTOBER, '2026-10', 'proposed', PAYS_ANA);
const november = () => sealedRun(NOVEMBER, '2026-11', 'proposed', PAYS_ANA);
const rowsWhen = async (served: readonly object[], named?: readonly string[]) => {
  kr.answers[ROUTE('/runs')] = served;
  if (named !== undefined) kr.named = { ...kr.named, run: [...named] };
  const { readCompany } = await load();
  const c = await readCompany('u1', aViewOf('c1'));
  if (c.of !== 'open' || c.runs.of !== 'read') throw new Error('not read');
  return c.runs.value.map((r) => [r.id, r.period, r.unread === true, r.payees.length]);
};

describe('the runs of a company, as its signer is shown them', () => {
  /* RED WHEN: a run the service leaves out of its list is not said to be missing, so its month looks free to raise again. */
  it('lists a run the records name and the service left out, as not readable', async () => {
    expect(await rowsWhen([october()], [OCTOBER, NOVEMBER])).toEqual([
      [NOVEMBER, '', true, 0],
      [OCTOBER, '2026-10', false, 1]
    ]);
  });

  /* RED WHEN: a run the service serves under another month is shown as that month's, or one with anything put beside its seal is believed. */
  it('believes no run served otherwise than a seat filed it', async () => {
    expect(await rowsWhen([{ ...october(), period: '2026-12' }, november()])).toEqual([
      [OCTOBER, '', true, 0],
      [NOVEMBER, '2026-11', false, 1]
    ]);
    expect(await rowsWhen([{ ...october(), employees: [] }])).toEqual([[OCTOBER, '', true, 0]]);
    expect(await rowsWhen([{ ...october(), filedBy: undefined }])).toEqual([[OCTOBER, '', true, 0]]);
  });

  /* RED WHEN: a run the company's records do not name is shown as one of its runs. */
  it('believes no run the records do not name, and none whose filer it does not believe', async () => {
    expect(await rowsWhen([october(), november()], [OCTOBER])).toEqual([
      [NOVEMBER, '', true, 0],
      [OCTOBER, '2026-10', false, 1]
    ]);
    kr.unbelieved = [OCTOBER];
    expect(await rowsWhen([october(), november()], [OCTOBER, NOVEMBER])).toEqual([
      [OCTOBER, '', true, 0],
      [NOVEMBER, '2026-11', false, 1]
    ]);
    kr.unbelieved = [];
  });

  /* RED WHEN: one run sealed under a key this device does not hold hides the others, or is not said to be there under its signed month. */
  it('says a believed run it cannot open by its month, and reads the rest', async () => {
    const elsewhere = sealedRun(NOVEMBER, '2026-11', 'proposed', PAYS_ANA, {}, OTHER_VK);
    expect(await rowsWhen([october(), elsewhere])).toEqual([
      [NOVEMBER, '2026-11', true, 0],
      [OCTOBER, '2026-10', false, 1]
    ]);
  });

  /* RED WHEN: runs the service makes up under names no page can open are handed on by those names, or not said at all. */
  it('says runs that carry no run name as one with no name', async () => {
    const odd = ['a b', '../c'].map((id) => ({ ...october(), id }));
    expect(await rowsWhen([...odd, october()], [OCTOBER])).toEqual([
      ['', '', true, 0],
      [OCTOBER, '2026-10', false, 1]
    ]);
  });

  /* RED WHEN: a run whose sealed part names another run or another month than it was signed for is shown as either. */
  it('believes no run that says inside its seal that it is another', async () => {
    for (const inside of [{ id: NOVEMBER }, { period: '2026-11' }, { accountId: 'c2' }])
      expect(await rowsWhen([sealedRun(OCTOBER, '2026-10', 'proposed', PAYS_ANA, {}, VK, inside)])).toEqual([
        [OCTOBER, '2026-10', true, 0]
      ]);
  });

  /* RED WHEN: a run given twice is shown as two, or a false copy beside it hides the true one. */
  it('shows a run once, however often and however falsely it is given', async () => {
    expect(await rowsWhen([{ ...october(), period: '2026-09' }, october(), october()])).toEqual([
      [OCTOBER, '2026-10', false, 1]
    ]);
  });

  /* RED WHEN: a proposal the service gives twice is shown as two, so one payment looks like two to approve. */
  it('shows a proposal once, however often it is given', async () => {
    const served = kr.answers[ROUTE('/proposals')];
    if (!Array.isArray(served) || served.length === 0) throw new Error('the company has no proposal to give twice');
    kr.answers[ROUTE('/proposals')] = [...served, ...served];
    const { readCompany } = await load();
    const c = await readCompany('u1', aViewOf('c1'));
    if (c.of !== 'open' || c.proposals.of !== 'read') throw new Error('not read');
    expect(c.proposals.value).toHaveLength(served.length);
  });
});
