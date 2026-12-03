import { ChargedState, ContractState } from '@midnight-ntwrk/compact-runtime';
import { describe, expect, it } from 'vitest';

import { anAccountLedger } from '../../../src/testing/an-account-ledger-answering-only-what-a-test-hands-it.js';
import { type PayslipAsk, readerOver } from './payslip-worker-client.js';
import { answerPayslipAsk, type PayslipReaderDeps, startPayslipWorker } from './payslip-worker-entry.js';

/** The page and its payslip reader over a stand-in message channel: what crosses between the two threads and what
 * the page makes of each answer (the read itself is held against the compiled contract elsewhere). */
const INDEXER = { indexerUri: 'https://indexer.example/graphql', indexerWsUri: 'wss://indexer.example/graphql/ws' };
const ACME = 'ab'.repeat(32);
const PAID = '01'.repeat(32);
const UNPAID = '02'.repeat(32);
/** Two payments as the page sends them; the worker's stand-ins below build each one's value from its nonce. */
const payment = (nonce: string) => ({
  paidTo: 'mn_shield-addr_test1dana',
  token: 'ab'.repeat(32),
  amount: '5000000',
  nonce,
  blinding: '09'.repeat(32)
});
const PAID_P = payment(PAID);
const UNPAID_P = payment(UNPAID);
/** A stand-in for the contract's circuits: a payment's value is its nonce. */
const byNonce = async (p: { nonce: string }) => p.nonce;

/** A page and a worker joined by a channel, with the worker answering through `answer`. */
const joined = (answer: (ask: PayslipAsk) => unknown) => {
  const toPage: ((e: { data: unknown }) => void)[] = [];
  const sent: unknown[] = [];
  const worker = {
    postMessage: (m: PayslipAsk) => {
      sent.push(m);
      queueMicrotask(() => {
        for (const l of toPage) l({ data: answer(m) });
      });
    },
    addEventListener: (_t: 'message', l: (e: { data: unknown }) => void) => {
      toPage.push(l);
    }
  };
  return { reader: readerOver(worker), sent };
};

describe('the page asks its own reader, and nothing else', () => {
  it('WHAT CROSSES TO THE WORKER IS THE INDEXER, THE COMPANY AND THE PAYMENTS, AND THE ANSWER LINES UP WITH THEM', async () => {
    const { reader, sent } = joined((ask) => ({ id: ask.id, recorded: ask.payments.map((p) => p.nonce === PAID) }));
    expect(await reader.recorded(INDEXER, ACME, [UNPAID_P, PAID_P])).toEqual([false, true]);
    expect(sent).toEqual([{ id: 1, indexer: INDEXER, company: ACME, payments: [UNPAID_P, PAID_P] }]);
  });

  it('AN ANSWER THAT IS NOT A LIST OF YES AND NO, OR IS THE WRONG LENGTH, READS AS "COULD NOT READ"', async () => {
    const bad: unknown[] = [null, 'nope', [true, 'yes'], [true], [true, false, true]];
    for (const recorded of bad) {
      const { reader } = joined((ask) => ({ id: ask.id, recorded }));
      /* RED WHEN a malformed answer is read as a list of payments nobody made. */
      expect(await reader.recorded(INDEXER, ACME, [UNPAID_P, PAID_P]), JSON.stringify(recorded)).toBeNull();
    }
  });

  it("AN ANSWER TO ANOTHER QUESTION IS NOT TAKEN AS THIS ONE'S", async () => {
    let first = true;
    const { reader } = joined((ask) => {
      if (first) {
        first = false;
        return { id: ask.id + 7, recorded: [true] };
      }
      return { id: ask.id, recorded: [false] };
    });
    const answer = reader.recorded(INDEXER, ACME, [PAID_P]);
    const second = reader.recorded(INDEXER, ACME, [PAID_P]);
    /* RED WHEN answers are not matched by id: the first question takes a stray "yes". */
    expect(await second).toEqual([false]);
    const pending = await Promise.race([answer, new Promise((r) => setTimeout(() => r('waiting'), 20))]);
    expect(pending).toBe('waiting');
  });
});

describe('the worker answers every question, and a failure is never "not recorded"', () => {
  it('A WORKER STARTED ON A SCOPE SAYS IT IS READY, AND ANSWERS A FAILED READ WITH "COULD NOT READ"', async () => {
    const posted: unknown[] = [];
    let listener: ((e: { data: unknown }) => void) | null = null;
    const scope = {
      postMessage: (m: unknown) => posted.push(m),
      addEventListener: (_t: string, l: (e: { data: unknown }) => void) => {
        listener = l;
      }
    };
    const failing: PayslipReaderDeps = {
      sourceFor: async () => {
        throw new Error('the indexer did not answer');
      },
      readLedger: async () => () => anAccountLedger(),
      movementOf: byNonce
    };
    startPayslipWorker(scope, failing);
    expect(posted).toEqual([{ kind: 'payslip-reader-ready' }]);
    listener!({ data: { id: 4, indexer: INDEXER, company: ACME, payments: [PAID_P] } });
    await new Promise((r) => setTimeout(r, 0));
    /* RED WHEN a read that failed goes unanswered, or is answered as nothing recorded. */
    expect(posted[1]).toEqual({ id: 4, recorded: null });
    /* RED WHEN an ask that carries an id but is not a whole ask goes unanswered. */
    listener!({ data: { id: 5, company: ACME } });
    await new Promise((r) => setTimeout(r, 0));
    expect(posted[2]).toEqual({ id: 5, recorded: null });
    /* Something that is not a question is not answered. */
    listener!({ data: 'hello' });
    await new Promise((r) => setTimeout(r, 0));
    expect(posted).toHaveLength(3);
  });

  it("THE WORKER HANDS THE INDEXER THE WALLET NAMED TO THE READER, AND ONLY THE COMPANY'S ADDRESS TO THE INDEXER", async () => {
    const seen: { indexer?: unknown; asked: string[] } = { asked: [] };
    const deps: PayslipReaderDeps = {
      sourceFor: async (indexer) => {
        seen.indexer = indexer;
        return {
          queryContractState: async (address: string) => {
            seen.asked.push(address);
            return new ContractState();
          }
        };
      },
      /* The decoder is handed the served state's data, and only that. */
      readLedger: async () => (data: ChargedState) => {
        if (!(data instanceof ChargedState)) throw new Error('the decoder was handed something other than the data');
        return anAccountLedger({ movements: { member: (v: Uint8Array) => v[0] === 1 } });
      },
      movementOf: byNonce
    };
    const answer = await answerPayslipAsk(deps, {
      id: 9,
      indexer: INDEXER,
      company: ACME.toUpperCase(),
      payments: [PAID_P, UNPAID_P]
    });
    expect(answer).toEqual({ id: 9, recorded: [true, false] });
    expect(seen.indexer).toEqual(INDEXER);
    /* RED WHEN a value looked for reaches the indexer. */
    expect(seen.asked).toEqual([ACME]);
  });

  it('A PAYMENT WHOSE VALUE CANNOT BE BUILT IS "COULD NOT READ" FOR THE WHOLE QUESTION, AND NOTHING IS ASKED', async () => {
    const asked: string[] = [];
    const deps: PayslipReaderDeps = {
      sourceFor: async () => ({
        queryContractState: async (a: string) => {
          asked.push(a);
          return new ContractState();
        }
      }),
      readLedger: async () => () => anAccountLedger({ movements: { member: () => false } }),
      movementOf: async (p) => {
        if (p.nonce === UNPAID) throw new Error('not an address');
        return p.nonce;
      }
    };
    /* RED WHEN a payment that could not be built is read as not recorded. */
    expect(
      await answerPayslipAsk(deps, { id: 3, indexer: INDEXER, company: ACME, payments: [PAID_P, UNPAID_P] })
    ).toEqual({ id: 3, recorded: null });
    expect(asked).toEqual([]);
  });
});
