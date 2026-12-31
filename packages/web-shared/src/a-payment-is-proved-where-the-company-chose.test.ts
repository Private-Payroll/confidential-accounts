/** Which choice counts for a payment, when it is read, and what is asked of the person when a service does not prove it. */
import type { CompanyProver } from 'vaults-core/midnight/company-prover-record.js';
import { describe, expect, it } from 'vitest';

import { PersonPaidAlready } from './line-paid-here.js';
import {
  madeAgainHere,
  NotProvedHere,
  type NotProvedThere,
  paymentsProving,
  type ProvingDoors,
  sentHere,
  whereProved
} from './payment-proved-where-chosen.js';
import { ProofServerFailed, ServerNotAsked } from './proof-server-failed.js';
import { PaymentLandedUnrecorded } from './vault-payment-in-flight.js';
import type { ProverNamed } from './vault-payout-asks.js';

const OWN: CompanyProver = { prover: 'own', at: 'https://prover.acme.example' };
const DEVICE: CompanyProver = { prover: 'device' };
const HOSTED = [{ id: 'far', name: 'Far', at: { preprod: 'https://far.example' } }] as const;

/** The lines of two people in one round. */
const ANA = '0d'.repeat(32);
const BEN = '0e'.repeat(32);

/** An act over `choices`, one a read, each step of it logged. */
const anAct = (
  choices: readonly (CompanyProver | null)[],
  over: { readonly [K in keyof ProvingDoors]?: ProvingDoors[K] | undefined } = {}
) => {
  const log: string[] = [];
  const asked: NotProvedThere[] = [];
  const held: (number | null)[] = [];
  let reads = 0;
  const proving = paymentsProving({
    onThisDevice: false,
    chosen: async () => {
      log.push('read');
      return choices[Math.min(reads++, choices.length - 1)] ?? null;
    },
    network: 'preprod',
    answers: async () => {
      log.push('version');
      return null;
    },
    ask: async (failed) => {
      asked.push(failed);
      return true;
    },
    heldByAService: (notSentHere) => held.push(notSentHere),
    signal: new AbortController().signal,
    ...over
  });
  const pay = (secret: string | undefined, fails?: Error) =>
    madeAgainHere(proving, ANA, () =>
      proving.proved({
        leaf: ANA,
        secret,
        writtenDown: async () => void log.push('written'),
        build: async (prover?: ProverNamed) => {
          log.push(prover === undefined ? 'here' : `at ${prover.at}`);
          if (prover !== undefined && fails !== undefined) throw fails;
          return 'built';
        }
      })
    );
  return { log, asked, held, pay, proving };
};

describe('WHAT A SERVICE COULD STILL SEND', () => {
  it('is nothing of a payment it was asked nothing for, whatever stopped this device, and stands once it was asked', async () => {
    const act = anAct([OWN]);
    await expect(act.pay('s1', new ServerNotAsked('no key'))).rejects.toThrow('no key');
    /* RED WHEN: a person is told not to pay somebody until the window closes, though no server holds the payment. */
    expect(act.held).toEqual([1, null]);
    await expect(act.pay('s1', new Error('this device failed'))).rejects.toThrow('this device failed');
    /* RED WHEN: a payment a server was asked to prove is let go because this device failed after it. */
    expect(act.held).toEqual([1, null, 1]);
    await expect(act.pay('s1', new ServerNotAsked('no key'))).rejects.toThrow('no key');
    /* RED WHEN: a payment a server was given at an earlier try is let go by a later one that asked it nothing. */
    expect(act.held.at(-1)).toBe(1);
    expect(act.proving.holds(ANA)).toBe(true);
    expect(act.asked).toEqual([]);
  });
});

describe('WHICH CHOICE COUNTS', () => {
  it("the person's word for this device, then the company's choice, then this device", () => {
    const service = { on: 'service', name: OWN.at, at: OWN.at };
    expect(whereProved(false, OWN, 'preprod')).toEqual(service);
    /* RED WHEN: a company's choice takes a payment off the device of a person who said this device. */
    expect(whereProved(true, OWN, 'preprod')).toEqual({ on: 'device' });
    for (const chosen of [null, DEVICE]) expect(whereProved(false, chosen, 'preprod')).toEqual({ on: 'device' });
    const far: CompanyProver = { prover: 'hosted', id: 'far' };
    expect(whereProved(false, far, 'preprod', HOSTED)).toEqual({
      on: 'service',
      name: 'Far',
      at: 'https://far.example'
    });
    /* RED WHEN: a service no longer offered is taken as the device unasked. */
    expect(whereProved(false, far, 'mainnet', HOSTED)).toEqual({ on: 'service', name: 'Far', at: null });
    expect(whereProved(false, { prover: 'hosted', id: 'gone' }, 'preprod', HOSTED)).toMatchObject({ at: null });
  });
});

describe('WHEN THE CHOICE IS READ', () => {
  it('once an act, with its version asked once, before anything is written', async () => {
    const act = anAct([OWN]);
    await act.pay('s1');
    await act.pay('s1');
    const paid = ['written', `at ${OWN.at}`];
    /* RED WHEN: a payment is written down or sent before the server has answered as one. */
    expect(act.log).toEqual(['read', 'version', ...paid, ...paid]);
  });

  it('again when the vault holds another secret, so a new one never goes to a service turned off since', async () => {
    const act = anAct([OWN, DEVICE]);
    await act.pay('s1');
    act.log.length = 0;
    await act.pay('s2');
    /* RED WHEN: a vault's new secret is sent to the service the company turned off half way through the run. */
    expect(act.log).toEqual(['read', 'here', 'written']);
  });

  it('not at all when the person said this device, and then nothing is asked of any server', async () => {
    const act = anAct([OWN], { onThisDevice: true });
    expect(await act.pay('s1')).toEqual({ built: 'built' });
    expect([act.log, act.proving.onThisDevice()]).toEqual([['here', 'written'], true]);
  });
});

describe('A SERVICE THAT DOES NOT PROVE IT', () => {
  it('a yes makes this payment again from the beginning on this device, and holds for the rest of the act', async () => {
    const act = anAct([OWN]);
    expect(await act.pay('s1', new ProofServerFailed('no-proof'))).toEqual({ built: 'built' });
    await act.pay('s1');
    await act.pay('s2');
    /* RED WHEN: the person is asked for each payment, or the service is tried again after their yes. */
    expect(act.asked).toEqual([{ service: OWN.at, why: 'no-proof' }]);
    expect(act.log.filter((l) => l.startsWith('at '))).toHaveLength(1);
    expect(act.proving.onThisDevice()).toBe(true);
  });

  it('a no ends the payment, saying what that service was given and could still do', async () => {
    for (const why of ['not-answering', 'not-sent', 'answered-otherwise', 'no-proof'] as const) {
      const act = anAct([OWN], { ask: async () => false });
      const e = await act.pay('s1', new ProofServerFailed(why)).catch((x: unknown) => x);
      expect(e).toBeInstanceOf(NotProvedHere);
      const says = e instanceof Error ? e.message : '';
      /* RED WHEN: the payment is proved here unasked. */
      expect(act.log).not.toContain('here');
      const sentNothing = why === 'not-answering' || why === 'not-sent';
      /* RED WHEN: a person is told a service was sent a payment that never left, or that it was sent none when it was. */
      if (sentNothing) expect(says).toMatch(/was sent nothing/u);
      else expect(says).not.toMatch(/was sent nothing/u);
      /* RED WHEN: the act no longer says that service could send the payment, once it was given it and nobody paid. */
      expect(act.held.at(-1)).toBe(sentNothing ? null : 1);
      expect(says).toMatch(/This device sent nothing\.$/u);
    }
  });

  it('one that is not offered, or does not answer as one, is sent nothing and nothing is written', async () => {
    for (const [chosen, silent] of [
      [OWN, 'what answers there is not a proof server'],
      [{ prover: 'hosted', id: 'gone' } as const, null]
    ] as const) {
      const act = anAct([chosen], { answers: async () => silent, ask: async () => false });
      await expect(act.pay('s1')).rejects.toBeInstanceOf(NotProvedHere);
      expect(act.log).toEqual(['read']);
    }
  });

  it('is said to hold the payment from the moment it is given it until the payment has landed or its person is paid', async () => {
    const landed = anAct([OWN]);
    await landed.pay('s1');
    expect(landed.held).toEqual([1, null]);
    /* RED WHEN: a yes, whose proof here then fails, forgets that the service still has the payment. */
    const own = anAct([OWN]);
    const failing = madeAgainHere(own.proving, ANA, () =>
      own.proving.proved({
        leaf: ANA,
        build: async (prover) => {
          throw prover === undefined ? new Error('out of memory') : new ProofServerFailed('no-proof');
        }
      })
    );
    await expect(failing).rejects.toThrow('out of memory');
    expect(own.held).toEqual([1]);
    /* RED WHEN: a proof that came back ends it, though the payment was never seen to land. */
    const unsent = anAct([OWN]);
    const refused = madeAgainHere(unsent.proving, ANA, async () => {
      await unsent.proving.proved({ leaf: ANA, build: async () => 'built' });
      throw new Error('you chose not to pay the fee');
    });
    await expect(refused).rejects.toThrow('the fee');
    expect(unsent.held).toEqual([1]);
    for (const over of [
      new PersonPaidAlready('a1'.repeat(32), ANA),
      new PaymentLandedUnrecorded('a1'.repeat(32), '', 'the record was not written')
    ]) {
      const paid = anAct([OWN]);
      paid.proving.takenUp(ANA);
      await expect(
        madeAgainHere(paid.proving, ANA, async () => {
          throw over;
        })
      ).rejects.toBe(over);
      expect(paid.held).toEqual([1, null]);
    }
  });

  it("holds each person's payment on its own: another's landing leaves it, and only the account ends one seen by its coin alone", async () => {
    const act = anAct([OWN]);
    act.proving.takenUp(ANA);
    act.proving.takenUp(BEN);
    act.proving.landed(BEN);
    /* RED WHEN: one person's payment landing says that no service holds another's. */
    expect([act.held, act.proving.holds(ANA)]).toEqual([[1, 2, 1], true]);
    let onTheAccount = false;
    const foundByItsCoin = () =>
      madeAgainHere(
        act.proving,
        ANA,
        async () => 'by-what-it-left',
        async () => onTheAccount
      );
    await foundByItsCoin();
    /* RED WHEN: a coin another equal payment also leaves is taken for this person's, whom the account does not show paid. */
    expect(act.proving.holds(ANA)).toBe(true);
    onTheAccount = true;
    await foundByItsCoin();
    expect([act.held.at(-1), act.proving.holds(ANA)]).toEqual([null, false]);
  });

  it('once this wallet sends that payment too it is still held, and has nothing of its own to be counted for', async () => {
    const act = anAct([OWN]);
    act.proving.takenUp(ANA);
    const nothing = Object.assign(new Error('nothing was sent'), { nothingWasSent: true });
    await expect(sentHere(act.proving, ANA, () => Promise.reject(nothing))).rejects.toBe(nothing);
    /* RED WHEN: a send that sent nothing hides the payment the service could send. */
    expect(act.held).toEqual([1, 0, 1]);
    await expect(sentHere(act.proving, ANA, () => Promise.reject(new Error('no answer')))).rejects.toThrow('no answer');
    /* RED WHEN: a payment the service proved and this wallet sent is counted as two. */
    expect([act.held.at(-1), act.proving.holds(ANA)]).toEqual([0, true]);
  });

  it('is never asked about where no server can be reached: every payment is proved here', async () => {
    const act = anAct([OWN], { answers: undefined });
    /* RED WHEN: a wallet built with no way to a server asks its person about one at every payment. */
    expect(await act.pay('s1')).toEqual({ built: 'built' });
    expect([act.log, act.asked]).toEqual([['here', 'written'], []]);
  });

  it('has words where a caller forgets to make the payment again', async () => {
    const act = anAct([OWN]);
    const once = act.proving.proved({
      leaf: ANA,
      build: async () => {
        throw new ProofServerFailed('no-proof');
      }
    });
    await expect(once).rejects.toThrow(/was not made again. Nothing was sent. Pay again/u);
  });

  it('any other failure is thrown as it came, and nobody is asked', async () => {
    const act = anAct([OWN]);
    const own = new Error('a key this wallet does not hold');
    const failing = act.proving.proved({
      leaf: ANA,
      build: async () => {
        throw own;
      }
    });
    /* RED WHEN: a refusal of this device's own is told as the server's, and proved again without what refused it. */
    await expect(failing).rejects.toBe(own);
    expect(act.asked).toEqual([]);
  });
});
