/** Every witness hands back the very state it was given, since the SDK writes that state back to a store after a call. */
import { describe, expect, it } from 'vitest';

import { type AccountPrivateState, witnesses } from '../src/witnesses.js';
import { privateStateFor } from './simulator.js';
import {
  aTreeThatFindsAPath,
  calledAsPairs,
  EXTRA_ARGUMENTS,
  PINNED_PATH,
  witnessesThatDidNotHandBackWhatTheyWereGiven,
  type WitnessFn
} from './witness-identity.js';

describe('the private half hands back the state it was given', () => {
  /** A policy opening, so the witness that reads one has one to hand back. */
  const policy = {
    terms: {
      bands: [1n, 2n, 3n, 4n].map((n) => ({ ceiling: n * 100n, approvals: n })),
      periodLimit: 1_000n,
      periodStart: 0n,
      periodLength: 60n
    },
    blinding: new Uint8Array(32).fill(7)
  };

  /** The blinding a period's total is kept under, so the witness that reads one has one to hand back. */
  const totalBlinding = new Uint8Array(32).fill(6);

  /** The address an invitee was invited at, so the two witnesses that read one have one to hand back. */
  const invite = { coinSecretKey: new Uint8Array(32).fill(8), addressSalt: new Uint8Array(32).fill(9) };

  /** A device replaying a path it captured. `signerPath` short-circuits. */
  const pinned = (): AccountPrivateState => ({
    ...privateStateFor(1),
    pinnedPath: PINNED_PATH,
    pinAnyLeaf: true,
    policy,
    periodSpent: 5n,
    totalBlinding,
    invite
  });

  /** A device with no pin, which is every real one: `signerPath` takes its other branch, to the tree. */
  const unpinned = (): AccountPrivateState => ({
    ...privateStateFor(1),
    pinnedPath: null,
    pinAnyLeaf: false,
    policy,
    periodSpent: 5n,
    totalBlinding,
    invite
  });

  const real = calledAsPairs(witnesses);

  /* RED WHEN any witness returns an object that is not the one it was handed: a spread, a merge or a defensive copy. */
  it('EVERY witness returns the identical object, so a call can add nothing to a device', () => {
    expect(
      witnessesThatDidNotHandBackWhatTheyWereGiven(real, pinned()),
      'a witness no longer hands back the record it was given. A device may only answer for a ' +
        'signing secret it does not store because the record a call carries forward is the ' +
        'identical object it was handed - the moment one is a copy, the write that follows a ' +
        'settled call puts a secret into a store instead of putting back what it read'
    ).toEqual([]);
  });

  /* RED WHEN `signerPath`'s tree branch, the one a real device takes, hands back a copy. */
  it('EVERY witness does it again with no pin, so the branch a real device takes is covered', () => {
    expect(
      witnessesThatDidNotHandBackWhatTheyWereGiven(real, unpinned(), aTreeThatFindsAPath()),
      'a witness no longer hands back the record it was given when the path is resolved from ' +
        'the tree rather than replayed - which is the branch every device that has not pinned ' +
        'anything takes, and that is all of them'
    ).toEqual([]);
  });

  it('the alarm covers every witness the contract declares, not a list written beside it', () => {
    const declared = Object.keys(witnesses).sort();
    expect(
      Object.keys(EXTRA_ARGUMENTS).sort(),
      'a witness has been added or removed and the check was not told how to call it, so it ' +
        'has been walking past it'
    ).toEqual(declared);
    /* RED WHEN the contract declares a witness this count does not name. */
    expect(declared).toHaveLength(20);
  });

  /* Each real witness in turn made to return a spread of its state: deeply equal, a different object. */
  it.each(Object.keys(witnesses))('goes red when %s returns a copy instead', (name) => {
    const mutated: Record<string, WitnessFn> = { ...real };
    mutated[name] = (context, ...rest) => {
      const [ps, value] = real[name]!(context, ...rest);
      return [{ ...ps }, value];
    };

    expect(witnessesThatDidNotHandBackWhatTheyWereGiven(mutated, pinned())).toEqual([
      `${name}: handed back a different object`
    ]);
    expect(witnessesThatDidNotHandBackWhatTheyWereGiven(mutated, unpinned(), aTreeThatFindsAPath())).toEqual([
      `${name}: handed back a different object`
    ]);
  });

  /* The realistic change: the path just resolved from the tree remembered in the record, which a pinned run never sees. */
  it('goes red when the RESOLVED path is memoised into the record, and only then', () => {
    const mutated: Record<string, WitnessFn> = { ...real };
    mutated.signerPath = (context, ...rest) => {
      const [ps, found] = real.signerPath!(context, ...rest);
      if ('pinnedPath' in ps && ps.pinnedPath === null) {
        return [{ ...ps, pinnedPath: found }, found];
      }
      return [ps, found];
    };

    expect(
      witnessesThatDidNotHandBackWhatTheyWereGiven(mutated, unpinned(), aTreeThatFindsAPath()),
      'the unpinned run does not reach the branch that resolves a path from the tree, so a ' +
        'change made there is invisible to this check'
    ).toEqual(['signerPath: handed back a different object']);

    /* And the pinned run cannot see it, which is the whole reason both exist. */
    expect(witnessesThatDidNotHandBackWhatTheyWereGiven(mutated, pinned())).toEqual([]);
  });

  /* RED WHEN a witness that throws is read as one that handed its state back. */
  it('goes red when a witness throws rather than reporting it clean', () => {
    const mutated: Record<string, WitnessFn> = { ...real };
    mutated.localSecretKey = () => {
      throw new Error('no record on this device');
    };

    expect(witnessesThatDidNotHandBackWhatTheyWereGiven(mutated, pinned())).toEqual([
      'localSecretKey: threw - no record on this device'
    ]);
  });

  /* RED WHEN a witness added to the map at run time, as a wrapper adds one, is skipped rather than named. */
  it('goes red when a witness arrives that it does not know how to call', () => {
    const mutated: Record<string, WitnessFn> = {
      ...real,
      somethingNew: (context) => [context.privateState, 1]
    };

    expect(witnessesThatDidNotHandBackWhatTheyWereGiven(mutated, pinned())).toEqual([
      'somethingNew: this check does not know how to call it'
    ]);
  });

  it("refuses by name a charge from a device that holds no period total's blinding", () => {
    const { totalBlinding: _none, ...without } = unpinned();
    /* RED WHEN the witness answers a default blinding, so the charge is refused for the wrong cause. */
    expect(witnessesThatDidNotHandBackWhatTheyWereGiven({ totalBlinding: real.totalBlinding! }, without)).toEqual([
      "totalBlinding: threw - this device does not hold the blinding the period's total is kept under, so it cannot charge a run. Open the company's keys on this device first."
    ]);
  });
});
