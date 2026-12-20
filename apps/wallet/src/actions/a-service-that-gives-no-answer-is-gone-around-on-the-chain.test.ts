/** A service that gives no answer is gone around on the chain, and a call that may have reached it is looked for there first. */
import type * as L from '@midnightntwrk/ledger-v9';
import { TEST_MNEMONIC } from '@midnightntwrk/testkit-js';
import { DefaultForkSchedule } from '@midnightntwrk/wallet-sdk';
import { identityFromWords } from 'midnight-identity';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { aProposalFilingBody } from '../../../../packages/web-shared/src/company-view.test-support.js';
import { nothingWasSentBy } from '../../../../packages/web-shared/src/governed-call-on-device.js';
import { governedCallServiceThrough } from '../../../../packages/web-shared/src/governed-call-through-the-view.js';
import {
  handedOver,
  notThroughOurService,
  ServiceNotReached,
  serviceNotReached
} from '../../../../packages/web-shared/src/hand-over.js';
import { DEVICE_RAISE_VERSION } from '../../../../src/core/device-raise.js';
import { messageOf } from '../../../../src/core/what-was-thrown.js';
import { type CompanyService, OUR_SERVICE } from '../../../../src/midnight/company-service-record.js';
import { readRoutesOver } from '../../../../src/testing/service-routes-in-memory.js';
import { holdersAdopting, vaultServiceOver, viewOver } from '../../../../src/testing/writes-over-a-send.js';
import {
  dustSpentOn,
  theFeeFor,
  withItsFeeAdded
} from '../../../../src/wiring/a-call-with-only-its-fee-added.test-support.js';
import { callsIn, type Unproven } from '../../../../src/wiring/a-transaction-the-ledger-built.test-support.js';
import { fieldOf } from '../chain/fields-read-off-unknown-values.js';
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
const SPONSORED = b64({ circuit: 'approve', to: ACCOUNT, fee: true });

/** The ledger's own transactions for the words a test wrote, built once each: the call, or it with its fee added. */
const callsRead = new Map<string, Unproven>();
const finished = new Map<string, SubmittedTransaction>();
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
const finishedOf = (raw: string): SubmittedTransaction => {
  const known = finished.get(raw) ?? withItsFeeAdded(callOf(raw));
  finished.set(raw, known);
  return known;
};
/** Which of the call's transactions a read of the chain looks for, named. */
const lookedFor = (ids: readonly string[]): string => {
  const these = ids.join(',');
  if (these === callOf(CALL).identifiers().join(',')) return 'the call';
  if (these === finishedOf(SPONSORED).identifiers().join(',')) return 'the call with its fee';
  return these;
};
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
      return b === 'binding' || words === SPONSORED ? finishedOf(words) : callOf(words);
    }
  }
});

interface World {
  /** What the wallet's own read of the chain answers, in turn; the last answer holds after. */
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
  return {
    ownWallet: () => ({
      ledger: ledgerReading(w.read ?? []),
      signSegment: () => vi.fn<ReturnType<OwnWalletDoors['signSegment']>>(),
      landed: async (ids: readonly string[]) => {
        log.push(`read the chain for ${lookedFor(ids)}`);
        const answers = w.onChain ?? [false];
        const answer = answers[Math.min(reads, answers.length - 1)];
        reads += 1;
        if (answer === 'unreadable') throw new Error('the indexer did not answer');
        return answer === true;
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
          adoptTransaction: (bytes: Uint8Array) => callOf(Buffer.from(bytes).toString('base64')),
          estimateTransactionFee: async (call: Unproven) => dustSpentOn(call),
          balanceUnboundTransaction: async (call: Unproven) => {
            if (w.ownDust !== true) throw new Error('no fee is paid from this wallet');
            log.push('own DUST');
            return { baseTransaction: call, balancingTransaction: theFeeFor(call) };
          },
          signRecipe: async (r: unknown) => r,
          finalizeRecipe: async (r: { baseTransaction: Unproven }) => withItsFeeAdded(r.baseTransaction),
          submitTransaction: async () => {
            /* A stand-in for the ledger refusing a second copy of one call, which `one-call-lands-once-on-the-ledger.test.ts` pins on the ledger itself. */
            if (w.refusesTheSend === true) {
              log.push('the network refused it');
              throw new Error('replay protection has been violated: IntentAlreadyExists');
            }
            log.push('sent to the chain');
          },
          revert: async () => undefined
        })
    }),
    ownServiceSend: async (input: Parameters<typeof fetch>[0]) => {
      log.push(`handed to ${input instanceof Request ? input.url : String(input)}`);
      if (w.ownService === 'unreached') throw new TypeError('Failed to fetch');
      return new Response('{}', { status: w.ownService === 'answers-500' ? 500 : 200 });
    }
  };
};
/* Our fee sponsorship: hands the call back with one DUST spend added. */
const sponsorship = (log: unknown[]) => async (tx: string) => {
  log.push('sponsored');
  return { tx: b64({ ...JSON.parse(Buffer.from(tx, 'base64').toString()), fee: true }) };
};
/* Our fee sponsorship giving no answer at all. */
const sponsorshipUnreached = (log: unknown[]) => async () => {
  log.push('sponsorship gave no answer');
  throw new ServiceNotReached("the company's service could not be reached", false);
};

/** Hands one call over: what our service was asked, what the step got back, and what refused it. */
const handing = async (
  over: ReturnType<typeof handOverFor>,
  viaService: () => Promise<string> = async () => 'relayed by our service'
) => {
  let asked = 0;
  const e = await handedOver(over, {
    tx: CALL,
    call: APPROVE,
    viaService: async () => {
      asked += 1;
      return viaService();
    },
    after: async () => "read from our service's record"
  }).then(
    (got) => ({ got }),
    (x: unknown) => ({ refused: messageOf(x), nothingWasSent: fieldOf(x, 'nothingWasSent') })
  );
  return { asked, ...e };
};
const unreached = (nothingWasSent: boolean) => async (): Promise<string> => {
  throw new ServiceNotReached("the company's service could not be reached", nothingWasSent);
};

describe('OUR SERVICE CANNOT BE REACHED, AND NOTHING WAS HANDED OVER', () => {
  it('the call goes straight to the chain once, without reading the chain first, and the window says why in one line', async () => {
    const log: unknown[] = [];
    const shown: unknown[] = [];
    const over = handOverFor(anAct(shown), aChain(log), { choice: OUR_SERVICE }, Date.now, sponsorship(log));
    const got = await handing(over, unreached(true));
    /* RED WHEN: a service that took nothing because it could not be reached stops a call the chain can take. */
    expect(got).toEqual({ asked: 1, got: "read from our service's record" });
    /* RED WHEN: the call is sent more than once, or not straight to the chain. */
    expect(log).toEqual(['sponsored', 'sent to the chain']);
    /* RED WHEN: the window does not say the service could not be reached, or says it in more than one line. */
    expect(shown).toEqual([{ key: 'act.fell-back.unreached' }]);
    expect(notThroughOurService(over)).toBe(true);
  });

  it("with fee sponsorship unreachable too, the person's own DUST pays, and the one line says both", async () => {
    const log: unknown[] = [];
    const shown: unknown[] = [];
    const over = handOverFor(
      anAct(shown),
      aChain(log, { ownDust: true }),
      { choice: OUR_SERVICE },
      Date.now,
      sponsorshipUnreached(log)
    );
    const got = await handing(over, unreached(true));
    /* RED WHEN: a sponsorship that gave no answer refuses the call instead of the person's own DUST paying for it. */
    expect(got).toEqual({ asked: 1, got: "read from our service's record" });
    expect(log).toEqual(['sponsorship gave no answer', 'own DUST', 'sent to the chain']);
    /* RED WHEN: the line does not say the fee came from the person's own DUST. */
    expect(shown.at(-1)).toEqual({ key: 'act.fell-back.unreached-own-dust' });
  });
});

describe('THE CALL WENT OUT TO OUR SERVICE AND NO ANSWER CAME BACK', () => {
  it('found on the chain: it is not sent again, and is reported as sent', async () => {
    const log: unknown[] = [];
    const shown: unknown[] = [];
    const over = handOverFor(
      anAct(shown),
      aChain(log, { onChain: [true] }),
      { choice: OUR_SERVICE },
      Date.now,
      sponsorship(log)
    );
    const got = await handing(over, unreached(false));
    /* RED WHEN: a call the service took, which is on the chain, is sent again or reported as not sent. */
    expect(got).toEqual({ asked: 1, got: "read from our service's record" });
    expect(log).toEqual(['read the chain for the call']);
    /* RED WHEN: the window says the call went another way, when it went through our service. */
    expect(shown).toEqual([]);
    expect(notThroughOurService(over)).toBe(false);
  });

  it('not on the chain: it goes straight to the chain once, after the chain was read', async () => {
    const log: unknown[] = [];
    const shown: unknown[] = [];
    const over = handOverFor(
      anAct(shown),
      aChain(log, { onChain: [false] }),
      { choice: OUR_SERVICE },
      Date.now,
      sponsorship(log)
    );
    const got = await handing(over, unreached(false));
    /* RED WHEN: a call that may have reached the service is sent without the chain being read first, or not sent at all. */
    expect(got).toEqual({ asked: 1, got: "read from our service's record" });
    expect(log).toEqual(['read the chain for the call', 'sponsored', 'sent to the chain']);
    expect(shown).toEqual([{ key: 'act.fell-back.unreached' }]);
  });

  it('landing meanwhile: the network refuses the second, the chain is read again, and it is reported as sent', async () => {
    const log: unknown[] = [];
    const shown: unknown[] = [];
    const over = handOverFor(
      anAct(shown),
      aChain(log, { onChain: [false, true], refusesTheSend: true }),
      { choice: OUR_SERVICE },
      Date.now,
      sponsorship(log)
    );
    const got = await handing(over, unreached(false));
    /* RED WHEN: a call that landed while the wallet sent it again is reported as failed or as not sent. */
    expect(got).toEqual({ asked: 1, got: "read from our service's record" });
    expect(log).toEqual([
      'read the chain for the call',
      'sponsored',
      'the network refused it',
      'read the chain for the call'
    ]);
  });

  it('the chain cannot be read: nothing is sent again, and the words say not to send it again', async () => {
    const log: unknown[] = [];
    const shown: unknown[] = [];
    const over = handOverFor(
      anAct(shown),
      aChain(log, { onChain: ['unreadable'] }),
      { choice: OUR_SERVICE },
      Date.now,
      sponsorship(log)
    );
    const got = await handing(over, unreached(false));
    /* RED WHEN: a call that may have reached the service is sent blind when the chain cannot be read. */
    expect(log).toEqual(['read the chain for the call']);
    expect(got).toMatchObject({
      asked: 1,
      refused: expect.stringMatching(/may have reached the company's service.*Do not send it again/su),
      nothingWasSent: false
    });
    expect(shown).toEqual([]);
  });
});

describe('A SERVICE THAT ANSWERS DECIDES', () => {
  it('a deliberate refusal is shown and never sent around, nor the chain read', async () => {
    for (const answer of [
      Object.assign(new Error('this proposal was already approved. Nothing was sent.'), {
        status: 409,
        nothingWasSent: true
      }),
      Object.assign(new Error('the network refused this transaction'), {
        status: 422,
        code: 'network-refused',
        nothingWasSent: true
      }),
      Object.assign(new Error('the node did not answer'), { status: 502, nothingWasSent: false })
    ]) {
      const log: unknown[] = [];
      const shown: unknown[] = [];
      const over = handOverFor(anAct(shown), aChain(log), { choice: OUR_SERVICE }, Date.now, sponsorship(log));
      const got = await handing(over, async () => {
        throw answer;
      });
      /* RED WHEN: a call our service answered for is sent another way, or the chain is read to second-guess it. */
      expect(got, answer.message).toMatchObject({ asked: 1, refused: answer.message });
      expect(log, answer.message).toEqual([]);
      expect(shown, answer.message).toEqual([]);
    }
  });

  it("the filed choice still decides: ours relays, none sends straight, and the company's own takes it", async () => {
    const ours: unknown[] = [];
    /* RED WHEN: a company that chose ours has its call sent anywhere else while ours answers. */
    expect(
      await handing(handOverFor(anAct([]), aChain(ours), { choice: OUR_SERVICE }, Date.now, sponsorship(ours)))
    ).toEqual({ asked: 1, got: 'relayed by our service' });
    expect(ours).toEqual([]);
    const none: unknown[] = [];
    /* RED WHEN: a company that chose no service has its call relayed. */
    expect(await handing(handOverFor(anAct([]), aChain(none), { choice: NONE }, Date.now, sponsorship(none)))).toEqual({
      asked: 0,
      got: "read from our service's record"
    });
    expect(none).toEqual(['sponsored', 'sent to the chain']);
    const own: unknown[] = [];
    const shown: unknown[] = [];
    /* RED WHEN: a company that chose its own service has its call sent anywhere else while that service answers. */
    expect(
      await handing(
        handOverFor(anAct(shown), aChain(own, { ownService: 'takes' }), { choice: OWN }, Date.now, sponsorship(own))
      )
    ).toEqual({ asked: 0, got: "read from our service's record" });
    expect(own).toEqual(['sponsored', 'handed to https://relay.example.com/relay']);
    expect(shown).toEqual([]);
  });

  it("the company's own service answering with a failure is never gone around", async () => {
    const log: unknown[] = [];
    const got = await handing(
      handOverFor(anAct([]), aChain(log, { ownService: 'answers-500' }), { choice: OWN }, Date.now, sponsorship(log))
    );
    /* RED WHEN: a call the company's own service answered for is sent straight to the chain as well. */
    expect(got).toMatchObject({
      asked: 0,
      refused: expect.stringMatching(/answered 500; the call may have reached it/u)
    });
    expect(log).toEqual(['sponsored', 'handed to https://relay.example.com/relay']);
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
    expect(got).toEqual({ asked: 0, got: "read from our service's record" });
    expect(log).toEqual([
      'sponsored',
      'handed to https://relay.example.com/relay',
      'read the chain for the call with its fee',
      'sent to the chain'
    ]);
    expect(shown).toEqual([{ key: 'act.fell-back.unreached' }]);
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
    expect(got).toEqual({ asked: 0, got: "read from our service's record" });
    expect(log).toEqual([
      'sponsored',
      'handed to https://relay.example.com/relay',
      'read the chain for the call with its fee'
    ]);
    expect(shown).toEqual([]);
  });
});

describe('THE CALL SENT AROUND IS THE VERY CALL THAT WAS PROVEN', () => {
  it('the wallet reads, looks for and sends the call it handed our service, never another built in its place', async () => {
    const log: unknown[] = [];
    const read: string[] = [];
    const over = handOverFor(
      anAct([]),
      aChain(log, { onChain: [false], read }),
      { choice: OUR_SERVICE },
      Date.now,
      sponsorship(log)
    );
    const got = await handing(over, unreached(false));
    /* RED WHEN: the call sent straight to the chain is anything but the one handed to our service, or is built again. */
    expect(got).toEqual({ asked: 1, got: "read from our service's record" });
    /* The wallet reads the call to look for it, then to send it; the only other call it reads is that call with its fee added. */
    expect(read.filter((x) => x === CALL)).toHaveLength(2);
    expect(read.filter((x) => x !== CALL && x !== SPONSORED)).toEqual([]);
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
  it('approve, send, file, carry, charge, cancel, payout, merge and deposit each carry the mark through', async () => {
    const governed = governedCallServiceThrough(viewOver(silent, 'acc_1'));
    const vaults = vaultServiceOver(silent, 'acc_1', holdersAdopting('ab'.repeat(32)));
    const calls: [string, () => Promise<unknown>][] = [
      ['approve', () => governed.approve('p1', { tx: CALL, filer: FILER })],
      ['send', () => governed.send('p1', { tx: CALL, version: DEVICE_RAISE_VERSION, filer: FILER })],
      ['file', () => governed.file!('acc_1', { ...aProposalFilingBody(), tx: CALL })],
      ['carry', () => governed.carry!('p1', { tx: CALL, circuit: 'setThreshold', filer: FILER })],
      ['charge', () => governed.charge!('p1', { tx: CALL, filer: FILER })],
      ['cancel', () => governed.cancel!('p1', { tx: CALL, filer: FILER })],
      ['payout', () => vaults.payout!('ab'.repeat(32), CALL)],
      ['merge', () => vaults.merge!('ab'.repeat(32), CALL)],
      ['deposit', () => vaults.depositPublicly!('ab'.repeat(32), CALL)]
    ];
    for (const [name, call] of calls) {
      const e = await call().then(
        () => null,
        (x: unknown) => x
      );
      /* RED WHEN: a money call's route drops the mark, so a service that gave no answer is never gone around. */
      expect(serviceNotReached(e), name).toBe(true);
      expect(fieldOf(e, 'nothingWasSent'), name).toBe(false);
    }
  });

  it('an approval through the routes is looked for on the chain and, absent, sent straight', async () => {
    const log: unknown[] = [];
    const shown: unknown[] = [];
    const over = handOverFor(
      anAct(shown),
      aChain(log, { onChain: [false] }),
      { choice: OUR_SERVICE },
      Date.now,
      sponsorship(log)
    );
    const kept = await handedOver(over, {
      tx: CALL,
      call: APPROVE,
      viaService: async () => {
        await governedCallServiceThrough(viewOver(silent, 'acc_1')).approve('p1', { tx: CALL, filer: FILER });
        return 'kept';
      },
      after: async () => 'kept'
    });
    /* RED WHEN: an approval our service gave no answer to stops instead of being read for and sent straight. */
    expect(kept).toBe('kept');
    expect(log).toEqual(['read the chain for the call', 'sponsored', 'sent to the chain']);
    expect(shown).toEqual([{ key: 'act.fell-back.unreached' }]);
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
      ...subsets<FellBack>(['chain', 'unreached', 'own-dust']),
      ...subsets<FellBack>(['unread', 'own-dust']).filter((s) => s.includes('unread'))
    ];
    for (const mix of mixes) {
      const key = fellBackLine(new Set(mix));
      /* RED WHEN: a mix of reasons leaves the window saying less than happened, a fee from the person's own DUST included. */
      expect(key, mix.join(',')).toBeDefined();
      expect((WORDS as Record<string, string>)[key!], mix.join(',')).toEqual(expect.any(String));
    }
    expect(FELL_ORDER).toEqual(['chain', 'unread', 'unreached', 'own-dust']);
  });

  it('one window, one call our service could not take and one it gave no answer to: the line says both', async () => {
    const log: unknown[] = [];
    const shown: unknown[] = [];
    const over = handOverFor(
      anAct(shown),
      aChain(log, { ownDust: true }),
      { choice: OUR_SERVICE },
      Date.now,
      sponsorshipUnreached(log)
    );
    await handing(over, async () => {
      throw Object.assign(new Error('this deployment does not send transactions'), {
        status: 503,
        nothingWasSent: true
      });
    });
    await handing(over, unreached(true));
    /* RED WHEN: the second fallback leaves the first one's line, or the own DUST that paid goes unsaid. */
    expect(shown.at(-1)).toEqual({ key: 'act.fell-back.chain-unreached-own-dust' });
  });

  it('nothing is said to have gone straight to the chain when it did not go', async () => {
    for (const viaService of [
      unreached(true),
      unreached(false),
      async (): Promise<string> => {
        throw Object.assign(new Error('the service answered 503'), { status: 503, nothingWasSent: true });
      }
    ]) {
      const log: unknown[] = [];
      const shown: unknown[] = [];
      /* The sponsorship gave no answer and the person's wallet has no DUST, so the straight send is refused. */
      const over = handOverFor(
        anAct(shown),
        aChain(log, { onChain: [false] }),
        { choice: OUR_SERVICE },
        Date.now,
        sponsorshipUnreached(log)
      );
      const got = await handing(over, viaService);
      /* RED WHEN: the window says the call went straight to the chain when the wallet sent nothing. */
      expect(got).toMatchObject({ refused: expect.any(String) });
      expect(log).not.toContain('sent to the chain');
      expect(shown).toEqual([]);
    }
  });
});
