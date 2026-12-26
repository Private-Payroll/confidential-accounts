/**
 * A transaction a person's device proved is paid for only if it calls the company's own contract and moves no coins,
 * and only as the one call it is said to be.
 */
import * as L from '@midnightntwrk/ledger-v9';
import {
  aCoinMadeAndSpent,
  aCoinPaid,
  aCoinToAPerson,
  aProvenPut,
  aPublicCoinSpent,
  aPublicCoinToAPerson,
  type Beside,
  type Call,
  callsIn,
  noIntent
} from 'vaults-core/testing/a-transaction-the-ledger-built.test-support.js';
import { refusalForProven, refusalUnlessOnlyACallTo } from 'vaults-core/wiring/proven-submission.js';
import { describe, expect, it } from 'vitest';

const PROVEN = aProvenPut();
const [PUT] = [...(PROVEN.intents?.values() ?? [])].flatMap((intent) => intent.actions);
if (PUT === undefined || !('entryPoint' in PUT)) throw new Error('the recorded fixture is not one call');
const OURS = PUT.address;
const THEIRS = 'bb'.repeat(32);
const approving = (address: string): Call => [address, 'approve'];
const UPDATE = new L.MaintenanceUpdate(
  OURS,
  [new L.VerifierKeyRemove('approve', new L.ContractOperationVersion('v3'))],
  0n
);

describe('what a proven transaction may do before it is paid for', () => {
  /* RED WHEN: the rule refuses a transaction that only calls the company's own contract. */
  it("calls to the company's own contract are paid for, however the address is spelled", () => {
    expect(refusalForProven(callsIn([approving(OURS)]), OURS)).toBeNull();
    expect(refusalForProven(callsIn([approving(OURS)], { secondIntent: true }), `0x${OURS.toUpperCase()}`)).toBeNull();
    expect(refusalForProven(PROVEN, OURS)).toBeNull();
  });

  /* RED WHEN: the address comparison is removed, so we pay for calls into anybody's contract. */
  it('a call to another contract is refused, even beside one to ours', () => {
    expect(String(refusalForProven(callsIn([approving(OURS), approving(THEIRS)]), OURS))).toMatch(/not this company's/);
    const later = callsIn([approving(OURS)], { secondIntent: [approving(THEIRS)] });
    expect(String(refusalForProven(later, OURS))).toMatch(/not this company's/);
  });

  /* RED WHEN: an action that is not a call - a deploy, a maintenance update - is let through. */
  it('anything that is not a call is refused', () => {
    for (const t of [
      callsIn([approving(OURS)], { deploy: true }),
      callsIn([], { deploy: true }),
      callsIn([approving(OURS)], { update: UPDATE })
    ]) {
      expect(String(refusalForProven(t, OURS))).toMatch(/something other than call/);
    }
  });

  /* The company's wallet balances whatever it is handed, so a transaction moving coins of its own has the company pay.
   * RED WHEN: any one of the places a transaction can move coins is not read. */
  it('a transaction that moves any coins is refused, wherever it moves them', () => {
    const cases: [string, Beside][] = [
      ['a shielded guaranteed offer', { guaranteedOffer: aCoinToAPerson() }],
      ['a shielded fallible offer', { fallibleOffer: aCoinPaid(1n, undefined, 1) }],
      ['an unshielded guaranteed offer', { guaranteedUnshieldedOffer: aPublicCoinToAPerson() }],
      ['an unshielded fallible offer', { fallibleUnshieldedOffer: aPublicCoinSpent() }],
      ['a DUST registration', { dustRegistered: true }],
      ['a transient', { guaranteedOffer: aCoinMadeAndSpent(OURS) }]
    ];
    for (const [what, beside] of cases) {
      expect(String(refusalForProven(callsIn([approving(OURS)], beside), OURS)), what).toMatch(/moves coins/);
    }
    /* The positive control: offers that are present and move nothing are not a reason to refuse. */
    expect(refusalForProven(callsIn([approving(OURS)], { nothingMoved: true }), OURS)).toBeNull();
  });

  /* RED WHEN: a transaction with nothing in it is paid for. */
  it('a transaction that calls nothing is refused', () => {
    expect(String(refusalForProven(noIntent(), OURS))).toMatch(/calls nothing/);
    expect(String(refusalForProven(callsIn([]), OURS))).toMatch(/calls nothing/);
  });
});

describe('a transaction the service is about to record as one particular call', () => {
  it('is exactly one call, to that circuit, whether the name arrives as text or as bytes', () => {
    /* RED WHEN: the one call it was sent as is refused. */
    expect(refusalUnlessOnlyACallTo(callsIn([[OURS, 'propose']]), 'propose')).toBeNull();
    expect(refusalUnlessOnlyACallTo(callsIn([[OURS, new TextEncoder().encode('approve')]]), 'approve')).toBeNull();
  });

  it('refuses another circuit, a second call anywhere, and a transaction that calls nothing', () => {
    /* RED WHEN: the record could say one call while the chain is handed another, or two. */
    for (const t of [
      callsIn([[OURS, 'approve']]),
      callsIn([
        [OURS, 'propose'],
        [OURS, 'propose']
      ]),
      callsIn([[OURS, 'propose']], { secondIntent: [[OURS, 'cancel']] }),
      callsIn([]),
      noIntent()
    ]) {
      expect(String(refusalUnlessOnlyACallTo(t, 'propose'))).toMatch(/not the one call to "propose"/);
    }
  });
});
