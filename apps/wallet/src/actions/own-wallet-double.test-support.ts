/* A person's own wallet, stood in for: it reads a call as the ledger reads it, pays its fee with one DUST spend and hands it to the chain. Also a reader's own wallet. */
import { DefaultForkSchedule } from '@midnightntwrk/wallet-sdk';
import { WalletError } from '@midnightntwrk/wallet-sdk/dust/v2';
import { Effect } from 'effect';
import { identityFromSecret } from 'midnight-identity/keys/derivation';
import { readAccountAddress, readCompanyLabel } from 'midnight-identity/profile/company-label';
import { joinCodeAnswerFor, writeJoinCode } from 'midnight-identity/profile/join-code';
import { type JoinCodeRequest, REQUEST_SCHEMA } from 'midnight-identity/profile/request';
import { of } from 'rxjs';
import {
  dustSpentOn,
  type Finished,
  finishedFrom,
  theFeeFor
} from 'vaults-core/testing/a-call-with-only-its-fee-added.test-support.js';
import {
  type Beside,
  callsIn,
  type Unproven
} from 'vaults-core/testing/a-transaction-the-ledger-built.test-support.js';
import { ACCOUNT_IN_A_TEST } from 'vaults-web-shared/testing/record-tree-double.js';
import { vi } from 'vitest';

import { fieldOf } from '../chain/fields-read-off-unknown-values.js';
import type { OwnWalletFacade } from '../chain/paid-from-own-dust.js';
import type { OwnWalletDoors } from '../chain/sent-straight-to-the-chain.js';
import { ownJoinKeysOf } from '../screens/join-code-reader-key.js';

const FACADE_CALLS = [
  'state',
  'adoptTransaction',
  'estimateTransactionFee',
  'balanceFinalizedTransaction',
  'signRecipe',
  'finalizeRecipe',
  'submitTransaction',
  'revert'
];

/** A fake facade, held to having every call a fee payment makes and a DUST part. */
export const facadeOf = (fake: Record<string, unknown>): OwnWalletFacade => {
  const hasEveryCall = (x: Record<string, unknown>): x is Record<string, unknown> & OwnWalletFacade =>
    FACADE_CALLS.every((k) => typeof x[k] === 'function') && typeof x.dust === 'object';
  if (!hasEveryCall(fake)) throw new Error('the fake facade lacks a call a fee payment makes');
  return fake;
};

/** The words each transaction a wallet read was written as, by the names the chain knows it by. */
const wordsOf = new Map<string, string>();
const namesOf = (tx: { identifiers(): readonly string[] }): string => tx.identifiers().join(',');

/**
 * A proven call as the ledger reads it: the one call its words name, by its circuit or its order's, to `account`, moving
 * nothing, unless `over` sends it elsewhere or adds to it; the ledger's own transaction, the same one each time it is read.
 */
const callReader = (
  account: string,
  over: CallOver = {},
  reads: NonNullable<Over['reads']> = () => null
): ((raw: string) => Unproven) => {
  const read = new Map<string, Unproven>();
  return (raw) => {
    const known = read.get(raw);
    if (known !== undefined) return known;
    const own = reads(raw);
    if (own !== null) {
      read.set(raw, own);
      wordsOf.set(namesOf(own), raw);
      return own;
    }
    const t: unknown = JSON.parse(Buffer.from(raw, 'base64').toString());
    const circuit = fieldOf(t, 'circuit') ?? fieldOf(fieldOf(t, 'order'), 'circuit');
    if (typeof circuit !== 'string') throw new Error('the call names no circuit');
    const tx = callsIn([[over.to ?? account, circuit]], over.beside);
    read.set(raw, tx);
    wordsOf.set(namesOf(tx), raw);
    return tx;
  };
};

/** Where a test sends the call instead of the company's account, and what it adds beside the call. */
export interface CallOver {
  readonly to?: string;
  readonly beside?: Beside;
}

/** What a test changes of the wallet and the company it sends for; `approvals` and `carryFails` are the company's. */
export interface Over {
  call?: CallOver;
  /** A call of the test's own shape read first; null for one read as the call its words name. */
  reads?: (raw: string) => Unproven | null;
  adds?: Beside;
  noDust?: boolean;
  noPayer?: boolean;
  /** Where the names of each call sent are kept, for a chain that shows it. */
  landed?: Set<string>;
  approvals?: number;
  carryFails?: boolean;
  account?: string;
}
/** The chain a wallet's send reaches: it takes the call's bytes, as the wallet hands them over. */
export interface TakesCalls {
  readonly takes: (tx: string) => unknown;
}
/** The person's own wallet: pays each call's fee with one DUST spend and hands it to the chain; `adds` is anything more it would add. */
export const ownWalletOver = (chain: TakesCalls, log: string[], o: Over = {}): OwnWalletDoors => {
  const callRead = callReader(o.account ?? ACCOUNT_IN_A_TEST, o.call, o.reads);
  return {
    ledger: async () => ({
      Transaction: {
        deserialize: (_s: 'signature', _p: 'proof', _b: 'pre-binding', raw: Uint8Array) =>
          callRead(Buffer.from(raw).toString('base64'))
      }
    }),
    signSegment: () => vi.fn<ReturnType<OwnWalletDoors['signSegment']>>(),
    facade: async () =>
      facadeOf({
        dust: {
          state: {
            subscribe: (w: {
              next: (s: { progress: { isConnected: boolean; isStrictlyComplete(): boolean } }) => void;
            }) => {
              w.next({ progress: { isConnected: true, isStrictlyComplete: () => true } });
              return { unsubscribe: () => undefined };
            }
          }
        },
        state: () => of({ activeProtocolVersion: DefaultForkSchedule.v9 }),
        /* A handle the facade adopts carries the finished call its bytes are, read as the ledger reads them. */
        adoptTransaction: (raw: Uint8Array) => finishedFrom(raw),
        estimateTransactionFee: async (call: Finished) => dustSpentOn(call),
        balanceFinalizedTransaction: async (call: Finished, options: { tokenKindsToBalance?: 'all' | string[] }) => {
          /* The DUST wallet's own refusal, failed through Effect and handed to a promise as the facade hands it on. */
          if (o.noDust === true)
            await Effect.runPromise(
              Effect.fail(new WalletError.InsufficientFundsError({ message: 'Insufficient funds', tokenType: 'dust' }))
            );
          const kinds = options.tokenKindsToBalance;
          log.push(`fee in ${kinds === undefined || kinds === 'all' ? 'dust,shielded,unshielded' : kinds.join(',')}`);
          return {
            originalTransaction: call,
            balancingTransaction: o.adds === undefined ? theFeeFor(call) : callsIn([], o.adds)
          };
        },
        signRecipe: async (r: never) => r,
        finalizeRecipe: async (r: never) => r,
        submitTransaction: async (r: { readonly originalTransaction: Finished }) => {
          const raw = wordsOf.get(namesOf(r.originalTransaction));
          if (raw === undefined) throw new Error('the wallet sent a call it never read');
          log.push('own wallet sent');
          await chain.takes(raw);
          for (const id of r.originalTransaction.identifiers()) o.landed?.add(id);
        },
        revert: async () => {
          log.push('fee undone');
        }
      })
  };
};

/** The code a reader's own wallet, made from the secret `fill` repeats, signs for `person` when the company asks for it from `origin`. */
export const readerCodeFrom = (
  fill: number,
  ask: { readonly company: string; readonly account: string; readonly person: string; readonly origin: string }
): string => {
  const identity = identityFromSecret(new Uint8Array(32).fill(fill));
  const company = readCompanyLabel(ask.company);
  const account = readAccountAddress(ask.account);
  if (company === null || account === null) throw new Error('the ask names no company label or account address');
  const request: JoinCodeRequest = {
    schema: REQUEST_SCHEMA,
    purpose: 'a reader code',
    nonce: 'n',
    expiresAt: 0,
    kind: 'join-code',
    company,
    account,
    person: ask.person,
    parts: { kind: 'reader' },
    requester: { origin: ask.origin, name: 'Payroll', rdns: 'example.payroll' }
  };
  return writeJoinCode(joinCodeAnswerFor(identity, request, [], null, ownJoinKeysOf(identity, request).ownReaderKey));
};
