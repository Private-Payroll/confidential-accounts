/**
 * A key put in the company's inbox by anybody but the invited person (anyone who can write to the store can seal one) is
 * refused by every signer's device by name, before anything is proved; the honest entry is read first through the same doors.
 */
import { drawCompanyLabel } from 'midnight-identity/profile/company-label';
import { describe, expect, it } from 'vitest';

import { AccountService } from '../../../src/core/account.js';
import { openAccount } from '../../../src/core/account.js';
import { answerDigestOf, type SealedAnswer } from '../../../src/core/answer-opened.js';
import { NO_ASSET } from '../../../src/core/assets.js';
import type { CompanyKeys } from '../../../src/core/company-key.js';
import {
  type Hex,
  newBlinding,
  newSigningKeypair,
  newSymmetricKey,
  newWrappingKeypair,
  signingPublicKeyOf
} from '../../../src/core/crypto.js';
import {
  invitationIdOf,
  newInvitationToken,
  type SeatInvitationTerms,
  signSeatInvitation
} from '../../../src/core/invitation.js';
import { SimulatedLedger } from '../../../src/core/ledger.js';
import { sealGovernanceProposal } from '../../../src/core/proposal-filing.js';
import type { DirectoryWitness } from '../../../src/core/roster-record.js';
import { inboxPublicKey, sealToInbox } from '../../../src/core/sealed-records.js';
import { signSeatAddress } from '../../../src/core/seat-address.js';
import { newSeatInvitation, proveSeatKeys, SeatKeyNotFromTheInvitee } from '../../../src/core/seat-invite-proof.js';
import { seatBlinding, type SeatOpening } from '../../../src/core/seat-opening.js';
import { scopeOfRole } from '../../../src/core/seat-rights.js';
import { storedSignerLeaf } from '../../../src/core/signer-leaf.js';
import type { PendingSignerPayload, SealedProposal } from '../../../src/core/types.js';
import { MidnightCommitments } from '../../../src/midnight/commitments.js';
import { recordsHereServing, serviceServing } from '../../../src/testing/a-device-reads-only-what-a-test-serves.js';
import {
  aGovernanceProposalWrittenDownHere,
  aSeatRequestWaitingHere
} from '../../../src/testing/a-governance-proposal-written-down-here.js';
import { aJoinersWallet, aWalletSecret } from '../../../src/testing/a-joiners-wallet.js';
import { aRosterASeatFiled } from '../../../src/testing/a-roster-a-seat-filed.js';
import { bodyField } from '../../../src/testing/answer-body.js';
import { accountAddressFrom, companyLabelFrom } from '../../../src/testing/branded-ids.js';
import { aDatabaseForTheWholeFile } from '../../../src/testing/fresh-store.js';
import { governanceIdentityOfTheContract } from '../../../src/testing/invitation-approved.js';
import { keptNowIn } from '../../../src/testing/kept-now.js';
import { enteredHere } from '../../../src/testing/records-entered.js';
import { aSeatRoundFiledBound, seatRoundBound } from '../../../src/testing/seat-round-bound.js';
import { readRoutesOver } from '../../../src/testing/service-routes-in-memory.js';
import { viewOver } from '../../../src/testing/writes-over-a-send.js';
import { InvitationNotBound } from './company-change-on-device.js';
import type { GovernedCallOrder, OpenedRound } from './governed-call-builder.js';
import { type GovernedCallDoors, type GovernedCallService, openTheRoundHere } from './governed-call-on-device.js';
import { invitationByAddressRefusal } from './invitation-signed-by-a-seat.js';
import { approveOnDevice } from './proposal-approved-on-device.js';
import type { ServiceCall } from './records-source.js';
import { provedSeatsOf, rosterBelievedHere, type RosterDoors, type RosterReads } from './roster-here.js';
import type { RecordsForTheRound } from './round-opened-here.js';
import { seatRequestFingerprint } from './seat-request-fingerprint.js';
import { refuseASeatNotForTheInvited, seatingOf, waitingHere } from './seat-request-here.js';
import { seatSignerOnDevice } from './signer-by-link.js';
import { directoryHere } from './vault-page-doors.js';

/* Dana is invited as an approver, so her seat is made with an approver's rights. */
const scope = scopeOfRole('approver');
/** A joiner's keys, their leaf made for a wallet key of their own under a fresh salt, and the opening that shows it. */
const keysOf = (walletKey = { tag: 'schnorr', value: newBlinding() }) => {
  const s = newSigningKeypair();
  const w = newWrappingKeypair();
  const salt = newBlinding();
  const blinding = seatBlinding(walletKey, salt) as Hex;
  const opening: SeatOpening = {
    publicKey: MidnightCommitments.signerPublicKey(s.secret).toLowerCase(),
    scope: scope.toLowerCase(),
    blinding,
    walletKey,
    salt
  };
  return {
    signingPublicKey: s.publicKey,
    wrappingPublicKey: w.publicKey,
    leafCommitment: storedSignerLeaf({ signingSecret: s.secret, blinding, scope }, MidnightCommitments),
    opening
  };
};

const ledger = new SimulatedLedger(MidnightCommitments);
const { store } = await aDatabaseForTheWholeFile();
const accounts = new AccountService(store, ledger, MidnightCommitments);
/* Two signers, so two devices each read the seat for themselves. */
const created = await accounts.create(
  'Swapped',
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
const keptNow = keptNowIn(() => store, new Map([[company, created.scope]]));
const viewingKey = created.viewingKey;
const ada = created.secrets[0]!;
const bo = created.secrets[1]!;

/** Why a settled call was refused; the test fails if it was not. */
const rejectedWith = (settled: PromiseSettledResult<unknown> | undefined): unknown => {
  if (settled?.status !== 'rejected') throw new Error('the call was not refused');
  return settled.reason;
};
const messageOf = (settled: PromiseSettledResult<unknown> | undefined): string => {
  const why = rejectedWith(settled);
  return why instanceof Error ? why.message : String(why);
};
/** What a settled call came to; the test fails if it was refused. */
const fulfilledWith = <T>(settled: PromiseSettledResult<T> | undefined): T => {
  if (settled?.status !== 'fulfilled') throw new Error('the call was refused');
  return settled.value;
};

/* Dana's own wallet: its key for the company, and the address it takes her seat with. */
const DANAS_WALLET_SECRET = aWalletSecret();
const DANAS_WALLET = aJoinersWallet(DANAS_WALLET_SECRET, 21);
const dana = keysOf(DANAS_WALLET.walletKey);
/* Who the seat is for, as Ada's seat signed it when it invited Dana. */
const DANAS_INVITATION: SeatInvitationTerms = {
  company,
  invitation: invitationIdOf(newInvitationToken()),
  person: 'usr_dana',
  name: 'Dana',
  role: 'approver'
};
/* What Dana's proof is for: her sign-in and the invitation she answers. */
const DANAS_BOUND = { person: DANAS_INVITATION.person, invitationId: DANAS_INVITATION.invitation };
/* The secret Dana's link carries, which whoever holds the link holds too. */
const DANAS_SEAT_INVITATION = newSeatInvitation(viewingKey, company, 'Dana', 'approver', DANAS_INVITATION.invitation);
const danaProof = proveSeatKeys(DANAS_SEAT_INVITATION, dana, DANAS_BOUND);
/* The address Dana is invited at, its salt, and the rights her seat will carry. */
const DANAS_AT = DANAS_WALLET.at;
const DANAS_ADDRESS = { address: DANAS_AT.address, salt: DANAS_AT.addressSalt, scope };
/** The address Dana's wallet signed for her seat, as her device carries it. */
/** The account's own function making an address from a coin key and a salt. */
const INVITE_ADDRESS_OF = (c: Hex, salt: Hex) => MidnightCommitments.inviteAddressOf(c, salt);
const DANAS_SIGNED_ADDRESS = signSeatAddress(
  DANAS_WALLET_SECRET,
  company,
  dana.leafCommitment,
  { coinPublicKey: DANAS_WALLET.holds.coinPublicKey, salt: DANAS_AT.addressSalt },
  INVITE_ADDRESS_OF
);
/** Dana's seat request as her device seals it: her keys, their proof and opening, her sign-in, the invitation behind it and her wallet's address. */
const danasRequest = (): PendingSignerPayload => ({
  name: 'Dana',
  role: 'approver',
  ...dana,
  seatProof: danaProof,
  person: 'usr_dana',
  invited: signSeatInvitation(DANAS_INVITATION, ada.signingSecret as Hex),
  seatAddress: DANAS_SIGNED_ADDRESS
});
/* Dana's request waits in the company's inbox, as the route her device accepts through keeps it. */
const waiting = await aSeatRequestWaitingHere(companyAt, company, 'usr_dana', danasRequest());
/* Raised with the invitation Ada's seat signed for that address, as Ada's device raises it. */
/** The same proposal under a salt of its own, its invitation naming no proposal. */
let UNBOUND: SealedProposal;
/** The proposal the service serves: a proposal's filing never changes on the database, so a variant of it is what the service is made to serve. */
let served: SealedProposal;
const seatRound = await (async () => {
  const filedBound = await aSeatRoundFiledBound(
    companyAt,
    (into) =>
      aGovernanceProposalWrittenDownHere(
        into,
        { accountId: company, viewingKey: viewingKey as Hex },
        {
          change: { kind: 'add-signer', address: DANAS_ADDRESS.address, scope },
          summary: 'Add Dana as a signer',
          seat: ada.signerId,
          proposerRole: 'admin',
          body: {
            signerId: waiting.id,
            invite: { address: DANAS_ADDRESS.address, scope },
            invited: signSeatInvitation(
              { ...DANAS_INVITATION, leaf: dana.leafCommitment as Hex, invite: DANAS_ADDRESS },
              ada.signingSecret as Hex
            )
          }
        }
      ),
    company,
    viewingKey as Hex,
    ada.signingSecret as Hex
  );
  UNBOUND = filedBound.unbound;
  served = filedBound.bound;
  return filedBound.round;
})();
/* Ada's and Bo's devices read the signers from a roster record Ada's seat filed, believed by entries their wallets signed. */
const filed = await aRosterASeatFiled(companyAt, company, viewingKey as Hex, [
  { signerId: ada.signerId, person: 'ada', signingSecret: ada.signingSecret, n: 1 },
  { signerId: bo.signerId, person: 'bo', signingSecret: bo.signingSecret, n: 2 }
]);
const honestRecord = structuredClone((await companyAt.read((r) => r.getAccount()))!);
/** The roster doors of Ada's device, over what the service holds now, given the read routes the view asks. */
const adasRoster = (api: ServiceCall): RosterDoors => ({
  view: viewOver(readRoutesOver(api, { directory: 'empty', newest: 'none-entered' }), company),
  accountId: company,
  viewingKey: viewingKey as Hex,
  signingSecret: ada.signingSecret as Hex,
  label: companyLabelFrom(honestRecord.companyLabel!),
  account: accountAddressFrom(honestRecord.contractAddress!),
  reads: filed.reads,
  entered: filed.records.enteredBy(ada.signingSecret as Hex)
});

/** A writer with the stored record and nothing else: it seals a new entry to the inbox's public key. */
const swapInTheInbox = async (payload: Partial<PendingSignerPayload>) => {
  const rec = structuredClone(honestRecord);
  const box = rec.pendingSigners.find((p) => p.id === waiting.id)!;
  box.sealed = sealToInbox({ name: 'Dana', role: 'approver', ...payload }, rec.inboxPublicKey);
  await keptNow.account(rec);
};
const putBack = () => keptNow.account(structuredClone(honestRecord));

/** The company's directory as a member's device believes it, read afresh each time, with the chain as its wallet reads it. */
const recordsHere: RecordsForTheRound = {
  directory: (asked?: Parameters<typeof directoryHere>[1]) =>
    directoryHere(
      {
        accountId: company,
        label: companyLabelFrom(honestRecord.companyLabel!),
        viewingKey: viewingKey as Hex,
        ...filed.reads,
        attested: async () => []
      },
      asked
    )
};
const leaves = filed.reads.leaves;

const service = (built: unknown[] = []): GovernedCallService =>
  serviceServing({
    sealedProposals: async (id: string) => (id === company ? [served] : []),
    sealedAccount: async (id: string) => {
      if (id !== company) throw new Error(`this test's service holds no company ${id}`);
      return filed.served();
    },
    /* No approval counted when the approval is asked for, one once it has been built and sent. */
    standing: async () => ({
      id: seatRound.id,
      chainId: seatRound.chainId,
      status: 'open',
      approvalCount: built.length ? 1 : 0
    }),
    callState: async () => ({ account: 'ac'.repeat(32), blockHash: 'b', accountState: 'AS', parameters: 'PP' }),
    approve: async () => ({ id: seatRound.id, chainId: seatRound.chainId, status: 'open', approvalCount: 1 })
  });

/** One signer's device. Whatever it builds - and so proves - is written down. */
const aDevice = (built: { order: GovernedCallOrder; opened: OpenedRound }[]): GovernedCallDoors => ({
  service: service(built),
  builder: {
    proposalIdentity: governanceIdentityOfTheContract,
    governedCall: async ({ order, opened }) => {
      built.push({ order, opened });
      return { tx: 'TX' };
    }
  },
  material: { signingSecret: '11'.repeat(32), blinding: '22'.repeat(32), scope: '33'.repeat(32) },
  accountId: company,
  sleep: async () => undefined,
  waitMs: 2,
  everyMs: 1,
  records: recordsHereServing(recordsHere),
  leaves
});
const shown = { id: seatRound.id, chainId: seatRound.chainId, status: 'open', summary: seatRound.summary };

/** Every reading of the seat a device makes: to raise it, to approve it, to carry it out. */
const everyReading = async (_signerId: string) => {
  const built: { order: GovernedCallOrder; opened: OpenedRound }[] = [];
  const outcomes = await Promise.allSettled([
    openTheRoundHere(service(), company, seatRound.id, viewingKey, true, recordsHere, leaves),
    openTheRoundHere(service(), company, seatRound.id, viewingKey, false, recordsHere, leaves),
    approveOnDevice(aDevice(built), { round: shown, viewingKey })
  ]);
  return { outcomes, built };
};

describe('A KEY THAT DID NOT COME FROM THE INVITED PERSON IS NOT SEATED', () => {
  it('the honest entry is read by every device, and the invitation is the one raised for Dana', async () => {
    await putBack();
    for (const signer of [ada, bo]) {
      const { outcomes, built } = await everyReading(signer.signerId);
      /* RED WHEN: the check refuses an honest invitation - nobody could then be seated at all. */
      expect(outcomes.map((o) => o.status)).toEqual(['fulfilled', 'fulfilled', 'rejected']);
      expect(fulfilledWith(outcomes[0]).governance).toEqual({
        kind: 'add-signer',
        address: DANAS_ADDRESS.address,
        scope
      });
      /* The plain approval reads the honest entry and then leaves the seat to be approved where it is made. */
      expect(messageOf(outcomes[2])).toMatch(/approved where it is made/u);
      expect(built).toEqual([]);
    }
  });

  it('a seat proposal whose invitation names another role than the one the person waiting accepted is opened by no device', async () => {
    await putBack();
    const bound = served;
    /* Raised as an admin, every vault, while Dana accepted an approver's seat. */
    served = seatRoundBound(bound, company, viewingKey as Hex, ada.signingSecret as Hex, {
      role: 'admin',
      invite: { ...DANAS_ADDRESS, scope: scopeOfRole('admin') }
    });
    try {
      const opened = await Promise.allSettled(
        [true, false].map((forARaise) =>
          openTheRoundHere(service(), company, seatRound.id, viewingKey, forARaise, recordsHere, leaves)
        )
      );
      /* RED WHEN: a device approves a seat at a role the person waiting never accepted. */
      for (const o of opened) {
        expect(o.status).toBe('rejected');
        expect(messageOf(o)).toMatch(/does not give the seat, role, vaults, person or name of the person waiting/u);
      }
    } finally {
      served = bound;
    }
  });

  it("a seat proposal for Dana's leaf that sets a new threshold is opened by no device, since no approver is shown one", async () => {
    await putBack();
    const bound = served;
    /* Raised at Dana's own signed address, setting the approvals the company needs to one once the seat is taken. */
    served = seatRoundBound(bound, company, viewingKey as Hex, ada.signingSecret as Hex, {
      invite: { ...DANAS_ADDRESS, threshold: '1' }
    });
    try {
      const opened = await Promise.allSettled(
        [true, false].map((forARaise) =>
          openTheRoundHere(service(), company, seatRound.id, viewingKey, forARaise, recordsHere, leaves)
        )
      );
      /* RED WHEN: a device opens, to raise or approve, a seat for a person who joined by a link that changes the approvals needed. */
      for (const o of opened) {
        expect(o.status).toBe('rejected');
        expect(messageOf(o)).toMatch(/sets the approvals the company needs once the seat is taken/u);
      }
    } finally {
      served = bound;
    }
  });

  it('a seat proposal raised under a salt its invitation does not make is opened by no device, so nobody approves a role it does not commit to', async () => {
    await putBack();
    const bound = served;
    served = UNBOUND;
    try {
      const opened = await Promise.allSettled(
        [true, false].map((forARaise) =>
          openTheRoundHere(service(), company, seatRound.id, viewingKey, forARaise, recordsHere, leaves)
        )
      );
      /* RED WHEN: a device approves a seat whose proposal commits to an address and rights and not to the invitation's role. */
      for (const o of opened) {
        expect(o.status).toBe('rejected');
        expect(messageOf(o)).toMatch(/names no proposal raised for the address it seats/u);
      }
    } finally {
      served = bound;
    }
  });

  it.each([
    ["keys of the writer's own, with no proof", () => ({ ...keysOf() })],
    ["keys of the writer's own, beside the proof Dana made", () => ({ ...keysOf(), seatProof: danaProof })],
    [
      "Dana's signing key and leaf, with the writer's own wrapping key",
      () => ({
        ...dana,
        wrappingPublicKey: newWrappingKeypair().publicKey,
        seatProof: danaProof
      })
    ],
    [
      "Dana's own keys and proof, with her role raised to admin",
      () => ({ ...dana, role: 'admin' as const, seatProof: danaProof })
    ],
    [
      "Dana's signing key, wrapping key and proof, with the writer's own leaf",
      () => ({
        ...dana,
        leafCommitment: keysOf().leafCommitment,
        seatProof: danaProof
      })
    ],
    [
      "the writer's own signing key beside Dana's wrapping key, leaf and proof",
      () => ({
        ...dana,
        signingPublicKey: keysOf().signingPublicKey,
        seatProof: danaProof
      })
    ],
    ["Dana's own keys and proof, under another name", () => ({ ...dana, name: 'Mallory', seatProof: danaProof })],
    [
      "Dana's own keys and proof, with the nonce of another invitation",
      () => ({
        ...dana,
        seatProof: {
          nonce: newSeatInvitation(viewingKey, company, 'Dana', 'approver', DANAS_INVITATION.invitation).nonce,
          proof: danaProof.proof
        }
      })
    ],
    [
      'keys with a proof made under a key the writer chose',
      () => {
        const k = keysOf();
        return {
          ...k,
          seatProof: proveSeatKeys(
            newSeatInvitation('ab'.repeat(32), company, 'Dana', 'approver', DANAS_INVITATION.invitation),
            k,
            DANAS_BOUND
          )
        };
      }
    ]
  ] as [string, () => Partial<PendingSignerPayload>][])(
    '%s: refused on every device, by name, and nothing is proved',
    async (_what, swapped) => {
      await swapInTheInbox(swapped());
      try {
        for (const signer of [ada, bo]) {
          const { outcomes, built } = await everyReading(signer.signerId);
          /* RED WHEN: any reading of the seat takes a key the invited person's link did not prove. */
          for (const o of outcomes) {
            expect(o.status).toBe('rejected');
            expect(rejectedWith(o)).toBeInstanceOf(SeatKeyNotFromTheInvitee);
            expect(bodyField(rejectedWith(o), 'name')).toBe('SeatKeyNotFromTheInvitee');
          }
          /* RED WHEN: the refusal comes after a call was built - the swapped key would then have been proved. */
          expect(built).toEqual([]);
        }
      } finally {
        await putBack();
      }
    }
  );

  it('a device that seats the person refuses the swapped key before it raises, approves, carries out or admits anything', async () => {
    const swapped = keysOf();
    await swapInTheInbox(swapped);
    try {
      const asked: string[] = [];
      const built: { order: GovernedCallOrder; opened: OpenedRound }[] = [];
      const doors = aDevice(built);
      const roster = adasRoster(async (path: string, init?: RequestInit) => {
        asked.push(`${init?.method ?? 'GET'} ${path}`);
        if (path === `/api/accounts/${company}`) return await filed.served();
        throw new Error(`this device asked the service for ${path}`);
      });
      const out = seatSignerOnDevice(
        {
          ...doors,
          roster,
          filing: {
            seat: '41'.repeat(32),
            keyEpoch: 0,
            salt: () => '66'.repeat(32),
            newId: () => 'prp_swappedseat1',
            entered: enteredHere()
          },
          approvers: async () => {
            throw new Error('the vault check was reached');
          },
          vaultName: (v) => v
        },
        {
          companyKeys: viewingKey,
          signerId: waiting.id,
          readOut: 'read out by Dana',
          invite: DANAS_ADDRESS,
          inviteAddressOf: INVITE_ADDRESS_OF
        }
      );
      /* RED WHEN: the device raises, approves, carries out or admits a seat before it has checked the key in the inbox. */
      await expect(out).rejects.toBeInstanceOf(SeatKeyNotFromTheInvitee);
      expect(built).toEqual([]);
      expect(asked).toEqual([`GET /api/accounts/${company}`]);
    } finally {
      await putBack();
    }
  });

  it("a copy of an honest entry beside it is refused: one person's keys are not two seats", async () => {
    const rec = structuredClone(honestRecord);
    const original = rec.pendingSigners.find((p) => p.id === waiting.id)!;
    rec.pendingSigners.push({ ...original, id: 'sgn_copy', userId: 'usr_copy' });
    await keptNow.account(rec);
    try {
      /* RED WHEN: the same keys waiting twice are each read as a person to seat. */
      await expect(
        openTheRoundHere(service(), company, seatRound.id, viewingKey, true, recordsHere, leaves)
      ).rejects.toBeInstanceOf(SeatKeyNotFromTheInvitee);
      /* RED WHEN: the device that seats a person takes the copy's keys as a second person's, before anything is built. */
      const built: { order: GovernedCallOrder; opened: OpenedRound }[] = [];
      const roster = adasRoster(async (path: string) => {
        if (path === `/api/accounts/${company}`) return await filed.served();
        throw new Error(path);
      });
      await expect(
        seatSignerOnDevice(
          {
            ...aDevice(built),
            roster,
            filing: {
              seat: '41'.repeat(32),
              keyEpoch: 0,
              salt: () => '66'.repeat(32),
              newId: () => 'prp_copiedseat01',
              entered: enteredHere()
            },
            approvers: async () => {
              throw new Error('the vault check was reached');
            },
            vaultName: (v) => v
          },
          {
            companyKeys: viewingKey,
            signerId: 'sgn_copy',
            readOut: 'read out by Dana',
            invite: DANAS_ADDRESS,
            inviteAddressOf: INVITE_ADDRESS_OF
          }
        )
      ).rejects.toThrow(/already belong to another signer/u);
      expect(built).toEqual([]);
    } finally {
      await putBack();
    }
  });
});

/* ── A SEAT GOES TO THE PERSON INVITED, AND ITS LEAF TO THEIR WALLET ── */

/** Dana's box holding `request` under the sign-in `userId`, with any other requests beside it. */
const inTheInbox = async (
  request: PendingSignerPayload,
  userId = 'usr_dana',
  others: readonly { id: string; userId: string; request: PendingSignerPayload }[] = []
) => {
  const rec = structuredClone(honestRecord);
  const box = rec.pendingSigners.find((p) => p.id === waiting.id)!;
  box.sealed = sealToInbox(request, rec.inboxPublicKey);
  box.userId = userId;
  for (const o of others)
    rec.pendingSigners.push({
      id: o.id,
      userId: o.userId,
      createdAt: box.createdAt,
      sealed: sealToInbox(o.request, rec.inboxPublicKey)
    });
  await keptNow.account(rec);
};

/** The device that seats Dana, with her read-out: every check runs before the records read, so a records read that throws means all passed. */
const seatingDevice = (request: PendingSignerPayload) => {
  const built: { order: GovernedCallOrder; opened: OpenedRound }[] = [];
  const roster = adasRoster(async (path: string) => {
    if (path === `/api/accounts/${company}`) return await filed.served();
    throw new Error(`this device asked the service for ${path}`);
  });
  const out = seatSignerOnDevice(
    {
      /* Ada's seat raises it, and signs the invitation for the address. */
      ...aDevice(built),
      material: { ...aDevice(built).material, signingSecret: ada.signingSecret },
      records: recordsHereServing({
        directory: async () => {
          throw new Error('every check passed');
        }
      }),
      roster,
      filing: {
        seat: '41'.repeat(32),
        keyEpoch: 0,
        salt: () => '66'.repeat(32),
        newId: () => 'prp_invitedseat1',
        entered: enteredHere()
      },
      approvers: async () => {
        throw new Error('the vault check was reached');
      },
      vaultName: (v) => v
    },
    {
      companyKeys: viewingKey,
      signerId: waiting.id,
      readOut: seatRequestFingerprint(request),
      invite: DANAS_ADDRESS,
      inviteAddressOf: INVITE_ADDRESS_OF
    }
  );
  return { out, built };
};

/** Every reading of Dana's seat refuses, each opening of the proposal saying `says`, and nothing is built. */
const refusedOnEveryReading = async (request: PendingSignerPayload, says: RegExp, seatSays: RegExp = says) => {
  const { outcomes, built } = await everyReading(waiting.id);
  for (const o of outcomes) {
    expect(o.status).toBe('rejected');
    expect(rejectedWith(o)).toBeInstanceOf(SeatKeyNotFromTheInvitee);
    expect(messageOf(o)).toMatch(says);
  }
  expect(built).toEqual([]);
  const seat = seatingDevice(request);
  await expect(seat.out).rejects.toThrow(seatSays);
  expect(seat.built).toEqual([]);
};

describe('A SEAT GOES TO THE PERSON INVITED, AND ITS LEAF TO THE WALLET IT IS MADE FOR', () => {
  it('the device raising an invitation signs it with its own seat, and one whose seat this device does not believe raises nothing', async () => {
    const request = danasRequest();
    await inTheInbox(request);
    try {
      const built: { order: GovernedCallOrder; opened: OpenedRound }[] = [];
      const roster = adasRoster(async (path: string) => {
        if (path === `/api/accounts/${company}`) return await filed.served();
        throw new Error(`this device asked the service for ${path}`);
      });
      /* A device whose filing key is no seat's: the invitation it would sign binds nothing an approving device believes. */
      const out = seatSignerOnDevice(
        {
          ...aDevice(built),
          roster,
          filing: {
            seat: '41'.repeat(32),
            keyEpoch: 0,
            salt: () => '66'.repeat(32),
            newId: () => 'prp_notaseat0001',
            entered: enteredHere()
          },
          approvers: async () => {
            throw new Error('the vault check was reached');
          },
          vaultName: (v) => v
        },
        {
          companyKeys: viewingKey,
          signerId: waiting.id,
          readOut: seatRequestFingerprint(request),
          invite: DANAS_ADDRESS,
          inviteAddressOf: INVITE_ADDRESS_OF
        }
      );
      /* RED WHEN: the raising device raises an invitation before holding it to the rule every approving device holds it to. */
      await expect(out).rejects.toBeInstanceOf(InvitationNotBound);
      await expect(out).rejects.toThrow(
        /not one this device believes is seated[^]*raise the invitation again from the device of a seated signer who may invite/u
      );
      expect(built).toEqual([]);
    } finally {
      await putBack();
    }
  });

  it('an inviting seat held on one vault alone has no invitation it signs for every vault raised or approved on any device', async () => {
    const believed = provedSeatsOf((await recordsHere.directory()).dir.seats);
    /* Ada's seat, as this device's directory reads it, is held on one vault alone. */
    const adas = signingPublicKeyOf(ada.signingSecret as Hex).toLowerCase();
    const seats = believed.map((x) =>
      x.signingKey.toLowerCase() === adas
        ? { ...x, rights: { mayApprove: true, everyVault: false, onVaults: ['a1'.repeat(32)] } }
        : x
    );
    const invited = signSeatInvitation(
      { ...DANAS_INVITATION, leaf: dana.leafCommitment as Hex, invite: DANAS_ADDRESS },
      ada.signingSecret as Hex
    );
    /* RED WHEN: the raising or approving device acts on an invitation offering vaults beyond the inviting seat's own. */
    expect(invitationByAddressRefusal(company, invited, DANAS_ADDRESS, seats)).toMatch(
      /offers vaults beyond the ones the inviting seat holds itself/u
    );
    expect(invitationByAddressRefusal(company, invited, DANAS_ADDRESS, believed)).toBeNull();
  });

  it('the honest request, and one whose invitation names its own leaf, pass every check a device makes before it approves the leaf', async () => {
    try {
      for (const request of [
        danasRequest(),
        {
          ...danasRequest(),
          invited: signSeatInvitation({ ...DANAS_INVITATION, leaf: dana.leafCommitment }, ada.signingSecret as Hex)
        }
      ]) {
        await inTheInbox(request);
        const { outcomes } = await everyReading(waiting.id);
        /* RED WHEN: a request held fast to its invitation is refused - nobody could then be seated at all. */
        expect(outcomes.map((o) => o.status)).toEqual(['fulfilled', 'fulfilled', 'rejected']);
        expect(messageOf(outcomes[2])).toMatch(/approved where it is made/u);
        await expect(seatingDevice(request).out).rejects.toThrow(/every check passed/u);
      }
    } finally {
      await putBack();
    }
  });

  it('a leaf is not approved without its opening', async () => {
    const { opening: _none, ...request } = danasRequest();
    await inTheInbox(request);
    try {
      /* RED WHEN: a device approves a leaf whose seat request does not show which wallet it was made for. */
      await refusedOnEveryReading(request, /does not show which wallet its keys were made for/u);
    } finally {
      await putBack();
    }
  });

  it('a leaf is not approved on an opening made for another wallet', async () => {
    const elsewhere = keysOf();
    try {
      for (const opening of [elsewhere.opening, { ...dana.opening, walletKey: elsewhere.opening.walletKey }]) {
        const request = { ...danasRequest(), opening };
        await inTheInbox(request);
        /* RED WHEN: a device approves a leaf on an opening that makes another leaf, or names a wallet the leaf is not made for. */
        await refusedOnEveryReading(request, /not made for the wallet it names/u);
      }
    } finally {
      await putBack();
    }
  });

  it("a seat is not approved on an address the person's own wallet did not sign for it", async () => {
    const someoneElse = aJoinersWallet(aWalletSecret(), 22);
    const cases: readonly (readonly [string, PendingSignerPayload])[] = [
      /* RED WHEN: a request carrying no address its wallet signed is approved: the proposal's address could be anybody's. */
      ['no address', { ...danasRequest(), seatAddress: undefined }],
      /* RED WHEN: an address signed by another wallet than the one Dana's leaf is made for is approved. */
      [
        "another wallet's signature",
        {
          ...danasRequest(),
          seatAddress: signSeatAddress(
            aWalletSecret(),
            company,
            dana.leafCommitment,
            { coinPublicKey: DANAS_WALLET.holds.coinPublicKey, salt: DANAS_AT.addressSalt },
            INVITE_ADDRESS_OF
          )
        }
      ],
      /* RED WHEN: another wallet's coin key is put under Dana's signature, so the address checks would be made for the wrong wallet. */
      [
        'another coin key under her signature',
        { ...danasRequest(), seatAddress: { ...DANAS_SIGNED_ADDRESS, coinPublicKey: someoneElse.holds.coinPublicKey } }
      ],
      /* RED WHEN: an address put under Dana's signature by whoever wrote to the inbox is approved. */
      [
        'another address under her signature',
        { ...danasRequest(), seatAddress: { ...DANAS_SIGNED_ADDRESS, address: someoneElse.at.address } }
      ]
    ];
    try {
      for (const [why, request] of cases) {
        await inTheInbox(request);
        const { outcomes, built } = await everyReading(waiting.id);
        /* Every opening of the proposal refuses it by the address, and nothing is built. */
        expect([why, outcomes.map((o) => o.status)]).toEqual([why, ['rejected', 'rejected', 'rejected']]);
        for (const o of outcomes)
          expect([why, messageOf(o)]).toEqual([
            why,
            expect.stringMatching(/does not carry an address their own wallet signed for this seat/u)
          ]);
        expect(built).toEqual([]);
        /* The device raising it refuses it too, before it reads anything else. */
        const seat = seatingDevice(request);
        await expect(seat.out).rejects.toThrow(
          /does not carry an address their own wallet signed for the seat.*nothing was raised and nothing was sent.*Invite the person by their private address/u
        );
        expect(seat.built).toEqual([]);
      }
    } finally {
      await putBack();
    }
  });

  it('a seat is not approved on an invitation no seat this device believes signed', async () => {
    const stranger = newSigningKeypair();
    const signed = signSeatInvitation(DANAS_INVITATION, ada.signingSecret as Hex);
    try {
      /* RED WHEN: an invitation signed by a key that holds no seat the device believes seats anybody. */
      const byAStranger = { ...danasRequest(), invited: signSeatInvitation(DANAS_INVITATION, stranger.secret as Hex) };
      await inTheInbox(byAStranger);
      await refusedOnEveryReading(byAStranger, /not one this device believes is seated/u);
      /* RED WHEN: an invitation changed after its seat signed it seats anybody. */
      const changed = { ...danasRequest(), invited: { ...signed, terms: { ...signed.terms, person: 'usr_mallory' } } };
      await inTheInbox(changed);
      await refusedOnEveryReading(changed, /does not carry who the seat is for/u);
      /* RED WHEN: a request carrying no invitation at all seats anybody: its proof names none, so it holds for none. */
      const none = { ...danasRequest(), invited: undefined };
      await inTheInbox(none);
      await refusedOnEveryReading(none, /could not be confirmed as coming from the person you invited/u);
      /* RED WHEN: a request asks for another role than the invitation its seat signed gives. */
      const promoted = {
        ...danasRequest(),
        invited: signSeatInvitation({ ...DANAS_INVITATION, role: 'admin' }, ada.signingSecret as Hex)
      };
      await inTheInbox(promoted);
      await refusedOnEveryReading(promoted, /another company, name or role/u);
    } finally {
      await putBack();
    }
  });

  it('a seat is not approved for a person or a sign-in the invitation does not name', async () => {
    try {
      /* RED WHEN: Dana's proof is carried under another sign-in: it was made for hers, so it holds for no other. */
      const carried = { ...danasRequest(), person: 'usr_mallory' };
      await inTheInbox(carried, 'usr_mallory');
      await refusedOnEveryReading(carried, /could not be confirmed as coming from the person you invited/u);
      /* RED WHEN: somebody holding Dana's link seats themselves, with a proof the link let them make for their own sign-in. */
      const theirs = {
        ...danasRequest(),
        person: 'usr_mallory',
        seatProof: proveSeatKeys(DANAS_SEAT_INVITATION, dana, {
          person: 'usr_mallory',
          invitationId: DANAS_INVITATION.invitation
        })
      };
      await inTheInbox(theirs, 'usr_mallory');
      await refusedOnEveryReading(theirs, /not for the person the invitation names/u);
      /* RED WHEN: the service files Dana's own request under another sign-in, which the seat would make a member. */
      await inTheInbox(danasRequest(), 'usr_mallory');
      await refusedOnEveryReading(
        danasRequest(),
        /not for the person the invitation names/u,
        /not sealed for the sign-in it would make a member/u
      );
    } finally {
      await putBack();
    }
  });

  it('a second request answering the same invitation leaves both unseated', async () => {
    const eve = keysOf();
    const evesRequest: PendingSignerPayload = {
      name: 'Dana',
      role: 'approver',
      ...eve,
      seatProof: proveSeatKeys(
        newSeatInvitation(viewingKey, company, 'Dana', 'approver', DANAS_INVITATION.invitation),
        eve,
        DANAS_BOUND
      ),
      person: 'usr_dana',
      invited: signSeatInvitation(DANAS_INVITATION, ada.signingSecret as Hex)
    };
    await inTheInbox(danasRequest(), 'usr_dana', [{ id: 'sgn_second', userId: 'usr_dana', request: evesRequest }]);
    try {
      /* RED WHEN: two wallets answer one invitation and the device seats either. */
      await refusedOnEveryReading(danasRequest(), /Another seat request answers the same invitation/u);
    } finally {
      await putBack();
    }
  });

  it('a request on the same invitation that fails its own checks does not stop the seating of the one that passes', async () => {
    const eve = keysOf();
    const evesRequest: PendingSignerPayload = {
      name: 'Dana',
      role: 'approver',
      ...eve,
      seatProof: proveSeatKeys(
        newSeatInvitation(viewingKey, company, 'Dana', 'approver', DANAS_INVITATION.invitation),
        eve,
        DANAS_BOUND
      ),
      person: 'usr_dana',
      invited: signSeatInvitation(DANAS_INVITATION, ada.signingSecret as Hex)
    };
    /* The invitation is genuine, but the request was filed under another sign-in than the person it names. */
    await inTheInbox(danasRequest(), 'usr_dana', [{ id: 'sgn_junk', userId: 'usr_eve', request: evesRequest }]);
    try {
      /* RED WHEN: whoever holds an invitation's link files a request that can never be seated, and the invited person's request is seated by no device. */
      const { outcomes } = await everyReading(waiting.id);
      expect(outcomes.map((o) => o.status)).toEqual(['fulfilled', 'fulfilled', 'rejected']);
      await expect(seatingDevice(danasRequest()).out).rejects.toThrow(/every check passed/u);
    } finally {
      await putBack();
    }
  });

  it('a decoy request on the same invitation, signed by no seat this device believes, does not stop the seating', async () => {
    const decoy = keysOf();
    const decoysRequest: PendingSignerPayload = {
      name: 'Dana',
      role: 'approver',
      ...decoy,
      seatProof: proveSeatKeys(
        newSeatInvitation(viewingKey, company, 'Dana', 'approver', DANAS_INVITATION.invitation),
        decoy,
        DANAS_BOUND
      ),
      person: 'usr_dana',
      invited: signSeatInvitation(DANAS_INVITATION, newSigningKeypair().secret as Hex)
    };
    await inTheInbox(danasRequest(), 'usr_dana', [{ id: 'sgn_decoy', userId: 'usr_decoy', request: decoysRequest }]);
    try {
      /* RED WHEN: a request anybody can seal to the inbox, under an invitation no seat signed, stops the person invited from being seated. */
      const { outcomes } = await everyReading(waiting.id);
      expect(outcomes.map((o) => o.status)).toEqual(['fulfilled', 'fulfilled', 'rejected']);
      await expect(seatingDevice(danasRequest()).out).rejects.toThrow(/every check passed/u);
    } finally {
      await putBack();
    }
  });

  it('a seat added from a code is approved only at the leaf the code carried', async () => {
    const request = {
      ...danasRequest(),
      invited: signSeatInvitation({ ...DANAS_INVITATION, leaf: keysOf().leafCommitment }, ada.signingSecret as Hex)
    };
    await inTheInbox(request);
    try {
      /* RED WHEN: the keys of a code's seat request are swapped for others after the inviting seat signed the code's leaf. */
      await refusedOnEveryReading(request, /not the ones the code its invitation was made for carried/u);
    } finally {
      await putBack();
    }
  });
});

/* ── AND THE RECORD: WHAT IS WRITTEN DOWN WHEN THE SEAT IS, AFTER EVERY DEVICE HAS LOOKED ── */

describe('A SEAT THE CHAIN HOLDS BEFORE ITS SIGNER IS ADMITTED', () => {
  /* The chain has seated Dana's leaf; the roster does not name her until she is admitted. */
  const readsWithDanasSeat: RosterReads = {
    filings: filed.reads.filings,
    holders: async () => {
      const h = await filed.reads.holders();
      return { ...h, seats: [...h.seats, dana.leafCommitment] };
    },
    anchored: filed.reads.anchored,
    leaves: filed.reads.leaves,
    retiredOnChain: filed.reads.retiredOnChain,
    proposalIdentity: filed.reads.proposalIdentity,
    invitedSeats: filed.reads.invitedSeats
  };
  const readHere = async () =>
    rosterBelievedHere(await filed.served(), viewingKey as Hex, {
      accountId: company,
      label: companyLabelFrom(honestRecord.companyLabel!),
      account: accountAddressFrom(honestRecord.contractAddress!),
      reads: readsWithDanasSeat
    });

  it('is read while the person invited to it waits in the inbox, and nothing for a committee is built from it', async () => {
    await putBack();
    const read = await readHere();
    /* RED WHEN: a roster is refused in the window between the chain seating a person and their admission, so nobody could be admitted. */
    expect(read.account.notBelieved).toEqual([dana.leafCommitment.toLowerCase()]);
  });

  it.each([
    [
      'nobody waits for it',
      async () => {
        const rec = structuredClone(honestRecord);
        rec.pendingSigners = [];
        await keptNow.account(rec);
      }
    ],
    [
      "the inbox holds the writer's own keys at Dana's leaf, with no proof",
      () => swapInTheInbox({ ...keysOf(), leafCommitment: dana.leafCommitment })
    ]
  ])('is refused when %s', async (_what, setUp) => {
    await setUp();
    try {
      /* RED WHEN: a seat the chain holds with no roster entry is taken as waited for without a request its invitation proves. */
      await expect(readHere()).rejects.toThrow(
        /has no entry for 1 seat\(s\) the company's account holds on the chain/u
      );
    } finally {
      await putBack();
    }
  });
});

describe('WHO MAY INVITE, AND ONE PERSON ONE SEAT, ON THE DEVICE THAT APPROVES THE LEAF', () => {
  /** Ada's seat as an approving device believes it: the seat that signed Dana's invitation. */
  const adaSeat = (over: Partial<DirectoryWitness> = {}): DirectoryWitness => ({
    seat: '0a'.repeat(32),
    signingKey: signingPublicKeyOf(ada.signingSecret as Hex),
    committeeKey: { tag: 'schnorr', value: '0b'.repeat(32) },
    retired: false,
    role: 'admin',
    person: 'usr_ada',
    ...over
  });
  /** Dana's request held to `seats` and the chain's seats `onTheChain`, as every approving device holds it. */
  const held = async (seats: readonly DirectoryWitness[], onTheChain: readonly string[] = []) => {
    const sealed = (await companyAt.read((r) => r.getAccount()))!;
    const box = sealed.pendingSigners.find((p) => p.id === waiting.id)!;
    return refuseASeatNotForTheInvited(sealed, viewingKey as Hex, box, danasRequest(), { seats, onTheChain, leaves });
  };
  it('a request on an invitation by address is held to the one rule: the seat the network shows its proposal took', async () => {
    const sealed = (await companyAt.read((r) => r.getAccount()))!;
    const box = sealed.pendingSigners.find((p) => p.id === waiting.id)!;
    const proposal = '0d'.repeat(32);
    const byAddress = signSeatInvitation(
      { ...DANAS_INVITATION, invite: DANAS_ADDRESS, proposal: proposal as Hex },
      ada.signingSecret as Hex
    );
    const request = { ...danasRequest(), invited: byAddress };
    const askedWith = (took: string | null) =>
      refuseASeatNotForTheInvited(sealed, viewingKey as Hex, box, request, {
        seats: [adaSeat()],
        onTheChain: [],
        leaves,
        invitedSeats: async () => ({ [proposal]: took })
      });
    /* RED WHEN: a request answering an invitation by address is seated though the network shows its proposal took another seat, or none. */
    await expect(askedWith('0e'.repeat(32))).rejects.toThrow(
      /not the one the network shows this invitation's proposal took/u
    );
    await expect(askedWith(null)).rejects.toThrow(/not the one the network shows this invitation's proposal took/u);
    await expect(askedWith(dana.leafCommitment.toLowerCase())).resolves.toBeUndefined();
  });

  const anotherRequestForDana = (by: Hex): PendingSignerPayload => {
    const other = keysOf();
    const invitation = invitationIdOf(newInvitationToken());
    return {
      name: 'Dana',
      role: 'approver',
      ...other,
      seatProof: proveSeatKeys(newSeatInvitation(viewingKey, company, 'Dana', 'approver', invitation), other, {
        person: 'usr_dana',
        invitationId: invitation
      }),
      person: 'usr_dana',
      invited: signSeatInvitation({ ...DANAS_INVITATION, invitation }, by)
    };
  };

  it('an invitation signed by a seat whose role may not file a proposal seats nobody', async () => {
    await inTheInbox(danasRequest());
    try {
      await expect(held([adaSeat()])).resolves.toBeUndefined();
      /* RED WHEN: a limited seat's seat invites somebody an approving device then seats. */
      await expect(held([adaSeat({ role: 'limited' })])).rejects.toThrow(/a role that may not file a proposal/u);
    } finally {
      await putBack();
    }
  });

  it('an inviter who has left stops a request until the chain holds its leaf, and never after', async () => {
    await inTheInbox(danasRequest());
    try {
      await expect(held([adaSeat({ retired: true })])).rejects.toThrow(/not one this device believes is seated/u);
      /* RED WHEN: a person the chain already seated, whose inviter retired before they were admitted, can never be admitted. */
      await expect(held([adaSeat({ retired: true })], [dana.leafCommitment])).resolves.toBeUndefined();
    } finally {
      await putBack();
    }
  });

  it("two requests waiting for one person, under two invitations, seat neither; one under no seat's invitation stops nothing", async () => {
    try {
      await inTheInbox(danasRequest(), 'usr_dana', [
        { id: 'sgn_dana_again', userId: 'usr_dana', request: anotherRequestForDana(ada.signingSecret as Hex) }
      ]);
      /* RED WHEN: one person waits under two invitations and a device seats either: one person, two votes on the chain. */
      await expect(held([adaSeat()])).rejects.toThrow(/waiting for the same person/u);
      await inTheInbox(danasRequest(), 'usr_dana', [
        { id: 'sgn_decoy', userId: 'usr_dana', request: anotherRequestForDana(newSigningKeypair().secret as Hex) }
      ]);
      await expect(held([adaSeat()])).resolves.toBeUndefined();
    } finally {
      await putBack();
    }
  });

  it('a person who already holds a seat not retired is not seated again', async () => {
    await inTheInbox(danasRequest());
    const danasSeat = adaSeat({ seat: '0c'.repeat(32), signingKey: newSigningKeypair().publicKey, person: 'usr_dana' });
    try {
      /* RED WHEN: a device seats a person its own read of the directory already believes holds a seat. */
      await expect(held([adaSeat(), danasSeat])).rejects.toThrow(/already holds a seat on this company/u);
      /* A person whose seat was retired is seated again under a new leaf. */
      await expect(held([adaSeat(), { ...danasSeat, retired: true }])).resolves.toBeUndefined();
    } finally {
      await putBack();
    }
  });
});

describe("A PERSON WAITING FOR A SEAT, ACROSS A CHANGE OF THE COMPANY'S KEY", () => {
  /* After a signer left, the company's key changed to epoch 1; Dana's request was sealed to the inbox of epoch 0. */
  const KEY1 = newSymmetricKey() as Hex;
  const keysAfter = (named: readonly SealedAnswer[] = []): CompanyKeys => ({
    epoch: 1,
    key: KEY1,
    newest: 1,
    keyAt: (e) => (e === 0 ? (viewingKey as Hex) : KEY1),
    sealing: () => ({ key: KEY1, epoch: 1 }),
    answered: new Map([[0, new Set(named.map(answerDigestOf))]])
  });
  const danasBox = async (): Promise<SealedAnswer> =>
    (await companyAt.read((r) => r.getAccount()))!.pendingSigners.find((p) => p.id === waiting.id)!
      .sealed as SealedAnswer;
  const readsWithDanasSeat: RosterReads = {
    filings: filed.reads.filings,
    holders: async () => {
      const h = await filed.reads.holders();
      return { ...h, seats: [...h.seats, dana.leafCommitment] };
    },
    anchored: filed.reads.anchored,
    leaves: filed.reads.leaves,
    retiredOnChain: filed.reads.retiredOnChain,
    proposalIdentity: filed.reads.proposalIdentity,
    invitedSeats: filed.reads.invitedSeats
  };
  /** The proposal that seated Dana's leaf, carrying the invitation Ada's seat signed for it. */
  const seatingProposal = () => ({
    accountId: company,
    keyEpoch: 0,
    sealed: sealGovernanceProposal({
      accountId: company,
      viewingKey: viewingKey as Hex,
      kind: 'add-signer',
      summary: 'Add Dana',
      noVault: '00'.repeat(32) as Hex,
      body: {
        signerId: waiting.id,
        invite: { address: DANAS_ADDRESS.address, scope },
        invited: signSeatInvitation({ ...DANAS_INVITATION, leaf: dana.leafCommitment as Hex }, ada.signingSecret as Hex)
      },
      change: { asset: NO_ASSET, amount: 0n, batchDigest: '00'.repeat(32) as Hex, salt: newBlinding() as Hex },
      proposedBy: ada.signerId
    })
  });
  const readAfter = async (keys: CompanyKeys, proposals: readonly ReturnType<typeof seatingProposal>[] = []) =>
    rosterBelievedHere(await filed.served(), keys, {
      accountId: company,
      label: companyLabelFrom(honestRecord.companyLabel!),
      account: accountAddressFrom(honestRecord.contractAddress!),
      reads: readsWithDanasSeat,
      proposals: async () => proposals
    });

  it('a request the change of key named is still read, its proof checked under the key it was made with', async () => {
    await putBack();
    const keys = keysAfter([await danasBox()]);
    const read = await readAfter(keys);
    /* RED WHEN: a request sealed to the inbox before the change, and named by it, no longer counts as waiting. */
    expect(read.account.notBelieved).toEqual([dana.leafCommitment.toLowerCase()]);
    /* RED WHEN: the proof is checked under the key in force rather than the key whose inbox opened the request. */
    const got = await waitingHere(
      (await companyAt.read((r) => r.getAccount()))!,
      read.account,
      keys,
      waiting.id,
      seatRequestFingerprint(danasRequest()),
      seatingOf(read, readsWithDanasSeat)
    );
    expect(got.payload.leafCommitment).toBe(dana.leafCommitment);
  });

  it('a request the change did not name seats nobody, and the roster is read through the proposal that seated it', async () => {
    await putBack();
    /* RED WHEN: a request sealed to an old inbox and named by no change is believed: the service could hand it in after. */
    await expect(readAfter(keysAfter())).rejects.toThrow(
      /has no entry for 1 seat\(s\) the company's account holds on the chain/u
    );
    /* RED WHEN: an answer withheld from the seat that changed the key refuses the whole roster though the chain seated it on the company's approvals. */
    const read = await readAfter(keysAfter(), [seatingProposal()]);
    expect(read.account.notBelieved).toEqual([dana.leafCommitment.toLowerCase()]);
    /* RED WHEN: the person is admitted from an answer the change did not name. */
    await expect(
      waitingHere(
        (await companyAt.read((r) => r.getAccount()))!,
        read.account,
        keysAfter(),
        waiting.id,
        seatRequestFingerprint(danasRequest()),
        seatingOf(read, readsWithDanasSeat)
      )
    ).rejects.toThrow(/did not find it waiting/u);
  });

  it('an unnamed request does not stop the company being read, and is no pending signer', async () => {
    await putBack();
    /* RED WHEN: one request sealed to an old inbox makes the whole company unreadable on every device. */
    const opened = openAccount(await filed.served(), keysAfter());
    expect(opened.signers.some((x) => x.id === waiting.id)).toBe(false);
    expect(
      openAccount(await filed.served(), keysAfter([await danasBox()])).signers.find((x) => x.id === waiting.id)?.status
    ).toBe('pending');
  });

  it("an approving device opens the seat's proposal only for a request the change named", async () => {
    await putBack();
    const named = await openTheRoundHere(
      service(),
      company,
      seatRound.id,
      keysAfter([await danasBox()]),
      true,
      recordsHere,
      leaves
    );
    /* RED WHEN: an approving device cannot open a seat whose request was sealed before the change and named by it. */
    expect(named.governance).toEqual({ kind: 'add-signer', address: DANAS_ADDRESS.address, scope });
    /* RED WHEN: an approving device, and the company's own reading of who waits, both believe a request sealed to an old inbox that no change named. */
    await expect(
      openTheRoundHere(service(), company, seatRound.id, keysAfter(), true, recordsHere, leaves)
    ).rejects.toThrow();
  });

  it('another request for the same person counts against the seat only when this device believes it', async () => {
    const other = {
      id: 'sgn_dana_again',
      userId: 'usr_dana',
      request: {
        ...danasRequest(),
        ...keysOf(),
        invited: signSeatInvitation(
          { ...DANAS_INVITATION, invitation: invitationIdOf(newInvitationToken()) },
          ada.signingSecret as Hex
        )
      }
    };
    try {
      await inTheInbox(danasRequest(), 'usr_dana', [other]);
      const rec = (await companyAt.read((r) => r.getAccount()))!;
      const box = (id: string) => rec.pendingSigners.find((p) => p.id === id)!;
      const adaSeat: DirectoryWitness = {
        seat: '0a'.repeat(32),
        signingKey: signingPublicKeyOf(ada.signingSecret as Hex),
        committeeKey: { tag: 'schnorr', value: '0b'.repeat(32) },
        retired: false,
        role: 'admin',
        person: 'usr_ada'
      };
      const held = (keys: CompanyKeys) =>
        refuseASeatNotForTheInvited(rec, keys, box(waiting.id), danasRequest(), {
          seats: [adaSeat],
          onTheChain: [],
          leaves
        });
      /* RED WHEN: a second request the change of key named, for the same person, is not seen once the key has changed. */
      await expect(
        held(keysAfter([box(waiting.id).sealed as SealedAnswer, box(other.id).sealed as SealedAnswer]))
      ).rejects.toThrow(/waiting for the same person/u);
      /* RED WHEN: a request no change named, which anybody holding the old key could seal, blocks a seat. */
      await expect(held(keysAfter([box(waiting.id).sealed as SealedAnswer]))).resolves.toBeUndefined();
    } finally {
      await putBack();
    }
  });

  it('a proof made with the old key on a request sealed to the new inbox seats nobody', async () => {
    try {
      /* What somebody holding only the old key makes: a proof under it, sealed to the inbox in force. */
      const rec = structuredClone(honestRecord);
      const box = rec.pendingSigners.find((p) => p.id === waiting.id)!;
      box.sealed = sealToInbox(danasRequest(), inboxPublicKey(KEY1, company));
      await keptNow.account(rec);
      const read = await readAfter(keysAfter(), [seatingProposal()]);
      /* RED WHEN: a proof is checked under every key this device holds, so a removed signer's old key still makes one that passes. */
      await expect(
        waitingHere(
          (await companyAt.read((r) => r.getAccount()))!,
          read.account,
          keysAfter(),
          waiting.id,
          seatRequestFingerprint(danasRequest()),
          seatingOf(read, readsWithDanasSeat)
        )
      ).rejects.toThrow(/could not be confirmed as coming from the person you invited/u);
    } finally {
      await putBack();
    }
  });
});
