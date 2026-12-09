/* A person's own wallet, stood in for: it reads a call as the ledger reads it, pays its fee with one DUST spend and hands it to the chain. Also a reader's own wallet. */
import { DefaultForkSchedule } from '@midnightntwrk/wallet-sdk';
import { WalletError } from '@midnightntwrk/wallet-sdk/dust/v2';
import { Effect } from 'effect';
import { identityFromSecret } from 'midnight-identity/keys/derivation';
import { readAccountAddress, readCompanyLabel } from 'midnight-identity/profile/company-label';
import { joinCodeAnswerFor, writeJoinCode } from 'midnight-identity/profile/join-code';
import { type JoinCodeRequest, REQUEST_SCHEMA } from 'midnight-identity/profile/request';
import { of } from 'rxjs';
import { vi } from 'vitest';

import { ACCOUNT_IN_A_TEST } from '../../../../src/testing/record-tree-double.js';
import { fieldOf } from '../chain/fields-read-off-unknown-values.js';
import { ownJoinKeysOf } from '../screens/join-code-reader-key.js';
import type { OwnWalletDoors, OwnWalletFacade } from './recovery.js';

const FACADE_CALLS = [
  'state',
  'adoptTransaction',
  'balanceUnboundTransaction',
  'signRecipe',
  'finalizeRecipe',
  'submitTransaction',
  'revert'
];

/** A fake facade, held to having every call a fee payment makes and a DUST part. */
const facadeOf = (fake: Record<string, unknown>): OwnWalletFacade => {
  const hasEveryCall = (x: Record<string, unknown>): x is Record<string, unknown> & OwnWalletFacade =>
    FACADE_CALLS.every((k) => typeof x[k] === 'function') && typeof x.dust === 'object';
  if (!hasEveryCall(fake)) throw new Error('the fake facade lacks a call a fee payment makes');
  return fake;
};

/** One intent as the ledger shapes it: every field the checks read is there, set only where `over` sets it. */
export const intentOf = (actions: readonly unknown[], over: Record<string, unknown> = {}) => ({
  actions,
  guaranteedUnshieldedOffer: undefined,
  fallibleUnshieldedOffer: undefined,
  dustActions: undefined,
  ...over
});
/**
 * A proven call as the ledger reads it: the one call its words name, by its circuit or its order's, to `account`, moving
 * nothing, unless `over` adds to it.
 */
const callRead = (raw: string, account: string, over: Record<string, unknown> = {}) => {
  const t: unknown = JSON.parse(Buffer.from(raw, 'base64').toString());
  const circuit = fieldOf(t, 'circuit') ?? fieldOf(fieldOf(t, 'order'), 'circuit');
  return {
    raw,
    guaranteedOffer: undefined,
    fallibleOffer: undefined,
    intents: new Map([[1, intentOf([{ address: account, entryPoint: circuit }])]]),
    imbalances: () => new Map(),
    ...over
  };
};

/** What a test changes of the wallet and the company it sends for; `approvals` and `carryFails` are the company's. */
export interface Over {
  call?: Record<string, unknown>;
  adds?: Record<string, unknown>;
  noDust?: boolean;
  approvals?: number;
  carryFails?: boolean;
  account?: string;
}
/** The chain a wallet's send reaches: it takes the call's bytes, as the wallet hands them over. */
export interface TakesCalls {
  readonly takes: (tx: string) => unknown;
}
/** The person's own wallet: pays each call's fee with one DUST spend and hands it to the chain; `adds` is anything more it would add. */
export const ownWalletOver = (chain: TakesCalls, log: string[], o: Over = {}): OwnWalletDoors => ({
  ledger: async () => ({
    Transaction: {
      deserialize: (_s: 'signature', _p: 'proof', _b: 'pre-binding', raw: Uint8Array) =>
        callRead(Buffer.from(raw).toString('base64'), o.account ?? ACCOUNT_IN_A_TEST, o.call)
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
      /* A handle the facade adopts carries the call its bytes are, read as the ledger reads them. */
      adoptTransaction: (raw: Uint8Array) =>
        callRead(Buffer.from(raw).toString('base64'), o.account ?? ACCOUNT_IN_A_TEST, o.call),
      balanceUnboundTransaction: async (call: never, options: { tokenKindsToBalance?: 'all' | string[] }) => {
        /* The DUST wallet's own refusal, failed through Effect and handed to a promise as the facade hands it on. */
        if (o.noDust === true)
          await Effect.runPromise(
            Effect.fail(new WalletError.InsufficientFundsError({ message: 'Insufficient funds', tokenType: 'dust' }))
          );
        const kinds = options.tokenKindsToBalance;
        log.push(`fee in ${kinds === undefined || kinds === 'all' ? 'dust,shielded,unshielded' : kinds.join(',')}`);
        return {
          baseTransaction: call,
          balancingTransaction: {
            guaranteedOffer: undefined,
            fallibleOffer: undefined,
            intents: new Map([[1, intentOf([], { dustActions: { spends: [1], registrations: [] } })]]),
            ...o.adds
          }
        };
      },
      signRecipe: async (r: never) => r,
      finalizeRecipe: async (r: never) => r,
      submitTransaction: async (r: never) => {
        const raw = String(fieldOf(fieldOf(r, 'baseTransaction'), 'raw'));
        log.push('own wallet sent');
        await chain.takes(raw);
      },
      revert: async () => {
        log.push('fee undone');
      }
    })
});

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
