/* A change to the company raised, approved and carried out from a device stands where the chain says, never where the service answers. */
import { seatBarOf } from 'midnight-identity/profile/records-key';
import { pureCircuits } from 'vaults-contracts/account';
import { canonical, newSigningKeypair, newSymmetricKey, seal } from 'vaults-core/core/crypto.js';
import { signedFoundingState } from 'vaults-core/core/founding-state.js';
import { sealRoster } from 'vaults-core/core/roster-record.js';
import { approverRosterFrom, EVERY_RIGHT } from 'vaults-core/core/vault-approvers.js';
import { signCompanyFiling } from 'vaults-core/midnight/sealed-record-wire.js';
import { holdersAdopting } from 'vaults-core/testing/account-holders-adopting.js';
import { accountAddressFrom } from 'vaults-core/testing/branded-ids.js';
import { describe, expect, it, vi } from 'vitest';

import { ClosedNotCarriedOut } from './company-change-carried-here.js';
import {
  changeThresholdOnDevice,
  changeVaultThresholdOnDevice,
  type GovernanceDoors,
  type GovernedThroughTheRecords,
  governOnDevice
} from './company-change-on-device.js';
import type { GovernanceOnTheWire, OpenedRound, RoundOnChain } from './governed-call-builder.js';
import { nothingWasSentBy, type RoundOnThePage, SentAndNotYetSeen } from './governed-call-on-device.js';
import { governedCallServiceThrough } from './governed-call-through-the-view.js';
import { seams } from './made-here-stood-in.test-support.js';
import { ApprovalNotOwed } from './proposal-approved-on-device.js';
import type * as RoundOpenedHere from './round-opened-here.js';
import { recordsHereServing } from './testing/a-device-reads-only-what-a-test-serves.js';
import { heldEntering } from './testing/record-tree-double.js';
import { enteringInto } from './testing/records-entered.js';
import { theWalletSends } from './testing/the-persons-wallet-sends.js';
import { viewOver } from './testing/writes-over-a-send.js';
import type { DirectoryBelieved } from './vault-page-doors.js';

/* Who raised each proposal, as the opener believes it, where a test does not say: a seat of the company's under no removal. */
vi.mock('./round-opened-here.js', async (importOriginal) =>
  (await import('./made-here-stood-in.test-support.js')).openedAsStoodIn(await importOriginal<typeof RoundOpenedHere>())
);

const GOVERNED_ID = 'aa'.repeat(32);
const GOVERNED_SALT = 'cd'.repeat(32);
const GOVERNED_KEY = newSymmetricKey();
const founder = newSigningKeypair();
const FOUNDING_SEAT = '41'.repeat(32);
const COMMITTEE = { tag: 'schnorr', value: '7a'.repeat(32) };
const FOUNDING_STATE = signedFoundingState(
  'acc_1',
  {
    keyEpoch: 0,
    sealed: seal(
      canonical({ state: {}, blinding: { assetBlinding: '55'.repeat(32), payRecordKey: 'ab'.repeat(32) } }),
      GOVERNED_KEY
    )
  },
  founder.secret
);
const THREE: GovernanceOnTheWire = { kind: 'threshold', threshold: '3' };
/* The company's first roster, which its founding seat anchored with the first state: no signer is seated beside it before. */
const FOUNDING_ROSTER = signCompanyFiling(
  sealRoster('acc_1', { name: 'Acme', signers: [] }, 1, 0, GOVERNED_KEY),
  founder.secret
);

const aGovernedDevice = (o: {
  /** Whether the company already holds a proposal for the change, written down and listed by the service. */
  held?: boolean;
  /** What the service answers to the filing of a new proposal, to the send of one written down, and to a question of where one stands. */
  filed?: Partial<RoundOnThePage>;
  sent?: Partial<RoundOnThePage>;
  standing?: Partial<RoundOnThePage>;
  /** What the chain shows of the proposal until a call sent here closes it, given how often the service was asked where it
   * stands and the calls sent. */
  chain: (asked: number, sent: readonly string[]) => RoundOnChain;
  /** What the chain shows once the call that carries the change out was sent; by default, that call closed it. */
  carried?: RoundOnChain;
  /** What the service answers when it is told the proposal closed; by default it takes it. */
  closed?: () => Promise<RoundOnThePage>;
  /** The approvals the account needs. */
  bar?: number;
  /** The approvals a policy change needs, as the account stores them; absent, none is stored. */
  policyBar?: number;
  /** The change the proposal the company holds opens as; absent, the threshold raised to three. */
  governance?: GovernanceOnTheWire;
  /** The person's wallet read the account without its seat bar. */
  noSeatBar?: boolean;
  /** The chain already holds this seat's approval of the proposal: its raise, sent on an earlier attempt, counted it. */
  alreadyApproved?: boolean;
  /** The proposal opens with no signed filing this device believes, so who raised it cannot be said. */
  filedByNobody?: boolean;
}) => {
  const log: string[] = [];
  /* How many times the service was asked where the proposal stands: each read of the chain that follows sees this many. */
  let asked = 0;
  /* The circuit of each call the person's own wallet sent, in order. */
  const sent: string[] = [];
  const opened: OpenedRound = {
    chainId: GOVERNED_ID,
    digest: '',
    vault: '',
    salt: GOVERNED_SALT,
    summary: '',
    governance: o.governance ?? THREE,
    ...(o.filedByNobody ? { filedBy: undefined } : {})
  };
  seams.opens = async () => opened;
  const page = (over: Partial<RoundOnThePage> = {}): RoundOnThePage => ({
    id: 'prp_gov',
    chainId: GOVERNED_ID,
    status: 'open',
    ...over
  });
  const doors: GovernanceDoors = {
    service: {
      callState: async () => ({ account: 'ac'.repeat(32), blockHash: 'b', accountState: 'AS', parameters: 'PP' }),
      sealedProposals: async () =>
        o.held
          ? [
              {
                createdAt: '2026-10-01',
                id: 'prp_gov',
                accountId: 'acc_1',
                status: 'open',
                digest: 'dd'.repeat(32),
                chainId: GOVERNED_ID,
                approvalCount: 0,
                keyEpoch: 0,
                sealed: { iv: '', tag: '', body: '' }
              }
            ]
          : [],
      file: async () => {
        log.push('file');
        return page(o.filed);
      },
      standing: async (id) => {
        asked += 1;
        log.push(`standing ${id}`);
        return page(o.standing);
      },
      closed: async (id, body) => {
        log.push(`told closed ${id} ${body.how}`);
        return o.closed === undefined ? page({ status: 'executed' }) : o.closed();
      },
      /* A door to the service's read of the chain's bars that a device must never take: asking it fails the case. */
      bars: async () => {
        log.push('bars');
        throw new Error("the device asked the service for the account's bars");
      }
    } as GovernanceDoors['service'],
    builder: {
      governedCall: async ({ order }) => {
        log.push(`build ${order.circuit}`);
        return { tx: `TX-${order.circuit}` };
      },
      proposalIdentity: async () => ({ digest: 'dd'.repeat(32), chainId: GOVERNED_ID, noVault: '00'.repeat(32) })
    },
    material: { signingSecret: founder.secret, blinding: '22'.repeat(32), scope: '33'.repeat(32) },
    accountId: 'acc_1',
    handOver: theWalletSends((_tx, { circuit }) => {
      sent.push(circuit);
      log.push(
        circuit === 'propose' ? 'raise prp_gov' : circuit === 'approve' ? 'approve prp_gov' : `carry prp_gov ${circuit}`
      );
    }),
    records: recordsHereServing({
      directory: async () => {
        /* The account as the person's own wallet read it: its threshold, the policy bar it stores, and the seat bar of the two. */
        const holders = {
          ...holdersAdopting([]),
          committee: [COMMITTEE],
          seats: [FOUNDING_SEAT],
          approvals: o.bar ?? 2,
          policyBar: o.policyBar ?? null,
          seatBar: o.noSeatBar ? undefined : seatBarOf(o.bar ?? 2, o.policyBar ?? null),
          account: accountAddressFrom('ac'.repeat(32))
        };
        const believed: DirectoryBelieved = {
          dir: {
            company: 'acc_1',
            version: 0,
            seats: [
              {
                seat: FOUNDING_SEAT,
                person: 'ada',
                signingKey: founder.publicKey,
                wrappingKey: 'ab'.repeat(32),
                committeeKey: COMMITTEE,
                role: 'admin' as const,
                retired: null
              }
            ]
          },
          // @ts-expect-error: a wallet may read the account without its seat bar (`noSeatBar`), which this device must refuse
          holders,
          another: new Set<string>(),
          at: () => null,
          leafOf: () => null,
          refusedAt: new Set<number>()
        };
        return {
          ...believed,
          records: await heldEntering(
            'acc_1',
            [],
            {
              seat: FOUNDING_SEAT,
              signingSecret: founder.secret,
              records: [FOUNDING_STATE, FOUNDING_ROSTER],
              committee: [COMMITTEE]
            },
            believed
          )
        };
      },
      state: async (id: string) => (id === '0' ? FOUNDING_STATE : null),
      roundIdentity: pureCircuits,
      roundsOnChain: async (ids: readonly string[]) =>
        Object.fromEntries(
          ids.map((id): [string, RoundOnChain] => {
            const by = sent.find((c) => c !== 'propose' && c !== 'approve');
            if (by !== undefined)
              return [id.toLowerCase(), o.carried ?? { held: 'closed', approvals: 0, raisedAt: 1, closedBy: [by] }];
            const approvedHere = o.alreadyApproved === true || sent.includes('approve');
            return [id.toLowerCase(), { approvedHere, ...o.chain(asked, sent) }];
          })
        )
    }),
    filing: {
      seat: FOUNDING_SEAT,
      keyEpoch: 0,
      salt: () => GOVERNED_SALT,
      newId: () => 'prp_gov',
      entered: enteringInto(async () => undefined)
    },
    approvers: async () =>
      approverRosterFrom({
        threshold: 1,
        vaultThresholds: [],
        seated: [1, 2, 3, 4].map((n) => ({ leaf: `e${n}`, rights: EVERY_RIGHT })),
        adoptedVaults: [],
        companyWide: 'cc'.repeat(32)
      }),
    vaultName: () => 'company-wide runs',
    sleep: async () => undefined,
    waitMs: 3,
    everyMs: 1
  };
  return { doors, log };
};

describe('A GOVERNANCE PROPOSAL STANDS WHERE THE CHAIN SAYS, NEVER WHERE THE SERVICE ANSWERS', () => {
  const NEVER: RoundOnChain = { held: 'never', approvals: 0 };
  const change = { viewingKey: GOVERNED_KEY, newThreshold: 3, seated: 4 };

  it('a change written down here is raised only when the chain holds it, whatever the service answers', async () => {
    const d = aGovernedDevice({ filed: { raisedAt: 'now' }, chain: () => NEVER });
    const refused = await changeThresholdOnDevice(d.doors, change).catch((e) => e);
    /* RED WHEN: a proposal is taken as raised on the service's word that the chain holds it - it is approved and carried out before it is there. */
    expect(refused).toBeInstanceOf(SentAndNotYetSeen);
    expect(String(refused.message)).toMatch(/^this proposal was sent and the chain has not shown it yet/u);
    expect(d.log.filter((l) => /^(approve|carry)/u.test(l))).toEqual([]);
  });

  it('a change written down earlier and sent now is raised only when the chain holds it, whatever the service answers', async () => {
    const d = aGovernedDevice({ held: true, sent: { raisedAt: 'now' }, chain: () => NEVER });
    const refused = await changeThresholdOnDevice(d.doors, change).catch((e) => e);
    /* RED WHEN: a proposal sent again is taken as raised on the service's word that the chain holds it. */
    expect(refused).toBeInstanceOf(SentAndNotYetSeen);
    expect(String(refused.message)).toMatch(/^this proposal was sent and the chain has not shown it yet/u);
    expect(d.log.filter((l) => /^(approve|carry)/u.test(l))).toEqual([]);
  });

  it('a seat whose approval the chain already holds approves nothing, and the proposal stands where the chain counts it: enough approvals, and it is carried out', async () => {
    /* The service still counts one; the chain holds this seat's approval, and another signer's lands by the read after it. */
    const d = aGovernedDevice({
      held: true,
      bar: 2,
      alreadyApproved: true,
      standing: { approvalCount: 1 },
      chain: (asked) => ({ held: 'open', approvals: asked > 1 ? 2 : 1, raisedAt: 1 })
    });
    const out = await changeThresholdOnDevice(d.doors, change);
    /* RED WHEN: the count after the chain says this seat already approved is the service's - a proposal the chain has enough approvals for is left waiting. */
    expect(out.state).toBe('done');
    /* RED WHEN: an approval the chain already holds is built and sent again. */
    expect(d.log.filter((l) => /^(build approve|approve|carry)/u.test(l))).toEqual(['carry prp_gov setThreshold']);
  });

  it('a service answer that names an outcome of its own is never taken as where the change stands: the change at its bar is still carried out', async () => {
    /* The service's answer to where the proposal stands carries a field the device's own outcome is named by, saying it is done. */
    const said = { approvalCount: 1, state: 'done' };
    const d = aGovernedDevice({
      held: true,
      bar: 2,
      alreadyApproved: true,
      standing: said,
      chain: (asked) => ({ held: 'open', approvals: asked > 1 ? 2 : 1, raisedAt: 1 })
    });
    const out = await changeThresholdOnDevice(d.doors, change);
    /* RED WHEN: a field the service sent decides the outcome, so a change at its bar is reported done and never carried out. */
    expect(d.log.filter((l) => /^(build approve|approve|carry)/u.test(l))).toEqual(['carry prp_gov setThreshold']);
    expect(out.state).toBe('done');
    expect(out.round?.status).toBe('executed');
  });

  it('a seat whose approval the chain already holds approves nothing, and the proposal stands where the chain counts it: too few approvals, and it is left for the others', async () => {
    /* The service says the bar is met; the chain counts one of the two needed. */
    const d = aGovernedDevice({
      held: true,
      bar: 2,
      alreadyApproved: true,
      standing: { approvalCount: 2 },
      chain: () => ({ held: 'open', approvals: 1, raisedAt: 1 })
    });
    const out = await changeThresholdOnDevice(d.doors, change);
    /* RED WHEN: the count after the chain says this seat already approved is the service's - a proposal short of approvals on the chain is carried out. */
    expect(out.state).toBe('waiting-for-approvals');
    expect(d.log.filter((l) => /^(build approve|approve|carry)/u.test(l))).toEqual([]);
  });

  it('A RAISER RESUMING A CHANGE IT RAISED APPROVES NOTHING, BECAUSE THE CHAIN HOLDS ITS RAISE AS ITS APPROVAL; ANOTHER SEAT APPROVES IT', async () => {
    const raised = {
      viewingKey: GOVERNED_KEY,
      change: THREE,
      summary: 'Change the approval threshold to 3 of 4',
      body: { newThreshold: 3 }
    } as Parameters<typeof governOnDevice>[1];
    const resumed = (alreadyApproved: boolean) =>
      aGovernedDevice({
        held: true,
        bar: 2,
        alreadyApproved,
        chain: () => ({ held: 'open', approvals: 1, raisedAt: 1 })
      });
    const raiser = resumed(true);
    const out = await governOnDevice(raiser.doors, raised);
    /* RED WHEN: a raiser resuming its own change builds an approval the chain already holds. */
    expect(out.state).toBe('waiting-for-approvals');
    expect(raiser.log.filter((l) => /^(build approve|approve)/u.test(l))).toEqual([]);
    const other = resumed(false);
    await governOnDevice(other.doors, raised).catch(() => undefined);
    /* RED WHEN: a seat the chain holds no approval from is told it approved. */
    expect(other.log.filter((l) => /^(build approve|approve)/u.test(l))).toEqual(['build approve', 'approve prp_gov']);
    /* Asked only to approve, a seat whose approval the chain already holds is told so, and nothing is built or sent. */
    const asked = resumed(true);
    const refused = await governOnDevice(asked.doors, { ...raised, approveOnly: GOVERNED_ID }).catch((e: unknown) => e);
    /* RED WHEN: a step asked only to approve tells an approval the chain already held as given. */
    expect(refused instanceof ApprovalNotOwed ? refused.why : refused).toBe('counted');
    expect(asked.log.filter((l) => /^(build approve|approve|carry)/u.test(l))).toEqual([]);
  });

  it('A PROPOSAL A REMOVAL VOIDED, OR THAT MAY BE PAST ITS DEADLINE, IS PASSED OVER AND RAISED AGAIN WHEN THE CHANGE ASKS IT', async () => {
    const asked = {
      viewingKey: GOVERNED_KEY,
      change: THREE,
      summary: 'Change the approval threshold to 3 of 4',
      body: { newThreshold: 3 }
    } as Parameters<typeof governOnDevice>[1];
    for (const dead of [{ outrun: true as const }, { expired: true as const }]) {
      const chain = () => ({ held: 'open' as const, approvals: 1, raisedAt: 1, ...dead });
      const passed = aGovernedDevice({ held: true, bar: 2, chain });
      await governOnDevice(passed.doors, { ...asked, passOverDead: true }).catch(() => undefined);
      /* RED WHEN: a proposal the chain never carries out is approved again rather than raised anew. */
      expect(passed.log.slice(0, 2), Object.keys(dead)[0]).toEqual(['build propose', 'file']);
      const kept = aGovernedDevice({ held: true, bar: 2, chain });
      await governOnDevice(kept.doors, asked).catch(() => undefined);
      expect(kept.log, Object.keys(dead)[0]).not.toContain('file');
    }
  });
});

describe("THE BAR A PROPOSAL IS CARRIED OUT AT IS READ FROM THE PERSON'S OWN WALLET, NEVER FROM THE SERVICE", () => {
  const SEAT_ADDED: GovernedThroughTheRecords = {
    kind: 'add-signer',
    address: 'e5'.repeat(32),
    scope: '5c'.repeat(32)
  };
  const seatAdded: Parameters<typeof governOnDevice>[1] = {
    viewingKey: GOVERNED_KEY,
    change: SEAT_ADDED,
    summary: 'Add a signer',
    body: { signerId: 'sig_1', invite: { address: 'e5'.repeat(32), scope: '5c'.repeat(32) } }
  };

  it('an invitation is left for the invitee only at the seat bar: two approvals at a threshold of two wait while the account stores a policy bar of three', async () => {
    const d = aGovernedDevice({
      held: true,
      bar: 2,
      policyBar: 3,
      governance: SEAT_ADDED,
      alreadyApproved: true,
      chain: () => ({ held: 'open', approvals: 2, raisedAt: 1 })
    });
    /* RED WHEN: adding a signer is counted against the account's threshold, below the seat bar the chain's own seating holds it to. */
    expect((await governOnDevice(d.doors, seatAdded)).state).toBe('waiting-for-approvals');
    expect(d.log.filter((l) => /^carry/u.test(l))).toEqual([]);
    /* At the seat bar it waits for the person invited, and no signer's device carries it out. */
    const met = aGovernedDevice({
      held: true,
      bar: 2,
      policyBar: 3,
      governance: SEAT_ADDED,
      alreadyApproved: true,
      chain: () => ({ held: 'open', approvals: 3, raisedAt: 1 })
    });
    expect((await governOnDevice(met.doors, seatAdded)).state).toBe('waiting-for-the-invitee');
    /* RED WHEN: a signer's device carries out an approved invitation. */
    expect(met.log.filter((l) => /^carry/u.test(l))).toEqual([]);
  });

  it("no device asks the service for the account's bars, and a wallet read without the seat bar is refused, never taken as met", async () => {
    const d = aGovernedDevice({
      held: true,
      bar: 2,
      alreadyApproved: true,
      chain: () => ({ held: 'open', approvals: 2, raisedAt: 1 })
    });
    expect(
      (await changeThresholdOnDevice(d.doors, { viewingKey: GOVERNED_KEY, newThreshold: 3, seated: 4 })).state
    ).toBe('done');
    /* RED WHEN: a device takes the bar a proposal is carried out at from the service's read of the chain rather than its own wallet's. */
    expect(d.log).not.toContain('bars');
    /* RED WHEN: the service's routes still give a device a read of the chain's bars. */
    expect(
      'bars' in
        governedCallServiceThrough(
          viewOver(async () => {
            throw new Error('no route is asked');
          }, 'acc_1')
        )
    ).toBe(false);
    const blind = aGovernedDevice({
      held: true,
      bar: 2,
      noSeatBar: true,
      governance: SEAT_ADDED,
      alreadyApproved: true,
      chain: () => ({ held: 'open', approvals: 2, raisedAt: 1 })
    });
    /* RED WHEN: a wallet read with no seat bar is taken as a bar met, and a signer is seated short of it. */
    await expect(governOnDevice(blind.doors, seatAdded)).rejects.toThrow(
      /did not say how many approvals a change of who is seated needs/u
    );
    expect(blind.log.filter((l) => /^carry/u.test(l))).toEqual([]);
  });
});

describe("NOTHING IS WRITTEN DOWN FROM THIS DEVICE WHILE THE COMPANY'S KEY IS BEING CHANGED", () => {
  it('a governance proposal is not sealed or filed while sealing is paused, and every record still opens', async () => {
    const { CompanyKeyBeingChanged } = await import('./company-key-here.js');
    /* The company's keys while a signer's removal is carried out and the key they held is not yet replaced. */
    const paused = {
      epoch: 0,
      key: GOVERNED_KEY,
      newest: 0,
      keyAt: () => GOVERNED_KEY,
      sealing: () => {
        throw new CompanyKeyBeingChanged("the company's key is being changed");
      }
    };
    const d = aGovernedDevice({ filed: { raisedAt: 'now' }, chain: () => ({ held: 'never', approvals: 0 }) });
    /* RED WHEN: the governance proposal is sealed under the key in force without asking whether sealing is paused. */
    await expect(changeThresholdOnDevice(d.doors, { viewingKey: paused, newThreshold: 3, seated: 4 })).rejects.toThrow(
      CompanyKeyBeingChanged
    );
    expect(d.log).not.toContain('file');
  });
});

describe('A THRESHOLD CHANGE IS CHECKED BEFORE EVERY SEND, AND CARRIED OUT IN A STEP OF ITS OWN', () => {
  const NEVER: RoundOnChain = { held: 'never', approvals: 0 };
  /* Two seats that may approve company-wide runs: a threshold of three would leave those runs unable to be paid. */
  const twoApprovers = () =>
    approverRosterFrom({
      threshold: 2,
      vaultThresholds: [],
      seated: [
        { leaf: 'e1', rights: EVERY_RIGHT },
        { leaf: 'e2', rights: EVERY_RIGHT }
      ],
      adoptedVaults: [],
      companyWide: 'cc'.repeat(32)
    });

  it('a raise written down earlier and sent again is checked first, and one that would leave a vault unable to pay is neither built nor sent', async () => {
    const d = aGovernedDevice({ held: true, sent: { raisedAt: 'now' }, chain: () => NEVER });
    const doors: GovernanceDoors = { ...d.doors, approvers: async () => twoApprovers() };
    /* RED WHEN: a proposal written down and not yet raised is proved and sent again with no check, though carrying it out would leave a vault unable to pay. */
    await expect(
      changeThresholdOnDevice(doors, { viewingKey: GOVERNED_KEY, newThreshold: 3, seated: 4 })
    ).rejects.toThrow(/unable to pay/u);
    expect(d.log.filter((l) => /^(build|raise|file)/u.test(l))).toEqual([]);
  });

  it('a change at its bar can be left for a step that carries it out, and that step approves nothing', async () => {
    const atBar = aGovernedDevice({
      held: true,
      bar: 2,
      alreadyApproved: true,
      chain: () => ({ held: 'open', approvals: 2, raisedAt: 1 })
    });
    /* RED WHEN: a change asked to stop at its bar is carried out in the same call. */
    expect(
      (
        await changeThresholdOnDevice(atBar.doors, {
          viewingKey: GOVERNED_KEY,
          newThreshold: 3,
          seated: 4,
          approveOnly: GOVERNED_ID,
          stopBeforeCarry: true
        })
      ).state
    ).toBe('ready-to-carry');
    expect(atBar.log.filter((l) => /^carry/u.test(l))).toEqual([]);
    const carried = aGovernedDevice({ held: true, bar: 2, chain: () => ({ held: 'open', approvals: 2, raisedAt: 1 }) });
    expect(
      (
        await changeThresholdOnDevice(carried.doors, {
          viewingKey: GOVERNED_KEY,
          newThreshold: 3,
          seated: 4,
          approveOnly: GOVERNED_ID,
          carryOnly: true
        })
      ).state
    ).toBe('done');
    expect(carried.log.filter((l) => /^(build|carry)/u.test(l))).toEqual([
      'build setThreshold',
      'carry prp_gov setThreshold'
    ]);
    const short = aGovernedDevice({ held: true, bar: 2, chain: () => ({ held: 'open', approvals: 1, raisedAt: 1 }) });
    /* RED WHEN: the step that only carries out sends an approval of a change short of its bar. */
    expect(
      (
        await changeThresholdOnDevice(short.doors, {
          viewingKey: GOVERNED_KEY,
          newThreshold: 3,
          seated: 4,
          approveOnly: GOVERNED_ID,
          carryOnly: true
        })
      ).state
    ).toBe('waiting-for-approvals');
    expect(short.log.filter((l) => /^(build|approve|carry)/u.test(l))).toEqual([]);
  });

  it('a change at its bar that would leave a vault unable to pay is refused at the carry, and nothing is built or carried out', async () => {
    const d = aGovernedDevice({
      held: true,
      bar: 2,
      alreadyApproved: true,
      chain: () => ({ held: 'open', approvals: 2, raisedAt: 1 })
    });
    const doors: GovernanceDoors = { ...d.doors, approvers: async () => twoApprovers() };
    /* RED WHEN: the check made before a change is carried out is not made, so a change that leaves a vault unable to pay is carried out. */
    await expect(
      changeThresholdOnDevice(doors, {
        viewingKey: GOVERNED_KEY,
        newThreshold: 3,
        seated: 4,
        approveOnly: GOVERNED_ID,
        carryOnly: true
      })
    ).rejects.toThrow(/unable to pay/u);
    expect(d.log.filter((l) => /^(build|raise|file|carry)/u.test(l))).toEqual([]);
  });

  it('a vault lowered, or raised past the approvals a policy change needs, is carried out only at the seat bar', async () => {
    const VAULT = 'ab'.repeat(32);
    const lowered: GovernanceOnTheWire = { kind: 'vault-threshold', vault: VAULT, threshold: '1' };
    const d = aGovernedDevice({
      held: true,
      bar: 2,
      policyBar: 3,
      governance: lowered,
      alreadyApproved: true,
      chain: () => ({ held: 'open', approvals: 2, raisedAt: 1 })
    });
    /* RED WHEN: a vault lowered is carried out at the account's threshold, below the seat bar the chain carries it out at. */
    expect(
      (
        await changeVaultThresholdOnDevice(d.doors, {
          viewingKey: GOVERNED_KEY,
          vault: VAULT,
          newThreshold: 1,
          seated: 4
        })
      ).state
    ).toBe('waiting-for-approvals');
    expect(d.log.filter((l) => /^carry/u.test(l))).toEqual([]);
    const within: GovernanceOnTheWire = { kind: 'vault-threshold', vault: VAULT, threshold: '3' };
    const met = aGovernedDevice({
      held: true,
      bar: 2,
      policyBar: 3,
      governance: within,
      alreadyApproved: true,
      chain: () => ({ held: 'open', approvals: 2, raisedAt: 1 })
    });
    /* A vault raised within the seat bar is carried out at the account's threshold. */
    expect(
      (
        await changeVaultThresholdOnDevice(met.doors, {
          viewingKey: GOVERNED_KEY,
          vault: VAULT,
          newThreshold: 3,
          seated: 4
        })
      ).state
    ).toBe('done');
  });
});

describe('A RAISE SENT AGAIN IS REFUSED IF A SIGNER ON THEIR WAY OUT MAY HAVE FILED IT, AND A LOWERED THRESHOLD NEVER SKIPS AN APPROVAL', () => {
  it('a raise written down earlier whose filer cannot be said is neither built nor sent again', async () => {
    const d = aGovernedDevice({
      held: true,
      filedByNobody: true,
      sent: { raisedAt: 'now' },
      chain: () => ({ held: 'never', approvals: 0 })
    });
    /* RED WHEN: a raise written down earlier is proved and sent again before this device knows a signer on their way out did not file it. */
    await expect(
      changeThresholdOnDevice(d.doors, { viewingKey: GOVERNED_KEY, newThreshold: 3, seated: 4 })
    ).rejects.toThrow(/who raised it cannot be said/u);
    expect(d.log.filter((l) => /^(build|raise|file)/u.test(l))).toEqual([]);
  });

  it('a proposal raised when the threshold was three is not taken as at its bar at two approvals once the threshold is two', async () => {
    const d = aGovernedDevice({
      held: true,
      bar: 2,
      alreadyApproved: true,
      chain: () => ({ held: 'open', approvals: 2, needed: 3, raisedAt: 1 })
    });
    /* RED WHEN: the bar a proposal is judged at is the threshold now, below what the chain holds it to, and it is carried out short. */
    expect(
      (await changeThresholdOnDevice(d.doors, { viewingKey: GOVERNED_KEY, newThreshold: 3, seated: 4 })).state
    ).toBe('waiting-for-approvals');
    expect(d.log.filter((l) => /^carry/u.test(l))).toEqual([]);
  });
});

describe("A SPENDING POLICY IS COUNTED AGAINST ITS VAULT'S APPROVERS AT ITS BANDS BEFORE EVERY SEND", () => {
  const VAULT = 'ab'.repeat(32);
  const POLICY: GovernedThroughTheRecords = {
    kind: 'spending-policy',
    vault: VAULT,
    assetKey: 'a5'.repeat(32),
    commitment: 'c5'.repeat(32)
  };
  /* Two seats that may approve the vault's runs, at a threshold of one; the account stores a policy bar of three, so no removal is asked about. */
  const twoOnTheVault = () =>
    approverRosterFrom({
      threshold: 1,
      vaultThresholds: [],
      seated: [
        { leaf: 'e1', rights: EVERY_RIGHT },
        { leaf: 'e2', rights: EVERY_RIGHT }
      ],
      adoptedVaults: [VAULT],
      companyWide: 'cc'.repeat(32)
    });
  const approving = (highestBand: number, bandsInForce?: () => Promise<readonly { vault: string; band: number }[]>) => {
    const d = aGovernedDevice({
      held: true,
      bar: 1,
      policyBar: 3,
      governance: POLICY,
      chain: () => ({ held: 'open', approvals: 1, needed: 3, raisedAt: 1 })
    });
    const doors: GovernanceDoors = {
      ...d.doors,
      approvers: async () => twoOnTheVault(),
      vaultName: (v) => `vault ${v.slice(0, 4)}`
    };
    const asked: Parameters<typeof governOnDevice>[1] = {
      viewingKey: GOVERNED_KEY,
      change: POLICY,
      summary: "Set this vault's spending policy for one currency",
      body: { vault: VAULT, assetKey: 'a5'.repeat(32), commitment: 'c5'.repeat(32) },
      highestBand,
      ...(bandsInForce === undefined ? {} : { bandsInForce }),
      approveOnly: GOVERNED_ID,
      stopBeforeCarry: true
    };
    return { log: d.log, out: governOnDevice(doors, asked) };
  };

  it("a policy whose highest band asks for more signers than may approve its vault's runs is neither approved nor carried out", async () => {
    const short = approving(3, async () => []);
    /* RED WHEN: a policy is approved without its bands counted against its vault, and no run in its top band could ever be paid. */
    await expect(short.out).rejects.toThrow(
      /unable to pay: vault abab \(its runs need 3 approvals and 2 signers could give them\)/u
    );
    expect(short.log.filter((l) => /^(build|approve|carry)/u.test(l))).toEqual([]);
    /* RED WHEN: a policy whose bands the vault's approvers can give is refused, so no spending policy is ever approved. */
    const within = approving(2, async () => [{ vault: VAULT, band: 1 }]);
    await within.out.catch(() => undefined);
    expect(within.log.filter((l) => /^build/u.test(l))).toEqual(['build approve']);
  });

  it('a policy this device was not told the bands in force for, or its highest band, is refused before any build', async () => {
    const unread = approving(2);
    /* RED WHEN: a policy is approved with the bands in force on its vault never read, so the vault is counted as asking for none. */
    await expect(unread.out).rejects.toThrow(/cannot count who approves the vault's runs at its bands/u);
    expect(unread.log.filter((l) => /^(build|approve|carry)/u.test(l))).toEqual([]);
  });
});

describe('A GOVERNANCE CHANGE IS DONE WHEN THE CHAIN SAYS SO', () => {
  const change = { viewingKey: GOVERNED_KEY, newThreshold: 3, seated: 4 };
  const RAISED: RoundOnChain = { held: 'open', approvals: 1, raisedAt: 1 };
  const onceRaised = (_asked: number, sent: readonly string[]): RoundOnChain =>
    sent.includes('propose') ? RAISED : { held: 'never', approvals: 0 };

  it('its record is filed before its raise leaves, the wallet sends the raise and the carry, and the service is told after', async () => {
    const d = aGovernedDevice({ bar: 1, chain: onceRaised });
    const out = await changeThresholdOnDevice(d.doors, change);
    expect(out.state).toBe('done');
    expect(out.round?.status).toBe('executed');
    /* RED WHEN: the raise leaves before its record is filed, or the service is told before the chain shows the call. */
    expect(d.log.filter((l) => /^(file|raise|standing|carry|told)/u.test(l))).toEqual([
      'file',
      'raise prp_gov',
      'standing prp_gov',
      'carry prp_gov setThreshold',
      'told closed prp_gov carried'
    ]);
  });

  it('a service that says it is closed while the chain still holds it open is not believed', async () => {
    const d = aGovernedDevice({ held: true, bar: 1, chain: () => RAISED, carried: RAISED });
    const e: unknown = await changeThresholdOnDevice(d.doors, change).catch((x: unknown) => x);
    /* RED WHEN: a false answer of the service's says the company's threshold changed. */
    expect(e).toBeInstanceOf(SentAndNotYetSeen);
    expect(nothingWasSentBy(e)).toBe(false);
  });

  it('a proposal the chain closed without carrying it out is never told as done', async () => {
    for (const closedBy of [['cancel'], [], ['cancel', 'setThreshold'], ['notOneThisDeviceKnows']]) {
      const closed: RoundOnChain = { held: 'closed', approvals: 0, raisedAt: 1, closedBy };
      const d = aGovernedDevice({ held: true, bar: 1, chain: () => RAISED, carried: closed });
      const e: unknown = await changeThresholdOnDevice(d.doors, change).catch((x: unknown) => x);
      /* RED WHEN: any close of the proposal, or one that says nothing, is read as the change carried out. */
      expect(e, closedBy.join()).toBeInstanceOf(ClosedNotCarriedOut);
      expect(nothingWasSentBy(e)).toBe(false);
      /* RED WHEN: our service is told a change was carried out that the chain does not show carried out. */
      expect(d.log.filter((l) => l.startsWith('told'))).toEqual([]);
    }
  });

  it('a service that cannot be told leaves the change done, because the chain shows it', async () => {
    const d = aGovernedDevice({
      held: true,
      bar: 1,
      chain: () => RAISED,
      closed: async () => {
        throw new Error('the service answered 404');
      }
    });
    /* RED WHEN: a lost message to the service says a change the chain carried out is not done. */
    expect((await changeThresholdOnDevice(d.doors, change)).state).toBe('done');
  });
});
