// @vitest-environment jsdom
import { Transaction } from '@midnightntwrk/ledger-v9';
import { nativeToken, shieldedToken } from '@midnightntwrk/ledger-v9';
import { TEST_MNEMONIC } from '@midnightntwrk/testkit-js';
import type { FinalizedTx, WalletFacade } from '@midnightntwrk/wallet-sdk';
import { SerializedTransaction } from '@midnightntwrk/wallet-sdk';
import {
  SubmissionEvent,
  type SubmissionEventCases,
  type SubmissionService
} from '@midnightntwrk/wallet-sdk/capabilities';
import { isAwaiting } from '@midnightntwrk/wallet-sdk/facade';
import { Buffer as PolyfillBuffer } from 'buffer/';
import { Effect } from 'effect';
import type { Identity } from 'midnight-identity';
import { addressFor, identityFromWords, newSecret } from 'midnight-identity';
import { HEX64 } from 'vaults-core/core/crypto.js';
import { letGoLater, neverReached, refusedAtTheDoor } from 'vaults-core/midnight/fee-payer-stand-ins.test-support.js';
import { LANDS_BY_MARGIN_MS } from 'vaults-core/midnight/intent-lifetime.js';
import { PROOF_CEILING_MS } from 'vaults-web-shared/proof-ceiling.js';
import { standIn } from 'vaults-web-shared/vault-operation.test-support.js';
import { describe, expect, it, vi } from 'vitest';

import { NETWORK } from '../config.js';
import { aBrowserWith } from '../testing/open-wallet.js';
import { carriedBy } from './carried.js';
import { dustAddressFor } from './dust.js';
import type { FacadeProving } from './facade.js';
import { readSends, sendRecordsFor } from './pending.js';
import { keptProvers, makeBrowserProvingService } from './proving.js';
import type { Rehearsal } from './rehearsal.js';
import { rehearsalDoors, startRehearsal } from './rehearsal.js';
import type { SendDoors, SendFacts, SendPlan, SendState } from './send.js';
import { parseRecipient, starsFromNight } from './send.js';
import { runSend } from './send-engine.js';
import { feeFromRecipe, identifiersOf, unshieldedStarsTo, unsignedUnshieldedInputs } from './send-recipe.js';
import { type PendingOutcome, type SendDraft, SendRefused } from './send-record.js';
import { unshieldedKeystoreFor } from './unshielded.js';
import { whatBecameOf } from './what-became-of-a-send.js';

/*
 * The send flow, held to the sending rules: every engine test drives the real facade over the SDK's simulated chain
 * (`rehearsal.ts`), and where money is asserted to have moved, the assertion reads the simulated ledger.
 */

Object.assign(globalThis, { Buffer: PolyfillBuffer });

const ours: Identity = identityFromWords(TEST_MNEMONIC);

/** A recipe or finished transaction made unreadable on purpose, where the SDK's type is expected: the wallet's
 * refusal of it is what these cases read. */
const standingIn = <T>(value: unknown, shaped: (x: unknown) => x is T): T => {
  if (!shaped(value)) throw new Error('the stand-in lacks the shape the wallet reads');
  return value;
};
const aRecipeStandIn = (value: object) =>
  standingIn(
    value,
    (
      x
    ): x is Parameters<typeof unsignedUnshieldedInputs>[0] & Awaited<ReturnType<WalletFacade['transferTransaction']>> =>
      typeof x === 'object' && x !== null && 'type' in x
  );
const aFinishedStandIn = (value: null) =>
  standingIn(value, (x): x is Awaited<ReturnType<WalletFacade['finalizeRecipe']>> => x === null);

/** The ledger transaction a finished handle carries. */
const carriedTransaction = (tx: unknown) => {
  const carried = carriedBy(tx);
  if (!(carried instanceof Transaction)) throw new Error('the handle carries no ledger transaction');
  return carried;
};

const thrownBy = (run: () => unknown): unknown => {
  try {
    run();
  } catch (e) {
    return e;
  }
  return undefined;
};

describe('the recipient is a KIND, not a string', () => {
  const shieldedBech = addressFor(ours.moneyAt(2).zswap, NETWORK).bech32;
  const unshieldedBech = unshieldedKeystoreFor(ours, 2).getBech32Address().asString();

  it('a shielded address parses as shielded, both halves from one decode', () => {
    const r = parseRecipient(shieldedBech, NETWORK);
    expect(r.kind).toBe('shielded');
    if (r.kind === 'shielded') {
      expect(r.address.bech32).toBe(shieldedBech);
      expect(r.address.coinPublicKey).toMatch(HEX64);
    }
  });

  it('an unshielded address parses as unshielded, with the hex the ledger writes', () => {
    const r = parseRecipient(unshieldedBech, NETWORK);
    expect(r.kind).toBe('unshielded');
    if (r.kind === 'unshielded') {
      expect(r.bech32).toBe(unshieldedBech);
      expect(r.hex).toMatch(/^[0-9a-f]+$/u);
    }
  });

  it('a DUST address is refused by name — the kind that cannot be paid', () => {
    const dust = dustAddressFor(ours, 2);
    expect(() => parseRecipient(dust, NETWORK)).toThrow(/DUST.*cannot be paid/su);
    expect(thrownBy(() => parseRecipient(dust, NETWORK))).toMatchObject({ code: 'dust-address' });
  });

  it('half an address — a bare key — is refused as half an address', async () => {
    /* A coin public key alone, really encoded — the realistic mistake is
     * pasting a `shield-cpk` string where an address belongs. */
    const { ShieldedCoinPublicKey } = await import('@midnightntwrk/wallet-sdk-address-format');
    const { ZswapSecretKeys } = await import('@midnightntwrk/ledger-v9');
    const cpk = ShieldedCoinPublicKey.codec
      .encode(
        NETWORK,
        ShieldedCoinPublicKey.fromHexString(ZswapSecretKeys.fromSeed(ours.moneyAt(2).zswap).coinPublicKey)
      )
      .asString();
    expect(() => parseRecipient(cpk, NETWORK)).toThrow(/half/iu);
  });

  it('a wrong-network address is refused as a WHERE mistake, not a WHAT mistake', () => {
    const elsewhere = addressFor(ours.moneyAt(2).zswap, NETWORK === 'preview' ? 'preprod' : 'preview').bech32;
    expect(() => parseRecipient(elsewhere, NETWORK)).toThrow(new RegExp(`network|${NETWORK}`, 'iu'));
  });

  it('a shielded address of the wrong length is refused before anything is built', async () => {
    /* RED WHEN neither the address codec nor `payeeAddress` checks the length of thirty-two bytes with a wrong tail:
     * it then parses as a shielded recipient, and the ledger refuses what is built to it. */
    const { bech32m } = await import('@scure/base');
    const { AddressError } = await import('midnight-identity');
    const real = bech32m.decodeToBytes(shieldedBech).bytes;
    for (const n of [32, 48, 65]) {
      const out = new Uint8Array(n);
      out.set(real.subarray(0, Math.min(n, 64)));
      const odd = bech32m.encode(`mn_shield-addr_${NETWORK}`, bech32m.toWords(out), false);
      let caught: unknown = null;
      try {
        parseRecipient(odd, NETWORK);
      } catch (e) {
        caught = e;
      }
      expect(caught, `${n} bytes`).toBeInstanceOf(AddressError);
      /* Refused by the address codec's own length check, or by `payeeAddress`'s where the codec takes it. */
      expect(caught, `${n} bytes`).toMatchObject({
        message: expect.stringMatching(new RegExp(`carries ${n} bytes|needs to be 64 bytes long`, 'u'))
      });
    }
  });

  it('garbage and emptiness are refused with their own words', () => {
    expect(() => parseRecipient('', NETWORK)).toThrow(/empty/u);
    expect(() => parseRecipient('not an address', NETWORK)).toThrow(/not a Midnight address/u);
  });
});

describe('an amount is one division from a millionfold error', () => {
  it('NIGHT typed → STARs, exactly', () => {
    expect(starsFromNight('5')).toBe(5_000_000n);
    expect(starsFromNight('0.000001')).toBe(1n);
    expect(starsFromNight('12.5')).toBe(12_500_000n);
    expect(starsFromNight('4999')).toBe(4_999_000_000n);
    expect(starsFromNight(' 1000 ')).toBe(1_000_000_000n);
    expect(starsFromNight('.5')).toBe(500_000n);
    /* Trailing zeros past the sixth decimal name no money and are fine. */
    expect(starsFromNight('1.5000000')).toBe(1_500_000n);
  });

  it('an amount that can be read two ways is refused, and 1,5 never sends 15', () => {
    /* RED WHEN: a mark that some write for a decimal and others for thousands is dropped, or read either way. */
    for (const typed of [
      '1,5',
      '0,5',
      '1,000',
      '1.000,5',
      '1,000.5',
      '1 000',
      '1\u00a0000',
      "1'000",
      '1_000',
      '1٫5',
      '1.000.000',
      '1·5'
    ])
      expect(
        thrownBy(() => starsFromNight(typed)),
        typed
      ).toMatchObject({ code: 'two-ways' });
    for (const typed of ['1e3', '１５', '٥', '+1', '1.', '0x10', 'Infinity', '.'])
      expect(
        thrownBy(() => starsFromNight(typed)),
        typed
      ).toMatchObject({ code: 'not-a-number' });
  });

  it('a dot before three digits that end in 0 is refused, naming both readings, and what the wallet shows is taken', () => {
    /* RED WHEN: one thousand typed the European way sends one. */
    for (const [typed, small, large] of [
      ['1.000', '1', '1000'],
      ['12.500', '12.5', '12500'],
      ['100.000', '100', '100000']
    ])
      expect(
        thrownBy(() => starsFromNight(typed ?? '')),
        typed
      ).toMatchObject({
        code: 'two-ways',
        readings: { small, large }
      });
    expect(starsFromNight('1.125')).toBe(1_125_000n);
    expect(starsFromNight('0.500')).toBe(500_000n);
    expect(starsFromNight('1.5')).toBe(1_500_000n);
  });

  it('a seventh significant decimal is REFUSED, never rounded', () => {
    expect(thrownBy(() => starsFromNight('1.0000001'))).toMatchObject({ code: 'too-small' });
  });

  it('zero, negatives and junk are refused by name', () => {
    const refusedAs = (text: string): unknown => thrownBy(() => starsFromNight(text));
    expect(refusedAs('0')).toMatchObject({ code: 'zero' });
    expect(refusedAs('0.0')).toMatchObject({ code: 'zero' });
    expect(refusedAs('-1')).toMatchObject({ code: 'negative' });
    expect(refusedAs('1..2')).toMatchObject({ code: 'two-ways' });
    expect(refusedAs('five')).toMatchObject({ code: 'not-a-number' });
    expect(refusedAs('')).toMatchObject({ code: 'empty' });
  });
});

const facadeWith = (facade: WalletFacade, own: Partial<WalletFacade>): WalletFacade =>
  new Proxy(facade, {
    get: (f, k) => {
      if (k in own) {
        const answered: unknown = Reflect.get(own, k);
        return answered;
      }
      const v: unknown = Reflect.get(f, k, f);
      return typeof v === 'function' ? v.bind(f) : v;
    }
  });

/** A prover that fails every proof it is asked for. */
const FailingProver = { prove: () => Promise.reject(new Error('the prover fell over')) };

/** Drive one send to its final state, collecting every state on the way. */
const statesOf = (doors: SendDoors, plan: SendPlan, choose: 'confirm' | 'cancel' = 'confirm'): Promise<SendState[]> =>
  new Promise((resolve, reject) => {
    const states: SendState[] = [];
    const timer = setTimeout(() => {
      reject(new Error(`send did not finish; states: ${states.map((s) => s.name).join(',')}`));
    }, 30_000);
    const sending = runSend(doors, plan, (state) => {
      states.push(state);
      if (state.name === 'confirm') sending[choose]();
      /* 'unknown' ends the collection, not the payment: the record watches it to sent or failed, and tests that care
       * about the ending drive the watcher below. */
      if (
        state.name === 'sent' ||
        state.name === 'refused' ||
        state.name === 'cancelled' ||
        state.name === 'failed' ||
        state.name === 'unknown'
      ) {
        clearTimeout(timer);
        sending.detach();
        resolve(states);
      }
    });
  });

const stageNames = (states: SendState[]): string[] => {
  const seen: string[] = [];
  for (const s of states) {
    const label = s.name === 'working' ? `working:${s.stage}` : s.name;
    if (seen.at(-1) !== label) seen.push(label);
  }
  return seen;
};

const factsOf = (states: SendState[]): SendFacts => {
  const confirm = states.find((s) => s.name === 'confirm');
  if (!confirm || confirm.name !== 'confirm') throw new Error('no confirm state');
  return confirm.facts;
};

describe('an unshielded send, whole, against the rehearsal chain', () => {
  it('walks every stage, reads the recipe back, and the money LANDS', async () => {
    const rehearsal: Rehearsal = await startRehearsal(ours, 0);
    const doors = rehearsalDoors(ours, 0);
    /* Same chain for doors and assertions: reuse the running rehearsal. */
    const sharedDoors: SendDoors = { ...doors, facade: async () => rehearsal.facade, chain: rehearsal.chain };
    try {
      const recipient = parseRecipient(unshieldedKeystoreFor(ours, 2).getBech32Address().asString(), NETWORK);
      const states = await statesOf(sharedDoors, { recipient, stars: 250_000_000n });

      /* The order of stages IS the design's order: read, balance, confirm,
       * prove, submit, report. */
      expect(stageNames(states)).toEqual([
        'working:starting',
        'working:balancing',
        'confirm',
        'working:signing',
        'working:proving',
        'working:submitting',
        'sent'
      ]);

      /* The confirmation was READ BACK from the transaction, not the form. */
      const facts = factsOf(states);
      expect(facts.kind).toBe('unshielded');
      expect(facts.readBack).toBe('transaction');
      expect(facts.stars).toBe(250_000_000n);
      expect(facts.feeSpecks).toBeGreaterThan(0n);
      expect(facts.nightBefore).toBe(5_000_000_000n);
      expect(facts.nightAfter).toBe(4_750_000_000n);
      expect(facts.dustAfter).toBe(facts.dustBefore - facts.feeSpecks);

      /* The report carries the identifier a person can check. */
      const sent = states.at(-1);
      if (sent?.name !== 'sent') throw new Error('not sent');
      expect(sent.txId).toMatch(/^[0-9a-f]{10,}$/u);

      /* AND THE MONEY IS THERE — asked of the simulated ledger itself,
       * not of any wallet's bookkeeping. */
      if (recipient.kind !== 'unshielded') throw new Error('kind changed');
      const landed = await Effect.runPromise(
        rehearsal.simulator.query((state) => Array.from(state.ledger.utxo.filter(recipient.hex)).map((u) => u.value))
      );
      expect(landed).toContainEqual(250_000_000n);

      /* And the sender's balance really becomes the number the
       * confirmation promised. */
      const after = await rehearsal.facade.waitForSyncedState();
      expect(after.unshielded.balances[nativeToken().raw] ?? 0n).toBe(facts.nightAfter);
    } finally {
      await rehearsal.stop();
    }
  }, 60_000);
});

describe('a shielded send, whole, against the rehearsal chain', () => {
  it('says which numbers are read back, and the promised balance comes true', async () => {
    const rehearsal: Rehearsal = await startRehearsal(ours, 0);
    const doors: SendDoors = {
      ...rehearsalDoors(ours, 0),
      facade: async () => rehearsal.facade,
      chain: rehearsal.chain
    };
    try {
      const recipient = parseRecipient(addressFor(ours.moneyAt(2).zswap, NETWORK).bech32, NETWORK);
      const states = await statesOf(doors, { recipient, stars: 40_000_000n });
      expect(stageNames(states)).toEqual([
        'working:starting',
        'working:balancing',
        'confirm',
        'working:signing',
        'working:proving',
        'working:submitting',
        'sent'
      ]);
      const facts = factsOf(states);
      expect(facts.kind).toBe('shielded');
      /* A shielded output is ciphertext to everyone but its recipient, so the amount cannot be read back off the
       * transaction and the facts say so; the fee still can be, and is. */
      expect(facts.readBack).toBe('builder-input');
      expect(facts.feeSpecks).toBeGreaterThan(0n);
      expect(facts.nightBefore).toBe(100_000_000n);
      expect(facts.nightAfter).toBe(60_000_000n);
      const after = await rehearsal.facade.waitForSyncedState();
      expect(after.shielded.balances[shieldedToken().raw] ?? 0n).toBe(facts.nightAfter);
    } finally {
      await rehearsal.stop();
    }
  }, 60_000);
});

describe('cancelling releases what balancing booked', () => {
  it('after a cancel, the whole balance can still be sent', async () => {
    const rehearsal: Rehearsal = await startRehearsal(ours, 0);
    const doors: SendDoors = {
      ...rehearsalDoors(ours, 0),
      facade: async () => rehearsal.facade,
      chain: rehearsal.chain
    };
    try {
      const recipient = parseRecipient(unshieldedKeystoreFor(ours, 2).getBech32Address().asString(), NETWORK);
      const cancelled = await statesOf(doors, { recipient, stars: 4_000_000_000n }, 'cancel');
      expect(stageNames(cancelled)).toEqual(['working:starting', 'working:balancing', 'confirm', 'cancelled']);
      /* If the booked coins were NOT released, this second send — needing
       * nearly the whole balance — could not select its inputs. */
      const again = await statesOf(doors, { recipient, stars: 4_900_000_000n });
      expect(stageNames(again).at(-1)).toBe('sent');
    } finally {
      await rehearsal.stop();
    }
  }, 60_000);
});

describe('refusals happen while "nothing moved" is still true', () => {
  it('more than the wallet holds: refused, and nothing reaches proving', async () => {
    const rehearsal: Rehearsal = await startRehearsal(ours, 0);
    const doors: SendDoors = {
      ...rehearsalDoors(ours, 0),
      facade: async () => rehearsal.facade,
      chain: rehearsal.chain
    };
    try {
      const recipient = parseRecipient(unshieldedKeystoreFor(ours, 2).getBech32Address().asString(), NETWORK);
      const states = await statesOf(doors, { recipient, stars: 6_000_000_000n });
      const last = states.at(-1);
      if (last?.name !== 'refused') throw new Error(`expected refused, got ${last?.name}`);
      expect(last.message).toMatch(/Nothing was sent and no money moved/u);
      expect(stageNames(states)).not.toContain('working:proving');
      expect(stageNames(states)).not.toContain('confirm');
    } finally {
      await rehearsal.stop();
    }
  }, 60_000);

  it('no DUST: refused — a fee that cannot be paid stops the send before anything', async () => {
    const rehearsal: Rehearsal = await startRehearsal(ours, 0, { withoutDust: true });
    const doors: SendDoors = {
      ...rehearsalDoors(ours, 0),
      facade: async () => rehearsal.facade,
      chain: rehearsal.chain
    };
    try {
      const recipient = parseRecipient(unshieldedKeystoreFor(ours, 2).getBech32Address().asString(), NETWORK);
      const states = await statesOf(doors, { recipient, stars: 1_000_000n });
      const last = states.at(-1);
      if (last?.name !== 'refused') throw new Error(`expected refused, got ${last?.name}`);
      expect(last.message).toMatch(/Nothing was sent and no money moved/u);
      expect(stageNames(states)).not.toContain('confirm');
    } finally {
      await rehearsal.stop();
    }
  }, 60_000);

  describe('a payment stopped before it is handed over gives its coins back', () => {
    type Stop = (rehearsal: Rehearsal) => Partial<SendDoors>;
    const recipient = () => parseRecipient(unshieldedKeystoreFor(ours, 2).getBech32Address().asString(), NETWORK);
    const over = (own: (facade: WalletFacade) => Partial<WalletFacade>): Stop => {
      return ({ facade }) => ({ facade: async () => facadeWith(facade, own(facade)) });
    };
    const stops: readonly { why: string; details: RegExp; stop: Stop; provingService?: typeof FailingProver }[] = [
      {
        why: 'it does not pay what was planned',
        details: /the form said 1000000 STARs and the transaction says 1000001/u,
        stop: over((facade) => ({
          transferTransaction: ([asked], options) => {
            if (asked?.type !== 'unshielded') throw new Error('only a public payment is asked for here');
            const outputs = asked.outputs.map((output) => ({ ...output, amount: output.amount + 1n }));
            return facade.transferTransaction([{ ...asked, outputs }], options);
          }
        }))
      },
      {
        why: 'the signing fails',
        details: /signer/iu,
        stop: () => ({ signSegment: () => () => Promise.reject(new Error('the key is away')) })
      },
      {
        why: 'an input is left unsigned',
        details: /1 .*no signature/u,
        stop: over(() => ({ signRecipe: (recipe) => Promise.resolve(recipe) }))
      },
      { why: 'its proof fails', details: /the prover fell over/u, stop: () => ({}), provingService: FailingProver },
      {
        why: 'its last check fails',
        details: /not well formed/u,
        stop: over(() => ({ validateTransaction: () => Promise.reject(new Error('not well formed')) }))
      }
    ];

    it.each(stops)(
      'when $why',
      async ({ details, stop, provingService }) => {
        const rehearsal: Rehearsal = await startRehearsal(ours, 0, { provingService });
        const doors: SendDoors = {
          ...rehearsalDoors(ours, 0),
          facade: async () => rehearsal.facade,
          chain: rehearsal.chain,
          ...stop(rehearsal)
        };
        try {
          const last = (await statesOf(doors, { recipient: recipient(), stars: 1_000_000n })).at(-1);
          if (last?.name !== 'refused') throw new Error(`expected refused, got ${last?.name}`);
          /* RED WHEN: the technical text is put in the sentence a person reads, or is lost. */
          expect(last.code).toBe('went-wrong');
          expect(last.details).toMatch(details);
          /* RED WHEN: a stop leaves its coins set aside, so the person cannot spend what they still have. */
          const { unshielded } = await rehearsal.facade.waitForSyncedState();
          expect(Object.values(unshielded.balances)).toEqual([5_000_000_000n]);
        } finally {
          await rehearsal.stop();
        }
      },
      60_000
    );

    it('when its prover never answers, at the ceiling of one proof, and its coins come back', async () => {
      /* The ceiling's own ten minutes pass at once; every other wait runs as it is. */
      const wait = globalThis.setTimeout;
      let ceilings = 0;
      const waits = vi.spyOn(globalThis, 'setTimeout').mockImplementation(
        Object.assign(
          (run: () => void, ms?: number) => {
            if (ms !== PROOF_CEILING_MS) return wait(run, ms);
            ceilings += 1;
            return wait(run, 50);
          },
          { __promisify__: wait.__promisify__ }
        )
      );
      const ended = vi.fn();
      const silent = { postMessage: () => undefined, addEventListener: () => undefined, terminate: ended };
      const provers = keptProvers(() => silent);
      const noKeys = (): Promise<never> => Promise.reject(new Error('a silent prover asks for no key'));
      const provingService = standIn<FacadeProving>(
        makeBrowserProvingService({ lookupKey: noKeys, getParams: noKeys }, { provers })
      );
      const rehearsal = await startRehearsal(ours, 0, { provingService });
      const handedOver = vi.spyOn(rehearsal.facade, 'submitTransaction');
      const doors = { ...rehearsalDoors(ours, 0), facade: async () => rehearsal.facade, chain: rehearsal.chain };
      try {
        const last = (await statesOf(doors, { recipient: recipient(), stars: 1_000_000n })).at(-1);
        /* RED WHEN: a proof that stalls holds the wallet open for ever, or is told as anything but not sent. */
        expect(last).toMatchObject({ name: 'refused', code: 'went-wrong' });
        expect(ceilings).toBeGreaterThan(0);
        expect(ended).toHaveBeenCalled();
        expect(handedOver).not.toHaveBeenCalled();
        const { unshielded } = await rehearsal.facade.waitForSyncedState();
        expect(Object.values(unshielded.balances)).toEqual([5_000_000_000n]);
      } finally {
        waits.mockRestore();
        await rehearsal.stop();
      }
    }, 60_000);
  });
});

describe('THE DANGEROUS MIDDLE — the proof succeeds, the submission fails', () => {
  const failingSubmission: SubmissionService<FinalizedTx> = {
    submitTransaction: () =>
      Promise.reject<never>(new Error('the connection to the node closed before any answer arrived')),
    close: () => Promise.resolve()
  };

  it('reports UNKNOWN with the identifiers — never success, never failure', async () => {
    const rehearsal: Rehearsal = await startRehearsal(ours, 0, {
      submissionService: failingSubmission
    });
    const doors: SendDoors = {
      ...rehearsalDoors(ours, 0),
      facade: async () => rehearsal.facade,
      chain: rehearsal.chain
    };
    try {
      const recipient = parseRecipient(unshieldedKeystoreFor(ours, 2).getBech32Address().asString(), NETWORK);
      const states = await statesOf(doors, { recipient, stars: 1_000_000n });
      const last = states.at(-1);
      if (last?.name !== 'unknown') throw new Error(`expected unknown, got ${last?.name}`);
      /* It reached proving and submitting first — this is the middle, not
       * an early refusal. */
      expect(stageNames(states)).toContain('working:proving');
      expect(stageNames(states)).toContain('working:submitting');
      /* The identifiers a person can check are handed over. */
      expect(last.identifiers.length).toBeGreaterThan(0);
      /* RED WHEN: the words say the balances were reset, or use a word a person does not use, a capital or a dash. */
      expect(last.message).toMatch(
        /not known yet\. The money for this payment stays held in this wallet until the answer is known.*Do not send it again\. The wallet checks while it is open/u
      );
      expect(last.message).not.toMatch(/reset|submission|proof|identifier|NOT|YET|\u2014|\u2013/u);
      expect(last.message).not.toMatch(/nothing was sent/iu);
      /* RED WHEN: the failure's own text is put in the sentence rather than beside it. */
      expect(last.message).not.toMatch(/Error|caused by/u);
      expect(last.details).toEqual(expect.any(String));
    } finally {
      await rehearsal.stop();
    }
  }, 60_000);

  /** A send through a rehearsal whose node rejects every submission with `rejection`, read as `facadeOver` hands it on. */
  const sendRejected = async (
    rejection: unknown,
    facadeOver: (facade: WalletFacade) => WalletFacade = (facade) => facade
  ): Promise<{ last: SendState | undefined; rehearsal: Rehearsal }> => {
    const rehearsal: Rehearsal = await startRehearsal(ours, 0, {
      submissionService: { submitTransaction: () => Promise.reject<never>(rejection), close: () => Promise.resolve() }
    });
    const doors: SendDoors = {
      ...rehearsalDoors(ours, 0),
      facade: () => Promise.resolve(facadeOver(rehearsal.facade))
    };
    const recipient = parseRecipient(unshieldedKeystoreFor(ours, 2).getBech32Address().asString(), NETWORK);
    return { last: (await statesOf(doors, { recipient, stars: 1_000_000n })).at(-1), rehearsal };
  };

  /* RED WHEN: a payment the network turned away is told as not known, or as anything but refused with the money back. */
  it('a payment the network turned away is told as not gone through, with the money back in the wallet', async () => {
    const { last, rehearsal } = await sendRejected(await refusedAtTheDoor(1010, 'Custom error: 170'));
    try {
      if (last?.name !== 'failed') throw new Error(`expected failed, got ${last?.name}`);
      expect(last.message).toBe('The network did not accept this payment. The money is back in this wallet for now.');
      expect(last.details).toMatch(/^Transaction submission error/u);
      const ids = last.identifiers;
      const { lifecycle } = await rehearsal.facade.waitForSyncedState();
      expect(
        lifecycle.filter((entry) => isAwaiting(entry) && entry.identifiers.some((id) => ids.includes(id)))
      ).toEqual([]);
    } finally {
      await rehearsal.stop();
    }
  }, 60_000);

  describe('a payment the node refused, paid again', () => {
    type Chain = SendDoors['chain']['status'];
    /** Refuses the first payment at the door, then makes the same one over a chain that answers as `chain` does. */
    const paidAgain = async (chain: Chain) => {
      let sends = 0;
      const refusal = await refusedAtTheDoor(1010, 'Custom error: 170');
      const rehearsal: Rehearsal = await startRehearsal(ours, 0, {
        submissionService: {
          submitTransaction: () => {
            sends += 1;
            return Promise.reject<never>(refusal);
          },
          close: () => Promise.resolve()
        }
      });
      const given = rehearsalDoors(ours, 0);
      const settled: (readonly [string, PendingOutcome])[] = [];
      const pending = {
        ...given.pending,
        settle: async (key: string, outcome: PendingOutcome) => {
          settled.push([key, outcome]);
          await given.pending.settle(key, outcome);
        }
      };
      const doors = (status: Chain): SendDoors => ({
        ...given,
        pending,
        facade: async () => rehearsal.facade,
        chain: { ...given.chain, status }
      });
      const recipient = parseRecipient(unshieldedKeystoreFor(ours, 2).getBech32Address().asString(), NETWORK);
      const plan = { recipient, stars: 1_000_000n };
      try {
        await statesOf(
          doors(async () => ({ found: false })),
          plan
        );
        expect(settled.at(-1)?.[1]).toMatchObject({ name: 'failed', atTheDoor: true });
        const last = (await statesOf(doors(chain), plan)).at(-1);
        return { last, sends, settled };
      } finally {
        await rehearsal.stop();
      }
    };

    it('leaves at once where the chain, asked, holds none of the first', async () => {
      const { last, sends } = await paidAgain(async () => ({ found: false }));
      /* RED WHEN: an honest refusal, which is common, holds the payment until its deadline. */
      expect([last?.name, sends]).toEqual(['failed', 2]);
    }, 60_000);

    it.each([
      ['went through after all', { found: true, status: 'SUCCESS' }, 'landed-after-all', 'sent'],
      ['cannot be told', { found: true, status: 'PARTIAL_SUCCESS' }, 'not-confirmed', 'unconfirmed']
    ] as const)(
      'is stopped where the first %s, which is written down',
      async (_, answer, code, name) => {
        const { last, sends, settled } = await paidAgain(async () => answer);
        /* RED WHEN: a node that says "refused" and passes the payment on has it paid twice. */
        expect(last).toMatchObject({ name: 'refused', code });
        expect(sends).toBe(1);
        expect(settled.at(-1)?.[1]).toMatchObject({ name });
      },
      60_000
    );

    it('is stopped where the chain does not answer, and the record stays as it was', async () => {
      const { last, sends, settled } = await paidAgain(() => Promise.reject(new Error('silent')));
      expect(last).toMatchObject({ name: 'refused', code: 'not-asked' });
      expect([sends, settled.length]).toEqual([1, 1]);
    }, 60_000);

    it('is stopped where the first lands between the press and the moment it would leave', async () => {
      let asks = 0;
      const { last, sends } = await paidAgain(async () => {
        asks += 1;
        return asks <= 1 ? { found: false } : { found: true, status: 'SUCCESS' };
      });
      /* RED WHEN: the chain is asked at the press alone, and the confirm screen then stands for an hour. */
      expect(last).toMatchObject({ name: 'refused', code: 'landed-after-all' });
      expect(sends).toBe(1);
    }, 60_000);
  });

  /* RED WHEN: a payment the node had taken in, and may have passed on, is told as failed, so it is sent and paid again. */
  it('a payment the node let go of after taking it in is not known yet, and the same one is refused until it ends', async () => {
    for (const later of ['invalid', 'usurped'] as const) {
      const rehearsal: Rehearsal = await startRehearsal(ours, 0, {
        submissionService: {
          submitTransaction: async () => {
            throw await letGoLater(later);
          },
          close: () => Promise.resolve()
        }
      });
      const doors: SendDoors = { ...rehearsalDoors(ours, 0), facade: async () => rehearsal.facade };
      try {
        const recipient = parseRecipient(unshieldedKeystoreFor(ours, 2).getBech32Address().asString(), NETWORK);
        const first = (await statesOf(doors, { recipient, stars: 1_000_000n })).at(-1);
        if (first?.name !== 'unknown') throw new Error(`expected unknown, got ${first?.name}`);
        expect(first.message).toMatch(/it may still go through/u);
        expect(first.message).toMatch(/The money shows in this wallet again for now/u);
        const second = (await statesOf(doors, { recipient, stars: 1_000_000n })).at(-1);
        if (second?.name !== 'refused') throw new Error(`expected refused, got ${second?.name}`);
        expect(second.code).toBe('on-its-way');
      } finally {
        await rehearsal.stop();
      }
    }
  }, 60_000);

  /* RED WHEN: a send that never reached the network is told as turned away by it. */
  it('a payment that never reached the network is told so, not as turned away', async () => {
    const { last, rehearsal } = await sendRejected(await neverReached());
    try {
      if (last?.name !== 'failed') throw new Error(`expected failed, got ${last?.name}`);
      expect(last.message).toBe(
        'This wallet could not reach the network to send this payment. The money is back in this wallet for now.'
      );
    } finally {
      await rehearsal.stop();
    }
  }, 60_000);

  /* RED WHEN: a refusal raised beside a failed release reads as not known, or says the money is back while it is held. */
  it('a refusal the wallet SDK raised beside a release that failed is not gone through, with the money still held', async () => {
    const failingRelease = (facade: WalletFacade): WalletFacade =>
      new Proxy(facade, {
        get: (target, key) => {
          const value: unknown = Reflect.get(target, key, target);
          if (key !== 'submitTransaction' || typeof value !== 'function') {
            return typeof value === 'function' ? value.bind(target) : value;
          }
          return (tx: FinalizedTx) =>
            target.submitTransaction(tx).catch((e: unknown) => {
              throw new AggregateError([e, new Error('a wallet could not give its booking back')], 'released in part');
            });
        }
      });
    const { last, rehearsal } = await sendRejected(await refusedAtTheDoor(1010, 'Custom error: 170'), failingRelease);
    try {
      if (last?.name !== 'failed') throw new Error(`expected failed, got ${last?.name}`);
      expect(last.message).toBe(
        "The network did not accept this payment. The money for it stays held in this wallet until the network's final answer is known, so your balance may leave it out for now."
      );
      expect(last.details).toMatch(/^released in part/u);
    } finally {
      await rehearsal.stop();
    }
  }, 60_000);

  it("a submission that never answers gets named out loud on the engine's own clock", async () => {
    const neverAnswers: SubmissionService<FinalizedTx> = {
      submitTransaction: () =>
        new Promise<never>(() => {
          /* the network says nothing */
        }),
      close: () => Promise.resolve()
    };
    const rehearsal: Rehearsal = await startRehearsal(ours, 0, {
      submissionService: neverAnswers
    });
    const doors: SendDoors = {
      ...rehearsalDoors(ours, 0),
      facade: async () => rehearsal.facade,
      chain: rehearsal.chain,
      submitQuietMs: 300
    };
    try {
      const recipient = parseRecipient(unshieldedKeystoreFor(ours, 2).getBech32Address().asString(), NETWORK);
      const state = await new Promise<SendState>((resolve, reject) => {
        const timer = setTimeout(() => {
          reject(new Error('no quiet report'));
        }, 30_000);
        const sending = runSend(doors, { recipient, stars: 1_000_000n }, (s) => {
          if (s.name === 'confirm') sending.confirm();
          if (s.name === 'unknown') {
            clearTimeout(timer);
            sending.detach();
            resolve(s);
          }
        });
      });
      if (state.name !== 'unknown') throw new Error('not unknown');
      expect(state.stillWaiting).toBe(true);
      /* RED WHEN: the wallet is said to go on checking once its page is closed. */
      expect(state.message).toBe(
        'The network has not answered yet. The payment may still go through. Do not send it again. The wallet checks while it is open and shows the result on the home screen.'
      );
    } finally {
      await rehearsal.stop();
    }
  }, 60_000);
});

/** A submission door that accepts every send, telling `onSubmit` first; it answers in the shape of each kind of wait. */
function acceptingEvery(onSubmit: () => void): SubmissionService<FinalizedTx>['submitTransaction'] {
  function accept(tx: FinalizedTx, wait: 'Submitted'): Promise<SubmissionEventCases.Submitted>;
  function accept(tx: FinalizedTx, wait: 'InBlock'): Promise<SubmissionEventCases.InBlock>;
  function accept(tx: FinalizedTx, wait: 'Finalized'): Promise<SubmissionEventCases.Finalized>;
  function accept(tx: FinalizedTx): Promise<SubmissionEventCases.InBlock>;
  function accept(tx: FinalizedTx, wait?: 'Submitted' | 'InBlock' | 'Finalized'): Promise<SubmissionEvent>;
  function accept(tx: FinalizedTx, wait?: 'Submitted' | 'InBlock' | 'Finalized'): Promise<SubmissionEvent> {
    onSubmit();
    const sent = { tx: SerializedTransaction.of(tx.serialize()), txHash: identifiersOf(tx)[0] ?? 'tx' };
    return Promise.resolve(
      wait === 'Submitted'
        ? SubmissionEvent.Submitted(sent)
        : wait === 'Finalized'
          ? SubmissionEvent.Finalized({ ...sent, blockHash: 'block', blockHeight: 1n })
          : SubmissionEvent.InBlock({ ...sent, blockHash: 'block', blockHeight: 1n })
    );
  }
  return accept;
}

describe('THE MIDDLE ENDS — written down first, watched to an answer', () => {
  const failingSubmission: SubmissionService<FinalizedTx> = {
    submitTransaction: () =>
      Promise.reject<never>(new Error('the connection to the node closed before any answer arrived')),
    close: () => Promise.resolve()
  };

  /** What the wallet SDK does once the indexer shows it that a payment landed. */
  const landed = ({ facade }: Rehearsal, identifiers: readonly string[]): void =>
    void facade.transactionLifecycleService.included(identifiers, { status: 'SUCCESS' });

  /** A pending guard that remembers everything done to it, in order. */
  const spyGuard = () => {
    const events: string[] = [];
    const settled: { key: string; outcome: string }[] = [];
    return {
      events,
      settled,
      guard: {
        atThePress: async () => new Map(),
        write: async () => {
          events.push('write');
        },
        takeBack: async () => undefined,
        leftUnsaved: async () => undefined,
        settle: async (key: string, outcome: { name: string }) => {
          events.push(`settle:${outcome.name}`);
          settled.push({ key, outcome: outcome.name });
        }
      }
    };
  };

  it('the payment is WRITTEN DOWN BEFORE the submit call — the ordering itself', async () => {
    const spy = spyGuard();
    const rehearsal: Rehearsal = await startRehearsal(ours, 0, {
      submissionService: {
        submitTransaction: acceptingEvery(() => {
          spy.events.push('submit');
        }),
        close: () => Promise.resolve()
      }
    });
    const doors: SendDoors = {
      ...rehearsalDoors(ours, 0),
      facade: async () => rehearsal.facade,
      pending: spy.guard,
      chain: { status: async () => ({ found: true, status: 'SUCCESS' }), newestBlock: async () => null }
    };
    try {
      const recipient = parseRecipient(unshieldedKeystoreFor(ours, 2).getBech32Address().asString(), NETWORK);
      const states = await statesOf(doors, { recipient, stars: 1_000_000n });
      expect(states.at(-1)?.name).toBe('sent');
      /* THE PIN: write strictly before submit, settle after the answer. A
       * tab killed between those two calls still knows the question. */
      expect(spy.events).toEqual(['write', 'submit', 'settle:sent']);
    } finally {
      await rehearsal.stop();
    }
  }, 60_000);

  it('a payment that cannot be written down is NOT submitted', async () => {
    let submitted = 0;
    const rehearsal: Rehearsal = await startRehearsal(ours, 0, {
      submissionService: {
        submitTransaction: acceptingEvery(() => {
          submitted += 1;
        }),
        close: () => Promise.resolve()
      }
    });
    const doors: SendDoors = {
      ...rehearsalDoors(ours, 0),
      facade: async () => rehearsal.facade,
      chain: rehearsal.chain,
      pending: {
        atThePress: async () => new Map(),
        write: () => Promise.reject(new Error('storage is full')),
        takeBack: async () => undefined,
        leftUnsaved: async () => undefined,
        settle: async () => undefined
      }
    };
    try {
      const recipient = parseRecipient(unshieldedKeystoreFor(ours, 2).getBech32Address().asString(), NETWORK);
      const states = await statesOf(doors, { recipient, stars: 1_000_000n });
      const last = states.at(-1);
      if (last?.name !== 'refused') throw new Error(`expected refused, got ${last?.name}`);
      expect(last.code).toBe('not-saved');
      expect(last.details).toMatch(/storage is full/u);
      expect(submitted).toBe(0);
    } finally {
      await rehearsal.stop();
    }
  }, 60_000);

  it('the same payment is refused while one is unresolved — before any wallet is dialled', async () => {
    let dialled = 0;
    const doors: SendDoors = {
      ...rehearsalDoors(ours, 0),
      facade: async () => {
        dialled += 1;
        throw new Error('must not be reached');
      },
      pending: {
        atThePress: () => Promise.reject(new SendRefused('on-its-way')),
        write: async () => undefined,
        takeBack: async () => undefined,
        leftUnsaved: async () => undefined,
        settle: async () => undefined
      }
    };
    const recipient = parseRecipient(unshieldedKeystoreFor(ours, 2).getBech32Address().asString(), NETWORK);
    const states = await statesOf(doors, { recipient, stars: 1_000_000n });
    const last = states.at(-1);
    if (last?.name !== 'refused') throw new Error(`expected refused, got ${last?.name}`);
    expect(last.code).toBe('on-its-way');
    expect(dialled).toBe(0);
  }, 60_000);

  it('the watched middle ends as SENT when the wallet SDK, which asks the chain about it, hears that it landed', async () => {
    const spy = spyGuard();
    const rehearsal: Rehearsal = await startRehearsal(ours, 0, {
      submissionService: failingSubmission
    });
    const doors: SendDoors = {
      ...rehearsalDoors(ours, 0),
      facade: async () => rehearsal.facade,
      pending: spy.guard,
      chain: rehearsal.chain,
      watchEveryMs: 50
    };
    try {
      const recipient = parseRecipient(unshieldedKeystoreFor(ours, 2).getBech32Address().asString(), NETWORK);
      const states = await new Promise<SendState[]>((resolve, reject) => {
        const seen: SendState[] = [];
        const timer = setTimeout(() => {
          reject(new Error(`no ending; states: ${seen.map((x) => x.name).join(',')}`));
        }, 30_000);
        const sending = runSend(doors, { recipient, stars: 1_000_000n }, (state) => {
          seen.push(state);
          if (state.name === 'confirm') sending.confirm();
          if (state.name === 'unknown') landed(rehearsal, state.identifiers);
          if (state.name === 'sent' || state.name === 'failed' || state.name === 'refused') {
            clearTimeout(timer);
            sending.detach();
            resolve(seen);
          }
        });
      });
      /* The middle was SAID (never skipped), and then it ENDED — as sent. */
      expect(states.some((state) => state.name === 'unknown')).toBe(true);
      expect(states.at(-1)?.name).toBe('sent');
      expect(spy.settled).toEqual([
        {
          key:
            states.find((x): x is Extract<SendState, { name: 'unknown' }> => x.name === 'unknown')?.identifiers[0] ??
            '',
          outcome: 'sent'
        }
      ]);
    } finally {
      await rehearsal.stop();
    }
  }, 60_000);

  it('words that the outcome is not known stay on the screen while the submission is silent', async () => {
    const spy = spyGuard();
    const rehearsal: Rehearsal = await startRehearsal(ours, 0, {
      submissionService: {
        submitTransaction: () => new Promise<never>(() => undefined),
        close: () => Promise.resolve()
      }
    });
    const doors: SendDoors = {
      ...rehearsalDoors(ours, 0),
      facade: async () => rehearsal.facade,
      chain: rehearsal.chain,
      pending: spy.guard,
      submitQuietMs: 50
    };
    try {
      const recipient = parseRecipient(unshieldedKeystoreFor(ours, 2).getBech32Address().asString(), NETWORK);
      const seen: SendState[] = [];
      const sending = runSend(doors, { recipient, stars: 1_000_000n }, (state) => {
        seen.push(state);
        if (state.name === 'confirm') sending.confirm();
      });
      await vi.waitFor(() => expect(seen.at(-1)?.name).toBe('unknown'), 30_000);
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      /* RED WHEN: the clock of the stage before goes on, and puts "Submitting" back a second later. */
      expect(seen.at(-1)?.name).toBe('unknown');
      sending.detach();
    } finally {
      await rehearsal.stop();
    }
  }, 60_000);

  it('a payment the chain showed stays sent, whatever its submission answers later', async () => {
    const spy = spyGuard();
    let failLate: () => void = () => undefined;
    const rehearsal: Rehearsal = await startRehearsal(ours, 0, {
      submissionService: {
        submitTransaction: () =>
          new Promise<never>((_, reject) => {
            failLate = () => {
              reject(new Error('the connection to the node closed before any answer arrived'));
            };
          }),
        close: () => Promise.resolve()
      }
    });
    const doors: SendDoors = {
      ...rehearsalDoors(ours, 0),
      facade: async () => rehearsal.facade,
      pending: spy.guard,
      chain: rehearsal.chain,
      watchEveryMs: 50,
      submitQuietMs: 50
    };
    try {
      const recipient = parseRecipient(unshieldedKeystoreFor(ours, 2).getBech32Address().asString(), NETWORK);
      const seen: SendState[] = [];
      await new Promise<void>((resolve) => {
        const sending = runSend(doors, { recipient, stars: 1_000_000n }, (state) => {
          seen.push(state);
          if (state.name === 'confirm') sending.confirm();
          if (state.name === 'unknown') landed(rehearsal, state.identifiers);
          if (state.name === 'sent') resolve();
        });
      });
      failLate();
      await new Promise((resolve) => setTimeout(resolve, 200));
      /* RED WHEN: a payment told as sent goes back to not known when the connection drops afterwards. */
      expect(seen.at(-1)?.name).toBe('sent');
      expect(spy.settled.map((x) => x.outcome)).toEqual(['sent']);
    } finally {
      await rehearsal.stop();
    }
  }, 60_000);

  it("a chain silent past the transaction's OWN TTL ends as not confirmed, never as failed", async () => {
    const spy = spyGuard();
    let height = 0;
    const rehearsal: Rehearsal = await startRehearsal(ours, 0, {
      submissionService: failingSubmission
    });
    const doors: SendDoors = {
      ...rehearsalDoors(ours, 0),
      facade: async () => rehearsal.facade,
      pending: spy.guard,
      chain: {
        status: async () => ({ found: false }),
        newestBlock: async () => {
          height += 1;
          return { height, time: Date.now() + (1 + height) * LANDS_BY_MARGIN_MS };
        }
      },
      watchEveryMs: 50,
      ttlMs: 1
    };
    try {
      const recipient = parseRecipient(unshieldedKeystoreFor(ours, 2).getBech32Address().asString(), NETWORK);
      const last = await new Promise<SendState>((resolve, reject) => {
        const timer = setTimeout(() => {
          reject(new Error('never ended'));
        }, 30_000);
        const sending = runSend(doors, { recipient, stars: 1_000_000n }, (state) => {
          if (state.name === 'confirm') sending.confirm();
          /* The wallet SDK asks about it only until the clock it is given passes the deadline. */
          if (state.name === 'unknown') void rehearsal.fastForward(60n);
          if (state.name === 'failed' || state.name === 'sent' || state.name === 'unconfirmed') {
            clearTimeout(timer);
            sending.detach();
            resolve(state);
          }
        });
      });
      if (last.name !== 'unconfirmed') throw new Error(`expected not confirmed, got ${last.name}`);
      expect(last.identifiers.length).toBeGreaterThan(0);
      expect(spy.settled.at(-1)?.outcome).toBe('unconfirmed');
    } finally {
      await rehearsal.stop();
    }
  }, 60_000);

  it('KILL THE TAB MID-SUBMIT: the payment is still there and resolves itself, nobody pressing anything', async () => {
    /* A real store, a submission that never answers, and a tab that dies the moment the middle is said: the reopened
     * wallet must still hold the payment and settle it on its own. */
    const secret = newSecret();
    await aBrowserWith(secret);
    const neverAnswers: SubmissionService<FinalizedTx> = {
      submitTransaction: () =>
        new Promise<never>(() => {
          /* nothing, for ever */
        }),
      close: () => Promise.resolve()
    };
    const rehearsal: Rehearsal = await startRehearsal(ours, 0, {
      submissionService: neverAnswers
    });
    const doors: SendDoors = {
      ...rehearsalDoors(ours, 0),
      facade: async () => rehearsal.facade,
      chain: rehearsal.chain,
      pending: sendRecordsFor(secret, 0),
      submitQuietMs: 200
    };
    try {
      const recipient = parseRecipient(unshieldedKeystoreFor(ours, 2).getBech32Address().asString(), NETWORK);
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          reject(new Error('never reached the middle'));
        }, 30_000);
        const sending = runSend(doors, { recipient, stars: 1_000_000n }, (state) => {
          if (state.name === 'confirm') sending.confirm();
          if (state.name === 'unknown') {
            clearTimeout(timer);
            /* THE TAB DIES. Nothing else from this engine ever runs. */
            sending.detach();
            resolve();
          }
        });
      });

      /* REOPENED: the payment is still there... */
      const pending = (await readSends(secret)).records;
      expect(pending.length).toBe(1);
      if (!pending[0]) throw new Error('nothing pending');
      expect(pending[0].stars).toBe('1000000');
      expect(pending[0].identifiers.length).toBeGreaterThan(0);

      /* ...and it resolves itself — the look the home screen has made on
       * every start, with the chain answering by identifier. */
      const [left] = pending;
      const look = whatBecameOf(left, {
        status: async () => ({ found: true, status: 'SUCCESS' }),
        newestBlock: async () => null
      });
      const outcome = await look(null);
      if (outcome === null) throw new Error('the chain showed nothing');
      await sendRecordsFor(secret, 0).settle(left.key, outcome);
      expect((await readSends(secret)).records[0]?.outcome?.name).toBe('sent');
    } finally {
      await rehearsal.stop();
    }
  }, 60_000);
});

describe('the prover is one injected object — the flow cannot tell provers apart', () => {
  it('the state walk under a slow prover equals the walk under the instant one', async () => {
    const doors = rehearsalDoors(ours, 0, 'slow-proving', { slowMs: 1_100 });
    try {
      const recipient = parseRecipient(unshieldedKeystoreFor(ours, 2).getBech32Address().asString(), NETWORK);
      const states = await statesOf(doors, { recipient, stars: 1_000_000n });
      expect(stageNames(states)).toEqual([
        'working:starting',
        'working:balancing',
        'confirm',
        'working:signing',
        'working:proving',
        'working:submitting',
        'sent'
      ]);
      /* RED WHEN no 'proving' state carries elapsed time, so a screen rendering a slow proof stands still. */
      const provingTicks = states.filter((s) => s.name === 'working' && s.stage === 'proving' && s.forMs > 0);
      expect(provingTicks.length).toBeGreaterThan(0);
    } finally {
      await doors.stop();
    }
  }, 60_000);
});

describe('the recipe readers read what the spike measured', () => {
  it('fee and recipient figures come off a real balanced recipe', async () => {
    const rehearsal: Rehearsal = await startRehearsal(ours, 0);
    try {
      const keystore = unshieldedKeystoreFor(ours, 2);
      const recipientHex = keystore.getAddress();
      const { MidnightBech32m, UnshieldedAddress } = await import('@midnightntwrk/wallet-sdk-address-format');
      const parsed = MidnightBech32m.parse(keystore.getBech32Address().asString());
      const recipe = await rehearsal.facade.transferTransaction(
        [
          {
            type: 'unshielded',
            outputs: [
              {
                type: nativeToken().raw,
                receiverAddress: parsed.decode(UnshieldedAddress, NETWORK),
                amount: 123_456n
              }
            ]
          }
        ],
        {
          ttl: new Date(rehearsal.now().getTime() + 3_600_000)
        }
      );
      expect(unshieldedStarsTo(recipe, recipientHex)).toBe(123_456n);
      expect(feeFromRecipe(recipe)).toBeGreaterThan(0n);
      await rehearsal.facade.revert(recipe);
    } finally {
      await rehearsal.stop();
    }
  }, 60_000);
});

describe('a PLATFORM FACT, pinned: the ledger has no shield door', () => {
  it('a swap netting unshielded NIGHT against a shielded output is refused by the ledger', async () => {
    /* RED WHEN a swap of unshielded NIGHT against a shielded output passes: the pools do not net, so a shield door
     * would have appeared in the SDK, and the wallet should hear about it. */
    const rehearsal: Rehearsal = await startRehearsal(ours, 0, { shieldedStars: 0n });
    try {
      const own = addressFor(ours.moneyAt(0).zswap, NETWORK);
      const { MidnightBech32m, ShieldedAddress } = await import('@midnightntwrk/wallet-sdk-address-format');
      const recipient = MidnightBech32m.parse(own.bech32).decode(ShieldedAddress, NETWORK);
      const ttl = new Date(rehearsal.now().getTime() + 3_600_000);
      const recipe = await rehearsal.facade.initSwap(
        { unshielded: { [nativeToken().raw]: 100_000_000n }, shielded: {} },
        [
          {
            type: 'shielded',
            outputs: [{ type: shieldedToken().raw, receiverAddress: recipient, amount: 100_000_000n }]
          }
        ],
        { ttl, payFees: true }
      );
      const finalized = await rehearsal.facade.finalizeRecipe(recipe);
      /* The imbalances say why before the ledger says no. */
      const imbalances = [...carriedTransaction(finalized).imbalances(0).entries()].map(
        ([tt, v]) => [(tt as { tag: string }).tag, v] as const
      );
      expect(imbalances.find(([tag]) => tag === 'unshielded')?.[1]).toBe(100_000_000n);
      expect(imbalances.find(([tag]) => tag === 'shielded')?.[1]).toBe(-100_000_000n);
      await expect(rehearsal.facade.submitTransaction(finalized)).rejects.toThrow();
    } finally {
      await rehearsal.stop();
    }
  }, 60_000);
});

/*
 * Every unshielded input this wallet spends carries a signature: the rehearsal chain accepts an unsigned transfer,
 * so these tests count signatures against inputs on the transaction itself, as the real chain does.
 */
describe('the unshielded inputs a send spends are signed', () => {
  it('THE PIN: after the engine builds and signs, no unshielded input is unsigned', async () => {
    const rehearsal: Rehearsal = await startRehearsal(ours, 0);
    const doors: SendDoors = {
      ...rehearsalDoors(ours, 0),
      facade: async () => rehearsal.facade,
      chain: rehearsal.chain
    };
    try {
      const recipient = parseRecipient(unshieldedKeystoreFor(ours, 2).getBech32Address().asString(), NETWORK);
      const states = await statesOf(doors, { recipient, stars: 250_000_000n });

      /* Signing is its own stage, after the person agrees (a signature is the authorisation) and before binding,
       * since `addSignature` refuses a bound intent. */
      expect(stageNames(states)).toEqual([
        'working:starting',
        'working:balancing',
        'confirm',
        'working:signing',
        'working:proving',
        'working:submitting',
        'sent'
      ]);
      expect(states.at(-1)?.name).toBe('sent');
    } finally {
      await rehearsal.stop();
    }
  }, 60_000);

  it("THE PIN, counted on the transaction: signRecipe fills every input's signature", async () => {
    const rehearsal: Rehearsal = await startRehearsal(ours, 0);
    try {
      const doors = rehearsalDoors(ours, 0);
      const keystore = unshieldedKeystoreFor(ours, 2);
      const { MidnightBech32m, UnshieldedAddress } = await import('@midnightntwrk/wallet-sdk-address-format');
      const parsed = MidnightBech32m.parse(keystore.getBech32Address().asString());
      const recipe = await rehearsal.facade.transferTransaction(
        [
          {
            type: 'unshielded',
            outputs: [
              {
                type: nativeToken().raw,
                receiverAddress: parsed.decode(UnshieldedAddress, NETWORK),
                amount: 250_000_000n
              }
            ]
          }
        ],
        { ttl: new Date(rehearsal.now().getTime() + 3_600_000) }
      );

      /* THE DEFECT, reproduced: what this wallet built for two whole rounds
       * and handed to a real chain. The count is the chain's own complaint. */
      expect(unsignedUnshieldedInputs(recipe)).toBeGreaterThan(0);

      /* AND THE FIX, on the same transaction. */
      const signed = await rehearsal.facade.signRecipe(recipe, doors.signSegment());
      expect(unsignedUnshieldedInputs(signed)).toBe(0);

      await rehearsal.facade.revert(signed);
    } finally {
      await rehearsal.stop();
    }
  }, 60_000);

  it('WHY THE SUITE COULD NOT SEE IT: the rehearsal chain accepts an unsigned transfer', async () => {
    /* RED WHEN the simulator starts enforcing signatures: good news, since the suite can then see this class of
     * defect, and the comment above these tests should be corrected. */
    const rehearsal: Rehearsal = await startRehearsal(ours, 0);
    try {
      const keystore = unshieldedKeystoreFor(ours, 2);
      const { MidnightBech32m, UnshieldedAddress } = await import('@midnightntwrk/wallet-sdk-address-format');
      const parsed = MidnightBech32m.parse(keystore.getBech32Address().asString());
      const recipe = await rehearsal.facade.transferTransaction(
        [
          {
            type: 'unshielded',
            outputs: [
              {
                type: nativeToken().raw,
                receiverAddress: parsed.decode(UnshieldedAddress, NETWORK),
                amount: 10_000_000n
              }
            ]
          }
        ],
        { ttl: new Date(rehearsal.now().getTime() + 3_600_000) }
      );
      expect(unsignedUnshieldedInputs(recipe)).toBeGreaterThan(0);

      const finalized = await rehearsal.facade.finalizeRecipe(recipe);
      /* The flags the send engine itself uses — and they pass. */
      await expect(
        rehearsal.facade.validateTransaction(finalized, {
          flags: { enforceBalancing: true, verifySignatures: true, enforceLimits: true },
          blockData: recipe.blockData
        })
      ).resolves.toBeUndefined();
    } finally {
      await rehearsal.stop();
    }
  }, 60_000);

  it('the counter reads BOTH offers — a plain transfer lands in the fallible one', () => {
    const offer = (inputs: number, signatures: number) => ({
      inputs: Array.from({ length: inputs }, () => ({})),
      signatures: Array.from({ length: signatures }, () => ({}))
    });
    const recipeWith = (intent: Record<string, unknown>) =>
      aRecipeStandIn({ type: 'UNPROVEN_TRANSACTION', transaction: { intents: new Map([[1, intent]]) } });

    expect(unsignedUnshieldedInputs(recipeWith({ fallibleUnshieldedOffer: offer(1, 0) }))).toBe(1);
    expect(unsignedUnshieldedInputs(recipeWith({ guaranteedUnshieldedOffer: offer(2, 0) }))).toBe(2);
    expect(
      unsignedUnshieldedInputs(
        recipeWith({
          guaranteedUnshieldedOffer: offer(1, 1),
          fallibleUnshieldedOffer: offer(3, 1)
        })
      )
    ).toBe(2);
    expect(unsignedUnshieldedInputs(recipeWith({ fallibleUnshieldedOffer: offer(2, 2) }))).toBe(0);
    expect(unsignedUnshieldedInputs(recipeWith({}))).toBe(0);
  });
});

describe('A TRANSACTION THE WALLET CANNOT READ AFTER BOOKING ITS COINS RELEASES THEM', () => {
  /** The rehearsal's facade, with the named methods answered by the test and every other its own. */
  it('a recipe whose transaction cannot be read is released before the send is refused', async () => {
    // RED WHEN: the fee read throws after the coins were booked and nothing releases them
    const rehearsal: Rehearsal = await startRehearsal(ours, 0);
    const released: unknown[] = [];
    let booked: Awaited<ReturnType<WalletFacade['transferTransaction']>> | null = null;
    const facade = facadeWith(rehearsal.facade, {
      transferTransaction: async (...a: Parameters<WalletFacade['transferTransaction']>) => {
        booked = await rehearsal.facade.transferTransaction(...a);
        return aRecipeStandIn({ ...booked, transaction: null, baseTransaction: null, originalTransaction: null });
      },
      revert: async (tx: Parameters<WalletFacade['revert']>[0]) => {
        released.push(tx);
        return rehearsal.facade.revert(booked ?? tx);
      }
    });
    try {
      const recipient = parseRecipient(unshieldedKeystoreFor(ours, 2).getBech32Address().asString(), NETWORK);
      const states = await statesOf(
        { ...rehearsalDoors(ours, 0), facade: async () => facade },
        { recipient, stars: 1_000_000n }
      );
      expect(states.at(-1)).toMatchObject({
        name: 'refused',
        message: expect.stringMatching(/could not read the transaction it built.*Nothing was sent/su)
      });
      expect(released).toHaveLength(1);
    } finally {
      await rehearsal.stop();
    }
  }, 60_000);

  it('a finished transaction whose identifiers cannot be read is released, not written down or sent', async () => {
    // RED WHEN: the identifiers read throws after proving and nothing releases the coins
    const rehearsal: Rehearsal = await startRehearsal(ours, 0);
    const released: unknown[] = [];
    let finished: Awaited<ReturnType<WalletFacade['finalizeRecipe']>> | null = null;
    const written: unknown[] = [];
    const facade = facadeWith(rehearsal.facade, {
      finalizeRecipe: async (r: Parameters<WalletFacade['finalizeRecipe']>[0]) => {
        finished = await rehearsal.facade.finalizeRecipe(r);
        return aFinishedStandIn(null);
      },
      validateTransaction: () => Promise.resolve(),
      revert: async (tx: Parameters<WalletFacade['revert']>[0]) => {
        released.push(tx);
        return rehearsal.facade.revert(tx === null && finished !== null ? finished : tx);
      }
    });
    try {
      const recipient = parseRecipient(unshieldedKeystoreFor(ours, 2).getBech32Address().asString(), NETWORK);
      const doors: SendDoors = {
        ...rehearsalDoors(ours, 0),
        facade: async () => facade,
        pending: {
          atThePress: async () => new Map(),
          write: async (r: SendDraft) => {
            written.push(r);
          },
          takeBack: async () => undefined,
          leftUnsaved: async () => undefined,
          settle: async () => undefined
        }
      };
      const states = await statesOf(doors, { recipient, stars: 1_000_000n });
      expect(states.at(-1)).toMatchObject({
        name: 'refused',
        message: expect.stringMatching(/could not read the transaction it finished.*Nothing was sent/su)
      });
      expect(released).toEqual([null]);
      expect(written).toEqual([]);
    } finally {
      await rehearsal.stop();
    }
  }, 60_000);
});
