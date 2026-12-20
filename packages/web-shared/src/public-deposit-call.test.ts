import { describe, expect, it } from 'vitest';

import { PUBLIC_DEPOSIT_ENTRY, publicTakesOfTranscript, readPublicDepositCall } from './public-deposit-call.js';

const VAULT = 'ab'.repeat(32);
const TOKEN = 'cd'.repeat(32);

const effects = (inputs: Map<unknown, unknown>) => ({
  claimedNullifiers: [],
  claimedShieldedReceives: [],
  claimedShieldedSpends: [],
  claimedContractCalls: [],
  shieldedMints: new Map(),
  unshieldedMints: new Map(),
  unshieldedOutputs: new Map(),
  claimedUnshieldedSpends: new Map(),
  unshieldedInputs: inputs
});
const taking = (token: string, value: bigint) =>
  new Map<unknown, unknown>([[{ tag: 'unshielded', raw: token }, value]]);
const deposit = (address: string, inputs: Map<unknown, unknown>, entryPoint: unknown = PUBLIC_DEPOSIT_ENTRY) => ({
  address,
  entryPoint,
  guaranteedTranscript: { effects: effects(inputs) },
  fallibleTranscript: undefined
});

describe('A PUBLIC DEPOSIT CALL IS READ FROM ITS OWN DECLARED EFFECTS', () => {
  it('reads the token and amount of a call whose vault and token are written in capitals or with a prefix', () => {
    /* RED WHEN: a vault address or a token spelled another way is taken for another vault or another token. */
    const call = deposit(`0x${VAULT.toUpperCase()}`, taking(TOKEN.toUpperCase(), 5n));
    expect(readPublicDepositCall(call, VAULT)).toEqual({ colour: TOKEN, amount: 5n });
  });

  it('reads the entry point whether it is a name or its bytes', () => {
    /* RED WHEN: a call naming its circuit in bytes is refused as another circuit. */
    const call = deposit(VAULT, taking(TOKEN, 5n), new TextEncoder().encode(PUBLIC_DEPOSIT_ENTRY));
    expect(readPublicDepositCall(call, VAULT)).toEqual({ colour: TOKEN, amount: 5n });
  });

  it('refuses a call to another vault, and a call that takes in no positive amount of one token', () => {
    /* RED WHEN: a call into another vault, or one taking in nothing or two tokens, is read as this vault's deposit. */
    expect(readPublicDepositCall(deposit('ee'.repeat(32), taking(TOKEN, 5n)), VAULT)).toEqual({
      refused: 'not-the-call'
    });
    expect(readPublicDepositCall(deposit(VAULT, taking(TOKEN, 0n)), VAULT)).toEqual({ refused: 'not-one-token' });
    const two = new Map([...taking(TOKEN, 5n), ...taking('ef'.repeat(32), 5n)]);
    expect(readPublicDepositCall(deposit(VAULT, two), VAULT)).toEqual({ refused: 'not-one-token' });
  });

  it('says a transcript whose effects carry no readable list is unread, and one taking in a private coin is not public', () => {
    /* RED WHEN: a transcript with nothing readable is taken for one that takes in nothing. */
    expect(publicTakesOfTranscript({ effects: {} })).toBe('unread');
    expect(publicTakesOfTranscript(null)).toBe('unread');
    const shielded = new Map<unknown, unknown>([[{ tag: 'shielded', raw: TOKEN }, 5n]]);
    expect(publicTakesOfTranscript({ effects: { unshieldedInputs: shielded } })).toBe('not-public');
  });
});
