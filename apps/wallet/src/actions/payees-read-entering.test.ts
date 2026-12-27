/** An act's read of people or vendors enters each lost entry its filer signed, once, and only then reads again. */
import type * as Carried from 'vaults-web-shared/carried-entries-entered.js';
import type * as PeopleRead from 'vaults-web-shared/people-read-here.js';
import type * as Vendors from 'vaults-web-shared/vendors-on-device.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { aCompanyOfOneSeat, judgesServing } from './a-company-reach.test-support.js';
import { ActionStopped } from './run.js';

const t = vi.hoisted(() => ({
  swept: [] as string[],
  sweep: async (_id: string) => ({ entered: 0, refused: null as string | null })
}));
vi.mock('vaults-web-shared/carried-entries-entered.js', async (real) => ({
  ...(await real<typeof Carried>()),
  recordEnteredHere: async (...[, kind, id]: Parameters<typeof Carried.recordEnteredHere>) => {
    t.swept.push(`${kind}:${id}`);
    return t.sweep(id);
  }
}));
/* The people and the vendors as the shared readers answer: one of each not believed until its entry is entered. */
vi.mock('vaults-web-shared/people-read-here.js', async (real) => ({
  ...(await real<typeof PeopleRead>()),
  readPeopleHere: async () => ({ notBelieved: t.swept.includes('person:emp_lost') ? [] : ['emp_lost'] })
}));
vi.mock('vaults-web-shared/vendors-on-device.js', async (real) => ({
  ...(await real<typeof Vendors>()),
  readVendorsWithKeys: async () => ({ notBelieved: t.swept.includes('vendor:ven_lost') ? [] : ['ven_lost'] })
}));
const { readEnteringTheirs } = await import('./payees-read-entering.js');
const { companyRecordsFor, pureCircuits } = await import('./company-records-in-the-wallet.js');

const r = aCompanyOfOneSeat({});
/** Reads that answer in turn, the last again after that, and how many were made. */
const reading = (...answers: (readonly string[])[]) => {
  let made = 0;
  return {
    read: async () => {
      const notBelieved = answers[Math.min(made, answers.length - 1)]!;
      made += 1;
      return { notBelieved };
    },
    made: () => made
  };
};

describe('PEOPLE AND VENDORS READ BY AN ACT', () => {
  beforeEach(() => {
    t.swept.length = 0;
    t.sweep = async () => ({ entered: 0, refused: null });
  });

  it('asks nothing more where everybody is believed', async () => {
    const all = reading([]);
    await readEnteringTheirs(r, 'person', all.read);
    /* RED WHEN: every read of the people costs a second one. */
    expect([all.made(), t.swept]).toEqual([1, []]);
  });

  it('enters what each one not believed is owed, and reads once more', async () => {
    t.sweep = async (id) => ({ entered: id === 'ven_b' ? 1 : 0, refused: null });
    const two = reading(['ven_a', 'ven_b'], ['ven_a']);
    /* RED WHEN: somebody whose entry was lost stays not believed, so no run that would pay them is drawn. */
    expect(await readEnteringTheirs(r, 'vendor', two.read)).toEqual({ notBelieved: ['ven_a'] });
    expect([two.made(), t.swept]).toEqual([2, ['vendor:ven_a', 'vendor:ven_b']]);
  });

  it('keeps the first read where nothing was entered or a record could not be read, and ends with the window', async () => {
    t.sweep = async () => {
      throw new Error('the versions were not read');
    };
    const one = reading(['emp_a']);
    /* RED WHEN: one record that cannot be read stops the read of everybody else. */
    expect(await readEnteringTheirs(r, 'person', one.read)).toEqual({ notBelieved: ['emp_a'] });
    expect(one.made()).toBe(1);
    t.sweep = async () => {
      throw new ActionStopped('stopped');
    };
    /* RED WHEN: a read goes on after the person closed the window. */
    await expect(readEnteringTheirs(r, 'person', one.read)).rejects.toBeInstanceOf(ActionStopped);
  });
});

/* What the shared readers would judge by; they are stood in for above, so nothing here reads it. */
const notRead = async (): Promise<never> => {
  throw new Error('the directory is not read here');
};

describe('THE RECORDS A PAYMENT, A DRAW OR A RAISE READS', () => {
  beforeEach(() => {
    t.swept.length = 0;
    t.sweep = async () => ({ entered: 1, refused: null });
  });

  it.each(['people', 'vendors'] as const)(
    'enter the lost entry of one of the %s on the way, so the act goes on',
    async (who) => {
      const records = companyRecordsFor(
        aCompanyOfOneSeat({
          judges: judgesServing({ directoryHereFor: () => notRead, filingJudgeFor: () => notRead })
        }),
        {},
        await pureCircuits()
      );
      const read = await records[who]!();
      /* RED WHEN: the act's own read does not enter it, so a payment or a raise that names them stops until somebody changes them. */
      expect(read.notBelieved).toEqual([]);
      expect(t.swept).toEqual([who === 'people' ? 'person:emp_lost' : 'vendor:ven_lost']);
    }
  );
});
