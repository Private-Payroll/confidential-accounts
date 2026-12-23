/** What a deployment is told when it cannot write, and when it is short of one thing rather than all of them; the rule
 * is pure over five booleans, so its refusing branch is reached without funding a wallet. */
import { theCompiledAccount } from 'vaults-core/testing/account-providers-a-test-hands.js';
import { describe, expect, it } from 'vitest';

import {
  refusalForCapability,
  refusalForMissingWrite,
  WRITE_PARTS,
  type WriteCapability,
  type WritePart
} from './write-capability.js';

const COMPILED = await theCompiledAccount();

const all = (value: boolean): Record<WritePart, boolean> => ({
  maintenanceAuthority: value,
  circuits: value,
  customerWallet: value,
  feePayer: value,
  privateStateKey: value
});

const allBut = (missing: WritePart): Record<WritePart, boolean> => ({ ...all(true), [missing]: false });

const capable = (): WriteCapability => ({
  maintenanceAuthority: { kind: 'unmaintainable' },
  compiled: COMPILED,
  /* The members the write path calls, not empty objects: an empty object is what the rule must refuse. */
  customer: {
    coinPublicKey: () => 'not-a-secret: a test literal',
    encryptionPublicKey: () => 'not-a-secret: a test literal',
    balanceOwnLegs: async (tx) => tx,
    release: async () => undefined
  },
  sponsor: {
    addFeeAndFinalise: async (tx) => tx,
    submit: async () => ({ ref: 'tx', at: '' }),
    release: async () => undefined,
    payingFor: () => undefined,
    capacity: async () => ({ dust: 0n, night: 0n })
  },
  storagePassword: async () => 'not-a-secret: a test literal'
});

/* A capability as configuration may hand it at run time, which its type cannot describe: the rule's own reason to exist. */
const refusalForShape = (shape: unknown): string | null => {
  const said: unknown = Reflect.apply(refusalForCapability, undefined, [shape]);
  if (said !== null && typeof said !== 'string') throw new Error('the rule answered neither a sentence nor null');
  return said;
};

describe('a deployment is told which pieces of writing it has not got', () => {
  /** RED WHEN: the rule refuses when nothing is missing, so every refusal below would pass against a rule that always refuses. */
  it('says nothing at all when all five are there', () => {
    expect(refusalForMissingWrite(all(true))).toBeNull();
    expect(refusalForCapability(capable())).toBeNull();
  });

  /** RED WHEN: the capability is not consulted and absence is assumed either way. */
  it('a deployment with nothing wired refuses, and names all five', () => {
    const said = refusalForCapability(undefined);
    expect(said).not.toBeNull();
    expect(said).toContain('maintenance authority');
    expect(said).toContain('compiled contract');
    expect(said).toContain('balance the parts of a transaction the company itself owns');
    expect(said).toContain('pay the transaction fee');
    expect(said).toContain('private state store');
  });

  /** RED WHEN: the rule stops at the first missing piece, or reports a fixed sentence. */
  for (const part of WRITE_PARTS) {
    it(`short of ${part} alone, it says so and does not name the other four`, () => {
      const said = refusalForMissingWrite(allBut(part));
      expect(said, `${part} missing produced no refusal`).not.toBeNull();

      /* Exactly one cause, so the sentence has no list separator in it. */
      expect(said).not.toContain('; and ');

      /* And it is the right one: every other part's cause is absent. */
      for (const other of WRITE_PARTS) {
        if (other === part) continue;
        const othersOnly = refusalForMissingWrite(allBut(other))!;
        const causeOfOther = othersOnly.slice(
          othersOnly.indexOf('cannot write to it: '),
          othersOnly.indexOf('. Reading')
        );
        expect(said, `it named ${other} while ${part} was the missing one`).not.toContain(causeOfOther);
      }
    });
  }

  /** RED WHEN: two missing pieces produce one cause, or the same cause twice. */
  it('two missing pieces are both named, once each', () => {
    const said = refusalForMissingWrite({ ...all(true), circuits: false, feePayer: false })!;
    expect(said).toContain('; and ');
    expect(said).toContain('compiled contract');
    expect(said).toContain('pay the transaction fee');
    expect(said).not.toContain('maintenance authority');
  });

  /** RED WHEN: the reading half of the sentence is dropped, and a watcher cannot be told from a broken writer. */
  it('says what a deployment that cannot write can still do', () => {
    const said = refusalForCapability(undefined)!;
    expect(said).toContain('Reading an account, its balances and its open rounds works');
    expect(said).toContain('opening a company');
  });

  /** RED WHEN: a refusal names a file, a command or a variable; it may be read in a health route, not a terminal. */
  it('names states and never a thing to type', () => {
    for (const part of WRITE_PARTS) {
      const said = refusalForMissingWrite(allBut(part))!;
      expect(said, part).not.toMatch(/\.command|npm run|[A-Z]{3,}_[A-Z_]+/);
    }
  });

  /** RED WHEN: the object is trusted because it exists, though a partly configured deployment hands one with holes. */
  it('a capability missing a piece refuses for that piece', () => {
    expect(refusalForShape({ ...capable(), compiled: undefined })).toContain('compiled contract');
    expect(refusalForShape({ ...capable(), storagePassword: undefined })).toContain('private state store');

    /* The two with spend authority: an empty object is what a partly wired deployment hands. */
    expect(
      refusalForShape({ ...capable(), customer: {} }),
      'an empty object was accepted where the wallet goes'
    ).toContain('balance the parts of a transaction the company itself owns');
    expect(
      refusalForShape({ ...capable(), sponsor: {} }),
      'an empty object was accepted where the fee payer goes'
    ).toContain('pay the transaction fee');

    /* A wallet short of one member the write path calls is not a wallet either. */
    expect(
      refusalForShape({ ...capable(), customer: { coinPublicKey: () => '', encryptionPublicKey: () => '' } }),
      'a wallet that cannot balance was accepted'
    ).toContain('balance the parts of a transaction the company itself owns');
  });

  /** RED WHEN: `'release'` is dropped from either member list; booked coins are freed by nothing else. */
  it('a party that cannot release what it booked is refused', () => {
    const noRelease = {
      ...capable(),
      customer: { coinPublicKey: () => '', encryptionPublicKey: () => '', balanceOwnLegs: async () => ({}) }
    };
    expect(
      refusalForShape(noRelease),
      'a company wallet with no way to release its own booking was accepted'
    ).toContain('balance the parts of a transaction the company itself owns');

    const payerCannotRelease = {
      ...capable(),
      sponsor: {
        addFeeAndFinalise: async () => ({}),
        submit: async () => ({ ref: '', at: '' }),
        capacity: async () => ({ dust: 0n, night: 0n }),
        payingFor: () => undefined
      }
    };
    expect(
      refusalForShape(payerCannotRelease),
      'a fee payer with no way to release its own booking was accepted'
    ).toContain('pay the transaction fee');
  });

  /** RED WHEN: `'payingFor'` is dropped from the fee payer's list; whom a fee was for cannot be read back afterwards. */
  it('a fee payer that cannot be told whose transaction it is is refused', () => {
    const anonymous = {
      ...capable(),
      sponsor: {
        addFeeAndFinalise: async () => ({}),
        submit: async () => ({ ref: '', at: '' }),
        release: async () => undefined,
        capacity: async () => ({ dust: 0n, night: 0n })
      }
    };
    expect(refusalForShape(anonymous)).toContain('pay the transaction fee');
  });
});
