/**
 * A transaction a signer's device proved is paid for only if it calls the company's own contract, and every failure
 * before the submission says nothing was sent: the pure rule, then `ChainLedger` with recording doubles.
 */
import { NETWORK } from 'midnight-identity/network';
import { describe, expect, it } from 'vitest';

import { saysNothingWasSent } from '../core/jobs.js';
import { FeeRefused } from '../midnight/fee-ceiling.js';
import { feeAnswerCodeOf, FeeNotPaid } from '../midnight/sponsor.js';
import { aLedgerUnderneath } from '../testing/a-ledger-underneath-answering-only-what-a-test-hands-it.js';
import { finalisedEmpty, provenUnbound } from '../testing/ledger-transactions.js';
import { ChainLedger } from './chain.js';
import type { Deployment } from './deployment.js';
import { refusalForProven, refusalUnlessOnlyACallTo } from './proven-submission.js';
import type { WriteCapability } from './write-capability.js';

const OURS = 'aa'.repeat(32);
const THEIRS = 'bb'.repeat(32);
const call = (address: string) => ({ address, entryPoint: 'approve' });
const UNBOUND = (await provenUnbound(1)).serialize();
const FINALISED = (await finalisedEmpty(1)).serialize();
/** A transaction's calls as the door reads them, carrying a real transaction's bytes for the balance that follows. */
const tx = (...intents: unknown[][]) => ({
  intents: new Map(intents.map((actions, i) => [i + 1, { actions }])),
  serialize: () => UNBOUND
});

describe('what a proven transaction may do before it is paid for', () => {
  /* RED WHEN: the rule refuses a transaction that only calls the company's own contract. */
  it("calls to the company's own contract are paid for, however the address is spelled", () => {
    expect(refusalForProven(tx([call(OURS)]), OURS)).toBeNull();
    expect(refusalForProven(tx([call(OURS.toUpperCase())], [call(OURS)]), `0x${OURS}`)).toBeNull();
  });

  /* RED WHEN: the address comparison is removed, so we pay for calls into anybody's contract. */
  it('a call to another contract is refused, even beside one to ours', () => {
    expect(String(refusalForProven(tx([call(OURS), call(THEIRS)]), OURS))).toMatch(/not this company's/);
    expect(String(refusalForProven(tx([call(OURS)], [call(THEIRS)]), OURS))).toMatch(/not this company's/);
  });

  /* RED WHEN: an action that is not a call - a deploy, a maintenance update - is let through. */
  it('anything that is not a call is refused', () => {
    expect(String(refusalForProven(tx([call(OURS), { address: OURS }]), OURS))).toMatch(/something other than call/);
    expect(String(refusalForProven(tx([{ initialState: {} }]), OURS))).toMatch(/something other than call/);
    expect(() => refusalForProven(tx([call(OURS), null]), OURS)).not.toThrow();
    expect(String(refusalForProven(tx([call(OURS), null]), OURS))).toMatch(/something other than call/);
  });

  /* The company's wallet balances whatever it is handed, so a transaction moving coins of its own has the company pay.
   * RED WHEN: any one of the five places a transaction can move coins is not read. */
  it('a transaction that moves any coins is refused, wherever it moves them', () => {
    const paying = { outputs: [{ to: 'somebody', value: 1n }], inputs: [], transients: [] };
    const empty = { outputs: [], inputs: [], transients: [] };
    const call1 = (extra: Record<string, unknown>) => ({
      intents: new Map([[1, { actions: [call(OURS)], ...extra }]])
    });
    const cases: [string, unknown][] = [
      ['a shielded guaranteed offer', { ...tx([call(OURS)]), guaranteedOffer: paying }],
      ['a shielded fallible offer', { ...tx([call(OURS)]), fallibleOffer: new Map([[1, paying]]) }],
      [
        'an unshielded guaranteed offer',
        call1({ guaranteedUnshieldedOffer: { inputs: [], outputs: [{ value: 1n }] } })
      ],
      ['an unshielded fallible offer', call1({ fallibleUnshieldedOffer: { inputs: [{ value: 1n }], outputs: [] } })],
      ['DUST spent by the device', call1({ dustActions: { spends: [{ vFee: 1n }], registrations: [] } })],
      ['a DUST registration', call1({ dustActions: { spends: [], registrations: [{}] } })],
      ['an offer that cannot be read', { ...tx([call(OURS)]), guaranteedOffer: 'x' }],
      [
        'an offer whose parts cannot be read',
        { ...tx([call(OURS)]), guaranteedOffer: { inputs: [], outputs: 'x', transients: [] } }
      ],
      ['fallible offers that are not a map', { ...tx([call(OURS)]), fallibleOffer: [paying] }],
      ['a transient', { ...tx([call(OURS)]), guaranteedOffer: { ...empty, transients: [{}] } }]
    ];
    for (const [what, t] of cases) {
      expect(String(refusalForProven(t, OURS)), what).toMatch(/moves coins/);
    }
    /* The positive control: offers that are present and move nothing are not a reason to refuse. */
    expect(
      refusalForProven(
        {
          ...call1({
            guaranteedUnshieldedOffer: { inputs: [], outputs: [] },
            dustActions: { spends: [], registrations: [] }
          }),
          guaranteedOffer: empty,
          fallibleOffer: new Map([[1, empty]])
        },
        OURS
      )
    ).toBeNull();
  });

  /*
   * AGAINST THE LEDGER'S OWN OBJECTS, SO THE FIELD NAMES ARE THE LEDGER'S AND
   * NOT A GUESS. RED WHEN: the unshielded offer is read under any other name.
   */
  it('reads the coins a transaction the ledger built would move', async () => {
    const l = await import('@midnightntwrk/ledger-v9');
    const quiet = l.Intent.new(new Date(Date.now() + 60_000));
    const plain = l.Transaction.fromParts('undeployed', undefined, undefined, quiet);
    expect(String(refusalForProven(plain, OURS))).toMatch(/calls nothing/);
    const paying = l.Intent.new(new Date(Date.now() + 60_000));
    paying.guaranteedUnshieldedOffer = l.UnshieldedOffer.new(
      [],
      [{ value: 5n, owner: '00'.repeat(32), type: '00'.repeat(32) }],
      []
    );
    const moving = l.Transaction.fromParts('undeployed', undefined, undefined, paying);
    expect(String(refusalForProven(moving, OURS))).toMatch(/moves coins/);
  });

  /* RED WHEN: a transaction with nothing to read, or nothing in it, is paid for. */
  it('a transaction that calls nothing, or cannot be read, is refused', () => {
    expect(String(refusalForProven({}, OURS))).toMatch(/calls nothing/);
    expect(String(refusalForProven({ intents: new Map() }, OURS))).toMatch(/calls nothing/);
    expect(String(refusalForProven(tx([]), OURS))).toMatch(/calls nothing/);
    expect(String(refusalForProven({ intents: new Map([[1, {}]]) }, OURS))).toMatch(/could not be read/);
    expect(String(refusalForProven(null, OURS))).toMatch(/calls nothing/);
  });
});

const DEPLOYMENT: Deployment = {
  network: NETWORK,
  contractAddress: 'bcb61fef',
  indexerUrl: 'https://indexer.example/api/v4/graphql',
  indexerWsUrl: 'wss://indexer.example/api/v4/graphql/ws',
  nodeUrl: 'https://rpc.example',
  proverUrl: 'http://prover.invalid:1',
  sealedStateRoot: '/nowhere/.midnight/sealed',
  privateStateId: `confidential-accounts-${NETWORK}`,
  zkConfigPath: '/nowhere/contracts/managed',
  vaultZkConfigPath: '/nowhere/contracts/managed-vault'
};

type Step = string;

const rig = (
  over: {
    address?: string | null;
    submit?: () => Promise<{ ref: string; at: string }>;
    addFee?: () => Promise<unknown>;
  } = {}
) => {
  const steps: Step[] = [];
  const capability: WriteCapability = {
    maintenanceAuthority: { kind: 'unmaintainable' },
    compiled: { it: 'is here' },
    customer: {
      coinPublicKey: () => 'not-a-secret: a test literal',
      encryptionPublicKey: () => 'not-a-secret: a test literal',
      balanceOwnLegs: async (t) => {
        steps.push('company balances');
        return { companyBalanced: t, serialize: () => t.serialize() };
      },
      release: async () => {
        steps.push('company releases');
      }
    } as WriteCapability['customer'],
    sponsor: {
      addFeeAndFinalise:
        over.addFee ??
        (async (t: unknown) => {
          steps.push('fee added');
          return { paid: t, serialize: () => FINALISED };
        }),
      submit:
        over.submit ??
        (async () => {
          steps.push('submitted');
          return { ref: 'ref-from-the-fee-payer', at: '' };
        }),
      release: async () => {
        steps.push('fee payer releases');
      },
      payingFor: (id: string) => {
        steps.push(`paying for ${id}`);
      },
      capacity: async () => ({ dust: 0n, night: 0n })
    } as WriteCapability['sponsor'],
    storagePassword: async () => 'not-a-secret: a test literal'
  };
  const inner = aLedgerUnderneath({
    address: async () => (over.address === null ? null : { value: over.address ?? OURS, source: 'chain' })
  });
  return { steps, capability, ledger: new ChainLedger(inner, DEPLOYMENT, capability) };
};

const BYTES = new Uint8Array([1, 2, 3]);
/** What a send was refused with; a send that was not refused, or threw something other than an error, fails the test here. */
const refusalOf = async (sent: Promise<unknown>): Promise<Error> => {
  const e: unknown = await sent.then(
    () => undefined,
    (thrown: unknown) => thrown
  );
  if (!(e instanceof Error)) throw new Error('the send was not refused with an error');
  return e;
};
const reads = (t: unknown) => async () => t;

describe('sending a transaction a device proved', () => {
  /*
   * RED WHEN: either party is skipped, the order changes, or the company is
   * not named to the fee payer first.
   */
  it('names the company, balances its side, adds the fee, and submits', async () => {
    const r = rig();
    const ref = await r.ledger.submitProven('acc_1', BYTES, reads(tx([call(OURS)])));
    expect(ref.ref).toBe('ref-from-the-fee-payer');
    expect(r.steps).toEqual(['paying for acc_1', 'company balances', 'fee added', 'submitted']);
  });

  /* RED WHEN: the contract check is removed or moved after the balance. */
  it('refuses a call to another contract before anything is booked', async () => {
    const r = rig();
    const refused = await refusalOf(r.ledger.submitProven('acc_1', BYTES, reads(tx([call(THEIRS)]))));
    expect(refused, 'a call to another contract was sent').toBeInstanceOf(Error);
    expect(refused.message).toMatch(/not this company's/);
    expect(saysNothingWasSent(refused)).toBe(true);
    expect(r.steps).toEqual(['paying for acc_1']);
  });

  /* RED WHEN: a company with no recorded contract is sent anything. */
  it('refuses when the company has no contract to send to', async () => {
    const r = rig({ address: null });
    const refused = await refusalOf(r.ledger.submitProven('acc_1', BYTES, reads(tx([call(OURS)]))));
    expect(refused.message).toMatch(/no contract on this chain/);
    expect(saysNothingWasSent(refused)).toBe(true);
  });

  /*
   * RED WHEN: a failure while the fee is added is reported as an unknown
   * outcome, or the company's booking is not released.
   */
  it("a fee refusal is nothing sent, and the company's booking is let go", async () => {
    const r = rig({
      addFee: async () => {
        throw new Error('this transaction would spend 9 SPECKs');
      }
    });
    const refused = await refusalOf(r.ledger.submitProven('acc_1', BYTES, reads(tx([call(OURS)]))));
    expect(refused.message).toMatch(/would spend 9 SPECKs/);
    expect(saysNothingWasSent(refused), 'a failure before the submission was called unknown').toBe(true);
    expect(r.steps).toContain('company releases');
    expect(r.steps).not.toContain('submitted');
  });

  /* RED WHEN: a fee that could not be balanced for a proven transaction reaches the page without the fee-not-paid code.
   * RED WHEN: a fee over the ceiling is given that code, though every try is refused. */
  it('a fee that could not be balanced says so with its code; one over the ceiling keeps its words and no code', async () => {
    const r = rig({
      addFee: async () => {
        throw new Error('could not balance dust');
      }
    });
    const unpaid = await refusalOf(r.ledger.submitProven('acc_1', BYTES, reads(tx([call(OURS)]))));
    expect(saysNothingWasSent(unpaid)).toBe(true);
    expect(feeAnswerCodeOf(unpaid)).toBe('fee-not-paid');
    expect(unpaid.message).toMatch(/could not balance dust/);
    const dear = rig({
      addFee: async () => {
        throw new FeeRefused('this transaction would spend 9 SPECKs');
      }
    });
    const refused = await refusalOf(dear.ledger.submitProven('acc_1', BYTES, reads(tx([call(OURS)]))));
    expect(refused).toBeInstanceOf(FeeRefused);
    expect(feeAnswerCodeOf(refused)).toBeNull();
  });

  /*
   * RED WHEN: a fee payer's answer that cannot be sealed as a finished transaction leaves either side's
   * coins booked, so the company's next payment or the fee payer's next fee finds them taken.
   */
  it("a fee payer's answer that is not a finished transaction is nothing sent, and both bookings are let go", async () => {
    const r = rig({
      addFee: async () => {
        r.steps.push('fee added');
        return { serialize: () => new Uint8Array([9, 9, 9]) };
      }
    });
    const refused = await refusalOf(r.ledger.submitProven('acc_1', BYTES, reads(tx([call(OURS)]))));
    expect(refused).toBeInstanceOf(Error);
    expect(saysNothingWasSent(refused)).toBe(true);
    expect(r.steps).toContain('fee payer releases');
    expect(r.steps).toContain('company releases');
    expect(r.steps).not.toContain('submitted');
  });

  /* RED WHEN: an error leaving a sent proven transaction carries the node address with its query, the network's project token, into the sentence the page is shown; or loses its class, its mark or its code. */
  it('shows no project token of a node address in an error that leaves it, and keeps its class, mark and code', async () => {
    const at = 'could not reach wss://node.example.org/ws?project_id=SECRET123 in time';
    const shown = 'could not reach wss://node.example.org/ws in time';
    const unpaid = new FeeNotPaid(at);
    const before = await refusalOf(
      rig({
        addFee: async () => {
          throw unpaid;
        }
      }).ledger.submitProven('acc_1', BYTES, reads(tx([call(OURS)])))
    );
    expect(before).toBe(unpaid);
    expect(before.message).toBe(shown);
    expect(saysNothingWasSent(before)).toBe(true);
    expect(feeAnswerCodeOf(before)).toBe('fee-not-paid');
    const plain = await refusalOf(
      rig({
        addFee: async () => {
          throw new Error(`could not balance ${at}`);
        }
      }).ledger.submitProven('acc_1', BYTES, reads(tx([call(OURS)])))
    );
    expect(plain.message).not.toContain('SECRET123');
    const thrown = new Error(at);
    const sending = await refusalOf(
      rig({
        submit: async () => {
          throw thrown;
        }
      }).ledger.submitProven('acc_1', BYTES, reads(tx([call(OURS)])))
    );
    expect(sending).toBe(thrown);
    expect(sending.message).toBe(shown);
    expect(saysNothingWasSent(sending)).toBe(false);
  });

  /* RED WHEN: a submission that threw is reported as nothing sent. It may have landed. */
  it('a submission that throws is an unknown outcome', async () => {
    const r = rig({
      submit: async () => {
        throw new Error('the node closed the socket');
      }
    });
    const failed = await refusalOf(r.ledger.submitProven('acc_1', BYTES, reads(tx([call(OURS)]))));
    expect(failed.message).toMatch(/closed the socket/);
    expect(saysNothingWasSent(failed)).toBe(false);
  });

  /* RED WHEN: a deployment that cannot write reaches the ledger, or its refusal loses the mark. */
  it('a deployment that cannot write refuses, touching nothing', async () => {
    let touched = false;
    const inner = new Proxy(aLedgerUnderneath({}), {
      get: (target, member, receiver) => {
        touched = true;
        return Reflect.get(target, member, receiver);
      }
    });
    const ledger = new ChainLedger(inner, DEPLOYMENT);
    const refused = await refusalOf(ledger.submitProven('acc_1', BYTES, reads(tx([call(OURS)]))));
    expect(refused.message).toMatch(/cannot write to it/);
    expect(saysNothingWasSent(refused)).toBe(true);
    expect(touched).toBe(false);
  });

  /* RED WHEN: a transaction that cannot be read is reported as an unknown outcome. */
  it('bytes that are not a transaction are nothing sent', async () => {
    const r = rig();
    const refused = await refusalOf(
      r.ledger.submitProven('acc_1', BYTES, async () => {
        throw new Error('not a transaction');
      })
    );
    expect(refused.message).toMatch(/not a transaction/);
    expect(saysNothingWasSent(refused)).toBe(true);
  });

  /*
   * AGAINST THE LEDGER'S OWN READER. RED WHEN: the default reader stops using
   * the proven, unbound markers, so bytes a device proved cannot be read.
   */
  it('the default reader refuses bytes that are not a proven transaction, as nothing sent', async () => {
    const r = rig();
    const refused = await refusalOf(r.ledger.submitProven('acc_1', BYTES));
    expect(refused).toBeInstanceOf(Error);
    expect(refused.message, 'the bytes were not read by the ledger at all').not.toMatch(
      /calls nothing|could not be read/
    );
    expect(saysNothingWasSent(refused)).toBe(true);
    expect(r.steps).toEqual(['paying for acc_1']);
  });
});

describe('a transaction the service is about to record as one particular call', () => {
  const at = (address: string, entryPoint: unknown) => ({ address, entryPoint });

  it('is exactly one call, to that circuit, whether the name arrives as text or as bytes', () => {
    /* RED WHEN: the one call it was sent as is refused. */
    expect(refusalUnlessOnlyACallTo(tx([at(OURS, 'propose')]), 'propose')).toBeNull();
    expect(refusalUnlessOnlyACallTo(tx([at(OURS, new TextEncoder().encode('approve'))]), 'approve')).toBeNull();
  });

  it('refuses another circuit, a second call anywhere, and a transaction that calls nothing', () => {
    /* RED WHEN: the record could say one call while the chain is handed another, or two. */
    for (const t of [
      tx([at(OURS, 'approve')]),
      tx([at(OURS, 'propose'), at(OURS, 'propose')]),
      tx([at(OURS, 'propose')], [at(OURS, 'cancel')]),
      tx([]),
      { intents: 'not a map' }
    ]) {
      expect(String(refusalUnlessOnlyACallTo(t, 'propose'))).toMatch(/not the one call to "propose"/);
    }
  });

  it('the door refuses it before anything is booked, as nothing sent, and passes the one call it was sent as', async () => {
    const r = rig();
    const refused = await refusalOf(
      r.ledger.submitProvenCall('acc_1', BYTES, 'propose', { read: reads(tx([at(OURS, 'approve')])) })
    );
    /* RED WHEN: the door pays for a call other than the one it is told this is. */
    expect(saysNothingWasSent(refused)).toBe(true);
    expect(r.steps).toEqual(['paying for acc_1']);
    const ref = await r.ledger.submitProvenCall('acc_1', BYTES, 'propose', { read: reads(tx([at(OURS, 'propose')])) });
    expect(ref.ref).toBe('ref-from-the-fee-payer');
    /* And the company's own contract is still the only one paid for. */
    const theirs = await refusalOf(
      r.ledger.submitProvenCall('acc_1', BYTES, 'propose', { read: reads(tx([at(THEIRS, 'propose')])) })
    );
    expect(String(theirs.message)).toMatch(/not this company's/);
  });
});
