/* Withdrawing a proposal from a device: sent only while the chain holds it, and its record closed only from the chain. */
import { describe, expect, it, vi } from 'vitest';

import { type Hex, signingPublicKeyOf } from '../../../src/core/crypto.js';
import { messageOf } from '../../../src/core/what-was-thrown.js';
import type { DirectorySeat } from '../../../src/midnight/seat-directory.js';
import {
  aDevice,
  AT_THE_DEADLINE,
  material,
  nobodyLeaving,
  round
} from './a-device-over-a-recording-service.test-support.js';
import type { RoundOnChain } from './governed-call-builder.js';
import { nothingWasSentBy, SentAndNotYetSeen } from './governed-call-on-device.js';
import { seams } from './made-here-stood-in.test-support.js';
import type * as MaterialMadeHere from './material-made-here.js';
import { type WithdrawalStop, withdrawOnDevice } from './proposal-withdrawn-on-device.js';
import type * as RetryRaisedHere from './retry-raised-here.js';
import type * as RoundOpenedHere from './round-opened-here.js';
import type * as RunRaisedHere from './run-raised-here.js';
import { VaultAskFailed } from './vault-ask-failed.js';

vi.mock('./material-made-here.js', async (importOriginal) =>
  (await import('./made-here-stood-in.test-support.js')).madeAsStoodIn(await importOriginal<typeof MaterialMadeHere>())
);
/* A leg or a retry raised from the records is the subject of its own file; here only what the device does with the service's answer to it. */
vi.mock('./run-raised-here.js', async (importOriginal) =>
  (await import('./made-here-stood-in.test-support.js')).raisedAsStoodIn(await importOriginal<typeof RunRaisedHere>())
);
vi.mock('./retry-raised-here.js', async (importOriginal) =>
  (await import('./made-here-stood-in.test-support.js')).retriedAsStoodIn(
    await importOriginal<typeof RetryRaisedHere>()
  )
);
/* Who raised each proposal, as the opener believes it, where a test does not say: a seat of the company's under no removal. */
vi.mock('./round-opened-here.js', async (importOriginal) =>
  (await import('./made-here-stood-in.test-support.js')).openedAsStoodIn(await importOriginal<typeof RoundOpenedHere>())
);

describe('WITHDRAWING A PROPOSAL FROM THIS DEVICE', () => {
  const own = signingPublicKeyOf(material.signingSecret as Hex);
  const HELD = { ['cc'.repeat(32)]: 0 };
  const sentFrom = (d: ReturnType<typeof aDevice>) => d.log.filter((l) => /^(state|build|cancel)/u.test(l));
  const refusedFor = async (
    d: ReturnType<typeof aDevice>,
    why: WithdrawalStop,
    input: Partial<Parameters<typeof withdrawOnDevice>[1]> = {}
  ) => {
    const e = await withdrawOnDevice(d.doors, { round: round(), viewingKey: 'vk', ...input }).then(
      () => null,
      (x: unknown) => x
    );
    expect(e).toHaveProperty('name', 'WithdrawalRefused');
    expect(e).toHaveProperty('why', why);
    expect(nothingWasSentBy(e)).toBe(true);
    /* Refused before anything is built or sent. */
    expect(sentFrom(d)).toEqual([]);
  };

  it('one the chain does not hold, written down by this seat, is marked withdrawn in the records with no call once its raise can no longer land, and is never reported withdrawn', async () => {
    const d = aDevice({ standings: [round()], filedBy: own });
    const done = await withdrawOnDevice(d.doors, {
      round: round(),
      viewingKey: 'vk',
      chainTime: async () => AT_THE_DEADLINE
    });
    /* RED WHEN: a proposal is reported withdrawn on the service's word that no raise of it was sent, which a raise it held could still undo. */
    expect([done.status, done.withdrawal]).toEqual(['cancelled', 'records-withdrawn-not-on-chain']);
    /* RED WHEN: a proposal the chain never held is withdrawn by a proven call, or not withdrawn at all. */
    expect(d.log.filter((l) => !l.startsWith('stage'))).toEqual(['standing prp_1', 'cancel prp_1 {}']);
  });

  it("one the chain does not hold, written down by this seat, is refused while a raise of it may still land, by the chain's time", async () => {
    const before = aDevice({ standings: [round()], filedBy: own });
    /* RED WHEN: a proposal the chain does not show is marked withdrawn while a raise sent before its deadline may still open it. */
    await refusedFor(before, 'may-still-land', { chainTime: async () => AT_THE_DEADLINE - 1 });
    const e = await withdrawOnDevice(aDevice({ standings: [round()], filedBy: own }).doors, {
      round: round(),
      viewingKey: 'vk',
      chainTime: async () => AT_THE_DEADLINE - 1
    }).then(
      () => null,
      (x: unknown) => x
    );
    /* RED WHEN: the refusal does not say until when a raise may still land. */
    expect(messageOf(e)).toContain(`until ${new Date(AT_THE_DEADLINE).toISOString()}, by the chain's time`);
    /* RED WHEN: the deadline is judged on this device's clock when the chain's time is not read. */
    await refusedFor(aDevice({ standings: [round()], filedBy: own }), 'chain-time-not-read', {
      chainTime: async () => {
        throw new Error('unread');
      }
    });
    const unread = aDevice({ standings: [round()], filedBy: own, raiseBy: undefined });
    /* RED WHEN: a proposal whose record names no deadline is marked withdrawn with nothing to judge it by. */
    await expect(
      withdrawOnDevice(unread.doors, { round: round(), viewingKey: 'vk', chainTime: async () => AT_THE_DEADLINE })
    ).rejects.toThrow(/does not say when it was written down/u);
    expect(unread.log.filter((l) => /^(state|build|cancel)/u.test(l))).toEqual([]);
  });

  it('one the chain did not hold when first read is not withdrawn if the chain holds it once its time is read past the deadline', async () => {
    let reads = 0;
    const landed = aDevice({
      standings: [round()],
      filedBy: own,
      chainSays: () =>
        reads++ === 0 ? { held: 'never', approvals: 0 } : { held: 'open', approvals: 0, raisedAt: 1, raisedHere: true }
    });
    const e = await withdrawOnDevice(landed.doors, {
      round: round(),
      viewingKey: 'vk',
      chainTime: async () => AT_THE_DEADLINE
    }).then(
      () => null,
      (x: unknown) => x
    );
    /* RED WHEN: where the chain stands is judged only from a read made before its time, so a raise that landed between the two is withdrawn in the records while the chain holds it. */
    expect(messageOf(e)).toMatch(/the chain now shows this proposal/u);
    expect(landed.log.filter((l) => /^(state|build|cancel)/u.test(l))).toEqual([]);
    expect(reads).toBe(2);
  });

  it('one only written down by another seat is refused before anything is sent', async () => {
    /* RED WHEN: any signer can have the company's records mark another signer's proposal withdrawn before it is sent. */
    await refusedFor(aDevice({ standings: [round()] }), 'filed-by-another');
  });

  it('one the service says was sent, and the chain does not hold, is refused: it may still arrive', async () => {
    const d = aDevice({
      standings: [round({ raisedAt: 'then', txRef: 't1' })],
      chainSays: () => ({ held: 'never', approvals: 0 }),
      filedBy: own
    });
    /* RED WHEN: a proposal on its way to the chain is marked withdrawn in the company's records, and then lands open. */
    await refusedFor(d, 'sent-not-yet-seen');
  });

  it("one the service says was sent, and the chain does not hold, is marked withdrawn once the chain's time passes its deadline", async () => {
    const sentOnce = () =>
      aDevice({
        standings: [round({ raisedAt: 'then', txRef: 't1' })],
        chainSays: () => ({ held: 'never', approvals: 0 }),
        filedBy: own
      });
    /* RED WHEN: a raise the service says it sent is given up on before the chain's time reaches its deadline, while it may still land. */
    await refusedFor(sentOnce(), 'sent-not-yet-seen', { chainTime: async () => AT_THE_DEADLINE - 1 });
    const d = sentOnce();
    const done = await withdrawOnDevice(d.doors, {
      round: round(),
      viewingKey: 'vk',
      chainTime: async () => AT_THE_DEADLINE
    });
    /* RED WHEN: a raise that can never land any more keeps its record waiting for good on the service's word that it was sent. */
    expect([done.status, done.withdrawal]).toEqual(['cancelled', 'records-withdrawn-not-on-chain']);
    expect(d.log.filter((l) => !l.startsWith('stage'))).toEqual(['standing prp_1', 'cancel prp_1 {}']);
    /* RED WHEN: past its deadline, another seat's record is marked withdrawn by this one. */
    await refusedFor(
      aDevice({
        standings: [round({ raisedAt: 'then', txRef: 't1' })],
        chainSays: () => ({ held: 'never', approvals: 0 })
      }),
      'filed-by-another',
      { chainTime: async () => AT_THE_DEADLINE }
    );
  });

  it("a change to the company the chain holds is withdrawn by the cancel this device proves, and the outcome is the chain's", async () => {
    const d = aDevice({
      standings: [round({ raisedAt: 'then', txRef: 't1' })],
      heldBefore: HELD,
      whileHeld: { raisedHere: true }
    });
    const done = await withdrawOnDevice(d.doors, { round: round(), viewingKey: 'vk' });
    /* RED WHEN: the withdrawal of a held proposal is sent with no proven call, or proves anything but a cancel. */
    expect(d.log.filter((l) => !l.startsWith('stage'))).toEqual([
      'standing prp_1',
      'state acc_1',
      `build cancel for ${'ac'.repeat(32)} on AS`,
      'cancel prp_1 {"tx":"TX-cancel"}'
    ]);
    /* RED WHEN: the outcome is taken from the service's answer rather than from the chain no longer holding it. */
    expect([done.status, done.withdrawal]).toEqual(['cancelled', 'withdrawn']);
  });

  it('a removal whose leaving seat is already written down as retired is refused before any build', async () => {
    const d = aDevice({
      standings: [round({ raisedAt: 'then', txRef: 't1' })],
      heldBefore: HELD,
      whileHeld: { raisedHere: true }
    });
    seams.opens = async () => ({
      chainId: 'cc'.repeat(32),
      digest: '',
      vault: '',
      salt: '',
      summary: '',
      kind: 'remove-signer',
      removes: 'a4'.repeat(32)
    });
    let leaving: DirectorySeat = {
      seat: 'a4'.repeat(32),
      person: 'p_leaving',
      signingKey: 'a5'.repeat(32),
      wrappingKey: 'a6'.repeat(32),
      role: null,
      retired: true
    };
    const read = {
      ...d.doors,
      records: {
        ...d.doors.records,
        directory: async () => {
          const believed = await nobodyLeaving();
          return { ...believed, dir: { ...believed.dir, seats: [leaving] } };
        }
      }
    };
    /* RED WHEN: a removal is withdrawn after its retirement is filed, leaving the directory retired and the chain seated, so every later change is refused. */
    await refusedFor({ ...d, doors: read }, 'retirement-filed');
    leaving = { ...leaving, retired: null };
    expect((await withdrawOnDevice(read, { round: round(), viewingKey: 'vk' })).withdrawal).toBe('withdrawn');
  });

  it('a change to the company raised by another seat is refused before any build', async () => {
    /* RED WHEN: a signer who did not raise a change builds a withdrawal the chain refuses, paying its fee for nothing. */
    await refusedFor(
      aDevice({
        standings: [round({ raisedAt: 'then', txRef: 't1' })],
        heldBefore: HELD,
        whileHeld: { raisedHere: false }
      }),
      'not-raised-here'
    );
    /* RED WHEN: who raised it is guessed when the chain was not read for it. */
    await refusedFor(
      aDevice({ standings: [round({ raisedAt: 'then', txRef: 't1' })], heldBefore: HELD }),
      'raiser-not-read'
    );
  });

  it('a run is withdrawn by any signer before its time to be paid begins, and refused from then on', async () => {
    const before = aDevice({
      standings: [round({ raisedAt: 'then', txRef: 't1' })],
      heldBefore: HELD,
      whileHeld: { opensAt: 2_000, raisedHere: false }
    });
    /* RED WHEN: a run raised by another signer cannot be withdrawn before its window opens, as the chain allows. */
    expect(
      (await withdrawOnDevice(before.doors, { round: round(), viewingKey: 'vk', chainTime: async () => 1_999_000 }))
        .withdrawal
    ).toBe('withdrawn');
    /* RED WHEN: a run whose window has opened is built into a withdrawal the chain refuses. */
    await refusedFor(
      aDevice({
        standings: [round({ raisedAt: 'then', txRef: 't1' })],
        heldBefore: HELD,
        whileHeld: { opensAt: 2_000, raisedHere: true }
      }),
      'started',
      { chainTime: async () => 2_000_000 }
    );
  });

  it("whether a run's time to be paid has begun is judged by the chain's newest block, never by this device's clock", async () => {
    const DEVICE_NOW = Date.now();
    const atTheChain = (opensAt: number) =>
      aDevice({
        standings: [round({ raisedAt: 'then', txRef: 't1' })],
        heldBefore: HELD,
        whileHeld: { opensAt, raisedHere: true }
      });
    const behind = DEVICE_NOW - 3_600_000;
    /* RED WHEN: a run the chain still lets anyone withdraw is refused because this device's clock is ahead of the chain. */
    expect(
      (
        await withdrawOnDevice(atTheChain(Math.floor(DEVICE_NOW / 1000) - 600).doors, {
          round: round(),
          viewingKey: 'vk',
          chainTime: async () => behind
        })
      ).withdrawal
    ).toBe('withdrawn');
    /* RED WHEN: a run whose time the chain has begun is built into a withdrawal because this device's clock is behind the chain. */
    await refusedFor(atTheChain(Math.floor(DEVICE_NOW / 1000) + 600), 'started', {
      chainTime: async () => DEVICE_NOW + 3_600_000
    });
  });

  it("a run is not withdrawn when the chain's time cannot be read, and this device's clock is never asked instead", async () => {
    const run = () =>
      aDevice({
        standings: [round({ raisedAt: 'then', txRef: 't1' })],
        heldBefore: HELD,
        whileHeld: { opensAt: 4_000_000_000, raisedHere: true }
      });
    /* RED WHEN: a run is withdrawn on this device's clock when nothing read the chain's time. */
    await refusedFor(run(), 'chain-time-not-read');
    /* RED WHEN: a failed read of the chain's time is taken as a time, or falls back to this device's clock. */
    await refusedFor(run(), 'chain-time-not-read', {
      chainTime: async () => {
        throw new Error('the indexer answered 502.');
      }
    });
    for (const bad of [0, -1, Number.NaN, 1.5])
      await refusedFor(run(), 'chain-time-not-read', { chainTime: async () => bad });
  });

  it('a run whose time has begun is told by where it stands: short of its approvals, able to be paid, or already charged', async () => {
    const started = (whileHeld: Partial<RoundOnChain>) =>
      aDevice({
        standings: [round({ raisedAt: 'then', txRef: 't1' })],
        heldBefore: HELD,
        whileHeld: { opensAt: 2_000, raisedHere: true, ...whileHeld }
      });
    const at = { chainTime: async () => 2_000_000 };
    /* RED WHEN: a run that cannot be paid without more approvals is told as one that may be paid now. */
    await refusedFor(started({ approvals: 1, needed: 2 }), 'started', at);
    /* RED WHEN: a run with the approvals it was raised needing is told to be left unapproved, when it can be paid now and only a hold stops it. */
    await refusedFor(started({ approvals: 2, needed: 2 }), 'started-may-be-paid', at);
    /* RED WHEN: a run whose count of needed approvals was not read is told it cannot be paid. */
    await refusedFor(started({ approvals: 1 }), 'started-may-be-paid', at);
    /* RED WHEN: a run charged to its period is told it can still be held. */
    await refusedFor(
      aDevice({
        standings: [round({ raisedAt: 'then', txRef: 't1' })],
        chainSays: () => ({ held: 'cleared', approvals: 2, raisedAt: 1, needed: 2, opensAt: 2_000 })
      }),
      'started-charged'
    );
  });

  it("a run the chain would still take a withdrawal of, refused by this device's own build on its clock, is told as that clock being ahead", async () => {
    const STARTED = new VaultAskFailed(
      'governed-call',
      'answered',
      'this withdrawal could not be built on this device: that run has already started; it can no longer be cancelled. Nothing was proved or sent.'
    );
    const d = aDevice({
      standings: [round({ raisedAt: 'then', txRef: 't1' })],
      heldBefore: HELD,
      whileHeld: { opensAt: 2_000, raisedHere: true },
      buildFails: STARTED
    });
    const e = await withdrawOnDevice(d.doors, {
      round: round(),
      viewingKey: 'vk',
      chainTime: async () => 1_999_000
    }).then(
      () => null,
      (x: unknown) => x
    );
    /* RED WHEN: a run the chain would still take a withdrawal of is told as started, because the build judged it on this device's clock. */
    expect(e).toMatchObject({ name: 'WithdrawalRefused', why: 'clock-ahead' });
    expect(nothingWasSentBy(e)).toBe(true);
    expect(d.log.filter((l) => l.startsWith('cancel'))).toEqual([]);
    const other = aDevice({
      standings: [round({ raisedAt: 'then', txRef: 't1' })],
      heldBefore: HELD,
      whileHeld: { opensAt: 2_000, raisedHere: true },
      buildFails: new Error('the prover is down')
    });
    /* RED WHEN: any failure to build a run's withdrawal is blamed on this device's clock. */
    await expect(
      withdrawOnDevice(other.doors, { round: round(), viewingKey: 'vk', chainTime: async () => 1_999_000 })
    ).rejects.toThrow(/the prover is down/u);
  });

  it("a change to the company has no time to be paid, so its withdrawal never reads the chain's time", async () => {
    const d = aDevice({
      standings: [round({ raisedAt: 'then', txRef: 't1' })],
      heldBefore: HELD,
      whileHeld: { raisedHere: true }
    });
    let asked = 0;
    /* RED WHEN: a change to the company is refused, or waits on a read it does not need, when the chain's time is not read. */
    expect(
      (
        await withdrawOnDevice(d.doors, {
          round: round(),
          viewingKey: 'vk',
          chainTime: async () => {
            asked += 1;
            throw new Error('unread');
          }
        })
      ).withdrawal
    ).toBe('withdrawn');
    expect(asked).toBe(0);
  });

  it('one the chain has closed is refused, and the kind the caller checks is refused before any build', async () => {
    await refusedFor(
      aDevice({
        standings: [round({ raisedAt: 'then', txRef: 't1' })],
        chainSays: () => ({ held: 'closed', approvals: 0, raisedAt: 1, closedBy: ['setThreshold'] })
      }),
      'closed'
    );
    const d = aDevice({
      standings: [round({ raisedAt: 'then', txRef: 't1' })],
      heldBefore: HELD,
      whileHeld: { raisedHere: true }
    });
    const seen: string[] = [];
    const refused = await withdrawOnDevice(d.doors, {
      round: round(),
      viewingKey: 'vk',
      check: (_o, c) => {
        seen.push(c.held);
        throw new Error('not this kind');
      }
    }).then(
      () => null,
      (e: unknown) => e
    );
    /* RED WHEN: the caller's own refusal of the kind opened is run after the withdrawal is built, or not at all. */
    expect([messageOf(refused), seen]).toEqual(['not this kind', ['open']]);
    expect(sentFrom(d)).toEqual([]);
  });

  it('a close the chain shows beside another closing call in its block is told plainly as either, and one with no withdrawal as closed otherwise', async () => {
    const beside = aDevice({
      standings: [round({ raisedAt: 'then', txRef: 't1' })],
      heldBefore: HELD,
      whileHeld: { raisedHere: true },
      closedBy: ['cancel', 'setThreshold']
    });
    /* RED WHEN: a block holding the withdrawal and another proposal's carrying out is read as this withdrawal for certain. */
    expect((await withdrawOnDevice(beside.doors, { round: round(), viewingKey: 'vk' })).withdrawal).toBe(
      'withdrawn-or-closed'
    );
    const other = aDevice({
      standings: [round({ raisedAt: 'then', txRef: 't1' })],
      heldBefore: HELD,
      whileHeld: { raisedHere: true },
      closedBy: ['setThreshold']
    });
    /* RED WHEN: a proposal carried out before the withdrawal landed is reported withdrawn. */
    expect((await withdrawOnDevice(other.doors, { round: round(), viewingKey: 'vk' })).withdrawal).toBe(
      'closed-otherwise'
    );
  });

  it('a withdrawal the chain does not show taken is reported as sent and not yet seen', async () => {
    const d = aDevice({
      standings: [round({ raisedAt: 'then', txRef: 't1' })],
      heldBefore: HELD,
      chainSays: () => ({ held: 'open', approvals: 0, raisedAt: 1, raisedHere: true })
    });
    /* RED WHEN: a withdrawal sent is reported done before the chain stops holding the proposal. */
    await expect(withdrawOnDevice(d.doors, { round: round(), viewingKey: 'vk' })).rejects.toBeInstanceOf(
      SentAndNotYetSeen
    );
  });

  it('a proposal the company now names differently is not withdrawn, and a page with no withdrawal says so', async () => {
    const d = aDevice({ standings: [round({ chainId: 'dd'.repeat(32), raisedAt: 'then' })] });
    /* RED WHEN: the device withdraws whatever the service names now under the id the page showed. */
    await expect(withdrawOnDevice(d.doors, { round: round(), viewingKey: 'vk' })).rejects.toThrow(
      /another proposal than/u
    );
    expect(d.log.filter((l) => /^(build|cancel)/u.test(l))).toEqual([]);
    const old = aDevice();
    const { cancel: _c, ...noCancel } = old.doors.service;
    /* RED WHEN: a page without the relay sends a withdrawal some other way. */
    await expect(
      withdrawOnDevice({ ...old.doors, service: noCancel }, { round: round(), viewingKey: 'vk' })
    ).rejects.toThrow(/cannot withdraw proposals/u);
  });
});
