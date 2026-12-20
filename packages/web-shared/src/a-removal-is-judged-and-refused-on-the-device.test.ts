/** A removal is judged at the head its raise passed, and refused on the device before anything is sent when it cannot stand. */

import { readFileSync } from 'node:fs';

import { describe, expect, it, vi } from 'vitest';

import { messageOf } from '../../../src/core/what-was-thrown.js';
import {
  aCompany,
  ADA,
  BO,
  CY,
  KEY,
  notARefusal,
  opensTheRound,
  removalOf,
  seams
} from './a-signer-is-removed-from-the-devices.test-support.js';
import { approveOnDevice } from './proposal-approved-on-device.js';
import { NotOpenedOnThisDevice } from './round-opened-here.js';

vi.mock('./spending-policy-read-here.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  bandsInForceHere: async () => seams.bands
}));
vi.mock('./round-opened-here.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  openTheRoundHere: (...a: unknown[]) => opensTheRound(a)
}));
/* The account's asset blinding a raise commits with, from the state its founding seat signed: not this file's subject. */
vi.mock('./run-rebuilt-here.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  assetBlindingHere: async () => '55'.repeat(32)
}));
/* Every proposal the service lists is one the company's records name: a withheld proposal is `listedHere`'s own subject. */
vi.mock('./vault-page-doors.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  listedHere: (_h: unknown, _s: unknown, served: unknown) => served
}));

describe('A REMOVAL IS JUDGED AT THE END OF THE BLOCK THAT RAISED IT', () => {
  /* While the raise is proved and sent, `ms` of block time pass. */
  const aSlowRaise = (co: ReturnType<typeof aCompany>, ms: number) =>
    co.whileTheRaiseIsSent(() => {
      co.later(ms);
    });

  it('A RAISE PASSING AN OLDER HEAD IS JUDGED AT THE END OF ITS BLOCK ALL THE SAME, AND APPROVED AND CARRIED OUT', async () => {
    const co = aCompany();
    co.raisePasses(co.headOf(0));
    expect((await co.deviceOf(ADA).remove(BO)).state).toBe('waiting-for-approvals');
    /* RED WHEN: the head a raise passed to the chain decides what the leaver keeps, or holds the removal off. */
    expect((await co.deviceOf(CY).remove(BO)).state).toBe('done');
    expect(co.chain.has(BO.seat)).toBe(false);
  });

  it('A RAISE IS APPROVED AND CARRIED OUT HOWEVER MUCH BLOCK TIME PASSED SINCE THE HEAD IT PASSED', async () => {
    const co = aCompany();
    aSlowRaise(co, 24 * 60 * 60 * 1000);
    expect((await co.deviceOf(ADA).remove(BO)).state).toBe('waiting-for-approvals');
    /* RED WHEN: an honest raise is refused for the block time between its head and its raise. */
    expect((await co.deviceOf(CY).remove(BO)).state).toBe('done');
    expect(co.chain.has(BO.seat)).toBe(false);
  });

  it("A DEVICE THAT HAS NOT CHECKED THE COMPANY'S RECORDS UP TO THE HEAD THE CHAIN HOLDS STILL RAISES A REMOVAL: THE RAISER WRITES NO BOUNDARY", async () => {
    const co = aCompany();
    co.anchorsWhatIsFiled();
    co.checksShort();
    /* RED WHEN: a raise or the raiser's approval waits on the raiser's records, which no longer decide what the leaver keeps. */
    expect((await co.deviceOf(ADA).remove(BO)).state).toBe('waiting-for-approvals');
    expect(co.log.filter((x) => x.startsWith('raise'))).toEqual(['raise remove bo']);
  });

  it("A RAISE THE WALLET'S INDEXER DOES NOT YET HOLD IS NOT APPROVED, ON THE RAISER'S DEVICE OR ANY OTHER: THE CHAIN IS READ AGAIN", async () => {
    const lags = aCompany();
    lags.raiseTimeUnread();
    /* RED WHEN: the raiser's own approval goes ahead while the wallet's indexer has not read the raise's block. */
    await expect(lags.deviceOf(ADA).remove(BO)).rejects.toThrow(/has not shown it yet/u);
    expect(lags.log).toEqual(['raise remove bo']);
    /* How many reads of the account's history an approval makes before it is sent, measured on an honest twin. */
    const twin = aCompany();
    await twin.deviceOf(ADA).remove(BO);
    const before = twin.reads().reads;
    await twin.deviceOf(CY).remove(BO);
    const last = twin.reads().readsAtApproval;
    expect(last).toBeGreaterThan(before);
    const co = aCompany();
    expect((await co.deviceOf(ADA).remove(BO)).state).toBe('waiting-for-approvals');
    /*
     * The indexer loses the raise at the read the check of the removal makes, the one its head is judged by: the read
     * before the approval's own last look at where the proposal stands.
     */
    co.losesTheRaiseAt(last - 1);
    /* RED WHEN: an approval goes ahead for a raise the wallet's indexer no longer holds, so how recent its head is goes unjudged. */
    await expect(co.deviceOf(CY).remove(BO)).rejects.toThrow(/Read the chain again/u);
    expect(co.log.filter((x) => x.startsWith('approve by cy'))).toEqual([]);
  });

  it('A REMOVAL A DEVICE REFUSES GETS NO APPROVAL AND NO FILING FROM IT', async () => {
    const co = aCompany();
    expect((await co.deviceOf(ADA).remove(BO)).state).toBe('waiting-for-approvals');
    const round = [...co.rounds.values()][0]!;
    round.atRaise = { ...round.atRaise, seatBar: round.opened.retirement!.threshold + 1 };
    const [ada, cy] = [co.deviceOf(ADA), co.deviceOf(CY)];
    await expect(ada.remove(BO)).rejects.toThrow(/when it was raised/u);
    await expect(cy.remove(BO)).rejects.toThrow(/when it was raised/u);
    /* RED WHEN: a device approves or files anything for a removal it refuses. */
    expect(co.log.filter((x) => x.startsWith('approve') || x.startsWith('file') || x.startsWith('carry'))).toEqual([]);
    expect(co.dir.seats.find((x) => x.seat === BO.seat)!.retired).toBeNull();
  });

  it("A REMOVAL THE SERVICE KEEPS THAT THE WALLET'S INDEXER NEVER SHOWED RAISED IS SENT AGAIN, NOT JUDGED AS RAISED", async () => {
    const co = aCompany();
    expect((await co.deviceOf(ADA).remove(BO)).state).toBe('waiting-for-approvals');
    const raised = co.log.length;
    co.neverRaisedOnTheChain();
    /* RED WHEN: a staying device judges as raised a removal the chain never showed, and refuses where it should send the raise again. */
    await expect(co.deviceOf(CY).remove(BO)).rejects.toThrow(/has not shown it yet/u);
    expect(co.log.slice(raised).filter((x) => x.startsWith('approve by cy'))).toEqual([]);
  });

  it('A DEVICE WHOSE CHECK OF THE RECORDS STOPPED SHORT OF THE HEAD AT THE RAISE STILL APPROVES IT: APPROVING JUDGES NO BOUNDARY', async () => {
    const co = aCompany();
    co.anchorsWhatIsFiled();
    expect((await co.deviceOf(ADA).remove(BO)).state).toBe('waiting-for-approvals');
    co.checksShort();
    /* RED WHEN: an approval is held up by how far this device checked the records, which decides nothing the approval signs. */
    expect((await co.deviceOf(CY).remove(BO)).state).toBe('done');
    expect(co.log.filter((x) => x.startsWith('approve'))).toEqual(['approve by cy']);
  });
});

describe('NOTHING IN THE REMOVAL READS THE SUPER ADMINS', () => {
  it("THE REMOVAL'S CODE NAMES NO COMMITTEE AND NO SUPER ADMIN", () => {
    const source = ['./signer-removed-on-device.ts', './retirement-signed-here.ts', './seats-leaving-here.ts']
      .map((file) => readFileSync(new URL(file, import.meta.url), 'utf8'))
      .join('\n');
    const removal = source.slice(source.indexOf('/* ── A SIGNER REMOVED, FROM THIS DEVICE'));
    expect(removal.length).toBeGreaterThan(1000);
    /* RED WHEN: a check, rule or refusal of a signer's removal reads the account's committee or the super admin role. */
    expect(removal.match(/committee|super.?admin/giu) ?? []).toEqual([]);
  });
});

describe('A REMOVAL IS COUNTED AT THE BANDS OF THE SPENDING POLICIES IN FORCE, ON THE DEVICE', () => {
  it('a removal leaving a vault short of the approvals its policy band asks for is refused before anything is sent, and one that leaves enough is raised', async () => {
    const wide = 'cc'.repeat(32);
    try {
      seams.bands = [{ vault: wide, band: 3 }];
      const short = aCompany();
      /* RED WHEN: the device counts a removal's approvers with no bands, so a vault is left unable to pay a run its policy band holds. */
      await expect(short.deviceOf(ADA).remove(BO)).rejects.toThrow(
        /leave a vault unable to pay: company-wide runs \(its runs need 3 approvals and 2 signers could give them\)/u
      );
      expect(short.log).toEqual([]);
      seams.bands = [{ vault: wide, band: 2 }];
      const enough = aCompany();
      /* RED WHEN: a band the stayers still meet refuses the removal. */
      expect((await enough.deviceOf(ADA).remove(BO)).state).toBe('waiting-for-approvals');
      expect(enough.log[0]).toBe('raise remove bo');
    } finally {
      seams.bands = [];
    }
  });
});

describe('A REMOVAL STOPPED AFTER ITS APPROVAL WAS SENT IN THE SAME PRESS SAYS IT MAY HAVE BEEN SENT', () => {
  it('an approval whose page cannot file the retirement, or whose retirement waits for the anchor, is never told as nothing sent', async () => {
    const { nothingWasSentBy } = await import('./governed-call-on-device.js');
    const co = aCompany();
    await co.deviceOf(ADA).remove(BO);
    const unfiled = await co
      .deviceOf(CY, { files: false })
      .remove(BO)
      .then(notARefusal, (e: unknown) => e);
    /* RED WHEN: a press that sent its approval and then could not file the retirement is told as one that sent nothing. */
    expect(messageOf(unfiled)).toMatch(
      /cannot file a retirement.*may have gone through and stands; nothing more is sent\./u
    );
    /* RED WHEN: the words claim an approval was sent by a press that may only carry out. */
    expect(messageOf(unfiled)).not.toMatch(/your approval/u);
    expect(nothingWasSentBy(unfiled)).toBe(false);
    const unlanded = aCompany();
    await unlanded.deviceOf(ADA).remove(BO);
    unlanded.retirementNotAnchored();
    const filed = await unlanded
      .deviceOf(CY, { anchors: false })
      .remove(BO)
      .then(notARefusal, (e: unknown) => e);
    /* RED WHEN: a press that filed the retirement, which then waits for the anchor, is told as one that sent nothing. */
    expect(messageOf(filed)).toMatch(
      /the retirement among them, are filed and not yet anchored.*may have gone through and stands; nothing more is sent\./u
    );
    expect(nothingWasSentBy(filed)).toBe(false);
  });
});

describe('A REMOVAL THE CHAIN WOULD REFUSE FOR ITS NEW THRESHOLD IS REFUSED AT THE RAISE, ON THE DEVICE', () => {
  it('a removal leaving fewer signers than a new threshold or a policy change needs is refused before anything is sent; one the stayers can meet is raised', async () => {
    const co = aCompany();
    /* RED WHEN: the device raises a removal whose new threshold is above the signers left, which the chain refuses at the carrying out. */
    await expect(co.deviceOf(ADA).remove(BO, 3)).rejects.toThrow(/Nothing was (sent|approved)\.$/u);
    expect(co.log).toEqual([]);
    const policy = aCompany({ bar: 3 });
    /* RED WHEN: the device raises a removal leaving fewer signers than a policy change needs, which the chain refuses at the carrying out. */
    await expect(policy.deviceOf(ADA).remove(BO)).rejects.toThrow(
      /not raised from this device: once this signer is removed the company has 2 signers left, and a policy change needs 3 approvals.*Nothing was sent\.$/u
    );
    expect(policy.log).toEqual([]);
    /* A company made last is the one whose proposals this file's device opens. */
    expect((await aCompany().deviceOf(ADA).remove(BO, 2)).state).toBe('waiting-for-approvals');
  });
});

describe('A PROPOSAL THIS DEVICE CANNOT OPEN IS NAMED WITH THE SEAT THAT RAISED IT, WHICH ALONE CAN WITHDRAW IT', () => {
  it('an approval held up by a proposal that does not open names it, the seat that raised it, and that only that signer withdraws it', async () => {
    const opens = seams.opens;
    try {
      const co = aCompany({ bar: 2 });
      const blocking = co.raisedBy(BO, removalOf(CY), { anchored: true });
      const run = co.raisedBy(ADA, undefined, { anchored: true });
      seams.opens = async (id) => {
        if (id === blocking.id)
          throw new NotOpenedOnThisDevice('its removal is sealed in a shape this device does not read.', {
            kind: 'remove-signer'
          });
        return co.rounds.get(id)!.opened;
      };
      const said = await approveOnDevice(co.deviceOf(CY).doors, { round: run, viewingKey: KEY }).then(
        notARefusal,
        (e: unknown) => e
      );
      /* RED WHEN: the refusal does not say which proposal holds it up, which seat raised it, or that only that signer can withdraw it. */
      expect(messageOf(said)).toMatch(
        new RegExp(
          `proposal ${blocking.id} did not open on this device \\(its removal is sealed in a shape this device does not read\\. .*\\)\\. ` +
            `Only the signer who raised it, seat ${BO.seat}, can withdraw it, and until then it stays open, since a proposal of the company never expires`,
          'u'
        )
      );
      /* RED WHEN: a refusal that reading again never clears tells the person to read again. */
      expect(messageOf(said)).toMatch(/Nothing was sent\.$/u);
      seams.opens = async (id) => {
        if (id === blocking.id) throw new Error('its record is sealed in a shape this device does not read');
        return co.rounds.get(id)!.opened;
      };
      const unknown = await approveOnDevice(co.deviceOf(CY).doors, { round: run, viewingKey: KEY }).then(
        notARefusal,
        (e: unknown) => e
      );
      /* RED WHEN: a proposal whose kind was never read is said to be withdrawn only by its raiser and never to expire, though a payroll run is neither. */
      expect(messageOf(unknown)).toMatch(
        /Its kind could not be read\. If it is a payroll run, any signer can withdraw it before its window opens, and it closes once its window has passed/u
      );
      expect(messageOf(unknown)).not.toMatch(/never expires/u);
      seams.opens = async (id) => {
        if (id === blocking.id)
          throw new NotOpenedOnThisDevice('its removal is sealed in a shape this device does not read.', {
            kind: 'remove-signer'
          });
        return co.rounds.get(id)!.opened;
      };
      co.dir = {
        ...co.dir,
        seats: co.dir.seats.map((x) => (x.seat === BO.seat ? { ...x, retired: true as const } : x))
      };
      const left = await approveOnDevice(co.deviceOf(CY).doors, { round: run, viewingKey: KEY }).then(
        notARefusal,
        (e: unknown) => e
      );
      /* RED WHEN: the company is sent to a raiser who is no longer seated, and so can never withdraw it, rather than to its super admins. */
      expect(messageOf(left)).toMatch(
        new RegExp(
          `The signer who raised it, seat ${BO.seat}, is no longer seated, so no signer can withdraw it, and it never expires: the company's super admins clear it on the network`,
          'u'
        )
      );
    } finally {
      seams.opens = opens;
    }
  });

  it('a removal is refused while an invitation that does not open is open, naming it and its raiser; one that opens as another kind is passed over', async () => {
    const opens = seams.opens;
    try {
      const co = aCompany({ bar: 2 });
      const invitation = co.raisedBy(
        CY,
        { kind: 'add-signer', address: 'ad'.repeat(32), scope: 'cc'.repeat(32), threshold: '2' },
        { anchored: true }
      );
      seams.opens = async (id, onlyKind) => {
        if (id === invitation.id && onlyKind === 'add-signer')
          throw new NotOpenedOnThisDevice('its invitation is signed by no seat this device believes.', {
            kind: 'add-signer'
          });
        if (id === invitation.id) throw new NotOpenedOnThisDevice('not a removal', { kind: 'add-signer' });
        return co.rounds.get(id)!.opened;
      };
      /* RED WHEN: an invitation that does not open is read as none, so a removal goes ahead though that seat may raise its bar for good. */
      await expect(co.deviceOf(ADA).remove(BO)).rejects.toThrow(
        new RegExp(
          `Proposal ${invitation.id} did not open on this device .*Only the signer who raised it, seat ${CY.seat}, can withdraw it.*Whether it raises the approvals this removal needs cannot be told\\. Anything this press already sent may have gone through and stands; nothing more is sent\\.`,
          'u'
        )
      );
      expect(co.log).toEqual([]);
      seams.opens = async (id, onlyKind) => {
        if (id === invitation.id)
          throw new NotOpenedOnThisDevice('not an invitation', {
            kind: onlyKind === 'add-signer' ? 'set-threshold' : 'add-signer'
          });
        return co.rounds.get(id)!.opened;
      };
      /* RED WHEN: a proposal of another kind holds a removal up. */
      expect((await co.deviceOf(ADA).remove(BO)).state).toBe('waiting-for-approvals');
      const fraction = aCompany({ bar: 2 });
      const odd = fraction.raisedBy(
        CY,
        { kind: 'add-signer', address: 'ad'.repeat(32), scope: 'cc'.repeat(32), threshold: '2.5' },
        { anchored: true }
      );
      seams.opens = async (id) => fraction.rounds.get(id)!.opened;
      /* RED WHEN: an invitation setting a threshold that is not a whole number is compared with the bar as a number, and the removal goes ahead. */
      await expect(fraction.deviceOf(ADA).remove(BO)).rejects.toThrow(
        new RegExp(
          `Proposal ${odd.id} adds a signer whose seat sets the approvals the company needs to 2\\.5, which is not a whole number`,
          'u'
        )
      );
      expect([fraction.log, odd.id.length > 0]).toEqual([[], true]);
      const huge = aCompany({ bar: 2 });
      const big = huge.raisedBy(
        CY,
        {
          kind: 'add-signer',
          address: 'ad'.repeat(32),
          scope: 'cc'.repeat(32),
          threshold: '9007199254740993'
        },
        { anchored: true }
      );
      seams.opens = async (id) => huge.rounds.get(id)!.opened;
      const tooBig = await huge
        .deviceOf(ADA)
        .remove(BO)
        .then(notARefusal, (e: unknown) => e);
      /* RED WHEN: an invitation setting a whole number past what a number counts exactly refuses every removal in words that name no proposal. */
      expect(messageOf(tooBig)).toMatch(
        new RegExp(
          `Proposal ${big.id} adds a signer whose seat sets the approvals the company needs to 9007199254740993 once it is taken, above the 2 .*may have gone through and stands; nothing more is sent\\.`,
          'u'
        )
      );
      const { nothingWasSentBy } = await import('./governed-call-on-device.js');
      /* RED WHEN: a refusal the carrying out's check may reach after this press sent its approval is told as nothing sent. */
      expect(nothingWasSentBy(tooBig)).toBe(false);
    } finally {
      seams.opens = opens;
    }
  });
});

describe('A REMOVAL OF A SEAT WITHDRAWN BEFORE IS FOUND, SO THE PERSON RAISING IT AGAIN IS TOLD', () => {
  it('a removal the chain closed by a withdrawal is listed for its seat; an open one, or one of another seat, is not', async () => {
    const { removalsOpenHere } = await import('./seats-leaving-here.js');
    const withdrawnOf = async (doors: Parameters<typeof removalsOpenHere>[0], leaf: string) =>
      (await removalsOpenHere(doors, KEY, false))
        .filter((x) => x.leaf === leaf && x.status === 'cancelled')
        .map((x) => x.id);
    const co = aCompany({ bar: 2 });
    await co.deviceOf(ADA).remove(BO);
    const [first] = [...co.rounds.values()];
    const ada = co.deviceOf(ADA).doors;
    /* RED WHEN: a removal still open is told as withdrawn. */
    expect(await withdrawnOf(ada, BO.seat)).toEqual([]);
    co.withdrawnOnTheChain(first!.chainId);
    /* RED WHEN: a removal of this seat the chain closed by a withdrawal is not found, so it is raised again with nothing said. */
    expect(await withdrawnOf(ada, BO.seat)).toEqual([first!.id]);
    expect(await withdrawnOf(ada, CY.seat)).toEqual([]);
  });
});
