/* Raising, approving and sending from a device: each call checked on the device, sent, and waited for on the chain. */
import { describe, expect, it, vi } from 'vitest';

import { type Hex, signingPublicKeyOf } from '../../../src/core/crypto.js';
import { DEVICE_RAISE_VERSION, WRITTEN_DOWN_IS_NOT_WHAT_IS_CHECKED } from '../../../src/core/device-raise.js';
import { signProposalFiling } from '../../../src/core/proposal-filing.js';
import { PAYEES_NOT_AS_APPROVED, VaultCannotPayThisProposal } from '../../../src/core/vault-holdings.js';
import { legRaiseDoorsServing } from '../../../src/testing/a-device-reads-only-what-a-test-serves.js';
import { readRoutesOver } from '../../../src/testing/service-routes-in-memory.js';
import { viewOver } from '../../../src/testing/writes-over-a-send.js';
import {
  aDevice,
  AT_THE_DEADLINE,
  committed,
  material,
  note,
  ORDER,
  orderPaying,
  paysFor,
  PLENTY,
  RETRY_ORDER,
  round,
  SALT,
  TOKEN,
  VAULT
} from './a-device-over-a-recording-service.test-support.js';
import type { RoundOnChain } from './governed-call-builder.js';
import { nothingWasSentBy, type RoundOnThePage, SentAndNotYetSeen, theRoundAsked } from './governed-call-on-device.js';
import { governedCallServiceThrough } from './governed-call-through-the-view.js';
import { refusedBeforeSending } from './hand-over.js';
import { seams } from './made-here-stood-in.test-support.js';
import type * as MaterialMadeHere from './material-made-here.js';
import {
  type LegPaymentsOnTheWire,
  raiseRetryOnDevice,
  raiseRunOnDevice,
  sendRaiseFromDevice,
  sendRetryFromDevice
} from './payroll-run-on-device.js';
import { ApprovalNotOwed, approveOnDevice } from './proposal-approved-on-device.js';
import { withdrawOnDevice } from './proposal-withdrawn-on-device.js';
import type * as RetryRaisedHere from './retry-raised-here.js';
import type * as RoundOpenedHere from './round-opened-here.js';
import type * as RunRaisedHere from './run-raised-here.js';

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

describe('RAISING A LEG FROM THIS DEVICE', () => {
  it('A PROPOSAL WRITTEN DOWN AND NOT YET SENT IS SENT AGAIN AS ITSELF', async () => {
    const again = aDevice();
    await sendRaiseFromDevice(again.doors, { runId: 'run_1', viewingKey: 'vk', asset: TOKEN });
    /* RED WHEN: sending again asks for anything but the proposal already written down and what its vault can pay. */
    expect(again.log.filter((l) => !l.startsWith('stage'))).toEqual([
      'made order run_1',
      `made leg-payments run_1 {"viewingKey":"vk","asset":"${TOKEN}"}`,
      `vault read ${'99'.repeat(32)}`,
      `vault read ${'99'.repeat(32)}`,
      'state acc_1',
      `build propose for ${'ac'.repeat(32)} on AS`,
      `send prp_1 TX-propose ${DEVICE_RAISE_VERSION}`
    ]);
  });

  it('WHAT IS MADE HERE IS SENT AGAIN ONLY IF IT IS A RAISE OF THE PROPOSAL IT NAMES', async () => {
    /* RED WHEN: sending a written-down proposal again builds an approval of it, named exactly as the proposal. */
    const resend = aDevice({
      // @ts-expect-error: an approval where a raise's order belongs, as a device whose records were tampered with would make it
      raiseOrder: async () => ({ ...ORDER, order: { circuit: 'approve', proposal: ORDER.chainId } })
    });
    await expect(sendRaiseFromDevice(resend.doors, { runId: 'run_1', viewingKey: 'vk' })).rejects.toThrow(
      /not the proposal it wrote down/u
    );
    expect(resend.log.filter((l) => l.startsWith('build') || l.startsWith('send'))).toEqual([]);
  });

  it('A RAISE THE SERVICE SAYS THE CHAIN HOLDS, AND THE CHAIN DOES NOT, IS SENT AND NOT SEEN', async () => {
    const d = aDevice({
      standings: [round({ raisedAt: 'now' })],
      chainSays: () => ({ held: 'never', approvals: 0 }),
      /* The service answers the send itself saying the chain holds it. */
      send: async (id) => round({ id, raisedAt: 'now', txRef: 't1' })
    });
    /* RED WHEN: the service's word that the chain holds the proposal ends the wait - a person is told it is raised when it is not. */
    await expect(
      sendRaiseFromDevice(d.doors, { runId: 'run_1', viewingKey: 'vk', asset: TOKEN })
    ).rejects.toBeInstanceOf(SentAndNotYetSeen);
  });

  it('A SEND THE CHAIN DOES NOT SHOW IN TIME IS SAID AS SENT AND NOT SEEN, NOT AS A FAILURE TO SEND', async () => {
    /* The chain has not taken the send yet. */
    const d = aDevice({ chainSays: () => ({ held: 'never', approvals: 0 }) });
    const late = await sendRaiseFromDevice(d.doors, { runId: 'run_1', viewingKey: 'vk' }).catch((e) => e);
    /* RED WHEN: a proposal that was sent is reported as not sent - a person then sends it again. */
    expect(late).toBeInstanceOf(SentAndNotYetSeen);
    expect(late.message).toMatch(/was sent and the chain has not shown it yet\. Do not send it again/u);
    expect(nothingWasSentBy(late)).toBe(false);
  });
});

describe("EVERY RELAY CARRIES THIS DEVICE'S OWN FILING KEY", () => {
  it('a raise, an approval and both withdrawals name the seat this device files under, so the service pays for that seat and no other', async () => {
    const own = signingPublicKeyOf(material.signingSecret as Hex);
    const raised = aDevice();
    await sendRaiseFromDevice(raised.doors, { runId: 'run_1', viewingKey: 'vk', asset: TOKEN });
    const approved = aDevice({ chainSays: () => ({ held: 'open', approvals: 2, raisedAt: 1, approvedHere: false }) });
    await approveOnDevice(approved.doors, { round: round(), viewingKey: 'vk' }).catch(() => undefined);
    const writtenOnly = aDevice({ standings: [round()], filedBy: own });
    await withdrawOnDevice(writtenOnly.doors, {
      round: round(),
      viewingKey: 'vk',
      chainTime: async () => AT_THE_DEADLINE
    });
    const held = aDevice({
      standings: [round({ raisedAt: 'then', txRef: 't1' })],
      heldBefore: { ['cc'.repeat(32)]: 0 },
      whileHeld: { raisedHere: true }
    });
    await withdrawOnDevice(held.doors, { round: round(), viewingKey: 'vk' });
    /* RED WHEN: a relay carries no filing key, or another than this device's own, so the service cannot tell which of the person's seats acts. */
    expect([...raised.filers, ...approved.filers, ...writtenOnly.filers, ...held.filers]).toEqual([
      `send ${own}`,
      `approve ${own}`,
      `cancel ${own}`,
      `cancel ${own}`
    ]);
  });
});

describe('APPROVING FROM THIS DEVICE', () => {
  it("reads the standing first, builds the approval for the proposal's chain identity, sends only the proven call, and waits for the chain to hold this seat's approval", async () => {
    /* The chain holds the proposal with one approval, and holds this device's a read later than the service answers. */
    const counts = [1, 1, 1, 2];
    let reads = 0;
    const d = aDevice({
      chainSays: () => {
        const n = counts[Math.min(reads++, counts.length - 1)]!;
        return { held: 'open', approvals: n, raisedAt: 1, approvedHere: n === 2 };
      }
    });
    const done = await approveOnDevice(d.doors, { round: round(), viewingKey: 'vk' });
    expect(done.approvalCount).toBe(2);
    /* RED WHEN: the approval carries anything beside the proven call - a signer id, a signature or a key. */
    expect(d.log.filter((l) => !l.startsWith('stage'))).toEqual([
      'standing prp_1',
      'state acc_1',
      `build approve for ${'ac'.repeat(32)} on AS`,
      'approve prp_1 TX-approve',
      /* RED WHEN: the wait stops before the chain holds this seat's approval. */
      'standing prp_1',
      'standing prp_1'
    ]);
  });

  it('a seat whose approval the chain already holds is told so, and nothing is built or sent', async () => {
    const d = aDevice({ chainSays: () => ({ held: 'open', approvals: 1, raisedAt: 1, approvedHere: true }) });
    /* RED WHEN: a raiser's approval of its own counted proposal is built, and the device learns it was counted only from the account's refusal. */
    await expect(approveOnDevice(d.doors, { round: round(), viewingKey: 'vk' })).rejects.toBeInstanceOf(
      ApprovalNotOwed
    );
    expect(d.log.filter((l) => l.startsWith('build') || l.startsWith('approve'))).toEqual([]);
  });

  it('a chain read that does not say whether this seat approved builds nothing', async () => {
    const d = aDevice({ chainSays: () => ({ held: 'open', approvals: 1, raisedAt: 1 }) });
    /* RED WHEN: an approval is built on a guess, when the chain was not read for this seat. */
    await expect(approveOnDevice(d.doors, { round: round(), viewingKey: 'vk' })).rejects.toThrow(
      /already counted was not read from the chain/u
    );
    expect(d.log.filter((l) => l.startsWith('build') || l.startsWith('approve'))).toEqual([]);
  });

  it('AN APPROVAL IS BUILT ONLY FOR THE PROPOSAL THE PERSON WAS SHOWN', async () => {
    const d = aDevice({ standings: [round({ chainId: 'dd'.repeat(32) })] });
    /* RED WHEN: the device proves an approval of whatever id the service names now. */
    await expect(approveOnDevice(d.doors, { round: round(), viewingKey: 'vk' })).rejects.toThrow(
      /another proposal than the one shown here/u
    );
    expect(d.log.filter((l) => l.startsWith('build') || l.startsWith('approve'))).toEqual([]);
  });

  it("ANOTHER SIGNER'S APPROVAL LANDING AFTER THE SEND DOES NOT END THE WAIT: ONLY THIS SEAT'S ON THE CHAIN DOES", async () => {
    /* Before the send the chain counts one; another signer's approval lands first (two), then this seat's (three). */
    const reads: RoundOnChain[] = [
      { held: 'open', approvals: 1, raisedAt: 1, approvedHere: false },
      { held: 'open', approvals: 2, raisedAt: 1, approvedHere: false },
      { held: 'open', approvals: 3, raisedAt: 1, approvedHere: true }
    ];
    let n = 0;
    const d = aDevice({ chainSays: () => reads[Math.min(n++, reads.length - 1)]! });
    /* RED WHEN: the wait ends at one more than the count before the send, on another signer's approval, before this seat's is on the chain. */
    expect((await approveOnDevice(d.doors, { round: round(), viewingKey: 'vk' })).approvalCount).toBe(3);
    /* RED WHEN: the wait ends on a status the service writes rather than on the chain. */
    const held = (r: RoundOnThePage): RoundOnChain => ({
      held: 'open',
      approvals: r.approvalCount ?? 0,
      raisedAt: 1,
      approvedHere: false
    });
    const named = aDevice({
      standings: [round({ approvalCount: 1 }), round({ approvalCount: 2, status: 'approved' })],
      chainSays: held
    });
    await expect(approveOnDevice(named.doors, { round: round(), viewingKey: 'vk' })).rejects.toBeInstanceOf(
      SentAndNotYetSeen
    );
    const never = aDevice({ standings: [round()], chainSays: held });
    await expect(approveOnDevice(never.doors, { round: round(), viewingKey: 'vk' })).rejects.toBeInstanceOf(
      SentAndNotYetSeen
    );
  });

  it("WHETHER THIS SEAT'S APPROVAL LANDED IS THE CHAIN'S, NOT THE SERVICE'S COUNT", async () => {
    /* The service says three throughout; the chain counts one, then two once this seat's approval lands. */
    let reads = 0;
    const d = aDevice({
      standings: [round({ approvalCount: 3 }), round({ approvalCount: 3 })],
      chainSays: () => {
        reads += 1;
        return { held: 'open', approvals: reads === 1 ? 1 : 2, raisedAt: 1, approvedHere: reads > 1 };
      }
    });
    /* RED WHEN: the approval is taken from the service's count. */
    expect((await approveOnDevice(d.doors, { round: round(), viewingKey: 'vk' })).approvalCount).toBe(2);
  });

  it("THE APPROVALS COUNTED, BEFORE AND AFTER, ARE THE CHAIN'S, NEVER THE COUNT THE SERVICE ANSWERS WITH", async () => {
    /* The chain holds the proposal with one approval throughout; the service answers that it counts three. */
    const one = (): RoundOnChain => ({ held: 'open', approvals: 1, raisedAt: 1, approvedHere: false });
    const d = aDevice({ standings: [round({ approvalCount: 1 }), round({ approvalCount: 3 })], chainSays: one });
    /* RED WHEN: the wait ends on the service's count - a device then says approved what the chain has not counted. */
    await expect(approveOnDevice(d.doors, { round: round(), viewingKey: 'vk' })).rejects.toBeInstanceOf(
      SentAndNotYetSeen
    );
  });

  it('A REFUSAL IS READ AS NOTHING SENT BY ITS MARK ALONE, NEVER BY ITS WORDS', () => {
    /* RED WHEN: a refusal is read by its words, so one reworded loses its reading and one quoting another's words gains it. */
    expect(nothingWasSentBy(new Error('this seat may not approve. Nothing was sent.'))).toBe(false);
    expect(nothingWasSentBy(refusedBeforeSending(new Error('this seat may not approve.')))).toBe(true);
  });

  it('A SERVICE REFUSAL KEEPS ITS OWN MARK OF WHETHER ANYTHING WAS SENT', async () => {
    const calls: string[] = [];
    const api = async (path: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? 'GET'} ${path} ${init?.body ?? ''}`);
      if (path.endsWith('/approve')) throw refusedBeforeSending(new Error('this seat may not approve.'));
      if (path.endsWith('/send')) throw new Error('the node dropped the connection');
      if (path.endsWith('/call-state')) return { account: 'a', blockHash: 'b', accountState: 'c', parameters: 'd' };
      return { id: 'p 1', chainId: 'c', status: 'open' };
    };
    const service = governedCallServiceThrough(
      viewOver(readRoutesOver(api, { directory: 'empty', newest: 'none-entered' }), 'acc 1')
    );
    /* RED WHEN: the mark is dropped - a refusal then reads as maybe sent, and a failure at the send as nothing sent. */
    expect(nothingWasSentBy(await service.approve('p 1', { tx: 'T', filer: 'F' }).catch((e) => e))).toBe(true);
    expect(
      nothingWasSentBy(
        await service.send('p 1', { tx: 'T', version: DEVICE_RAISE_VERSION, filer: 'F' }).catch((e) => e)
      )
    ).toBe(false);
    await service.callState('acc 1');
    await service.standing('p 1');
    await service.cancel!('p 1', { filer: 'F' });
    await service.cancel!('p 1', { tx: 'T', filer: 'F' });
    await service.carry!('p 1', { tx: 'T', circuit: 'setThreshold', filer: 'F' });
    /* RED WHEN: a relay names a route the service no longer has, carries a secret or a signature, drops its filing key, or an id is not escaped. */
    expect(calls).toEqual([
      'POST /api/accounts/acc%201/proposals/p%201/approve {"tx":"T","filer":"F"}',
      `POST /api/accounts/acc%201/proposals/p%201/send {"tx":"T","version":${DEVICE_RAISE_VERSION},"filer":"F"}`,
      'GET /api/accounts/acc%201/call-state ',
      'POST /api/accounts/acc%201/proposals/p%201/standing {}',
      'POST /api/accounts/acc%201/proposals/p%201/cancel {"filer":"F"}',
      'POST /api/accounts/acc%201/proposals/p%201/cancel {"tx":"T","filer":"F"}',
      'POST /api/accounts/acc%201/proposals/p%201/carry {"tx":"T","circuit":"setThreshold","filer":"F"}'
    ]);
    expect(calls.join('\n')).not.toMatch(/viewingKey|signature|signerId/u);
  });
});

describe("THE VAULT'S MONEY, PRIVATE AND PUBLIC, IS ASKED ON THIS DEVICE BEFORE A RAISE WRITTEN DOWN IS SENT", () => {
  /* A leg's raise written down and not yet sent; a first raise is checked the same way where it is made (`run-raised-here.ts`). */
  const RAISE = { runId: 'run_1', viewingKey: 'vk', asset: TOKEN };
  const serviceCalls = (log: string[]) => log.filter((l) => /^(raise|send|state|approve|standing) /u.test(l));

  it('1. A RUN THE POOL CANNOT PAY IS REFUSED HERE, AND NOTHING IS BUILT OR SENT', async () => {
    const short = aDevice({ pool: [note(1, 15_000n)] });
    const refused = await sendRaiseFromDevice(short.doors, RAISE).catch((e) => e);
    /* RED WHEN: the device check is gone, or runs after the raise - the company then writes down a run the vault cannot pay. */
    expect(refused?.name).toBe('VaultCannotPayThisProposal');
    expect(refused?.why).toBe('short');
    expect(refused?.held).toBe(15_000n);
    expect(refused?.asked).toBe(30_000n);
    expect(String(refused?.message)).toMatch(/Nothing was raised and no fee was spent\./u);
    expect(serviceCalls(short.log)).toEqual([]);

    /* Enough in total, and no two notes can make the second payment: a question about notes, not a sum. */
    const split = aDevice({
      pool: [note(1, 20_000n), note(2, 4_000n), note(3, 4_000n), note(4, 4_000n)],
      legPayments: async () => ({
        asset: TOKEN,
        payments: [0, 1].map(() => ({ kind: 'shielded', token: TOKEN, amount: '15000' }))
      }),
      raiseOrder: async () => orderPaying([0, 1].map(() => ({ kind: 'shielded', token: TOKEN, amount: '15000' })))
    });
    const unfit = await sendRaiseFromDevice(split.doors, RAISE).catch((e) => e);
    /* RED WHEN: the notes are not walked payment by payment - the run is raised and stops halfway on payday. */
    expect(unfit?.why).toBe('does-not-fit');
    expect(String(unfit?.message)).toMatch(/payment 2 of 2 cannot be made out of this vault/u);
    expect(serviceCalls(split.log)).toEqual([]);
  });

  it('2. A POOL THAT DISAGREES WITH THE CHAIN IS NAMED AS A DISAGREEMENT, NEVER READ AS A BALANCE', async () => {
    for (const [why, chainNotes] of [['a recorded note the chain does not hold', ['c' + 'f'.repeat(63)]]] as const) {
      const d = aDevice({ chainNotes: [...chainNotes] });
      const refused = await sendRaiseFromDevice(d.doors, RAISE).catch((e) => e);
      /* RED WHEN: the pool is summed without being compared with the chain, in either direction. */
      expect(refused?.why, why).toBe('contradicted');
      expect(String(refused?.message), why).toMatch(/disagrees with the chain/u);
      expect(serviceCalls(d.log), why).toEqual([]);
    }
  });

  it('2b. A NOTE THE CHAIN HOLDS THAT NOTHING HERE NAMES IS IGNORED: THE RAISE GOES AHEAD ON THE NOTES THE POOL HOLDS', async () => {
    /* A stranger's deposit. RED WHEN: it is read as a disagreement - one deposit would then stop every run from this vault. */
    const d = aDevice({
      chainNotes: [...PLENTY.map(committed), 'c' + 'f'.repeat(63)],
      standings: [round({ raisedAt: 'now' })]
    });
    /* When the chain first held it is the time of that block, never a time the service wrote. */
    expect((await sendRaiseFromDevice(d.doors, RAISE)).raisedAt).toBe(new Date(1).toISOString());
  });

  it('A PUBLIC PAYMENT IS ASKED ON THIS DEVICE TOO, SINCE THE COMPANY NO LONGER ASKS IT, AND REFUSED BEFORE ANYTHING IS BUILT', async () => {
    const PUBLIC = '0'.repeat(64);
    const pays = [{ kind: 'unshielded', token: PUBLIC, amount: '5' }];
    const asked: string[] = [];
    const short = aDevice({
      publicBalances: [{ token: PUBLIC, amount: '4' }],
      legPayments: async (runId, body) => {
        asked.push(`${runId} ${JSON.stringify(body)}`);
        return { asset: PUBLIC, payments: pays };
      },
      raiseOrder: async () => orderPaying(pays, PUBLIC)
    });
    const refused = await sendRaiseFromDevice(short.doors, { ...RAISE, asset: PUBLIC }).catch((e) => e);
    /* RED WHEN: a raise sent again checks private money only, so a public leg the vault cannot pay is sent and refused at payout. */
    expect(refused?.name).toBe('VaultCannotPayThisProposal');
    expect(String(refused?.message)).toMatch(/Nothing was raised and no fee was spent\./u);
    expect(serviceCalls(short.log)).toEqual([]);
    expect(asked).toEqual([`run_1 {"viewingKey":"vk","asset":"${PUBLIC}"}`]);
    /* RED WHEN: a public leg the vault holds enough for publicly is refused here. */
    const d = aDevice({
      standings: [round({ raisedAt: 'now' })],
      legPayments: async () => ({ asset: PUBLIC, payments: pays }),
      raiseOrder: async () => orderPaying(pays, PUBLIC)
    });
    expect((await sendRaiseFromDevice(d.doors, { ...RAISE, asset: PUBLIC })).raisedAt).toBe(new Date(1).toISOString());
    expect(d.log.indexOf('stage checking-the-vault')).toBeLessThan(d.log.indexOf('stage building'));
  });

  it('THE PRIVATE HALF OF A RUN THAT ALSO PAYS PUBLICLY IS STILL ASKED HERE', async () => {
    /* A run paying TOKEN both ways is two legs side by side; raising its private leg names the token and the form. */
    const asked: string[] = [];
    const mixed = aDevice({
      pool: [note(1, 5_000n)],
      legPayments: async (runId, body) => {
        asked.push(`${runId} ${JSON.stringify(body)}`);
        return { asset: TOKEN, form: 'shielded', payments: [{ kind: 'shielded', token: TOKEN, amount: '10000' }] };
      },
      raiseOrder: async () => orderPaying([{ kind: 'shielded', token: TOKEN, amount: '10000' }])
    });
    const refused = await sendRaiseFromDevice(mixed.doors, { ...RAISE, form: 'shielded' }).catch((e) => e);
    /* RED WHEN: a leg with any public payment skips the device check - its private half is then checked nowhere. */
    expect(refused?.why).toBe('short');
    expect(refused?.form).toBe('shielded');
    expect(serviceCalls(mixed.log)).toEqual([]);
    /* RED WHEN the form is not sent beside the token, so the company cannot tell which of the run's two legs is raised. */
    expect(asked).toEqual([`run_1 {"viewingKey":"vk","asset":"${TOKEN}","form":"shielded"}`]);
  });

  it('WHAT THE COMPANY SAYS THE LEG PAYS IS CHECKED FOR BEING THIS LEG, AND FOR A SHAPE THIS DEVICE CAN READ', async () => {
    for (const [why, answer, says] of [
      /* A leg the device could pass on its own terms, so only the asset being another's refuses it. */
      [
        "another asset's leg",
        { asset: '0'.repeat(64), payments: [{ kind: 'unshielded', token: '0'.repeat(64), amount: '5' }] },
        /Nothing was sent for approval and no fee was spent\.$/u
      ],
      [
        'a kind that is neither private nor public',
        { asset: TOKEN, payments: [{ kind: 'Shielded', token: TOKEN, amount: '10000' }] },
        /Nothing was raised and no fee was spent/u
      ],
      [
        'an amount that is not a whole number',
        { asset: TOKEN, payments: [{ kind: 'shielded', token: TOKEN, amount: '1e4' }] },
        /Nothing was raised and no fee was spent/u
      ]
    ] as const) {
      const d = aDevice({ legPayments: async () => answer as LegPaymentsOnTheWire });
      /* RED WHEN: the device checks payments other than the leg being raised, or skips one it cannot read. */
      await expect(sendRaiseFromDevice(d.doors, RAISE), why).rejects.toThrow(says);
      expect(serviceCalls(d.log), why).toEqual([]);
    }
    /* RED WHEN the private leg of a run is checked with the public leg's payments, or the refusal names a token rather than its symbol. */
    const otherForm = aDevice({
      legPayments: async () => ({
        asset: TOKEN,
        form: 'unshielded',
        payments: [{ kind: 'unshielded', token: TOKEN, amount: '5' }]
      })
    });
    const refused = await sendRaiseFromDevice(otherForm.doors, { ...RAISE, form: 'shielded' }).catch((e) => e);
    /* RED WHEN the refusal stops saying in plain words which payments came back, which were asked for, and that nothing was sent or spent. */
    expect(String(refused?.message)).toBe(
      'The service returned the public tPAY payments when the private tPAY payments were asked for. ' +
        'Nothing was sent for approval and no fee was spent.'
    );
    expect(serviceCalls(otherForm.log)).toEqual([]);
  });

  it('A RAISE WHOSE WRITTEN-DOWN PROPOSAL COUNTS OTHER PAYEES IS REFUSED WITHOUT SAYING THE SIGNERS APPROVED IT', async () => {
    const d = aDevice({
      raiseOrder: async () => ({ ...ORDER, order: { ...ORDER.order, run: { ...ORDER.order.run, payees: '9' } } })
    });
    const refused = await sendRaiseFromDevice(d.doors, RAISE).catch((e: unknown) => e);
    expect(refused instanceof VaultCannotPayThisProposal && refused.why).toBe('not-the-proposal');
    /* RED WHEN: a first send, before any signer approved, is told it pays other people than the signers approved. */
    expect(refused instanceof Error && refused.message).toMatch(
      /^this proposal is raised over 9 payments and \d+ were/u
    );
    expect(d.log.filter((l) => /^(send|to the chain|build|state) /u.test(l))).toEqual([]);
  });

  it('A FAILURE TO ASK IS NOT SAID AS MONEY SHORT', async () => {
    const d = aDevice({ fitFails: new Error('the part of this page that builds vault transactions did not start.') });
    const refused = await sendRaiseFromDevice(d.doors, RAISE).catch((e) => e);
    /* RED WHEN: any error from the walk becomes "deposit more" - a person then moves money to fix a page that did not load. */
    expect(refused?.why).toBe('failed');
    expect(String(refused?.message)).not.toMatch(/Deposit/u);
    expect(serviceCalls(d.log)).toEqual([]);
  });

  it('6. NOTHING THIS DEVICE SENDS THE COMPANY CARRIES A NOTE, THE POOL OR A BALANCE', async () => {
    /* Values that appear nowhere but in this vault's pool, so any of them reaching a body is a leak. */
    const secretNotes = [note(0xabc, 987_654_321n), note(0xdef, 123_456_789n)];
    const bodies: string[] = [];
    const d = aDevice({
      pool: secretNotes,
      standings: [round({ raisedAt: 'now' })],
      send: async (id, body) => {
        bodies.push(JSON.stringify({ id, ...body }));
        return round({ txRef: 't1' });
      },
      callState: async (id) => {
        bodies.push(id);
        return { account: 'ac'.repeat(32), blockHash: 'b', accountState: 'AS', parameters: 'PP' };
      },
      standing: async (id) => {
        bodies.push(JSON.stringify({ id }));
        return round({ raisedAt: 'now' });
      }
    });
    await sendRaiseFromDevice(d.doors, RAISE);
    const vaultReads = d.log.filter((l) => l.startsWith('vault read'));
    const sent = [...bodies, ...vaultReads].join('\n');
    /* RED WHEN: a note, its nonce, its value, the pool's total or anything the pool holds reaches the company. */
    for (const n of secretNotes) {
      expect(sent).not.toContain(n.nonce);
      expect(sent).not.toContain(n.nonce.replace(/^0+/u, ''));
      expect(sent).not.toContain(n.value.toString());
      expect(sent).not.toContain(committed(n));
    }
    expect(sent).not.toContain((987_654_321n + 123_456_789n).toString());
    expect(sent).not.toMatch(/notes|nonce|pool|balance|held/u);
    /* And the send carries only the version and its seat's public filing key beside the proven transaction: no secret, and nothing the vault was checked with. */
    const sendBody = bodies.map((b) => JSON.parse(b.startsWith('{') ? b : '{}')).find((b) => 'tx' in b);
    expect(Object.keys(sendBody).sort()).toEqual(['filer', 'id', 'tx', 'version']);
    expect(vaultReads).toEqual(Array(2).fill(`vault read ${'99'.repeat(32)}`));
  });

  it("A PAGE THAT CAN READ NEITHER THE COMPANY'S RECORDS NOR WHAT IS MADE FROM THEM BUILDS NOTHING", async () => {
    const d = aDevice();
    const { records: _r, ...unread } = d.doors;
    /* RED WHEN: a raise is built or sent from anything but what this device made from the company's records. */
    await expect(sendRaiseFromDevice(unread, { runId: 'run_1', viewingKey: 'vk', asset: TOKEN })).rejects.toThrow(
      /cannot read the company's records/u
    );
    expect(d.log.filter((l) => /^(build|send)/u.test(l))).toEqual([]);
  });

  it('ASKS THE COMPANY FOR NOTHING A RAISE, A RETRY OR A SEAT IS BUILT FROM: THOSE ARE MADE HERE', () => {
    const service = governedCallServiceThrough(viewOver(async () => ({}), 'acc_1'));
    /* RED WHEN: the page asks the company's service again for a leg's payments, a written-down order, or what carries out a seat. */
    for (const gone of ['legPayments', 'raiseOrder', 'retryPayments', 'retryOrder', 'seatOrder', 'thresholdOrder']) {
      expect(Reflect.get(service, gone), gone).toBeUndefined();
    }
  });
});

describe('EVERY SEND IS CHECKED AGAINST THE VAULT ON THIS DEVICE FIRST, AND SAYS WHICH PAGE CHECKED WHAT', () => {
  const builtOrSent = (log: string[]) => log.filter((l) => /^(state|build|send) /u.test(l));

  it('4. A SEND AGAIN OF A WRITTEN-DOWN PROPOSAL CHECKS THE VAULT FIRST, AND A VAULT THAT CAN NO LONGER PAY IS REFUSED BEFORE ANYTHING IS BUILT OR SENT', async () => {
    const d = aDevice({ pool: [note(1, 29_999n)] });
    const refused = await sendRaiseFromDevice(d.doors, { runId: 'run_1', viewingKey: 'vk', asset: TOKEN }).catch(
      (e) => e
    );
    /* RED WHEN: a send again goes out on the check made when the proposal was written down, days before. */
    expect(refused?.name).toBe('VaultCannotPayThisProposal');
    expect(refused?.why).toBe('short');
    expect(String(refused?.message)).toMatch(/Nothing was raised and no fee was spent\./u);
    expect(builtOrSent(d.log)).toEqual([]);
    /* The vault asked about is the one the written-down proposal names, and it is asked before the chain is read. */
    expect(d.log.filter((l) => !l.startsWith('stage')).slice(0, 2)).toEqual([
      'made order run_1',
      `made leg-payments run_1 {"viewingKey":"vk","asset":"${TOKEN}"}`
    ]);
    expect(d.log).toContain(`vault read ${ORDER.order.run.vault}`);
    expect(d.log).toContain('stage checking-the-vault');
  });

  it("4c. THE SEND NAMES THIS PAGE'S VERSION, AND GOES ONLY WHEN THE PROPOSAL WRITTEN DOWN PAYS EXACTLY WHAT THIS CHECK WAS HANDED", async () => {
    /* A public leg of the same token and amount as a private one, so the kind is part of what is compared at this call site. */
    const other: LegPaymentsOnTheWire = {
      asset: TOKEN,
      form: 'unshielded',
      payments: [{ kind: 'unshielded', token: TOKEN, amount: '12345' }]
    };
    const bodies: { tx: string; version: number }[] = [];
    const d = aDevice({
      standings: [round({ raisedAt: 'now' })],
      legPayments: async () => other,
      raiseOrder: async () => orderPaying(other.payments),
      send: async (_id, body) => {
        bodies.push(body);
        return round({ txRef: 't1' });
      }
    });
    await sendRaiseFromDevice(d.doors, { runId: 'run_1', viewingKey: 'vk', asset: TOKEN, form: 'unshielded' });
    /* RED WHEN: the send carries no version, or a stale one. */
    expect(bodies).toEqual([
      { tx: 'TX-propose', version: DEVICE_RAISE_VERSION, filer: signingPublicKeyOf(material.signingSecret as Hex) }
    ]);
    /* RED WHEN: a proposal written down for the same amounts of the other kind is sent on this check. */
    const kindSwapped = aDevice({
      legPayments: async () => other,
      raiseOrder: async () => orderPaying([{ kind: 'shielded', token: TOKEN, amount: '12345' }])
    });
    await expect(
      sendRaiseFromDevice(kindSwapped.doors, { runId: 'run_1', viewingKey: 'vk', asset: TOKEN, form: 'unshielded' })
    ).rejects.toThrow(WRITTEN_DOWN_IS_NOT_WHAT_IS_CHECKED);
    expect(builtOrSent(kindSwapped.log)).toEqual([]);
  });
});

describe('A RETRY WRITTEN DOWN IS SENT FROM THIS DEVICE, WITH THE VAULT CHECKED FOR EXACTLY THE RETRY', () => {
  /* A retry's first raise is made where it is raised (`run-raised-here.ts`); what is sent again is checked here the same way. */
  const RETRY = { runId: 'run_1', viewingKey: 'vk', asset: TOKEN, proposalId: 'prp_r' };
  const serviceCalls = (log: string[]) => log.filter((l) => /^(retry|send|state|build|standing) /u.test(l));

  it('4. A RETRY THE VAULT CANNOT PAY IS REFUSED ON THIS DEVICE BEFORE ANYTHING IS BUILT OR SENT', async () => {
    /* Enough for one of the two people this retry pays, and not for both. */
    const short = aDevice({ pool: [note(1, 15_000n)] });
    const refused = await sendRetryFromDevice(short.doors, RETRY).catch((e) => e);
    /* RED WHEN: the device check is skipped for a retry sent again. */
    expect(refused?.name).toBe('VaultCannotPayThisProposal');
    expect(refused?.why).toBe('short');
    expect(refused?.asked).toBe(20_000n);
    expect(String(refused?.message)).toMatch(/Nothing was raised and no fee was spent\./u);
    expect(serviceCalls(short.log)).toEqual([]);
  });

  it('A RETRY SENT AGAIN IS CHECKED AGAINST THE VAULT FOR THE PEOPLE IT WAS WRITTEN DOWN WITH', async () => {
    const d = aDevice();
    await sendRetryFromDevice(d.doors, RETRY);
    /* RED WHEN: sending a retry again checks anything but the people the written-down retry pays. */
    expect(d.log.filter((l) => !l.startsWith('stage') && !l.startsWith('vault read'))).toEqual([
      'made retry-order run_1 prp_r',
      `made retry-payments run_1 {"viewingKey":"vk","asset":"${TOKEN}","indices":[1,2]}`,
      'state acc_1',
      `build propose for ${'ac'.repeat(32)} on AS`,
      `send prp_r TX-propose ${DEVICE_RAISE_VERSION}`
    ]);
    /* RED WHEN: the leg's payments are checked instead of the retry's. */
    expect(d.log.filter((l) => l.startsWith('made leg-payments'))).toEqual([]);
  });

  it('A RETRY WHOSE PROPOSAL COUNTS OTHER PAYEES THAN THE PEOPLE IT NAMES IS REFUSED BEFORE ANY FEE IS SPENT', async () => {
    for (const straight of [undefined, true] as const) {
      const d = aDevice({
        retryOrder: async () => ({
          ...RETRY_ORDER,
          order: { ...RETRY_ORDER.order, run: { ...RETRY_ORDER.order.run, payees: '3' } }
        }),
        ...(straight === undefined ? {} : { straight })
      });
      const refused = await sendRetryFromDevice(d.doors, RETRY).catch((e: unknown) => e);
      /* RED WHEN: the count the chain binds is replaced by the people named, so a mismatched retry passes the check. */
      expect(refused).toBeInstanceOf(VaultCannotPayThisProposal);
      expect(refused instanceof VaultCannotPayThisProposal && refused.why).toBe('not-the-proposal');
      expect(refused instanceof Error && refused.message).toBe(PAYEES_NOT_AS_APPROVED);
      /* RED WHEN: the count is checked after the call is built and handed to the service or the wallet that pays its fee. */
      expect(d.log.filter((l) => /^(send|to the chain|build|state) /u.test(l))).toEqual([]);
    }
  });

  it("A PUBLIC RETRY SENT AGAIN IS ASKED OF THE VAULT'S PUBLIC MONEY ON THIS DEVICE", async () => {
    const PUBLIC = '0'.repeat(64);
    const pays = [
      { kind: 'unshielded', token: PUBLIC, amount: '7' },
      { kind: 'unshielded', token: PUBLIC, amount: '8' }
    ];
    const d = aDevice({
      publicBalances: [{ token: PUBLIC, amount: '14' }],
      retryPayments: async () => ({ asset: PUBLIC, payments: pays }),
      retryOrder: async () => ({ ...RETRY_ORDER, pays: paysFor(pays, PUBLIC) })
    });
    const refused = await sendRetryFromDevice(d.doors, { ...RETRY, asset: PUBLIC }).catch((e) => e);
    /* RED WHEN: a retry sent again checks private money only, so its public payments go to the chain unasked. */
    expect(refused?.name).toBe('VaultCannotPayThisProposal');
    expect(serviceCalls(d.log)).toEqual([]);
  });

  it('6. NOTHING A RETRY SENT FROM THIS DEVICE CARRIES TO THE COMPANY IS A NOTE, THE POOL OR A BALANCE', async () => {
    const d = aDevice({ standings: [round({ id: 'prp_r', raisedAt: 'now' })] });
    await sendRetryFromDevice(d.doors, RETRY);
    const toTheCompany = d.log.filter((l) => /^(retry|send|standing) /u.test(l)).join('\n');
    /* RED WHEN: a retry's request gains a note, the pool, a balance or the vault's holdings. */
    for (const n of PLENTY) {
      expect(toTheCompany).not.toContain(n.nonce);
      expect(toTheCompany).not.toContain(n.value.toString());
    }
    expect(toTheCompany).not.toMatch(/nonce|pool|balance|held|notes/u);
  });
});

describe('A PROPOSAL STANDS WHERE THE CHAIN SAYS, NEVER WHERE THE SERVICE ANSWERS: A LEG AND A RETRY RAISED HERE', () => {
  const NEVER: RoundOnChain = { held: 'never', approvals: 0 };
  const HELD: RoundOnChain = { held: 'open', approvals: 0, raisedAt: 1 };
  const LEG_RAISE = { runId: 'run_1', viewingKey: 'vk', vault: VAULT, opensAt: '1', closesAt: '2' };
  const RETRY_RAISE = { ...LEG_RAISE, indices: [1, 2] };
  /* The company's answer to the raise this device filed with its proven call. */
  const filedWith = (d: ReturnType<typeof aDevice>) => () =>
    d.doors.service.file!('acc_1', {
      proposal: signProposalFiling(
        'acc_1',
        {
          id: 'prp_1',
          digest: 'dd'.repeat(32),
          chainId: ORDER.chainId,
          keyEpoch: 0,
          createdAt: new Date(0).toISOString(),
          sealed: { iv: '', tag: '', body: '' }
        },
        material.signingSecret
      ),
      tx: 'TX-propose',
      version: DEVICE_RAISE_VERSION,
      salt: SALT
    });

  it('a leg raised from this device is raised only when the chain holds it, whatever the service answers', async () => {
    const claimed = aDevice({ file: async () => round({ raisedAt: 'now', txRef: 't1' }), chainSays: () => NEVER });
    seams.raiseLeg = filedWith(claimed);
    /* RED WHEN: a leg is reported raised on the service's word that the chain holds it - a person is told it is raised when it is not. */
    await expect(raiseRunOnDevice(legRaiseDoorsServing(claimed.doors), LEG_RAISE)).rejects.toThrow(
      /^this proposal was sent and the chain has not shown it yet/u
    );

    const unsaid = aDevice({ file: async () => round(), chainSays: () => HELD });
    seams.raiseLeg = filedWith(unsaid);
    const seen = await raiseRunOnDevice(legRaiseDoorsServing(unsaid.doors), LEG_RAISE);
    /* RED WHEN: a leg the chain holds is waited on because the service did not say so - the device asks again for what it already knows. */
    expect(seen.raisedAt).toBeDefined();
    expect(unsaid.log.filter((l) => l.startsWith('standing'))).toEqual([]);
  });

  it('a retry raised from this device is raised only when the chain holds it, whatever the service answers', async () => {
    const claimed = aDevice({ file: async () => round({ raisedAt: 'now', txRef: 't1' }), chainSays: () => NEVER });
    seams.raiseRetry = filedWith(claimed);
    /* RED WHEN: a retry is reported raised on the service's word that the chain holds it - the people it pays are told it is on its way when it is not. */
    await expect(raiseRetryOnDevice(legRaiseDoorsServing(claimed.doors), RETRY_RAISE)).rejects.toThrow(
      /^this retry was sent and the chain has not shown it yet/u
    );

    const unsaid = aDevice({ file: async () => round(), chainSays: () => HELD });
    seams.raiseRetry = filedWith(unsaid);
    const seen = await raiseRetryOnDevice(legRaiseDoorsServing(unsaid.doors), RETRY_RAISE);
    /* RED WHEN: a retry the chain holds is waited on because the service did not say so. */
    expect(seen.raisedAt).toBeDefined();
    expect(unsaid.log.filter((l) => l.startsWith('standing'))).toEqual([]);
  });
});

describe("A RAISE UNDER ANOTHER PROPOSAL'S IDENTITY IS NEVER HELD BY THE CHAIN", () => {
  it("a raise handed over under another proposal's identity is neither built nor sent, so the chain holds neither", async () => {
    const other = 'ee'.repeat(32);
    const d = aDevice({ raiseOrder: async () => ({ ...ORDER, order: { ...ORDER.order, proposal: other } }) });
    /* RED WHEN: a raise built for one proposal is sent as another's - the chain then holds a proposal nobody wrote down. */
    await expect(sendRaiseFromDevice(d.doors, { runId: 'run_1', viewingKey: 'vk' })).rejects.toThrow(
      /not the proposal it wrote down/u
    );
    expect(d.log.filter((l) => /^(build|send|state)/u.test(l))).toEqual([]);
  });

  it("a send answered under another proposal's identity or name is refused, and nothing is read or waited on from it", async () => {
    const other = 'ee'.repeat(32);
    const d = aDevice({ send: async (id) => round({ id, chainId: other, raisedAt: 'now', txRef: 't1' }) });
    /* RED WHEN: the service's answer to a send names another proposal's identity and this device reads that proposal's standing as the raise's own. */
    await expect(sendRaiseFromDevice(d.doors, { runId: 'run_1', viewingKey: 'vk' })).rejects.toThrow(
      /answered about another proposal than the one this device asked about/u
    );
    const renamed = aDevice({ send: async () => round({ id: 'prp_other', chainId: ORDER.chainId, raisedAt: 'now' }) });
    /* RED WHEN: an answer under another proposal's name is taken as the answer for the proposal sent. */
    await expect(sendRaiseFromDevice(renamed.doors, { runId: 'run_1', viewingKey: 'vk' })).rejects.toThrow(
      /answered about another proposal than the one this device asked about/u
    );
    /* RED WHEN: the refusal of an answer after a send says nothing was sent. */
    expect(
      nothingWasSentBy(
        (() => {
          try {
            theRoundAsked(round({ id: 'prp_other' }), 'prp_1');
          } catch (e) {
            return e;
          }
        })()
      )
    ).toBe(false);
  });

  it("an approval answered under another proposal's identity is refused, so the wait never ends on another proposal's count", async () => {
    const d = aDevice({
      approve: async () => round({ chainId: 'ee'.repeat(32), approvalCount: 9 }),
      chainSays: (r) => ({
        held: 'open',
        approvals: r.approvalCount ?? 1,
        raisedAt: 1,
        approvedHere: r.approvalCount === 9
      })
    });
    /* RED WHEN: the service answers an approval with another proposal's identity and its count ends this approval's wait. */
    await expect(approveOnDevice(d.doors, { round: round(), viewingKey: 'vk' })).rejects.toThrow(
      /answered about another proposal than the one this device asked about/u
    );
    const late = aDevice({ standings: [round({ id: 'prp_other' })] });
    /* RED WHEN: a standing answered under another proposal's name is read as the standing of the one shown. */
    await expect(approveOnDevice(late.doors, { round: round(), viewingKey: 'vk' })).rejects.toThrow(
      /answered about another proposal than the one this device asked about/u
    );
  });
});

/*
 * A governance change over a service that answers what a case tells it to and a builder that writes down what it is asked
 * for. The company's records are the ones the founding seat signed; what a proposal opens as is the one change asked for.
 */
describe("A FINISHED CALL GOES STRAIGHT TO THE CHAIN FROM THE PERSON'S OWN WALLET WHEN THE ACT ASKS", () => {
  const own = signingPublicKeyOf(material.signingSecret as Hex);
  const relayed = (d: ReturnType<typeof aDevice>) => d.log.filter((l) => /^(send|approve|cancel) /u.test(l));

  it("a raise written down is sent by the wallet, as the one propose call to the company's account, and the service is only asked where it stands", async () => {
    const d = aDevice({ straight: true });
    const done = await sendRaiseFromDevice(d.doors, { runId: 'run_1', viewingKey: 'vk', asset: TOKEN });
    expect(done.raisedAt).toBeDefined();
    /* RED WHEN: a raise the act sends straight to the chain is still relayed by the service, or not sent by the wallet at all. */
    expect(relayed(d)).toEqual([]);
    expect(d.log).toContain(`to the chain account-call propose TX-propose on ${'ac'.repeat(32)}`);
    expect(d.log).toContain('standing prp_1');
  });

  it("an approval is sent by the wallet and never relayed, and the wait still ends only on the chain's count of this seat", async () => {
    const d = aDevice({ straight: true, heldBefore: { ['cc'.repeat(32)]: 1 } });
    const done = await approveOnDevice(d.doors, { round: round(), viewingKey: 'vk' });
    /* RED WHEN: an approval sent straight to the chain is relayed by the service as well, so it is sent twice. */
    expect(relayed(d)).toEqual([]);
    expect(d.log).toContain(`to the chain account-call approve TX-approve on ${'ac'.repeat(32)}`);
    expect(done.approvalCount).toBe(2);
  });

  it("a withdrawal is sent by the wallet, and the service's record is closed only after the chain no longer holds the proposal", async () => {
    const d = aDevice({
      straight: true,
      standings: [round({ raisedAt: 'then', txRef: 't1' })],
      heldBefore: { ['cc'.repeat(32)]: 0 },
      whileHeld: { raisedHere: true },
      closed: async (id, body) => {
        d.log.push(`closed ${id} ${body.how} ${body.filer}`);
        return round({ status: 'cancelled' });
      }
    });
    const done = await withdrawOnDevice(d.doors, { round: round(), viewingKey: 'vk' });
    expect(done.withdrawal).toBe('withdrawn');
    /* RED WHEN: a withdrawal sent straight to the chain is relayed too, or the service's record is left open. */
    expect(relayed(d)).toEqual([]);
    const sent = d.log.indexOf(`to the chain account-call cancel TX-cancel on ${'ac'.repeat(32)}`);
    const closed = d.log.indexOf(`closed prp_1 withdrawn ${own}`);
    expect(sent).toBeGreaterThanOrEqual(0);
    expect(closed).toBeGreaterThan(sent);
  });

  it('a device that reaches no wallet sends nothing on the chain path, and says nothing was sent', async () => {
    const d = aDevice({ straight: 'no-wallet', heldBefore: { ['cc'.repeat(32)]: 1 } });
    const e = await approveOnDevice(d.doors, { round: round(), viewingKey: 'vk' }).then(
      () => null,
      (x: unknown) => x
    );
    /* RED WHEN: with no wallet to send it, an approval asked for the chain path falls back to the service, or is said as maybe sent. */
    expect(nothingWasSentBy(e)).toBe(true);
    expect(relayed(d)).toEqual([]);
  });

  it('without a path named, every call goes through the service as before and the wallet sends nothing', async () => {
    const d = aDevice();
    await sendRaiseFromDevice(d.doors, { runId: 'run_1', viewingKey: 'vk', asset: TOKEN });
    /* RED WHEN: the service path stops relaying, or the wallet is asked to send a call the service relays. */
    expect(relayed(d)).toEqual([`send prp_1 TX-propose ${DEVICE_RAISE_VERSION}`]);
    expect(d.log.some((l) => l.startsWith('to the chain'))).toBe(false);
  });
});
