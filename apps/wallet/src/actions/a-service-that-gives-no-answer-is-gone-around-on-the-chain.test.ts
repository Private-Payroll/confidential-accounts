/** A service that gives no answer is gone around on the chain, and a call that may have reached it is looked for there first. */
import type * as L from '@midnightntwrk/ledger-v9';
import { TEST_MNEMONIC } from '@midnightntwrk/testkit-js';
import { DefaultForkSchedule } from '@midnightntwrk/wallet-sdk';
import { identityFromWords } from 'midnight-identity';
import { of } from 'rxjs';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import { type CompanyService, OUR_SERVICE } from 'vaults-core/midnight/company-service-record.js';
import {
  dustSpentOn,
  type Finished,
  finishedFrom,
  theFeeFor,
  withItsFeeAdded
} from 'vaults-core/testing/a-call-with-only-its-fee-added.test-support.js';
import { callsIn, type Unproven } from 'vaults-core/testing/a-transaction-the-ledger-built.test-support.js';
import { aProposalFilingBody } from 'vaults-web-shared/company-view.test-support.js';
import { nothingWasSentBy } from 'vaults-web-shared/governed-call-on-device.js';
import { governedCallServiceThrough } from 'vaults-web-shared/governed-call-through-the-view.js';
import {
  handedOver,
  ServiceNotReached,
  serviceNotReached,
  THE_CHAIN_IS_THE_RECORD
} from 'vaults-web-shared/hand-over.js';
import { readRoutesOver } from 'vaults-web-shared/testing/service-routes-in-memory.js';
import { holdersAdopting, vaultServiceOver, viewOver } from 'vaults-web-shared/testing/writes-over-a-send.js';
import { describe, expect, it, vi } from 'vitest';

import { fieldOf } from '../chain/fields-read-off-unknown-values.js';
import type { ChainAnswer } from '../chain/seen-on-the-chain.js';
import type { OwnWalletDoors } from '../chain/sent-straight-to-the-chain.js';
import WORDS from '../locales/en.json';
import type { StepContext } from './definition.js';
import { FELL_ORDER, type FellBack, fellBackLine } from './fall-back-line.js';
import { handOverFor } from './hand-over-in-the-wallet.js';
import { facadeOf } from './own-wallet-double.test-support.js';
import { serviceCallOver } from './step-views.js';
import { viewsOfTheStep } from './step-views.test-support.js';
type SubmittedTransaction = L.Transaction<L.SignatureEnabled, L.Proofish, L.Bindingish>;

const ACCOUNT = 'ac'.repeat(32);
const OWN: CompanyService = { service: 'own', at: 'https://relay.example.com' };
const NONE: CompanyService = { service: 'none' };
const person = identityFromWords(TEST_MNEMONIC);
const FILER = 'ef'.repeat(32);
const APPROVE = { kind: 'account-call', contract: ACCOUNT, circuit: 'approve' } as const;

const anAct = (
  shown: unknown[]
): Pick<StepContext, 'intent' | 'held' | 'signal' | 'show' | 'sendStraight' | 'confirmFee'> => ({
  intent: { name: 'approve-proposal', fields: {} },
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
const CALL = b64({ circuit: 'approve', to: ACCOUNT });

/** The ledger's own transactions for the words a test wrote, built once each: the call, or it with its fee added. */
const callsRead = new Map<string, Unproven>();
const wireOf = (raw: string): { circuit: string; to: string } => {
  const parsed: unknown = JSON.parse(Buffer.from(raw, 'base64').toString());
  const circuit = fieldOf(parsed, 'circuit');
  const to = fieldOf(parsed, 'to');
  if (typeof circuit !== 'string' || typeof to !== 'string') throw new Error('the words name no call');
  return { circuit, to };
};
const callOf = (raw: string): Unproven => {
  const t = wireOf(raw);
  const key = JSON.stringify([t.to, t.circuit]);
  const call = callsRead.get(key) ?? callsIn([[t.to, t.circuit]]);
  callsRead.set(key, call);
  return call;
};
/** What a fee payer hands back for a finished call: the same call with its fee, as base64. */
const withFee = (tx: string): string =>
  Buffer.from(withItsFeeAdded(finishedFrom(Buffer.from(tx, 'base64'))).serialize()).toString('base64');
/** Which of the call's transactions a read of the chain looks for, named. */
const lookedFor = (id: string): string => (callOf(CALL).identifiers().includes(id) ? 'the call' : id);
/** This wallet's ledger: each call read as the ledger's own, every call it is asked to read written down in `read`. */
const ledgerReading = (read: string[]) => async () => ({
  Transaction: {
    deserialize: (
      _s: 'signature',
      _p: 'proof',
      b: 'pre-binding' | 'binding',
      raw: Uint8Array
    ): SubmittedTransaction => {
      const words = Buffer.from(raw).toString('base64');
      read.push(words);
      return b === 'binding' ? finishedFrom(raw) : callOf(words);
    }
  }
});

interface World {
  /** What the chain answers until the network takes the call, in turn; the last answer holds until then. */
  readonly onChain?: readonly (boolean | 'unreadable')[];
  /** Whether the network refuses what the wallet hands it. */
  readonly refusesTheSend?: boolean;
  /** Whether the person's wallet pays the fee from its own DUST. */
  readonly ownDust?: boolean;
  /** How the company's own service answers a finished call. */
  readonly ownService?: 'takes' | 'unreached' | 'answers-500';
  /** Every call the wallet's ledger was asked to read, in turn. */
  readonly read?: string[];
}

/* The person's wallet: it logs what it reads and sends; the chain read and the network answer as the world says. */
const aChain = (log: unknown[], w: World = {}) => {
  let reads = 0;
  let taken = false;
  return {
    ownWallet: () => ({
      ledger: ledgerReading(w.read ?? []),
      signSegment: () => vi.fn<ReturnType<OwnWalletDoors['signSegment']>>(),
      pace: { lookEveryMs: 5, noAnswerAfterMs: 40 },
      chain: {
        newestBlockTime: async () => null,
        status: async (id: string): Promise<ChainAnswer> => {
          log.push(`read the chain for ${lookedFor(id)}`);
          const answers = w.onChain ?? [false];
          const answer = answers[Math.min(reads, answers.length - 1)];
          reads += 1;
          if (answer === 'unreadable') throw new Error('the indexer did not answer');
          return taken || answer === true ? { found: true, status: 'SUCCESS' } : { found: false };
        }
      },
      facade: async () =>
        facadeOf({
          dust: {
            state: {
              subscribe: (s: { next: (x: unknown) => void }) => {
                s.next({ progress: { isConnected: true, isStrictlyComplete: () => true } });
                return { unsubscribe: () => undefined };
              }
            }
          },
          state: () => of({ activeProtocolVersion: DefaultForkSchedule.v9 }),
          adoptTransaction: (bytes: Uint8Array) => finishedFrom(bytes),
          estimateTransactionFee: async (call: Finished) => dustSpentOn(call),
          balanceFinalizedTransaction: async (call: Finished) => {
            if (w.ownDust !== true) throw new Error('no fee is paid from this wallet');
            log.push('own DUST');
            return { originalTransaction: call, balancingTransaction: theFeeFor(call) };
          },
          signRecipe: async (r: unknown) => r,
          finalizeRecipe: async (r: { originalTransaction: Finished }) => withItsFeeAdded(r.originalTransaction),
          submitTransaction: async () => {
            /* A stand-in for the ledger refusing a second copy of one call, which `one-call-lands-once-on-the-ledger.test.ts` pins on the ledger itself. */
            if (w.refusesTheSend === true) {
              log.push('the network refused it');
              throw new Error('replay protection has been violated: IntentAlreadyExists');
            }
            log.push('sent to the chain');
            taken = true;
          },
          revert: async () => undefined
        })
    }),
    ownServiceSend: async (input: Parameters<typeof fetch>[0]) => {
      log.push(`handed to ${input instanceof Request ? input.url : String(input)}`);
      if (w.ownService === 'unreached') throw new TypeError('Failed to fetch');
      taken = w.ownService !== 'answers-500';
      return new Response('{}', { status: w.ownService === 'answers-500' ? 500 : 200 });
    }
  };
};
/* Our fee sponsorship: hands the call back with one DUST spend added. */
const sponsorship = (log: unknown[]) => async (tx: string) => {
  log.push('sponsored');
  return { tx: withFee(tx) };
};
/* Our fee sponsorship giving no answer at all. */
const sponsorshipUnreached = (log: unknown[]) => async () => {
  log.push('sponsorship gave no answer');
  throw new ServiceNotReached("the company's service could not be reached", false);
};

/** Hands one call over, and says what refused it, if anything did. */
const handing = async (over: ReturnType<typeof handOverFor>) =>
  handedOver(over, { tx: CALL, call: APPROVE, before: THE_CHAIN_IS_THE_RECORD }).then(
    () => 'handed over' as const,
    (x: unknown) => ({ refused: messageOf(x), nothingWasSent: fieldOf(x, 'nothingWasSent') })
  );
const SENT_ONCE = ['sponsored', 'sent to the chain', 'read the chain for the call'];

describe('A CALL GOES FROM THE WALLET UNLESS THE COMPANY HOSTS ITS OWN SERVICE', () => {
  it('for a company that chose our service, or none, the wallet sends it once and says nothing went another way', async () => {
    for (const choice of [OUR_SERVICE, NONE]) {
      const log: unknown[] = [];
      const shown: unknown[] = [];
      const got = await handing(handOverFor(anAct(shown), aChain(log), { choice }, Date.now, sponsorship(log)));
      expect(got, choice.service).toBe('handed over');
      /* RED WHEN: our service is given a call to send, or the wallet sends one twice. */
      expect(log, choice.service).toEqual(SENT_ONCE);
      expect(shown, choice.service).toEqual([]);
    }
  });

  it("with fee sponsorship giving no answer, the person's own DUST pays, and the one line says so", async () => {
    const log: unknown[] = [];
    const shown: unknown[] = [];
    const over = handOverFor(
      anAct(shown),
      aChain(log, { ownDust: true }),
      { choice: OUR_SERVICE },
      Date.now,
      sponsorshipUnreached(log)
    );
    /* RED WHEN: a sponsorship that gave no answer refuses the call instead of the person's own DUST paying for it. */
    expect(await handing(over)).toBe('handed over');
    expect(log).toEqual([
      'sponsorship gave no answer',
      'read the chain for the call',
      'own DUST',
      'sent to the chain',
      'read the chain for the call'
    ]);
    /* RED WHEN: the line does not say the fee came from the person's own DUST. */
    expect(shown).toEqual([{ key: 'act.fell-back.own-dust' }]);
  });

  it('with fee sponsorship giving no answer and no DUST of their own, it is never said as not sent, and no line says it went', async () => {
    const log: unknown[] = [];
    const shown: unknown[] = [];
    const over = handOverFor(anAct(shown), aChain(log), { choice: OUR_SERVICE }, Date.now, sponsorshipUnreached(log));
    /* RED WHEN: a call a fee payer was handed is told as not sent. */
    expect(await handing(over)).toMatchObject({
      refused: expect.stringMatching(/may still go through/u),
      nothingWasSent: false
    });
    expect(log).not.toContain('sent to the chain');
    expect(shown).toEqual([]);
  });

  it('landing meanwhile: the network refuses the copy, the chain is read, and the step goes on', async () => {
    const log: unknown[] = [];
    const over = handOverFor(
      anAct([]),
      aChain(log, { onChain: [true], refusesTheSend: true }),
      { choice: OUR_SERVICE },
      Date.now,
      sponsorship(log)
    );
    /* RED WHEN: a call that landed while the wallet sent it is reported as failed or as not sent. */
    expect(await handing(over)).toBe('handed over');
    expect(log).toEqual(['sponsored', 'the network refused it', 'read the chain for the call']);
  });

  it("a company's own service takes the call, paid, and nobody else sends it", async () => {
    const log: unknown[] = [];
    const shown: unknown[] = [];
    const over = handOverFor(
      anAct(shown),
      aChain(log, { ownService: 'takes' }),
      { choice: OWN },
      Date.now,
      sponsorship(log)
    );
    /* RED WHEN: a company that chose its own service has its call sent anywhere else while that service answers. */
    expect(await handing(over)).toBe('handed over');
    expect(log).toEqual(['sponsored', 'handed to https://relay.example.com/relay', 'read the chain for the call']);
    expect(shown).toEqual([]);
  });

  it("the company's own service answering with a failure is never gone around", async () => {
    const log: unknown[] = [];
    const got = await handing(
      handOverFor(anAct([]), aChain(log, { ownService: 'answers-500' }), { choice: OWN }, Date.now, sponsorship(log))
    );
    /* RED WHEN: a call the company's own service answered for is sent straight to the chain as well. */
    expect(got).toMatchObject({ refused: expect.stringMatching(/answered 500; the call may have reached it/u) });
    expect(log).toEqual(['sponsored', 'handed to https://relay.example.com/relay', 'read the chain for the call']);
  });
});

describe("THE COMPANY'S OWN SERVICE GIVES NO ANSWER AT ALL", () => {
  it('not on the chain: the same finished call goes from the wallet to the network once, said in one line', async () => {
    const log: unknown[] = [];
    const shown: unknown[] = [];
    const got = await handing(
      handOverFor(
        anAct(shown),
        aChain(log, { ownService: 'unreached', onChain: [false] }),
        { choice: OWN },
        Date.now,
        sponsorship(log)
      )
    );
    /* RED WHEN: the company's own service giving no answer stops a call the chain can take, or it is sent without the chain read first. */
    expect(got).toBe('handed over');
    expect(log).toEqual([
      'sponsored',
      'handed to https://relay.example.com/relay',
      'read the chain for the call',
      'sent to the chain',
      'read the chain for the call'
    ]);
    expect(shown).toEqual([{ key: 'act.fell-back.unreached' }]);
  });

  it('the chain cannot be read: nothing is sent again, and the words say it may still go through', async () => {
    const log: unknown[] = [];
    const got = await handing(
      handOverFor(
        anAct([]),
        aChain(log, { ownService: 'unreached', onChain: ['unreadable'] }),
        { choice: OWN },
        Date.now,
        sponsorship(log)
      )
    );
    /* RED WHEN: a call that may have reached the company's service is sent blind when the chain cannot be read. */
    expect(log).not.toContain('sent to the chain');
    expect(got).toMatchObject({ refused: expect.stringMatching(/may still go through/u), nothingWasSent: false });
  });

  it('on the chain: it is not sent again', async () => {
    const log: unknown[] = [];
    const shown: unknown[] = [];
    const got = await handing(
      handOverFor(
        anAct(shown),
        aChain(log, { ownService: 'unreached', onChain: [true] }),
        { choice: OWN },
        Date.now,
        sponsorship(log)
      )
    );
    /* RED WHEN: a call the company's own service took, which is on the chain, is sent again. */
    expect(got).toBe('handed over');
    expect(log).toEqual([
      'sponsored',
      'handed to https://relay.example.com/relay',
      'read the chain for the call',
      'read the chain for the call'
    ]);
    expect(shown).toEqual([]);
  });
});

describe('THE CALL SENT IS THE VERY CALL THAT WAS PROVEN', () => {
  it('the wallet reads the call it built once, and otherwise only that call with its fee added', async () => {
    const log: unknown[] = [];
    const read: string[] = [];
    const over = handOverFor(anAct([]), aChain(log, { read }), { choice: OUR_SERVICE }, Date.now, sponsorship(log));
    expect(await handing(over)).toBe('handed over');
    /* RED WHEN: the call sent is anything but the one the step built, or is built again. */
    expect(read.filter((x) => x === CALL)).toHaveLength(1);
    const others = read.filter((x) => x !== CALL).map((x) => finishedFrom(Buffer.from(x, 'base64')).identifiers());
    expect(others).toHaveLength(1);
    expect(others[0]).toEqual(expect.arrayContaining(callOf(CALL).identifiers()));
  });
});

describe('A SERVICE THAT GIVES NO ANSWER IS SEEN AS THAT THROUGH EVERY ROUTE A MONEY CALL TAKES', () => {
  /* The service's routes as the window reaches them: every write goes out through the page, which heard nothing back; the reads the view makes before a write are answered. */
  const silent = readRoutesOver(
    serviceCallOver(async () => {
      throw new ServiceNotReached("the company's service could not be reached", false);
    }),
    { directory: 'empty', newest: 'none-entered' }
  );
  it('file, closed, cancel and a vault recorded each carry the mark through', async () => {
    const governed = governedCallServiceThrough(viewOver(silent, 'acc_1'));
    const vaults = vaultServiceOver(silent, 'acc_1', holdersAdopting('ab'.repeat(32)));
    const calls: [string, () => Promise<unknown>][] = [
      ['file', () => governed.file!('acc_1', aProposalFilingBody())],
      ['closed', () => governed.closed!('p1', { filer: FILER, how: 'carried' })],
      ['cancel', () => governed.cancel!('p1', { filer: FILER })],
      ['made', () => vaults.made('ab'.repeat(32))]
    ];
    for (const [name, call] of calls) {
      const e = await call().then(
        () => null,
        (x: unknown) => x
      );
      /* RED WHEN: a route drops the mark, so a service that gave no answer is told as one that refused. */
      expect(serviceNotReached(e), name).toBe(true);
      expect(fieldOf(e, 'nothingWasSent'), name).toBe(false);
    }
  });

  it('a call that got no answer is never read as nothing sent by a step that handed anything over', () => {
    /* RED WHEN: a read with no answer after a hand-over lets the step say nothing was sent. */
    expect(nothingWasSentBy(new ServiceNotReached("the company's service could not be reached", true))).toBe(false);
    expect(
      nothingWasSentBy(
        Object.assign(new Error('this proposal was already approved. Nothing was sent.'), { nothingWasSent: true })
      )
    ).toBe(true);
  });
});

describe('THE ONE PLAIN LINE', () => {
  it('every mix of reasons a window can fall back for has its line, in words', () => {
    const subsets = <T>(xs: readonly T[]): T[][] =>
      xs.reduce<T[][]>((all, x) => [...all, ...all.map((s) => [...s, x])], [[]]).filter((s) => s.length > 0);
    const mixes: FellBack[][] = [
      ...subsets<FellBack>(['unreached', 'own-dust']),
      ...subsets<FellBack>(['unread', 'own-dust']).filter((s) => s.includes('unread'))
    ];
    for (const mix of mixes) {
      const key = fellBackLine(new Set(mix));
      /* RED WHEN: a mix of reasons leaves the window saying less than happened, a fee from the person's own DUST included. */
      expect(key, mix.join(',')).toBeDefined();
      expect((WORDS as Record<string, string>)[key!], mix.join(',')).toEqual(expect.any(String));
    }
    expect(FELL_ORDER).toEqual(['unread', 'unreached', 'own-dust']);
  });

  it("one window, one call the company's service gave no answer to and one paid from own DUST: the line says both", async () => {
    const log: unknown[] = [];
    const shown: unknown[] = [];
    const over = handOverFor(
      anAct(shown),
      aChain(log, { ownDust: true, ownService: 'unreached' }),
      { choice: OWN },
      Date.now,
      sponsorshipUnreached(log)
    );
    expect(await handing(over)).toBe('handed over');
    /* RED WHEN: the second reason leaves the first one's line, or the own DUST that paid goes unsaid. */
    expect(shown.at(-1)).toEqual({ key: 'act.fell-back.unreached-own-dust' });
  });
});
