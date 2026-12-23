import { type Bindingish, Intent, type Proofish, type SignatureEnabled, Transaction } from '@midnightntwrk/ledger-v9';
import { NothingWasSent, saysNothingWasSent } from 'vaults-core/core/jobs.js';
import { FeeRefused } from 'vaults-core/midnight/fee-ceiling.js';
import { refusedAtTheDoor } from 'vaults-core/midnight/fee-payer-stand-ins.test-support.js';
import type { FeeSponsor } from 'vaults-core/midnight/ledger.js';
import { feeAnswerCodeOf, FeeNotPaid, NetworkRefused, WalletFeeSponsor } from 'vaults-core/midnight/sponsor.js';
import { callsIn } from 'vaults-core/testing/a-transaction-the-ledger-built.test-support.js';
import { readFinishedTransaction, readProvenTransaction } from 'vaults-core/wiring/proven-submission.js';
import { describe, expect, it } from 'vitest';

import { aLaneThrough, aWalletTheFeePayerDrives } from '../server/company-vaults.test-support.js';
import { vaultTransactionReader } from './chain.js';

/* `ChainLedger.sendVault`: a transaction a device built for a vault, paid for by the fee payer alone, in the one lane. */

const VAULT = 'cc'.repeat(32);
const aStart = () => callsIn([[VAULT, 'start']]);

/** Whether the fee payer was handed a bound transaction; a pre-binding one does not read as bound. */
const isBound = (tx: Transaction<SignatureEnabled, Proofish, Bindingish>): boolean => {
  try {
    Transaction.deserialize('signature', 'pre-proof', 'binding', tx.serialize());
    return true;
  } catch {
    return false; /* its bytes carry the pre-binding marker */
  }
};

const setUp = (payer: Partial<FeeSponsor> = {}) => {
  const log: string[] = [];
  const sponsor: FeeSponsor = {
    addFeeAndFinalise: async (tx: Transaction<SignatureEnabled, Proofish, Bindingish>) => {
      log.push(`fee bound=${isBound(tx)}`);
      return { transactionHash: () => 'h1' };
    },
    submit: async () => {
      log.push('submit');
      return { ref: 'ref-1', at: 'now' };
    },
    release: async () => {
      log.push('release');
    },
    payingFor: (id: string) => {
      log.push(`paying for ${id}`);
    },
    capacity: async () => ({ dust: 1n, night: 1n }),
    ...payer
  };
  const ledger = aLaneThrough(sponsor, {
    coinPublicKey: () => '',
    encryptionPublicKey: () => '',
    release: async () => undefined,
    balanceOwnLegs: () => {
      log.push('THE COMPANY SIDE WAS ASKED');
      return Promise.reject(new Error('the company side was asked'));
    }
  });
  return { ledger, log, unbound: aStart };
};

describe('A VAULT TRANSACTION A DEVICE SENT', () => {
  it('moving nothing: read, checked, BOUND HERE, paid for by the fee payer alone, and sent - with its hash', async () => {
    const { ledger, log, unbound } = setUp();
    const sent = await ledger.sendVault(
      'acc_1',
      'deploying a vault',
      'proven-moving-nothing',
      new Uint8Array([1]),
      () => null,
      async () => unbound()
    );
    expect(sent).toEqual({ ref: 'ref-1', at: 'now', transactionHash: 'h1' });
    expect(log).toEqual(['paying for acc_1', 'fee bound=true', 'submit']);
  });

  it("moving only the vault's own coins: read, checked, BOUND HERE, and paid for by the fee payer alone", async () => {
    /* RED WHEN: only 'proven-moving-nothing' is bound here - a payment out then reaches the fee payer unbound. */
    const { ledger, log, unbound } = setUp();
    const sent = await ledger.sendVault(
      'acc_1',
      'a private payment out of a vault',
      'proven-moving-the-vaults-own-coins',
      new Uint8Array([1]),
      () => null,
      async () => unbound()
    );
    expect(sent).toEqual({ ref: 'ref-1', at: 'now', transactionHash: 'h1' });
    expect(log).toEqual(['paying for acc_1', 'fee bound=true', 'submit']);
    expect(log).not.toContain('THE COMPANY SIDE WAS ASKED');
  });

  it('finished by the depositor: already bound, so it is handed to the fee payer as it came', async () => {
    const { ledger, log } = setUp();
    await ledger.sendVault(
      'acc_1',
      'a deposit',
      'finished-by-the-depositor',
      new Uint8Array([1]),
      () => null,
      async () => aStart().bind()
    );
    expect(log).toEqual(['paying for acc_1', 'fee bound=true', 'submit']);
    expect(log).not.toContain('THE COMPANY SIDE WAS ASKED');
  });

  it('A REFUSAL, A TRANSACTION THAT CANNOT BE READ, OR A FEE THAT FAILS: NOTHING WAS SENT, AND IT SAYS SO', async () => {
    const refused = setUp();
    const e1 = await refused.ledger
      .sendVault(
        'acc_1',
        'x',
        'proven-moving-nothing',
        new Uint8Array([1]),
        () => 'not this. Nothing was sent.',
        async () => refused.unbound()
      )
      .catch((e) => e);
    expect(saysNothingWasSent(e1)).toBe(true);
    expect(e1.message).toBe('not this. Nothing was sent.');
    expect(refused.log).toEqual(['paying for acc_1']);

    const unreadable = setUp();
    const e2 = await unreadable.ledger
      .sendVault(
        'acc_1',
        'a deposit',
        'finished-by-the-depositor',
        new Uint8Array([1]),
        () => null,
        async () => {
          throw new Error('garbage');
        }
      )
      .catch((e) => e);
    expect(saysNothingWasSent(e2)).toBe(true);
    expect(unreadable.log).not.toContain('submit');

    const noFee = setUp({
      addFeeAndFinalise: async () => {
        throw new Error('over the ceiling');
      }
    });
    const e3 = await noFee.ledger
      .sendVault(
        'acc_1',
        'x',
        'proven-moving-nothing',
        new Uint8Array([1]),
        () => null,
        async () => noFee.unbound()
      )
      .catch((e) => e);
    expect(saysNothingWasSent(e3)).toBe(true);
    expect(e3.message).toMatch(/over the ceiling/);
  });

  it('A SUBMISSION THAT FAILS MAY HAVE LANDED, AND IS NOT MARKED AS NOTHING SENT', async () => {
    const { ledger, unbound } = setUp({
      submit: async () => {
        throw new Error('the node did not answer');
      }
    });
    const e = await ledger
      .sendVault(
        'acc_1',
        'x',
        'proven-moving-nothing',
        new Uint8Array([1]),
        () => null,
        async () => unbound()
      )
      .catch((err) => err);
    expect(e.message).toBe('the node did not answer');
    expect(saysNothingWasSent(e)).toBe(false);
  });

  /*
   * RED WHEN: a fee the fee payer refused reaches the person without the code that says the fee was not paid.
   */
  it('a fee that was not paid says so with its code, whatever stopped it, and nothing is sent', async () => {
    const ceiling = setUp({
      addFeeAndFinalise: async () => {
        throw new NothingWasSent('over the ceiling');
      }
    });
    const e1 = await ceiling.ledger
      .sendVault(
        'acc_1',
        'x',
        'proven-moving-nothing',
        new Uint8Array([1]),
        () => null,
        async () => ceiling.unbound()
      )
      .catch((e) => e);
    expect(feeAnswerCodeOf(e1)).toBe('fee-not-paid');
    expect(e1.message).toBe('over the ceiling');
    expect(ceiling.log).not.toContain('submit');

    const behind = setUp({
      addFeeAndFinalise: async () => {
        throw new FeeNotPaid('the view is behind');
      }
    });
    const e2 = await behind.ledger
      .sendVault(
        'acc_1',
        'x',
        'proven-moving-nothing',
        new Uint8Array([1]),
        () => null,
        async () => behind.unbound()
      )
      .catch((e) => e);
    expect(feeAnswerCodeOf(e2)).toBe('fee-not-paid');
    expect(e2.message).toBe('the view is behind');
  });

  /*
   * RED WHEN: an error that leaves sendVault, before or after the send began, carries the node address with its query,
   * which is the network's project token, into the sentence the page is shown; or is wrapped so its class or code is lost.
   */
  it('shows no project token of a node address in any error that leaves it, and keeps its class, its mark and its code', async () => {
    const SECRET = 'SECRET123';
    const at = `could not reach wss://node.example.org/ws?project_id=${SECRET} in time`;
    const shown = 'could not reach wss://node.example.org/ws in time';
    const run = async (payer: Partial<FeeSponsor>) => {
      const { ledger, unbound } = setUp(payer);
      return ledger
        .sendVault(
          'acc_1',
          'x',
          'proven-moving-nothing',
          new Uint8Array([1]),
          () => null,
          async () => unbound()
        )
        .catch((e) => e);
    };
    const refused = new FeeNotPaid(at);
    const before = await run({
      addFeeAndFinalise: async () => {
        throw refused;
      }
    });
    expect(before.message).toBe(shown);
    expect(before).toBe(refused);
    expect(before).toBeInstanceOf(FeeNotPaid);
    expect(saysNothingWasSent(before)).toBe(true);
    expect(feeAnswerCodeOf(before)).toBe('fee-not-paid');

    const plainBefore = await run({
      addFeeAndFinalise: async () => {
        throw new Error(at);
      }
    });
    expect(plainBefore.message).toBe(shown);
    expect(saysNothingWasSent(plainBefore)).toBe(true);

    const door = await run({
      submit: async () => {
        throw new NetworkRefused(at);
      }
    });
    expect(door.message).toBe(shown);
    expect(door).toBeInstanceOf(NetworkRefused);
    expect(feeAnswerCodeOf(door)).toBe('network-refused');

    const after = new Error(at);
    const sending = await run({
      submit: async () => {
        throw after;
      }
    });
    expect(sending).toBe(after);
    expect(sending.message).toBe(shown);
    expect(saysNothingWasSent(sending)).toBe(false);
  });

  /*
   * RED WHEN: an error whose message cannot be written (frozen, or a getter only) throws a TypeError out of sendVault, so a refusal
   * that said nothing was sent, with its code, reaches the page as an error that may have landed.
   */
  it('an error whose message cannot be rewritten leaves as it is, with its mark and its code', async () => {
    const frozen = Object.freeze(new FeeNotPaid('could not reach wss://node.example.org/ws?project_id=SECRET123'));
    const getter = Object.defineProperty(new NetworkRefused('x'), 'message', {
      get: () => 'refused',
      configurable: false
    });
    for (const [e, code] of [
      [frozen, 'fee-not-paid'],
      [getter, 'network-refused']
    ] as const) {
      const { ledger, unbound } = setUp({
        addFeeAndFinalise: async () => {
          throw e;
        }
      });
      const left = await ledger
        .sendVault(
          'acc_1',
          'x',
          'proven-moving-nothing',
          new Uint8Array([1]),
          () => null,
          async () => unbound()
        )
        .catch((err) => err);
      expect(left).toBe(e);
      expect(left).not.toBeInstanceOf(TypeError);
      expect(saysNothingWasSent(left)).toBe(true);
      expect(feeAnswerCodeOf(left)).toBe(code);
    }
  });

  /*
   * RED WHEN: a fee added for a transaction the depositor sends itself fails with the node address and its query,
   * which is the network's project token, in the sentence the page is shown; or the error is wrapped and its class or code lost.
   */
  it('a fee added for a transaction the depositor sends shows no project token, and keeps its class, mark and code', async () => {
    const at = 'could not reach wss://node.example.org/ws?project_id=SECRET123 in time';
    const shown = 'could not reach wss://node.example.org/ws in time';
    const run = async (e: Error) => {
      const { ledger, unbound } = setUp({
        addFeeAndFinalise: async () => {
          throw e;
        }
      });
      return ledger
        .feeAddedTo(
          'acc_1',
          'x',
          'proven-moving-nothing',
          new Uint8Array([1]),
          () => null,
          async () => unbound()
        )
        .catch((err) => err);
    };
    const refused = new FeeNotPaid(at);
    const kept = await run(refused);
    expect(kept).toBe(refused);
    expect(kept.message).toBe(shown);
    expect(saysNothingWasSent(kept)).toBe(true);
    expect(feeAnswerCodeOf(kept)).toBe('fee-not-paid');
    const plain = await run(new Error(at));
    expect(plain.message).toBe(shown);
    expect(saysNothingWasSent(plain)).toBe(true);
  });

  /*
   * RED WHEN: a transaction the node refused at its door is reported as one that may have landed.
   */
  it('a submission the node refused at its door is nothing sent, with its code', async () => {
    const { ledger, unbound } = setUp({
      submit: async () => {
        throw new NetworkRefused('refused at the door');
      }
    });
    const e = await ledger
      .sendVault(
        'acc_1',
        'x',
        'proven-moving-nothing',
        new Uint8Array([1]),
        () => null,
        async () => unbound()
      )
      .catch((err) => err);
    expect(saysNothingWasSent(e)).toBe(true);
    expect(feeAnswerCodeOf(e)).toBe('network-refused');
  });

  /*
   * RED WHEN: the page is handed the hash of a transaction that was refused, instead of the one the fee payer sent again.
   */
  it('when the fee payer sent the transaction again with a fresh proof, the hash returned is the one it sent', async () => {
    const { ledger, unbound } = setUp({
      submit: async () => ({ ref: 'ref-2', at: 'later', transactionHash: 'h-again' })
    });
    const sent = await ledger.sendVault(
      'acc_1',
      'x',
      'proven-moving-nothing',
      new Uint8Array([1]),
      () => null,
      async () => unbound()
    );
    expect(sent).toEqual({ ref: 'ref-2', at: 'later', transactionHash: 'h-again' });
  });

  /*
   * RED WHEN: a fee over the ceiling is given the code that tells the person to try again, though every try is refused.
   */
  it('a fee over the ceiling keeps its own words and carries no code', async () => {
    const dear = setUp({
      addFeeAndFinalise: async () => {
        throw new FeeRefused('this transaction would spend more DUST than one may');
      }
    });
    const e = await dear.ledger
      .sendVault(
        'acc_1',
        'x',
        'proven-moving-nothing',
        new Uint8Array([1]),
        () => null,
        async () => dear.unbound()
      )
      .catch((err) => err);
    expect(saysNothingWasSent(e)).toBe(true);
    expect(e).toBeInstanceOf(FeeRefused);
    expect(feeAnswerCodeOf(e)).toBeNull();
  });

  /*
   * RED WHEN: after the node refused the spend proof, a second balance that cannot be made reaches the route as a
   * submission that may have landed.
   */
  it('a refused spend proof whose fee cannot be balanced again is nothing sent, through the real fee payer', async () => {
    const refusal = await refusedAtTheDoor(1010, 'Custom error: 170');
    let balanced = 0;
    const payer = new WalletFeeSponsor(
      aWalletTheFeePayerDrives({
        balance: (tx) => {
          balanced += 1;
          return balanced > 1 ? Promise.reject(new Error('could not balance dust')) : Promise.resolve({ tx });
        },
        handIn: () => Promise.reject(refusal)
      }),
      { perTransaction: 1_000n }
    );
    const { unbound } = setUp();
    const ledger = aLaneThrough(payer);
    const e = await ledger
      .sendVault(
        'acc_1',
        'x',
        'proven-moving-nothing',
        new Uint8Array([1]),
        () => null,
        async () => unbound()
      )
      .catch((err) => err);
    expect(balanced).toBe(2);
    expect(saysNothingWasSent(e)).toBe(true);
    expect(feeAnswerCodeOf(e)).toBe('fee-not-paid');
  });

  it('a transaction with no hash is still sent, and says it has none', async () => {
    const { ledger } = setUp({ addFeeAndFinalise: async (tx: unknown) => tx });
    const sent = await ledger.sendVault(
      'acc_1',
      'x',
      'finished-by-the-depositor',
      new Uint8Array([1]),
      () => null,
      async () => aStart().bind()
    );
    expect(sent.transactionHash).toBeNull();
  });

  it('a deployment that cannot write sends nothing, and says so', async () => {
    const ledger = aLaneThrough(undefined);
    let read = false;
    const e = await ledger
      .sendVault(
        'acc_1',
        'deploying a vault',
        'proven-moving-nothing',
        new Uint8Array([1]),
        () => null,
        async () => {
          read = true;
          return aStart();
        }
      )
      .catch((err) => err);
    expect(saysNothingWasSent(e)).toBe(true);
    expect(read).toBe(false);
  });
});

describe('THE SERVICE READS ONLY PROVEN TRANSACTIONS', () => {
  it("reads what a depositor's wallet finished as finished, and everything else a device sends as proven", () => {
    /* RED WHEN: a payment out is read as finished - it arrives proven and unbound, and would not be read at all. */
    expect(vaultTransactionReader('finished-by-the-depositor')).toBe(readFinishedTransaction);
    expect(vaultTransactionReader('proven-moving-nothing')).toBe(readProvenTransaction);
    expect(vaultTransactionReader('proven-moving-the-vaults-own-coins')).toBe(readProvenTransaction);
  });

  it('refuses an unproven deposit, which would carry its coin in the material its proof is made from', async () => {
    const unproven = Transaction.fromParts(
      'undeployed',
      undefined,
      undefined,
      Intent.new(new Date(Date.now() + 60_000))
    );
    await expect(readProvenTransaction(unproven.serialize())).rejects.toThrow();
    await expect(readFinishedTransaction(unproven.bind().serialize())).rejects.toThrow();
  });
});
