/**
 * A signer's device proves what it read itself: the builder refuses by name every value of the service's order that differs
 * from the record read, and the page reads the company's records with the viewing key, taking only the asset blinding.
 */
import { createHash } from 'node:crypto';

import { ContractState } from '@midnight-ntwrk/compact-runtime';
import * as Ledger from '@midnightntwrk/ledger-v9';
import { Transaction } from '@midnightntwrk/ledger-v9';
import { LedgerTransaction } from '@midnightntwrk/midnight-js-types';
import { drawCompanyLabel } from 'midnight-identity/profile/company-label';
import { pureCircuits } from 'vaults-contracts/account';
import { openAccount } from 'vaults-core/core/account.js';
import { NO_ASSET } from 'vaults-core/core/assets.js';
import type { CompanyKeys } from 'vaults-core/core/company-key.js';
import { type Hex, newBlinding, newSigningKeypair, newWrappingKeypair } from 'vaults-core/core/crypto.js';
import {
  invitationIdOf,
  invitationProposalSalt,
  newInvitationToken,
  type SignedSeatInvitation,
  signSeatInvitation
} from 'vaults-core/core/invitation.js';
import { SimulatedLedger } from 'vaults-core/core/ledger.js';
import { signedFoundingRoster } from 'vaults-core/core/roster-record.js';
import { signSeatAddress } from 'vaults-core/core/seat-address.js';
import { newSeatInvitation, proveSeatKeys } from 'vaults-core/core/seat-invite-proof.js';
import { seatBlinding } from 'vaults-core/core/seat-opening.js';
import { scopeOfRole } from 'vaults-core/core/seat-rights.js';
import { storedSignerLeaf } from 'vaults-core/core/signer-leaf.js';
import { MidnightCommitments } from 'vaults-core/midnight/commitments.js';
import { NO_KEY_FILES } from 'vaults-core/midnight/no-key-files.test-support.js';
import { NO_RETIREMENT, retirementDigestOf } from 'vaults-core/midnight/retirement-digest.js';
import { aJoinersWallet, aWalletSecret } from 'vaults-core/testing/a-joiners-wallet.js';
import { anAddress } from 'vaults-core/testing/an-invitee.js';
import { bodyField } from 'vaults-core/testing/answer-body.js';
import { companyLabelFrom } from 'vaults-core/testing/branded-ids.js';
import { vaultDetails } from 'vaults-core/testing/vault-details.js';
import { describe, expect, it } from 'vitest';

import { AccountService } from '../../../src/core/account-service.js';
import {
  aGovernanceProposalWrittenDownHere,
  aSeatRequestWaitingHere
} from '../../../src/testing/a-governance-proposal-written-down-here.js';
import { aDatabaseForTheWholeFile } from '../../../src/testing/fresh-store.js';
import { aLedgerHolding, aRunMadeHere, RUN_FRESH, RUN_VOUCHED } from './a-run-made-here.test-support.js';
import {
  buildGovernedCall,
  type GovernanceOnTheWire,
  type GovernedCallDeps,
  type GovernedCallOrder,
  NotWhatThisDeviceOpened,
  type OpenedRound,
  RecordDoesNotAddUp,
  refuseARaiseThatIsNotTheRecordedOne,
  refuseWhatThisDeviceDidNotOpen
} from './governed-call-builder.js';
import {
  type GovernedCallDoors,
  type GovernedCallService,
  NotOpenedOnThisDevice,
  openTheRoundHere
} from './governed-call-on-device.js';
import { carryOrderHere } from './material-made-here.js';
import { approveOnDevice } from './proposal-approved-on-device.js';
import type { RecordsForTheRound } from './round-opened-here.js';
import { recordsHereServing, serviceServing } from './testing/a-device-reads-only-what-a-test-serves.js';
import { aRosterASeatFiled } from './testing/a-roster-a-seat-filed.js';
import { anAccountLedger } from './testing/an-account-ledger-answering-only-what-a-test-hands-it.js';
import { sealedProposalFor } from './testing/sealed-records.js';
import { aSeatRoundFiledBound, type ProposalWrittenAt } from './testing/seat-round-bound.js';
import { theWalletSends } from './testing/the-persons-wallet-sends.js';
import { directoryHere } from './vault-page-doors.js';

/* ── the builder, over stand-ins for the contract's pure functions ─────────── */

const sha = (...parts: (Uint8Array | bigint)[]) =>
  Uint8Array.from(
    createHash('sha256')
      .update(Buffer.concat(parts.map((p) => (p instanceof Uint8Array ? Buffer.from(p) : Buffer.from(p.toString())))))
      .digest()
  );
const accountPure = {
  runPayload: (root: Uint8Array, payees: bigint, opensAt: bigint, closesAt: bigint) =>
    sha(root, payees, opensAt, closesAt),
  proposalIdOf: (payload: Uint8Array, vault: Uint8Array, salt: Uint8Array) => sha(payload, vault, salt),
  retrySaltOf: (leg: Uint8Array, fresh: Uint8Array) => sha(Buffer.from('retry-salt'), leg, fresh),
  signerInvitePayload: (address: Uint8Array, scope: Uint8Array, t: bigint) =>
    sha(Buffer.from('invite'), address, scope, t),
  removeAndSetThresholdPayload: (leaf: Uint8Array, t: bigint, retirement: Uint8Array) =>
    sha(Buffer.from('remove'), leaf, t, retirement),
  setThresholdPayload: (t: bigint) => sha(Buffer.from('threshold'), t),
  /* Asked of the account's own function first, so a call with other arguments than the account takes is refused as the account refuses it. */
  recoverAnchorPayload: (...args: [Uint8Array, bigint, Uint8Array, Uint8Array]) => {
    pureCircuits.recoverAnchorPayload(...args);
    return sha(Buffer.from('recover'), ...args);
  },
  noVault: () => new Uint8Array(32).fill(0xfe),
  /* Where the record anchor's head is kept, which a raise reads and passes. */
  anchorKey: () => sha(Buffer.from('anchor-at')),
  /* What an approval of a run also reads: the pay-record key's commitment. */
  payKeyCommitmentOf: (key: Uint8Array) => sha(Buffer.from('pay-key-commitment'), key),
  policyOnKeyOf: (vault: Uint8Array) => sha(Buffer.from('policy-on'), vault),
  fitsABand: pureCircuits.fitsABand
};
const bytes = (h: string) => Uint8Array.from(Buffer.from(h, 'hex'));
const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');
const ACCOUNT = 'c0'.repeat(32);
const material = { signingSecret: '11'.repeat(32), blinding: '22'.repeat(32), scope: '33'.repeat(32) };
const chain = { accountState: new Uint8Array([1]), parameters: new Uint8Array([2]) };

/* A run of its own's salt, over no leg and the run's fresh salt; the invitation, the removal and the threshold change are raised with it too. */
const SALT = hex(accountPure.retrySaltOf(new Uint8Array(32), bytes(RUN_FRESH)));
const LEAF = 'ab'.repeat(32);
const RETIREMENT = '5e'.repeat(32);
/* The address a person is invited at, and the rights their seat will carry. */
const ADDRESS = 'ad'.repeat(32);
const RIGHTS = '5c'.repeat(32);
/* A real run of three, made the way the approving device makes it again (`a-run-made-here.test-support.ts`). */
const RUN_MADE = aRunMadeHere({ opensAt: '100', closesAt: '200' }, (key) => accountPure.payKeyCommitmentOf(key));
const run = { root: RUN_MADE.root, payees: '3', opensAt: '100', closesAt: '200', vault: '99'.repeat(32) };
const half = { assetId: '44'.repeat(32), changeAmount: '30000', changeBatchDigest: '77'.repeat(32) };
const BLINDING = '55'.repeat(32);
const record = (digest: Uint8Array, vault: Uint8Array, salt = SALT) => ({
  chainId: hex(accountPure.proposalIdOf(digest, vault, bytes(salt))),
  digest: hex(digest),
  vault: hex(vault),
  salt,
  summary: 'the proposal'
});
/** What a caught refusal says. */
const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const payloadOf = (g: GovernanceOnTheWire) => {
  if (g.kind === 'add-signer') return accountPure.signerInvitePayload(bytes(g.address), bytes(g.scope), 0n);
  if (g.kind === 'remove-signer')
    return accountPure.removeAndSetThresholdPayload(bytes(g.leaf), 0n, bytes(g.retirement));
  if (g.kind === 'threshold') return accountPure.setThresholdPayload(BigInt(g.threshold));
  throw new Error(`no payload is built here for a ${g.kind}`);
};

const seat = { kind: 'add-signer', address: ADDRESS, scope: RIGHTS } as const;
const removal = { kind: 'remove-signer', leaf: LEAF, retirement: RETIREMENT } as const;
const three = { kind: 'threshold', threshold: '3' } as const;
/* What the device opened: the company's own records of a run, an invitation, a removal and a threshold change. */
/* The run as the approving device made it again: here the honest case, the run the record names. */
const MADE = RUN_MADE.made;
/* The deadline each record raised here carries, in seconds: a moment far after every clock these tests run on. */
const RAISE_BY = '4102444800';
const RUN: OpenedRound = {
  ...record(accountPure.runPayload(bytes(run.root), 3n, 100n, 200n), bytes(run.vault)),
  half,
  raiseBy: RAISE_BY,
  /* What its proposal seals beside the salt, its head one this device checked. */
  vouched: { ...RUN_VOUCHED, checkedHere: true },
  /* A run is raised only as this device made it again, with what the company's records account for on the chain. */
  made: { ...RUN_MADE.made, raising: { period: '2026-09', knownRounds: [], knownLeaves: [], knownNonces: [] } }
};
const SEAT: OpenedRound = {
  ...record(payloadOf(seat), accountPure.noVault()),
  governance: seat,
  half: { ...half, changeAmount: '0' },
  raiseBy: RAISE_BY
};
const REMOVAL: OpenedRound = {
  ...record(payloadOf(removal), accountPure.noVault()),
  governance: removal,
  half: { ...half, changeAmount: '0' },
  raiseBy: RAISE_BY
};
const recovery = {
  kind: 'recover-anchor',
  resumesFrom: LEAF,
  latest: '1800003600',
  lastRecovery: '00'.repeat(32),
  batch: 'ab'.repeat(32)
} as const;
const RECOVERY: OpenedRound = {
  ...record(
    accountPure.recoverAnchorPayload(bytes(LEAF), 1800003600n, new Uint8Array(32), bytes('ab'.repeat(32))),
    accountPure.noVault()
  ),
  governance: recovery,
  half: { ...half, changeAmount: '0' },
  raiseBy: recovery.latest
};
const approveRecovery: GovernedCallOrder = {
  circuit: 'approve',
  proposal: RECOVERY.chainId,
  of: { governance: recovery, proposalSalt: SALT }
};
const THREE: OpenedRound = {
  ...record(payloadOf(three), accountPure.noVault()),
  governance: three,
  half: { ...half, changeAmount: '0' },
  raiseBy: RAISE_BY
};

/* And what an honest service hands over for each. */
const raiseRun: GovernedCallOrder = {
  circuit: 'propose',
  run,
  half: { ...half, assetBlinding: BLINDING, proposalSalt: SALT },
  proposal: RUN.chainId
};
const approveRun: GovernedCallOrder = { circuit: 'approve', proposal: RUN.chainId };
const raiseSeat: GovernedCallOrder = {
  circuit: 'propose',
  governance: seat,
  half: { ...half, assetBlinding: BLINDING, changeAmount: '0', proposalSalt: SALT },
  proposal: SEAT.chainId
};
const approveSeat: GovernedCallOrder = {
  circuit: 'approve',
  proposal: SEAT.chainId,
  of: { governance: seat, proposalSalt: SALT }
};
const removeIt: GovernedCallOrder = {
  circuit: 'removeSignerAndSetThreshold',
  leaf: LEAF,
  threshold: '0',
  retirement: RETIREMENT,
  proposal: REMOVAL.chainId,
  proposalSalt: SALT,
  removing: true
};
const setIt: GovernedCallOrder = {
  circuit: 'setThreshold',
  threshold: '3',
  proposal: THREE.chainId,
  proposalSalt: SALT
};

/* An empty transaction, sealed as Midnight.js hands a call it built: this test's prover never reads it. */
const UNPROVEN = LedgerTransaction.seal('v9', 'Unproven', Transaction.fromParts('undeployed'));
const depsWith = (log: string[], raising = false): GovernedCallDeps => ({
  ledger: Ledger,
  runtimeState: { deserialize: () => new ContractState() },
  contracts: {
    buildCall: async (_zk: unknown, options: { circuitId: string; initialPrivateState?: unknown }) => {
      log.push(`built ${options.circuitId}`);
      const r = options.initialPrivateState;
      if (options.circuitId === 'propose') {
        const assetBlinding = bodyField(r, 'assetBlinding');
        const proposalSalt = bodyField(r, 'proposalSalt');
        if (assetBlinding instanceof Uint8Array && proposalSalt instanceof Uint8Array)
          log.push(
            `with blinding ${Buffer.from(assetBlinding).toString('hex').slice(0, 4)} salt ${Buffer.from(proposalSalt).toString('hex').slice(0, 4)}`
          );
      }
      return {
        private: {
          nextPrivateState: options.initialPrivateState,
          unprovenTx: UNPROVEN,
          transaction: null,
          nextZswapLocalState: null
        }
      };
    }
  },
  accountCompiled: 'COMPILED',
  accountZkConfig: NO_KEY_FILES,
  accountPure,
  network: 'undeployed',
  /* The chain holds every proposal asked about open. */
  /* The chain holds every proposal open for an approval, and none yet for a raise. */
  accountLedger: () => anAccountLedger(aLedgerHolding(raising ? 'none' : 'every proposal', RUN_MADE)),
  vaultDetails,
  prove: async () => {
    log.push('proved');
    return { serialize: () => new Uint8Array([9]) };
  },
  random: (n) => new Uint8Array(n).fill(7)
});

const OTHER = 'ee'.repeat(32);
/* What each value is called in the sentence the person reads. */
const SAYS: Record<string, string> = {
  'proposal identity': 'proposal',
  salt: 'proposal',
  vault: 'proposal',
  leaf: 'signer being removed',
  retirement: 'retirement of the signer being removed',
  invitation: 'person being invited',
  threshold: 'number of approvals required',
  run: 'payroll run',
  'run vault': 'account this run pays from',
  asset: 'token',
  amount: 'amount',
  'payments digest': 'list of payments',
  recovery: "recovery of the company's records"
};
const noHalf = (o: OpenedRound): OpenedRound => {
  const { half: _h, ...r } = o;
  return r;
};

describe('THE BUILDER PROVES ONLY WHAT THIS DEVICE READ', () => {
  it('4. an honest service is built for every call a device makes: raise, approve, invitation, removal and threshold', async () => {
    for (const [order, opened] of [
      [raiseRun, RUN],
      [approveRun, { ...noHalf(RUN), made: MADE }],
      [raiseSeat, SEAT],
      [approveSeat, noHalf(SEAT)],
      [removeIt, noHalf(REMOVAL)],
      [setIt, noHalf(THREE)]
    ] as [GovernedCallOrder, OpenedRound][]) {
      const log: string[] = [];
      /* RED WHEN: the check refuses a call whose every value is the company's own - an honest company then cannot act. */
      await buildGovernedCall(depsWith(log, order === raiseRun), { account: ACCOUNT, order, material, chain, opened });
      expect(
        log.filter((l) => !l.startsWith('with')),
        order.circuit
      ).toEqual([`built ${order.circuit}`, 'proved']);
    }
  });

  it('AN APPROVAL OF A RUN IS NOT BUILT UNLESS THIS DEVICE MADE THE RUN AGAIN, AND ONE OF AN INVITATION NEEDS NOTHING MADE', async () => {
    const log: string[] = [];
    /* RED WHEN: an approval of a run is built for a record this device only opened and did not make again. */
    const { made: _made, ...onlyOpened } = noHalf(RUN);
    await expect(
      buildGovernedCall(depsWith(log), { account: ACCOUNT, order: approveRun, material, chain, opened: onlyOpened })
    ).rejects.toThrow(/did not rebuild what this proposal pays/u);
    /* RED WHEN: the run it made is not the one the record commits to, and the approval is built anyway. */
    await expect(
      buildGovernedCall(depsWith(log), {
        account: ACCOUNT,
        order: approveRun,
        material,
        chain,
        opened: {
          ...noHalf(RUN),
          made: { ...MADE, facts: MADE.facts.map((f, i) => (i === 0 ? { ...f, amount: f.amount + 1n } : f)) }
        }
      })
    ).rejects.toThrow(/is not what this device rebuilt/u);
    expect(log.filter((l) => l.startsWith('built') || l === 'proved')).toEqual([]);
    /* RED WHEN: an approval of an invitation is asked for a run made again, which it has none of. */
    await buildGovernedCall(depsWith(log), {
      account: ACCOUNT,
      order: approveSeat,
      material,
      chain,
      opened: noHalf(SEAT)
    });
    expect(log.filter((l) => l.startsWith('built') || l === 'proved')).toEqual(['built approve', 'proved']);
  });

  it('A RAISE IS PROVED WITH THE SALT READ HERE AND THE BLINDING THE SERVICE SENT, AND NO OTHER', async () => {
    const log: string[] = [];
    await buildGovernedCall(depsWith(log, true), { account: ACCOUNT, order: raiseRun, material, chain, opened: RUN });
    /* RED WHEN: the blinding stops being the service's, or the salt stops being the sealed one - either is then undocumented. */
    expect(log).toContain(`with blinding 5555 salt ${SALT.slice(0, 4)}`);
  });

  it.each([
    ['proposal identity', 'approve', { ...approveRun, proposal: OTHER }, noHalf(RUN)],
    ['proposal identity', 'removeSignerAndSetThreshold', { ...removeIt, proposal: OTHER }, noHalf(REMOVAL)],
    ['salt', 'propose', { ...raiseRun, half: { ...raiseRun.half, proposalSalt: OTHER } }, RUN],
    ['salt', 'removeSignerAndSetThreshold', { ...removeIt, proposalSalt: OTHER }, noHalf(REMOVAL)],
    ['salt', 'setThreshold', { ...setIt, proposalSalt: OTHER }, noHalf(THREE)],
    ['salt', 'approve', { ...approveSeat, of: { governance: seat, proposalSalt: OTHER } }, noHalf(SEAT)],
    ['leaf', 'removeSignerAndSetThreshold', { ...removeIt, leaf: OTHER }, noHalf(REMOVAL)],
    ['retirement', 'removeSignerAndSetThreshold', { ...removeIt, retirement: OTHER }, noHalf(REMOVAL)],
    [
      'invitation',
      'approve',
      { ...approveSeat, of: { governance: { ...seat, address: OTHER }, proposalSalt: SALT } },
      noHalf(SEAT)
    ],
    [
      'invitation',
      'approve',
      { ...approveSeat, of: { governance: { ...seat, scope: OTHER }, proposalSalt: SALT } },
      noHalf(SEAT)
    ],
    ['invitation', 'propose', { ...raiseSeat, governance: { ...seat, address: OTHER } }, SEAT],
    /* A removal record naming a leaf its own payload is not for, and a service agreeing with it. */
    [
      'leaf',
      'removeSignerAndSetThreshold',
      { ...removeIt, leaf: OTHER },
      { ...noHalf(REMOVAL), governance: { kind: 'remove-signer', leaf: OTHER, retirement: RETIREMENT } }
    ],
    /* A removal record whose identity is made with a vault, which no governance round names. */
    [
      'vault',
      'removeSignerAndSetThreshold',
      { ...removeIt, proposal: record(payloadOf(removal), bytes(OTHER)).chainId },
      { ...record(payloadOf(removal), bytes(OTHER)), governance: removal }
    ],
    /* A removal handed over as an invitation's record, to carry out. */
    ['leaf', 'removeSignerAndSetThreshold', { ...removeIt, proposal: SEAT.chainId }, noHalf(SEAT)],
    /* An invitation record whose payload is not the address's own: the payload is made again from the address, never read from the record. */
    [
      'invitation',
      'approve',
      { ...approveSeat, of: { governance: { ...seat, address: OTHER }, proposalSalt: SALT } },
      { ...noHalf(SEAT), governance: { ...seat, address: OTHER } }
    ],
    /* A payroll record handed over as a removal to carry out, and as an invitation to approve. */
    ['leaf', 'removeSignerAndSetThreshold', { ...removeIt, proposal: RUN.chainId }, noHalf(RUN)],
    ['invitation', 'approve', { ...approveSeat, proposal: RUN.chainId }, noHalf(RUN)],
    ['threshold', 'setThreshold', { ...setIt, threshold: '2' }, noHalf(THREE)],
    /* A removal record that keeps the threshold, carried out as one that sets it. */
    ['threshold', 'removeSignerAndSetThreshold', { ...removeIt, threshold: '2' }, noHalf(REMOVAL)],
    /* A recovery from another head, with another last time, or after another latest recovery, than the company's record of it: never called a leaf. */
    [
      'recovery',
      'approve',
      { ...approveRecovery, of: { governance: { ...recovery, resumesFrom: OTHER }, proposalSalt: SALT } },
      noHalf(RECOVERY)
    ],
    [
      'recovery',
      'approve',
      { ...approveRecovery, of: { governance: { ...recovery, latest: '1800003601' }, proposalSalt: SALT } },
      noHalf(RECOVERY)
    ],
    [
      'recovery',
      'approve',
      { ...approveRecovery, of: { governance: { ...recovery, lastRecovery: OTHER }, proposalSalt: SALT } },
      noHalf(RECOVERY)
    ],
    ['run', 'propose', { ...raiseRun, run: { ...run, root: OTHER } }, RUN],
    ['run vault', 'propose', { ...raiseRun, run: { ...run, vault: OTHER } }, RUN],
    ['asset', 'propose', { ...raiseRun, half: { ...raiseRun.half, assetId: OTHER } }, RUN],
    ['amount', 'propose', { ...raiseRun, half: { ...raiseRun.half, changeAmount: '30001' } }, RUN],
    ['payments digest', 'propose', { ...raiseRun, half: { ...raiseRun.half, changeBatchDigest: OTHER } }, RUN]
  ] as [string, string, GovernedCallOrder, OpenedRound][])(
    '2. the %s the service sent for %s is refused by name, before anything is built',
    async (value, circuit, order, opened) => {
      const log: string[] = [];
      const refused = await buildGovernedCall(depsWith(log), {
        account: ACCOUNT,
        order,
        material,
        chain,
        opened
      }).catch((e) => e);
      /* RED WHEN: this value reaches a proof without being the one the company's own records hold, or is refused unnamed. */
      expect(refused).toBeInstanceOf(NotWhatThisDeviceOpened);
      expect(refused.value).toBe(value);
      expect(refused.message).toMatch(
        new RegExp(
          `^the ${SAYS[value]} the service sent to this device does not match the ` +
            "company's own record of this proposal, which this device read itself\\. Nothing was built or sent\\.",
          'u'
        )
      );
      expect(log).toEqual([]);
    }
  );

  it.each([
    [approveRun, noHalf(RUN), 'do not approve it'],
    [raiseRun, RUN, 'do not send it'],
    [removeIt, noHalf(REMOVAL), 'do not remove this signer'],
    [setIt, noHalf(THREE), 'do not make this change']
  ] as [GovernedCallOrder, OpenedRound, string][])(
    'a record whose own parts do not make its identity is refused as not adding up (%#)',
    async (order, opened, words) => {
      const log: string[] = [];
      const refused = await buildGovernedCall(depsWith(log), {
        account: ACCOUNT,
        order,
        material,
        chain,
        opened: { ...opened, salt: OTHER }
      }).catch((e) => e);
      /* RED WHEN: a record that disagrees with itself is proved, or blamed on a value the service sent, or says the wrong thing not to do. */
      expect(refused).toBeInstanceOf(RecordDoesNotAddUp);
      expect(refused.message).toMatch(
        new RegExp(
          `^the company's record of this proposal does not add up, so this device will not act on it\\. ` +
            `Nothing was built or sent\\. Reload the page and try again\\. If it happens again, ${words}\\.$`,
          'u'
        )
      );
      expect(log).toEqual([]);
    }
  );

  it('the refusal says what not to do for the call it refused', async () => {
    for (const [order, opened, words] of [
      [{ ...approveRun, proposal: OTHER }, noHalf(RUN), 'do not approve it'],
      [{ ...raiseRun, half: { ...raiseRun.half, proposalSalt: OTHER } }, RUN, 'do not send it'],
      [{ ...removeIt, leaf: OTHER }, noHalf(REMOVAL), 'do not remove this signer'],
      [{ ...setIt, threshold: '2' }, noHalf(THREE), 'do not make this change']
    ] as [GovernedCallOrder, OpenedRound, string][]) {
      const refused = await buildGovernedCall(depsWith([]), { account: ACCOUNT, order, material, chain, opened }).catch(
        (e) => e
      );
      /* RED WHEN: a person carrying out a removal is told not to approve something they are not approving. */
      expect(refused.message, order.circuit).toMatch(new RegExp(`If it happens again, ${words}\\.$`, 'u'));
    }
  });

  it('A CALL WITH NOTHING READ ON THIS DEVICE IS NOT BUILT, AND A RAISE WITHOUT THE CHANGE SEALED IN ITS RECORD IS NOT EITHER', async () => {
    const log: string[] = [];
    /* RED WHEN: a device builds a call it has not checked against the company's own records. */
    await expect(
      buildGovernedCall(depsWith(log), {
        account: ACCOUNT,
        order: approveRun,
        material,
        chain,
        // @ts-expect-error a call is never built with no round opened here, and the device refuses one
        opened: undefined
      })
    ).rejects.toThrow(/could not read the company's record of this proposal/u);
    await expect(
      buildGovernedCall(depsWith(log), { account: ACCOUNT, order: raiseRun, material, chain, opened: noHalf(RUN) })
    ).rejects.toThrow(/could not read the change sealed in the company's record/u);
    expect(log).toEqual([]);
  });

  it("THE CHECK ITSELF IS THE BUILDER'S, SO A STAND-IN BUILDER CAN ASK IT", () => {
    expect(() => refuseWhatThisDeviceDidNotOpen({ accountPure }, removeIt, REMOVAL)).not.toThrow();
    expect(() =>
      refuseWhatThisDeviceDidNotOpen({ accountPure }, { ...removeIt, proposalSalt: OTHER }, REMOVAL)
    ).toThrow(NotWhatThisDeviceOpened);
  });
});

/* ── the page's reading, over records a real service wrote ─────────────────── */

const ledger = new SimulatedLedger(MidnightCommitments);
const { store } = await aDatabaseForTheWholeFile();
const accounts = new AccountService(store, ledger, MidnightCommitments);
const created = await accounts.create(
  'Opened',
  [
    { name: 'Ada', role: 'admin', userId: 'ada' },
    { name: 'Bo', role: 'approver', userId: 'bo' }
  ],
  1,
  undefined,
  drawCompanyLabel()
);
const company = created.account.id;
const companyAt = store.at(created.scope);
const viewingKey = created.viewingKey;
/* The company's account as the service serves it: this company's only, through the scope its creation handed back. */
const accountServed = (id: string) =>
  id === company ? accounts.require(created.scope) : Promise.reject(new Error('account not found'));
const ada = created.secrets[0]!;
/* Late's leaf is made for her own wallet key under a fresh salt, as her device makes it; her wallet signs the address it takes the seat with. */
const LATES_WALLET_SECRET = aWalletSecret();
const LATES_WALLET = aJoinersWallet(LATES_WALLET_SECRET, 7);
const lateWallet = LATES_WALLET.walletKey;
const lateSalt = newBlinding();
const late = {
  ...newSigningKeypair(),
  wrapping: newWrappingKeypair(),
  blinding: seatBlinding(lateWallet, lateSalt) as Hex
};
const lateLeaf = storedSignerLeaf(
  { signingSecret: late.secret, blinding: late.blinding, scope: scopeOfRole('approver') },
  MidnightCommitments
);
/* Accepted as a person's own device accepts: with the proof its link let it make. */
const lateKeys = {
  signingPublicKey: late.publicKey,
  wrappingPublicKey: late.wrapping.publicKey,
  leafCommitment: lateLeaf
};
/* Who Late's seat is for, as Ada's seat signed it when it invited her. */
const LATES_TERMS = {
  company,
  invitation: invitationIdOf(newInvitationToken()),
  person: 'usr_late',
  name: 'Late',
  role: 'approver'
} as const;
const LATES_BOUND = { person: LATES_TERMS.person, invitationId: LATES_TERMS.invitation };
/* Her request as her device seals it: with her leaf's opening, her sign-in, and the invitation Ada's seat signed for her. */
const lateSeat = await aSeatRequestWaitingHere(companyAt, company, 'usr_late', {
  name: 'Late',
  role: 'approver',
  ...lateKeys,
  seatProof: proveSeatKeys(
    newSeatInvitation(viewingKey, company, 'Late', 'approver', LATES_TERMS.invitation),
    lateKeys,
    LATES_BOUND
  ),
  person: 'usr_late',
  opening: {
    publicKey: MidnightCommitments.signerPublicKey(late.secret).toLowerCase(),
    scope: scopeOfRole('approver'),
    blinding: late.blinding,
    walletKey: lateWallet,
    salt: lateSalt
  },
  invited: signSeatInvitation(LATES_TERMS, ada.signingSecret as Hex),
  seatAddress: signSeatAddress(
    LATES_WALLET_SECRET,
    company,
    lateLeaf,
    { coinPublicKey: LATES_WALLET.holds.coinPublicKey, salt: LATES_WALLET.at.addressSalt },
    (c, salt) => MidnightCommitments.inviteAddressOf(c, salt)
  )
});
/* Late is invited at an address of her own wallet, with every right on every vault. */
const lateAt = LATES_WALLET.at;
const lateInvite = { address: lateAt.address, scope: scopeOfRole('approver') };
/** The invitation Ada's seat signs for Late's address, as Ada's device raises it: what every approving device makes the payload from. */
const invitedAt = (invite: { address: string; salt: string; scope: string }, by: string = ada.signingSecret) =>
  signSeatInvitation({ ...LATES_TERMS, leaf: lateLeaf as Hex, invite }, by as Hex);
const LATES_SIGNED = invitedAt({ ...lateInvite, salt: lateAt.addressSalt });
/* Raised as Ada's device raises it now: under the salt the invitation's signed terms make, naming that proposal. */
/** A seat for Late, at `invite`, written down by Ada's seat as her device files it. */
const raiseLatesSeat = (
  invite: { address: string; scope: string; invited?: SignedSeatInvitation },
  into: ProposalWrittenAt = companyAt
) =>
  aGovernanceProposalWrittenDownHere(
    into,
    { accountId: company, viewingKey: viewingKey as Hex },
    {
      change: { kind: 'add-signer', address: invite.address, scope: invite.scope },
      summary: 'Add Late as a signer',
      seat: ada.signerId,
      proposerRole: 'admin',
      body: {
        signerId: lateSeat.id,
        invite: { address: invite.address, scope: invite.scope },
        ...(invite.invited === undefined ? {} : { invited: invite.invited })
      }
    }
  );
const seatRound = await (async () => {
  const { round } = await aSeatRoundFiledBound(
    companyAt,
    (into) => raiseLatesSeat({ ...lateInvite, invited: LATES_SIGNED }, into),
    company,
    viewingKey as Hex,
    ada.signingSecret as Hex
  );
  return { ...round, salt: invitationProposalSalt(LATES_SIGNED) };
})();
const thresholdChange = await aGovernanceProposalWrittenDownHere(
  companyAt,
  { accountId: company, viewingKey: viewingKey as Hex },
  {
    change: { kind: 'threshold', threshold: '2' },
    summary: 'Change the approval threshold to 2 of 2',
    seat: ada.signerId,
    proposerRole: 'admin',
    body: { newThreshold: 2 }
  }
);
/* A device reads the signers only from a roster record a seat filed: Ada's seat files the company's, as it stands. */
const roster = await (async () => {
  const { name, signers } = openAccount(await accountServed(company), viewingKey as Hex, null);
  return signedFoundingRoster(company, { name, signers }, viewingKey as Hex, ada.signingSecret as Hex);
})();

/* The directory a member's device believes, with Ada's and Bo's entries their wallets signed, and its vault worker's leaves. */
const filed = await aRosterASeatFiled(companyAt, company, viewingKey as Hex, [
  { signerId: ada.signerId, person: 'ada', signingSecret: ada.signingSecret, n: 1 },
  { signerId: created.secrets[1]!.signerId, person: 'bo', signingSecret: created.secrets[1]!.signingSecret, n: 2 }
]);
const recordsHere: RecordsForTheRound = {
  directory: (asked?: Parameters<typeof directoryHere>[1]) =>
    directoryHere(
      {
        accountId: company,
        label: companyLabelFrom(created.account.companyLabel!),
        viewingKey: viewingKey as Hex,
        ...filed.reads,
        attested: async () => []
      },
      asked
    )
};
const leaves = filed.reads.leaves;

/** The company's records, served as they are stored - the service a device reads them through - with any extra given. */
const honest = (extra: ReturnType<typeof sealedProposalFor>[] = []): GovernedCallService =>
  serviceServing({
    sealedProposals: async (id: string) => [
      ...(id === company ? await companyAt.read((r) => r.listProposals()) : []),
      ...extra
    ],
    sealedAccount: async (id: string) => ({ ...(await accountServed(id)), roster })
  });
/* A case of a record this device refuses: what it is, the proposal asked for, the records served besides, and the refusal. */
type RecordRefused = [string, string, ReturnType<typeof sealedProposalFor>[], RegExp];
/* An invitation in its shape, so only who it is for is judged. */
const AN_INVITE = { address: 'ad'.repeat(32), scope: '5c'.repeat(32) };
const aRecord = (id: string, over: Partial<Parameters<typeof sealedProposalFor>[2]> = {}, forCompany = company) =>
  sealedProposalFor(forCompany, viewingKey, { id, chainId: 'cc'.repeat(32), salt: SALT, ...over });

describe("THE PAGE READS THE COMPANY'S OWN RECORDS WITH THE VIEWING KEY", () => {
  it('1. a seat for a person accepted after the company was created is read here: the salt sealed in it, their leaf, and the change it commits to', async () => {
    const opened = await openTheRoundHere(honest(), company, seatRound.id, viewingKey, true, recordsHere, leaves);
    /* RED WHEN: any of these is not the company's own - the device then proves a value it did not read. */
    expect(opened.chainId).toBe(seatRound.chainId);
    expect(opened.salt).toBe(seatRound.salt);
    expect(opened.governance).toEqual({ kind: 'add-signer', ...lateInvite });
    expect(opened.vault).toBe(MidnightCommitments.noVault());
    expect(opened.summary).toBe(seatRound.summary);
    /* The account half read here from the sealed change: what it was written down with. */
    expect(opened.half).toEqual(seatRound.half);
    /* The same identity the contract's own function makes from what was read. */
    expect(MidnightCommitments.proposalId(opened.digest as Hex, opened.salt as Hex, opened.vault as Hex)).toBe(
      opened.chainId
    );
    /* An approval reads no account half. */
    expect(
      (await openTheRoundHere(honest(), company, seatRound.id, viewingKey, false, recordsHere, leaves)).half
    ).toBeUndefined();
  });

  it.each([
    [
      'another address than the one the seat that invited signed',
      () => ({ ...lateInvite, address: anAddress(MidnightCommitments, 8).address, invited: LATES_SIGNED }),
      /not the ones the seat that invited signed/u
    ],
    [
      'wider rights than the ones the seat that invited signed',
      () => ({
        ...lateInvite,
        scope: scopeOfRole('admin'),
        invited: signSeatInvitation(
          {
            ...LATES_TERMS,
            leaf: lateLeaf as Hex,
            vaults: ['cd'.repeat(32) as Hex],
            invite: {
              ...lateInvite,
              scope: scopeOfRole('approver', ['cd'.repeat(32) as Hex]),
              salt: lateAt.addressSalt
            }
          },
          ada.signingSecret as Hex
        )
      }),
      /not the ones the seat that invited signed/u
    ],
    [
      'an invitation signed by a key no seat holds',
      () => ({
        ...lateInvite,
        address: anAddress(MidnightCommitments, 9).address,
        invited: invitedAt(
          { ...lateInvite, address: anAddress(MidnightCommitments, 9).address, salt: lateAt.addressSalt },
          '77'.repeat(32)
        )
      }),
      /not one this device believes is seated/u
    ],
    [
      'no signed invitation at all',
      () => ({ ...lateInvite, address: anAddress(MidnightCommitments, 10).address }),
      /does not carry an invitation signed by the seat that invited/u
    ],
    [
      'a signed invitation that names no address',
      () => ({
        ...lateInvite,
        address: anAddress(MidnightCommitments, 11).address,
        invited: signSeatInvitation({ ...LATES_TERMS, leaf: lateLeaf as Hex }, ada.signingSecret as Hex)
      }),
      /does not name the address it invites/u
    ]
  ] as [string, () => Parameters<typeof raiseLatesSeat>[0], RegExp][])(
    "AN INVITATION BY ADDRESS IS APPROVED ONLY AS THE SEAT THAT INVITED SIGNED IT: one raised with %s is refused on another signer's device",
    async (_what, raised, says) => {
      const round = await raiseLatesSeat(raised());
      /* RED WHEN: an approving device approves the address and rights the raiser sealed, rather than the ones the seat that invited signed. */
      const refused = await openTheRoundHere(honest(), company, round.id, viewingKey, false, recordsHere, leaves).catch(
        (e: unknown) => e
      );
      expect(refused).toBeInstanceOf(NotOpenedOnThisDevice);
      expect(messageOf(refused)).toMatch(says);
      expect(messageOf(refused)).toMatch(
        /raise the invitation again from the device of a seated signer who may invite/u
      );
    }
  );

  it('a threshold change is read with the threshold it sets', async () => {
    const opened = await openTheRoundHere(honest(), company, thresholdChange.id, viewingKey, false);
    /* RED WHEN: the threshold is read from anywhere but the proposal's own sealed payload. */
    expect(opened.governance).toEqual({ kind: 'threshold', threshold: '2' });
    expect(opened.salt).toBe(thresholdChange.salt);
  });

  it('opened to be withdrawn, a proposal is opened with the kind its record seals, and only if its identity on the chain is the one its record makes', async () => {
    const withIdentity = (
      proposalIdOf: (payload: Uint8Array, vault: Uint8Array, salt: Uint8Array) => Uint8Array
    ): RecordsForTheRound => ({
      ...recordsHere,
      roundIdentity: { runPayload: pureCircuits.runPayload, proposalIdOf }
    });
    const opened = await openTheRoundHere(
      honest(),
      company,
      thresholdChange.id,
      viewingKey,
      false,
      withIdentity(pureCircuits.proposalIdOf),
      leaves,
      true
    );
    /* RED WHEN: a withdrawal cannot tell the wallet which kind of proposal it opened, so a kind the wallet never withdraws is withdrawn. */
    expect([opened.kind, opened.chainId]).toEqual(['set-threshold', thresholdChange.chainId]);
    /* RED WHEN: a withdrawal is opened under an identity its own record's payload, vault and salt do not make. */
    await expect(
      openTheRoundHere(
        honest(),
        company,
        thresholdChange.id,
        viewingKey,
        false,
        withIdentity(() => new Uint8Array(32).fill(0xee)),
        leaves,
        true
      )
    ).rejects.toThrow(/identity on the chain is not the one its own record makes/u);
    /* RED WHEN: a page that cannot work out an identity opens a proposal to be withdrawn unchecked. */
    await expect(
      openTheRoundHere(honest(), company, thresholdChange.id, viewingKey, false, recordsHere, leaves, true)
    ).rejects.toThrow(/cannot work out a proposal's identity on the chain/u);
  });

  it("a proposal sealed before a change of the company's key opens with its own epoch's key, and the salt sealed in it is the one carried out", async () => {
    const newer = 'a7'.repeat(32) as Hex;
    /* This device after one change of the key: the new key in force, and the key the proposal was sealed under reached through it. */
    const keys: CompanyKeys = {
      epoch: 1,
      key: newer,
      newest: 1,
      keyAt: (e) =>
        e === 0
          ? (viewingKey as Hex)
          : e === 1
            ? newer
            : (() => {
                throw new Error(`no key at epoch ${e}`);
              })(),
      sealing: () => ({ key: newer, epoch: 1 })
    };
    const opened = await openTheRoundHere(honest(), company, thresholdChange.id, keys, false);
    const sealedSalt = thresholdChange.salt;
    /* RED WHEN: a proposal sealed under an older key is opened with the key in force rather than its own epoch's, so it is never carried out after a change of the key. */
    expect(opened.salt).toBe(sealedSalt);
    expect(opened.governance).toEqual({ kind: 'threshold', threshold: '2' });
    const order = carryOrderHere(opened);
    if (!('proposalSalt' in order)) throw new Error('a carrying out names the salt it carries out');
    /* RED WHEN: the carrying out takes its salt from anywhere but the payload it opened. */
    expect(bodyField(order, 'proposalSalt')).toBe(sealedSalt);
    /* The order passes both checks with the account's own functions: its salt and its change make the proposal the chain holds. */
    expect(() => refuseWhatThisDeviceDidNotOpen({ accountPure: pureCircuits }, order, opened)).not.toThrow();
    expect(() => refuseARaiseThatIsNotTheRecordedOne({ accountPure: pureCircuits }, order)).not.toThrow();
    /* RED WHEN: a salt other than the one sealed in the older payload is carried out after the change of the key. */
    expect(() =>
      refuseWhatThisDeviceDidNotOpen({ accountPure: pureCircuits }, { ...order, proposalSalt: 'ee'.repeat(32) }, opened)
    ).toThrow(NotWhatThisDeviceOpened);
    /* RED WHEN: the key in force alone opens a proposal sealed under the key it replaced. */
    await expect(openTheRoundHere(honest(), company, thresholdChange.id, newer, false)).rejects.toThrow(
      NotOpenedOnThisDevice
    );
  });

  it.each<RecordRefused>([
    [
      'a kind this page does not act on',
      'prp_x',
      [aRecord('prp_x', { kind: 'change-policy', payload: { __change: undefined, signerId: 's' } })],
      /none of those, so it cannot be approved from this device yet\. Leave it unapproved\./u
    ],
    [
      'a record with no salt sealed in it',
      'prp_x',
      [aRecord('prp_x', { payload: { __change: undefined } })],
      /record is incomplete, so this device cannot check it\. Withdraw the proposal and raise it again\./u
    ],
    /* RED WHEN: an invitation is raised or approved without an address and rights, in their shape, to make its payload from. */
    [
      'an invitation naming an address one byte short',
      'prp_x',
      [
        aRecord('prp_x', {
          kind: 'add-signer',
          payload: { signerId: 'sgn_nobody', invite: { ...AN_INVITE, address: 'ad'.repeat(31) } }
        })
      ],
      /does not say which address it invites, or with which rights/u
    ],
    [
      'an invitation naming no rights',
      'prp_x',
      [
        aRecord('prp_x', {
          kind: 'add-signer',
          payload: { signerId: 'sgn_nobody', invite: { address: AN_INVITE.address } }
        })
      ],
      /does not say which address it invites, or with which rights/u
    ],
    [
      'a seat for somebody not on the roster',
      'prp_x',
      [aRecord('prp_x', { kind: 'add-signer', payload: { signerId: 'sgn_nobody', invite: AN_INVITE } })],
      /not waiting for a seat on the company's list of signers\. Withdraw this proposal, then grant access again\./u
    ],
    /* RED WHEN: a seat is raised or approved at a leaf read from a roster entry, which any seat files whole, instead of a waiting person's proof. */
    [
      'a seat for somebody already on the roster',
      'prp_x',
      [
        aRecord('prp_x', { kind: 'add-signer', payload: { signerId: created.secrets[1]!.signerId, invite: AN_INVITE } })
      ],
      /not waiting for a seat on the company's list of signers\. Withdraw this proposal, then grant access again\./u
    ],
    /* RED WHEN: a removal is raised or approved for a leaf, or with a retirement, its record does not hold in its shape. */
    [
      'a removal that names no leaf',
      'prp_x',
      [aRecord('prp_x', { kind: 'remove-signer', payload: { leaf: 'ab'.repeat(31) } })],
      /does not say which signer it removes/u
    ],
    [
      'a removal whose retirement names no threshold',
      'prp_x',
      [aRecord('prp_x', { kind: 'remove-signer', payload: { leaf: 'ab'.repeat(32), retirement: {} } })],
      /retirement of the leaving signer is not in its shape/u
    ],
    [
      'a removal whose retirement is signed at no approvals',
      'prp_x',
      [
        aRecord('prp_x', {
          kind: 'remove-signer',
          payload: { leaf: 'ab'.repeat(32), retirement: { threshold: 0 } }
        })
      ],
      /retirement of the leaving signer is not in its shape/u
    ],
    /* RED WHEN: a removal's new threshold is read as anything but a whole number, so a removal is approved at a threshold nobody raised. */
    [
      'a removal whose new threshold is written as text',
      'prp_x',
      [aRecord('prp_x', { kind: 'remove-signer', payload: { leaf: 'ab'.repeat(32), newThreshold: '2' } })],
      /does not say which threshold it leaves the company at/u
    ],
    [
      'a removal whose new threshold is not a whole number',
      'prp_x',
      [aRecord('prp_x', { kind: 'remove-signer', payload: { leaf: 'ab'.repeat(32), newThreshold: 1.5 } })],
      /does not say which threshold it leaves the company at/u
    ],
    [
      'a threshold change that names no threshold',
      'prp_x',
      [aRecord('prp_x', { kind: 'set-threshold' })],
      /does not say how many approvals it requires/u
    ],
    /* RED WHEN: a threshold change opens with a threshold that is not a whole number of at least one, so it is approved at a number no account can hold. */
    ...[0, 1.5, -3, 1e21].map((n): RecordRefused => [
      `a threshold change to ${n}`,
      'prp_x',
      [aRecord('prp_x', { kind: 'set-threshold', payload: { newThreshold: n } })],
      /does not say how many approvals it requires/u
    ]),
    ...[0, 1.5, -3, 1e21].map((n): RecordRefused => [
      `a vault's threshold change to ${n}`,
      'prp_x',
      [aRecord('prp_x', { kind: 'set-vault-threshold', payload: { vault: 'aa'.repeat(32), newThreshold: n } })],
      /does not say which vault it is for, or how many approvals that vault would need/u
    ]),
    /* RED WHEN: a spending policy's vault, currency key or commitment is taken from its record unchecked - or a policy bar that is not a whole number of at least one. */
    [
      'a spending policy naming a vault one byte short',
      'prp_x',
      [
        aRecord('prp_x', {
          kind: 'set-spending-policy',
          payload: {
            ...{ vault: 'aa'.repeat(32), assetKey: 'bb'.repeat(32), commitment: 'cc'.repeat(32) },
            vault: 'aa'.repeat(31)
          }
        })
      ],
      /does not say which vault and currency its spending policy is for, or which policy/u
    ],
    [
      "a spending policy naming a currency's key that is not hex",
      'prp_x',
      [
        aRecord('prp_x', {
          kind: 'set-spending-policy',
          payload: {
            ...{ vault: 'aa'.repeat(32), assetKey: 'bb'.repeat(32), commitment: 'cc'.repeat(32) },
            assetKey: 'zz'.repeat(32)
          }
        })
      ],
      /does not say which vault and currency its spending policy is for, or which policy/u
    ],
    [
      'a spending policy naming no commitment',
      'prp_x',
      [
        aRecord('prp_x', {
          kind: 'set-spending-policy',
          payload: {
            ...{ vault: 'aa'.repeat(32), assetKey: 'bb'.repeat(32), commitment: 'cc'.repeat(32) },
            commitment: undefined
          }
        })
      ],
      /does not say which vault and currency its spending policy is for, or which policy/u
    ],
    [
      'a policy bar that names no number',
      'prp_x',
      [aRecord('prp_x', { kind: 'set-policy-bar', payload: { newPolicyBar: undefined } })],
      /does not say how many approvals a change to a spending policy would need/u
    ],
    [
      'a policy bar of zero',
      'prp_x',
      [aRecord('prp_x', { kind: 'set-policy-bar', payload: { newPolicyBar: 0 } })],
      /does not say how many approvals a change to a spending policy would need/u
    ],
    [
      'a policy bar that is not a whole number',
      'prp_x',
      [aRecord('prp_x', { kind: 'set-policy-bar', payload: { newPolicyBar: 1.5 } })],
      /does not say how many approvals a change to a spending policy would need/u
    ],
    [
      'a policy bar written as text',
      'prp_x',
      [aRecord('prp_x', { kind: 'set-policy-bar', payload: { newPolicyBar: '2' } })],
      /does not say how many approvals a change to a spending policy would need/u
    ],
    [
      "a record another company wrote, in this company's list",
      'prp_x',
      [aRecord('prp_x', {}, 'acc_other')],
      /hold no proposal by that name/u
    ],
    ['a record nobody wrote', 'prp_nobody', [], /hold no proposal by that name/u],
    /* RED WHEN: a run in no asset - the step that sets a vault's secret - is opened here, skipping the check of who it is sealed to, or its refusal sends the person anywhere but the wallet's approval of the vault's set-up step. */
    [
      "a vault's set-up step, written down as a payroll run",
      'prp_x',
      [aRecord('prp_x', { asset: NO_ASSET })],
      /pays nothing: it sets up one of the company's vaults, and it is approved only in the wallet, by the approval of a vault's set-up step or by setting the vault up.*Approve it from the vault's set-up step instead/u
    ]
  ])('is not built from: %s', async (_what, id, extra, says) => {
    const refused = await openTheRoundHere(honest(extra), company, id, viewingKey, false).catch((e) => e);
    /* RED WHEN: a device falls back to the service's word, or proves from a record it could not check. */
    expect(refused).toBeInstanceOf(NotOpenedOnThisDevice);
    expect(refused.message).toMatch(says);
    expect(refused.message).toMatch(/Nothing was built or sent\.$/u);
  });

  it('a proposal opened only to learn whether it is a removal is refused with its own kind before a run is made again or checked', async () => {
    const asRemoval = await openTheRoundHere(
      honest([aRecord('prp_x', {})]),
      company,
      'prp_x',
      viewingKey,
      false,
      undefined,
      undefined,
      false,
      'remove-signer'
    ).catch((e) => e);
    /* RED WHEN: a run opened only to read who is leaving is held to its own checks, so a run that fails them refuses with no kind and holds up other approvals. */
    expect(asRemoval).toBeInstanceOf(NotOpenedOnThisDevice);
    expect(asRemoval.kind).toBe('payroll');
    const whole = await openTheRoundHere(honest([aRecord('prp_x', {})]), company, 'prp_x', viewingKey, false).catch(
      (e) => e
    );
    /* RED WHEN: a run opened to be approved skips the checks of what it pays. */
    expect(whole).toBeInstanceOf(NotOpenedOnThisDevice);
    expect(whole.kind).toBeUndefined();
  });

  it('a proposal refused for its kind says which kind its sealed record names', async () => {
    const setUp = await openTheRoundHere(
      honest([aRecord('prp_x', { asset: NO_ASSET })]),
      company,
      'prp_x',
      viewingKey,
      false
    ).catch((e) => e);
    /* RED WHEN: a vault's set-up step, refused here, does not say it is a payroll record and no removal. */
    expect(setUp).toBeInstanceOf(NotOpenedOnThisDevice);
    expect(setUp.kind).toBe('payroll');
    const other = await openTheRoundHere(
      honest([aRecord('prp_x', { kind: 'adopt-a-vault' })]),
      company,
      'prp_x',
      viewingKey,
      false
    ).catch((e) => e);
    /* RED WHEN: a proposal of a kind this device does not act on is refused without saying which kind it is. */
    expect(other.kind).toBe('adopt-a-vault');
  });

  it('a removal is read with the leaf it takes off and the terms of the retirement it carries, and nothing sealed beside them', async () => {
    const terms = {
      threshold: 2,
      statement: { recordsKey: 'b2'.repeat(32), seat: 'ab'.repeat(32), signature: '9b'.repeat(64) }
    };
    const retirement = { ...terms, filedUpTo: { 'roster:signers': 3 } };
    const opened = await openTheRoundHere(
      honest([aRecord('prp_x', { kind: 'remove-signer', payload: { leaf: 'AB'.repeat(32), retirement } })]),
      company,
      'prp_x',
      viewingKey,
      false
    );
    /* RED WHEN: a removal's leaf or retirement is read from anywhere but the proposal's own sealed payload. */
    expect(opened.governance).toEqual({
      kind: 'remove-signer',
      leaf: 'ab'.repeat(32),
      retirement: retirementDigestOf(company, 'ab'.repeat(32), terms)
    });
    /* RED WHEN: a field a raiser sealed beside the terms is read as part of the retirement. */
    expect(opened.retirement).toEqual(terms);
  });

  it('a removal whose retirement carries a statement not in its shape is not opened', async () => {
    const retirement = { threshold: 2, statement: { recordsKey: 'b2'.repeat(32), seat: 'ab'.repeat(32) } };
    const opened = openTheRoundHere(
      honest([aRecord('prp_x', { kind: 'remove-signer', payload: { leaf: 'ab'.repeat(32), retirement } })]),
      company,
      'prp_x',
      viewingKey,
      false
    );
    /* RED WHEN: a statement with no signature is opened, so the leaver's records key would be taken on nobody's word. */
    await expect(opened).rejects.toThrow(/retirement of the leaving signer is not in its shape/u);
  });

  it('a removal is read with the new threshold it carries, and one that keeps the threshold in force names none', async () => {
    const opened = await openTheRoundHere(
      honest([aRecord('prp_x', { kind: 'remove-signer', payload: { leaf: 'ab'.repeat(32), newThreshold: 2 } })]),
      company,
      'prp_x',
      viewingKey,
      false
    );
    /* RED WHEN: a removal's new threshold is dropped when it is opened, so its approval and its carrying out keep the threshold in force. */
    expect(opened.governance).toEqual({
      kind: 'remove-signer',
      leaf: 'ab'.repeat(32),
      threshold: '2',
      retirement: NO_RETIREMENT
    });
    const keeps = await openTheRoundHere(
      honest([aRecord('prp_x', { kind: 'remove-signer', payload: { leaf: 'ab'.repeat(32), newThreshold: 0 } })]),
      company,
      'prp_x',
      viewingKey,
      false
    );
    /* RED WHEN: a removal sealed with 0 opens as a change to the threshold. */
    expect(keeps.governance).toEqual({ kind: 'remove-signer', leaf: 'ab'.repeat(32), retirement: NO_RETIREMENT });
  });

  it('a spending policy and a policy bar written whole are not refused for what their records say', async () => {
    for (const r of [
      aRecord('prp_x', {
        kind: 'set-spending-policy',
        payload: { vault: 'aa'.repeat(32), assetKey: 'bb'.repeat(32), commitment: 'cc'.repeat(32) }
      }),
      aRecord('prp_x', { kind: 'set-policy-bar', payload: { newPolicyBar: 1 } })
    ]) {
      const opened = await openTheRoundHere(honest([r]), company, 'prp_x', viewingKey, false).catch((e) => e);
      /* The positive control for the rows above: a body that says all of it passes the body's own check. */
      expect(String(opened?.message ?? '')).not.toMatch(/does not say/u);
    }
  });

  it('a payroll run in a real asset is opened as one: only the run in no asset is refused', async () => {
    /* RED WHEN: the refusal of a vault's set-up step catches every payroll run. */
    const asRaise = await openTheRoundHere(
      honest([aRecord('prp_pay', { asset: '44'.repeat(32) })]),
      company,
      'prp_pay',
      viewingKey,
      true
    ).catch((e: Error) => e);
    expect(messageOf(asRaise)).not.toMatch(/sets up one of the company's vaults/u);
    /* RED WHEN: a payroll run is opened for a raise without the company's records it is made again from and checked against. */
    expect(messageOf(asRaise)).toMatch(
      /cannot read the company's records a payroll run is checked against, so it cannot raise one/u
    );
    /* RED WHEN: a payroll run is opened for an approval without the company's records it is made again from. */
    await expect(
      openTheRoundHere(honest([aRecord('prp_pay', { asset: '44'.repeat(32) })]), company, 'prp_pay', viewingKey, false)
    ).rejects.toThrow(/cannot read the company's records a payroll run is checked against/u);
  });

  it("is not built from a record this company's key does not open, or when the page cannot read the records at all", async () => {
    await expect(openTheRoundHere(honest(), company, seatRound.id, 'ab'.repeat(32), false)).rejects.toThrow(
      /^This device cannot read the company's record of this proposal/u
    );
    await expect(
      openTheRoundHere(
        { ...honest(), sealedProposals: undefined } as GovernedCallService,
        company,
        seatRound.id,
        viewingKey,
        false
      )
    ).rejects.toThrow(/^This page cannot read the company's records/u);
    await expect(
      openTheRoundHere(
        { ...honest(), sealedAccount: undefined } as GovernedCallService,
        company,
        seatRound.id,
        viewingKey,
        false
      )
    ).rejects.toThrow(/^This page cannot read the company's list of signers/u);
    /* RED WHEN: a seat is opened from the signers on the account record, which no seat signed, when the company has no roster record. */
    await expect(
      openTheRoundHere(
        { ...honest(), sealedAccount: accountServed } as GovernedCallService,
        company,
        seatRound.id,
        viewingKey,
        false
      )
    ).rejects.toThrow(/never been filed as a record a seat signed/u);
  });
});

describe('3. WHAT THE PERSON IS SHOWN AND WHAT THE DEVICE PROVES COME FROM THE SAME RECORD', () => {
  const doorsOver = (built: { order: GovernedCallOrder; opened: OpenedRound }[]): GovernedCallDoors => ({
    service: {
      ...honest(),
      /* No approval counted when the approval is asked for, one once it is sent. */
      standing: async () => ({
        id: seatRound.id,
        chainId: seatRound.chainId,
        status: 'open',
        approvalCount: built.length ? 1 : 0
      }),
      callState: async () => ({ account: 'ac'.repeat(32), blockHash: 'b', accountState: 'AS', parameters: 'PP' })
    },
    builder: {
      governedCall: async ({ order, opened }) => {
        built.push({ order, opened });
        return { tx: 'TX' };
      }
    },
    material,
    accountId: company,
    handOver: theWalletSends(() => undefined),
    sleep: async () => undefined,
    waitMs: 2,
    everyMs: 1,
    records: recordsHereServing(recordsHere),
    leaves
  });
  const shown = { id: seatRound.id, chainId: seatRound.chainId, status: 'open', summary: seatRound.summary };

  it('a seat, opened here as the record the page showed, is not approved by the plain approval: it is approved where it is made', async () => {
    const built: { order: GovernedCallOrder; opened: OpenedRound }[] = [];
    /* RED WHEN: a change to the company is approved without the checks made where it is made - who is seated, and that no vault is left short. */
    await expect(approveOnDevice(doorsOver(built), { round: shown, viewingKey })).rejects.toThrow(
      /approved where it is made/u
    );
    expect(built).toEqual([]);
  });

  it.each([
    ['another summary', { summary: 'Pay the contractor' }, /says something different from what this page shows/u],
    ['another identity', { chainId: 'ee'.repeat(32) }, /does not match the proposal on this page/u]
  ] as [string, object, RegExp][])(
    'a page that showed %s than the record this device reads is not built',
    async (_what, over, says) => {
      const built: { order: GovernedCallOrder; opened: OpenedRound }[] = [];
      const round = { ...shown, ...over };
      const doors = doorsOver(built);
      /* The service's own answer agrees with the page, so only the record read here can catch it. */
      const agreeing = { ...doors, service: { ...doors.service, standing: async () => round } };
      /* RED WHEN: a device approves a record other than the one whose words the person read. */
      await expect(approveOnDevice(agreeing, { round, viewingKey })).rejects.toThrow(says);
      expect(built).toEqual([]);
    }
  );
});
