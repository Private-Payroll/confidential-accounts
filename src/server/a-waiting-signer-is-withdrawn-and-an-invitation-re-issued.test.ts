/**
 * A person waiting for a seat is withdrawn on a withdrawal a seat the chain holds signed, and one whose inviter left is given their invitation again.
 * The invitation routes are mounted in a throwaway app behind a stand-in for the sign-in; the devices are the page's own functions over real HTTP.
 */
import { readFileSync } from 'node:fs';

import { directoryEntrySignedBy } from 'midnight-identity/profile/records-key';
import { NO_ASSET } from 'vaults-core/core/assets.js';
import { type Hex, newSigningKeypair, newSymmetricKey } from 'vaults-core/core/crypto.js';
import { signingPublicKeyOf } from 'vaults-core/core/crypto.js';
import {
  alreadyOnTheCompany,
  invitationIdOf,
  InvitationNotOpened,
  type Inviter,
  newInvitationToken,
  openOffer,
  replacedBy,
  sealOffer,
  type SeatInvitationTerms,
  type SignedSeatInvitation,
  signOffer,
  signSeatInvitation,
  signWithdrawal
} from 'vaults-core/core/invitation.js';
import { SimulatedCommitments } from 'vaults-core/core/ledger.js';
import {
  CLOCK_AHEAD_SECONDS,
  GOVERNANCE_LIFE_SECONDS,
  sealGovernanceProposal,
  signProposalFiling
} from 'vaults-core/core/proposal-filing.js';
import { openFromInbox } from 'vaults-core/core/sealed-records.js';
import { openSeatProof, seatOpeningRefusal } from 'vaults-core/core/seat-opening.js';
import { scopeOfRole } from 'vaults-core/core/seat-rights.js';
import type { PendingSignerPayload, SealedProposal } from 'vaults-core/core/types.js';
import type { RoundOnChain } from 'vaults-core/midnight/account-calls-read.js';
import type { DirectoryFiling } from 'vaults-core/midnight/seat-directory.js';
import { aJoinersWallet, aWalletSecret } from 'vaults-core/testing/a-joiners-wallet.js';
import { bodyField, bodyString } from 'vaults-core/testing/answer-body.js';
import { newSeatKeys } from 'vaults-web-shared/accept-seat.js';
import { fileTheOwedDirectoryEntry } from 'vaults-web-shared/directory-filed-here.js';
import {
  inviteHere,
  reissueInvitationHere,
  withdrawWaitingSignerHere
} from 'vaults-web-shared/invitation-on-device.js';
import { type InvitationSend, SeatMayNotInvite } from 'vaults-web-shared/invitation-refusals.js';
import {
  acceptAsSignerHere,
  openInvitationHere,
  takeTheReissueHere
} from 'vaults-web-shared/invitation-taken-on-device.js';
import { type OwedDirectoryEntry } from 'vaults-web-shared/keyring-blob.js';
import { aOneSeatDirectory } from 'vaults-web-shared/testing/a-companys-records-read-here.js';
import { invitedAsRaised, proposalMadeByHere } from 'vaults-web-shared/testing/invitation-approved.js';
import { readRoutesOver } from 'vaults-web-shared/testing/service-routes-in-memory.js';
import { viewOver, writesOver } from 'vaults-web-shared/testing/writes-over-a-send.js';
import {
  WITHDRAWAL_ROUND_NOT_READ,
  WITHDRAWAL_TIME_NOT_READ,
  withdrawalReadsHere
} from 'vaults-web-shared/waiting-signer-withdrawn.js';
import { describe, expect, it } from 'vitest';

import {
  ACME,
  ACME_INBOX,
  aCompanyOfTwoSeats,
  ADA,
  ADDRESS,
  BO,
  chainRead,
  chains,
  CO,
  fromAda,
  keptNow,
  KEY,
  LABEL,
  ORIGIN,
  OTHER,
  readCompany,
  type Seat,
  seatOf,
  sendAs,
  wire
} from './a-company-of-two-seats.test-support.js';

aCompanyOfTwoSeats();

/** The key a joiner's wallet gives for the company, the key their seat's leaf commits to. */
/** The joiners' wallet: its key for the company, and the address it signs for each seat it asks for. */
const WALLET = aJoinersWallet(aWalletSecret(), 47, SimulatedCommitments);
const WALLET_KEY = WALLET.walletKey;
/** Every seat the company's account holds now, as the test's chain holds it. */
const onTheChain = (): readonly string[] => chains.get(CO)!.seats.seats;
const asInviter = (s: Seat): Inviter => ({ committeeKey: s.committeeKey, statement: s.statement, opening: s.opening });

/** `person` invited from Ada's device, accepting on their own: their seat request, and the invitation it answered. */
const waitingFor = async (person: string) => {
  const made = await inviteHere(
    ACME,
    ADA,
    'signer',
    { name: person, role: 'approver', person },
    ORIGIN,
    writesOver(fromAda)
  );
  const opened = await openInvitationHere(made.link, sendAs(null));
  const seat = await acceptAsSignerHere(
    opened,
    SimulatedCommitments,
    {
      newKeys: newSeatKeys,
      seal: async () => undefined,
      promote: async () => undefined
    },
    sendAs(person),
    person,
    async () => WALLET_KEY,
    WALLET.seatAddress
  );
  return { signerId: seat.signerId!, invitation: made.id, link: made.link };
};
const isWaiting = async (signerId: string): Promise<boolean> =>
  (await readCompany((reads) => reads.getAccount()))!.pendingSigners.some((p) => p.id === signerId);
/** The leaf a waiting request is for, as the company's key opens it. */
const leafOf = async (signerId: string): Promise<Hex> =>
  openFromInbox<PendingSignerPayload>(
    (await readCompany((reads) => reads.getAccount()))!.pendingSigners.find((p) => p.id === signerId)!.sealed,
    CO,
    KEY
  ).leafCommitment.toLowerCase() as Hex;
/**
 * A proposal to add a seat, as a seat's device seals and files it: `body` its sealed change, with an invitation to a
 * placeholder address, signed over its id on the chain by `filer` (none: a record nobody signed).
 */
const anAddSigner = (
  body: { signerId: string; invited?: SignedSeatInvitation },
  chainId: Hex,
  filer: Hex | null = ADA.signingSecret,
  writtenAt = 0
): SealedProposal => {
  const sealed = sealGovernanceProposal({
    accountId: CO,
    viewingKey: KEY,
    kind: 'add-signer',
    summary: 'Add a signer',
    noVault: '00'.repeat(32) as Hex,
    body: { ...body, invite: { address: '0a'.repeat(32), scope: '0b'.repeat(32) } },
    change: { asset: NO_ASSET, amount: 0n, batchDigest: '00'.repeat(32) as Hex, salt: '01'.repeat(32) as Hex },
    proposedBy: ADA.seat
  });
  const filing = {
    id: `prp_${chainId.slice(0, 12)}`,
    digest: '02'.repeat(32) as Hex,
    chainId,
    keyEpoch: 0,
    createdAt: new Date(writtenAt).toISOString(),
    sealed
  };
  return {
    accountId: CO,
    status: 'open',
    approvalCount: 0,
    ...(filer === null ? filing : signProposalFiling(CO, filing, filer))
  };
};
const postWithdrawal = (signerId: string, withdrawal: unknown, as: InvitationSend = fromAda, company = CO) =>
  as(`/api/accounts/${company}/signers/${encodeURIComponent(signerId)}/withdraw`, {
    method: 'POST',
    body: JSON.stringify({ withdrawal })
  });
/** What Ada's device reads to withdraw somebody: the company's inbox, its proposals, and the chain's seats. */
const adasReads = async (proposals: readonly SealedProposal[] = [], openOnTheChain: readonly string[] = []) => ({
  sealed: (await readCompany((reads) => reads.getAccount()))!,
  proposals,
  onTheChain: onTheChain(),
  openOnTheChain
});

describe('SOMEBODY WAITING FOR A SEAT IS WITHDRAWN, AND THE SAME PERSON INVITED AGAIN', () => {
  it('the same person accepts a new invitation once their waiting request is withdrawn, and their old link reads as withdrawn', async () => {
    const kit = await waitingFor('kit');
    /* While Kit waits, a new invitation is not Kit's to accept. */
    const again = await inviteHere(
      ACME,
      ADA,
      'signer',
      { name: 'kit', role: 'approver', person: 'kit' },
      ORIGIN,
      writesOver(fromAda)
    );
    const reopened = await openInvitationHere(again.link, sendAs(null));
    const acceptAgain = () =>
      acceptAsSignerHere(
        reopened,
        SimulatedCommitments,
        { newKeys: newSeatKeys, seal: async () => undefined, promote: async () => undefined },
        sendAs('kit'),
        'kit',
        async () => WALLET_KEY,
        WALLET.seatAddress
      );
    await expect(acceptAgain()).rejects.toMatchObject({ refused: 'already-on-this-account' });
    await withdrawWaitingSignerHere(
      { id: CO, companyKeys: KEY },
      ADA,
      kit.signerId,
      await adasReads(),
      writesOver(fromAda),
      'kit'
    );
    /* RED WHEN: a withdrawal is answered and the request is kept, so the person stays locked out. */
    expect(await isWaiting(kit.signerId)).toBe(false);
    /* RED WHEN: the link a withdrawn request answered still reads as used rather than withdrawn. */
    await expect(openInvitationHere(kit.link, sendAs(null))).rejects.toMatchObject({ refused: 'withdrawn' });
    /* RED WHEN: a person whose request was withdrawn cannot accept a new invitation. */
    const seat = await acceptAgain();
    expect(await isWaiting(seat.signerId!)).toBe(true);
  });

  it("a request sealed before the company's key changed is still withdrawn, so the person can be invited again", async () => {
    const lin = await waitingFor('lin');
    const key1 = newSymmetricKey() as Hex;
    const after = {
      epoch: 1,
      key: key1,
      newest: 1,
      keyAt: (e: number) => (e === 0 ? KEY : key1),
      sealing: () => ({ key: key1, epoch: 1 }),
      answered: new Map()
    };
    await withdrawWaitingSignerHere(
      { id: CO, companyKeys: after },
      ADA,
      lin.signerId,
      await adasReads(),
      writesOver(fromAda),
      'lin'
    );
    /* RED WHEN: a request no change of key named, sealed to the old inbox, cannot be withdrawn, so its person stays locked out. */
    expect(await isWaiting(lin.signerId)).toBe(false);
  });

  it('a withdrawal signed by a key whose seat the chain does not hold now withdraws nobody', async () => {
    const lin = await waitingFor('lin');
    const was = chains.get(CO)!;
    chains.set(CO, { ...was, seats: { ...was.seats, seats: [ADA.seat] } });
    try {
      /* RED WHEN: a seat that has left the chain still turns people away. */
      const r = await postWithdrawal(
        lin.signerId,
        signWithdrawal(
          { company: CO, signerId: lin.signerId, invitation: lin.invitation, leaf: await leafOf(lin.signerId) },
          BO.signingSecret
        )
      );
      expect([r.status, bodyField(r.body, 'refused')]).toEqual([403, 'seat-not-seated']);
      /* RED WHEN: a key with no seat in the company's directory turns people away. */
      const stranger = await postWithdrawal(
        lin.signerId,
        signWithdrawal(
          { company: CO, signerId: lin.signerId, invitation: lin.invitation, leaf: await leafOf(lin.signerId) },
          newSigningKeypair().secret as Hex
        )
      );
      expect([stranger.status, bodyField(stranger.body, 'refused')]).toEqual([403, 'no-entry']);
    } finally {
      chains.set(CO, was);
    }
    expect(await isWaiting(lin.signerId)).toBe(true);
  });

  it('a withdrawal not signed over this request, this invitation and this company withdraws nobody', async () => {
    const max = await waitingFor('max');
    const pat = await waitingFor('pat');
    const signed = signWithdrawal(
      { company: CO, signerId: max.signerId, invitation: max.invitation, leaf: await leafOf(max.signerId) },
      ADA.signingSecret
    );
    const cases: [string, () => ReturnType<typeof postWithdrawal>, number, string][] = [
      /* RED WHEN: the service believes a withdrawal whose signature does not cover what it names. */
      [
        'changed after it was signed',
        () => postWithdrawal(max.signerId, { ...signed, invitation: invitationIdOf(newInvitationToken()) }),
        403,
        'not-signed'
      ],
      /* RED WHEN: a withdrawal signed for one request lets another go, by its path or by its own field changed. */
      ['for another request', () => postWithdrawal(pat.signerId, signed), 403, 'not-signed'],
      [
        'with its request changed',
        () => postWithdrawal(pat.signerId, { ...signed, signerId: pat.signerId }),
        403,
        'not-signed'
      ],
      /* RED WHEN: the leaf a withdrawal names is not signed, so whoever hands it in names one the chain does not hold. */
      [
        'with its leaf changed',
        () => postWithdrawal(max.signerId, { ...signed, leaf: '0c'.repeat(32) }),
        403,
        'not-signed'
      ],
      /* RED WHEN: a withdrawal a seat signed for another company is handed in for this one. */
      [
        'signed for another company',
        async () =>
          postWithdrawal(
            max.signerId,
            signWithdrawal(
              { company: OTHER, signerId: max.signerId, invitation: max.invitation, leaf: await leafOf(max.signerId) },
              ADA.signingSecret
            )
          ),
        403,
        'not-signed'
      ],
      /* RED WHEN: a withdrawal signed for one company lets a request of another go. */
      ['for another company', () => postWithdrawal(max.signerId, { ...signed, company: OTHER }), 403, 'not-signed'],
      /* RED WHEN: a withdrawal names an invitation other than the one the request answered, and the service lets it go. */
      [
        'naming no invitation',
        async () =>
          postWithdrawal(
            max.signerId,
            signWithdrawal(
              {
                company: CO,
                signerId: max.signerId,
                invitation: invitationIdOf(newInvitationToken()),
                leaf: await leafOf(max.signerId)
              },
              ADA.signingSecret
            )
          ),
        409,
        'not-its-invitation'
      ],
      [
        "naming another request's invitation",
        async () =>
          postWithdrawal(
            max.signerId,
            signWithdrawal(
              { company: CO, signerId: max.signerId, invitation: pat.invitation, leaf: await leafOf(max.signerId) },
              ADA.signingSecret
            )
          ),
        409,
        'not-its-invitation'
      ]
    ];
    for (const [what, post, status, refused] of cases) {
      const r = await post();
      expect([r.status, bodyField(r.body, 'refused')], what).toEqual([status, refused]);
    }
    expect([await isWaiting(max.signerId), await isWaiting(pat.signerId)]).toEqual([true, true]);
    /* RED WHEN: the service lets a request go once its own read of the chain shows that request's leaf seated, when it was not filed late: nobody could admit them. */
    const was = chains.get(CO)!;
    chains.set(CO, { ...was, seats: { ...was.seats, seats: [...was.seats.seats, await leafOf(max.signerId)] } });
    try {
      const r = await postWithdrawal(max.signerId, signed);
      expect([r.status, bodyField(r.body, 'refused')]).toEqual([409, 'seated-on-the-chain']);
    } finally {
      chains.set(CO, was);
    }
    expect(await isWaiting(max.signerId)).toBe(true);
    expect((await readCompany((reads) => reads.invitationById(pat.invitation)))!.revokedAt).toBeUndefined();
  });

  it('a device whose seat may not withdraw anybody, or whose request could still be seated, signs and sends nothing', async () => {
    const ned = await waitingFor('ned');
    const sent = wire.length;
    const adas = await adasReads();
    const withdraw = (seat: Seat, reads = adas, named = 'ned') =>
      withdrawWaitingSignerHere({ id: CO, companyKeys: KEY }, seat, ned.signerId, reads, writesOver(fromAda), named);
    /* RED WHEN: a limited seat's seat, or a retired one, withdraws somebody. */
    await expect(
      withdraw({ ...ADA, held: { role: 'limited', retired: false, rights: { every: true as const } } })
    ).rejects.toThrow(SeatMayNotInvite);
    await expect(
      withdraw({ ...ADA, held: { role: 'admin', retired: true, rights: { every: true as const } } })
    ).rejects.toThrow(SeatMayNotInvite);
    /* RED WHEN: a seat the chain no longer holds withdraws somebody. */
    await expect(withdraw(ADA, { ...(await adasReads()), onTheChain: [BO.seat] })).rejects.toThrow(
      /not one the company's account holds now/u
    );
    /* RED WHEN: a person a proposal could still seat is withdrawn while the chain holds that proposal open, approved or not. */
    const chainId = '0f'.repeat(32) as Hex;
    const seating = anAddSigner({ signerId: ned.signerId }, chainId);
    await expect(withdraw(ADA, await adasReads([seating], [chainId]))).rejects.toThrow(
      /proposal to seat this person is still open/u
    );
    /* RED WHEN: a proposal whose id on the chain no seat signed is taken as closed, so the service's word decides. */
    await expect(
      withdraw(ADA, await adasReads([anAddSigner({ signerId: ned.signerId }, chainId, null)], []))
    ).rejects.toThrow(/proposal to seat this person is still open/u);
    /* RED WHEN: a request is withdrawn for a name it does not carry, so a page can show one person and have another withdrawn. */
    await expect(withdraw(ADA, await adasReads(), 'bob')).rejects.toThrow(/not the person you were shown/u);
    expect(wire.length).toBe(sent);
    expect(await isWaiting(ned.signerId)).toBe(true);
    /* A proposal the chain no longer holds open seats nobody, whatever the service says of it: the request is withdrawn. */
    await withdraw(ADA, await adasReads([{ ...seating, status: 'open' }], ['1e'.repeat(32)]));
    expect(await isWaiting(ned.signerId)).toBe(false);
  });

  it('a request for a seat the chain holds is withdrawn from a device only when it was filed after its invitation closed', async () => {
    const ned = await waitingFor('ned');
    const leaf = await leafOf(ned.signerId);
    const was = chains.get(CO)!;
    chains.set(CO, { ...was, seats: { ...was.seats, seats: [...was.seats.seats, leaf] } });
    const withdraw = async () =>
      withdrawWaitingSignerHere(
        { id: CO, companyKeys: KEY },
        ADA,
        ned.signerId,
        await adasReads(),
        writesOver(fromAda),
        'ned'
      );
    try {
      /* RED WHEN: the test chain's read answers seats nobody asked about, as the service's own read never does, so a route that forgets to ask about the seat it decides on still sees it. */
      expect([
        (await chainRead(CO, []))?.seats.seats,
        (await chainRead(CO, [leaf.toUpperCase()]))?.seats.seats
      ]).toEqual([[], [leaf]]);
      /* RED WHEN: a person the chain has already seated is withdrawn from a device, leaving a seat nobody can admit. */
      await expect(withdraw()).rejects.toThrow(/already taken their seat on the network/u);
      expect(await isWaiting(ned.signerId)).toBe(true);
      const invite = (await readCompany((reads) => reads.invitationById(ned.invitation)))!;
      /* RED WHEN: another request filed late on the same invitation lets this one, which was not, go though the chain has seated it. */
      await keptNow.invite({
        ...invite,
        lateSeatRequests: [{ leaf: 'c9'.repeat(32), userId: 'other', id: 'sgn_another' }]
      });
      await expect(withdraw()).rejects.toThrow(/already taken their seat on the network/u);
      expect(await isWaiting(ned.signerId)).toBe(true);
      /* The same request as one filed after the invitation closed, for the seat the chain holds. */
      await keptNow.invite({ ...invite, lateSeatRequests: [{ leaf, userId: 'ned', id: ned.signerId }] });
      /* RED WHEN: an admin's device refuses to withdraw a request filed late for a seat the chain holds, so a junk one waits for good. */
      await withdraw();
      expect(await isWaiting(ned.signerId)).toBe(false);
      /* RED WHEN: letting a late request go closes the invitation, which still belongs to the person it seated. */
      expect((await readCompany((reads) => reads.invitationById(ned.invitation)))!.revokedAt).toBeFalsy();
      /* RED WHEN: the wallet or the page says the link always closes on a withdrawal, though a late request leaves it open. */
      const wallet: unknown = JSON.parse(
        readFileSync(new URL('../../apps/wallet/src/locales/en.json', import.meta.url), 'utf8')
      );
      const web: unknown = JSON.parse(
        readFileSync(new URL('../../apps/web/src/locales/common/en.json', import.meta.url), 'utf8')
      );
      for (const said of [
        bodyString(wallet, 'act.withdraw-waiting-signer.shown.withdraw'),
        bodyString(web, 'signers.done.withdrawn')
      ])
        expect(said).toMatch(/unless .*already seated/u);
    } finally {
      chains.set(CO, was);
    }
  });

  it('a seat whose role may not file a proposal invites nobody', async () => {
    const sent = wire.length;
    /* RED WHEN: a limited seat's device signs an invitation, which every member's device would refuse anyway. */
    await expect(
      inviteHere(
        ACME,
        { ...ADA, held: { role: 'limited', retired: false, rights: { every: true as const } } },
        'signer',
        { name: 'oz', role: 'approver', person: 'oz' },
        ORIGIN,
        writesOver(fromAda)
      )
    ).rejects.toThrow(SeatMayNotInvite);
    /* RED WHEN: a device that has not read its own seat's role from the directory invites somebody all the same. */
    const { held: _unread, ...unread } = ADA;
    await expect(
      inviteHere(ACME, unread, 'signer', { name: 'oz', role: 'approver', person: 'oz' }, ORIGIN, writesOver(fromAda))
    ).rejects.toThrow(SeatMayNotInvite);
    expect(wire.length).toBe(sent);
  });

  it('one person waits for one seat: a member, or a person waiting, is already on the company, and nobody once let go', () => {
    const company = { memberUserIds: ['ada'], pendingSigners: [{ userId: 'kit' }, { userId: null }] };
    /* RED WHEN: a person waiting for a seat is taken as not yet on the company, so they could wait twice. */
    expect([alreadyOnTheCompany(company, 'ada'), alreadyOnTheCompany(company, 'kit')]).toEqual([true, true]);
    expect(alreadyOnTheCompany({ ...company, pendingSigners: [] }, 'kit')).toBe(false);
  });
});

describe('WHICH PROPOSALS COULD STILL SEAT A PERSON WAITING IS READ FROM THE CHAIN ON THE DEVICE', () => {
  /* The company's anchored records name no proposal, so every proposal the service lists is read; Ada's seat sits. */
  const directoryHere = () => aOneSeatDirectory(CO, 'ada', signingPublicKeyOf(ADA.signingSecret), ADA.seat);
  const T = Date.parse('2026-11-13T00:00:00Z');
  const DAY = 86_400_000;
  /* How long a written-down change to the company may still land, as a device files it. */
  const HELD = (GOVERNANCE_LIFE_SECONDS - CLOCK_AHEAD_SECONDS) * 1000;
  const ids = {
    open: '1a'.repeat(32),
    cleared: '1b'.repeat(32),
    closed: '1c'.repeat(32),
    never: '1d'.repeat(32),
    late: '1e'.repeat(32),
    byALeaver: '1f'.repeat(32),
    ahead: '21'.repeat(32)
  } as const;
  const proposals = [
    anAddSigner({ signerId: 'sgn_wes' }, ids.open as Hex),
    anAddSigner({ signerId: 'sgn_wes' }, ids.cleared as Hex),
    anAddSigner({ signerId: 'sgn_wes' }, ids.closed as Hex),
    anAddSigner({ signerId: 'sgn_wes' }, ids.never as Hex, ADA.signingSecret, T),
    anAddSigner({ signerId: 'sgn_wes' }, ids.late as Hex, ADA.signingSecret, T - HELD - DAY),
    anAddSigner({ signerId: 'sgn_wes' }, ids.byALeaver as Hex, BO.signingSecret, T),
    anAddSigner({ signerId: 'sgn_wes' }, ids.ahead as Hex, ADA.signingSecret, T + 2 * DAY),
    anAddSigner({ signerId: 'sgn_someone_else' }, '20'.repeat(32) as Hex)
  ];
  const asked: string[][] = [];
  /* The chain answers every id it is asked, as never raised where it holds no round; `unanswered` it leaves out. */
  const reads = (chainTime: () => Promise<number>, unanswered: readonly string[] = []) => ({
    directory: directoryHere,
    proposals: async () => proposals,
    chainTime,
    roundsOnChain: async (chainIds: readonly string[]) => {
      asked.push([...chainIds]);
      const held = { [ids.open]: 'open', [ids.cleared]: 'cleared', [ids.closed]: 'closed' } as Record<
        string,
        'open' | 'cleared' | 'closed'
      >;
      return Object.fromEntries(
        chainIds
          .filter((id) => !unanswered.includes(id))
          .map((id) => [id, { held: held[id] ?? 'never', approvals: 0 } satisfies RoundOnChain])
      );
    }
  });
  const read = async (chainTime: () => Promise<number>, unanswered: readonly string[] = []) =>
    withdrawalReadsHere(
      reads(chainTime, unanswered),
      (await readCompany((kept) => kept.getAccount()))!,
      CO,
      KEY,
      'sgn_wes'
    );

  it('counts a proposal the chain holds open or approved, and one written down by a seat that sits whose raise may still land', async () => {
    const got = await read(async () => T + 60_000);
    /* RED WHEN: a proposal the chain holds open, approved or not, is not counted, so a person it could still seat is withdrawn. */
    /* RED WHEN: a proposal written down and not on the chain yet is not counted while its raise may still land. */
    expect([...got.openOnTheChain].sort()).toEqual([ids.ahead, ids.cleared, ids.never, ids.open].sort());
    /* RED WHEN: the chain is asked about another request's proposals, or the service's word on a proposal's standing is used. */
    expect(asked.at(-1)!.sort()).toEqual(Object.values(ids).sort());
    expect(got.onTheChain).toEqual([ADA.seat.toLowerCase()]);
  });

  it('a proposal whose raise can no longer land, or one written down by a seat that has left, holds nobody', async () => {
    const got = await read(async () => T + 2 * DAY + HELD);
    /* RED WHEN: a proposal written down long ago, which the chain would refuse, keeps the person from ever being withdrawn. */
    expect([...got.openOnTheChain].sort()).toEqual([ids.cleared, ids.open].sort());
    /* RED WHEN: a seat that has left keeps a person waiting for good by writing proposals down. */
    expect(got.openOnTheChain).not.toContain(ids.byALeaver);
  });

  it('a proposal written down by a device whose clock runs ahead holds the person until its raise can no longer land', async () => {
    /* RED WHEN: a proposal written down with a clock far ahead is not counted, so the person is withdrawn and the proposal can still seat them. */
    expect((await read(async () => T + 60_000)).openOnTheChain).toContain(ids.ahead);
    expect((await read(async () => T + 2 * DAY + HELD - 1_000)).openOnTheChain).toContain(ids.ahead);
    /* RED WHEN: such a proposal holds the person past the time the chain would still take its raise. */
    expect((await read(async () => T + 2 * DAY + HELD)).openOnTheChain).not.toContain(ids.ahead);
  });

  it('a proposal to seat the person that the chain read leaves out withdraws nobody, rather than passing as never raised', async () => {
    /* RED WHEN: a proposal the chain read did not answer for is taken as never raised, so a raised one filed by a seat that has left lets the person go. */
    await expect(read(async () => T + 60_000, [ids.byALeaver])).rejects.toThrow(WITHDRAWAL_ROUND_NOT_READ);
  });

  it("when the chain's time cannot be read while a proposal waits to be raised, nobody is withdrawn on a guess", async () => {
    /* RED WHEN: a chain time not read lets a proposal still waiting to be raised pass as gone. */
    await expect(
      read(async () => {
        throw new Error('no indexer');
      })
    ).rejects.toThrow(WITHDRAWAL_TIME_NOT_READ);
  });
});

describe('A PERSON WHOSE INVITER LEFT IS GIVEN THEIR INVITATION AGAIN', () => {
  /* Lee was invited by Bo and the chain seated Lee's leaf; Bo has left, so the account holds Ada and Lee. */
  const LEE = seatOf('lee', 7, LABEL, ADDRESS, CO, BO);
  /* Lee's vault, the one his approver's seat was offered. */
  const LEES_VAULT = 'a1'.repeat(32) as Hex;
  /* As Bo's device raised it: naming his leaf, his vault, the address he took the seat from and the proposal raised for it. */
  const original: SignedSeatInvitation = invitedAsRaised(
    {
      company: CO,
      invitation: invitationIdOf(newInvitationToken()),
      person: 'lee',
      name: 'lee',
      role: 'approver',
      vaults: [LEES_VAULT],
      leaf: LEE.seat as Hex
    },
    BO.signingSecret
  );
  const leesChain = [ADA.seat, LEE.seat];
  /** The company's proposals: the one that seated Lee carries the invitation the signers approved for his leaf. */
  const seatedLee = [anAddSigner({ signerId: 'sgn_lee', invited: original }, '0e'.repeat(32) as Hex)];
  const replacing = {
    invitation: original.terms.invitation,
    signedBy: original.signedBy,
    signature: original.signature
  };
  /** Lee's invitation's terms with his role raised to admin, at an admin's rights on his vault. */
  const asAnAdmin = (t: SeatInvitationTerms): SeatInvitationTerms => ({
    ...t,
    role: 'admin',
    invite: { ...t.invite!, scope: scopeOfRole('admin', t.vaults) }
  });
  /** Lee's device taking a re-issue, with the company's proposals it reads. */
  const leeTakes = (
    opened: Parameters<typeof takeTheReissueHere>[0],
    kept: unknown[],
    proposals: readonly SealedProposal[] = seatedLee,
    mine: { accountId: string; person: string; seat: string } = { accountId: CO, person: 'lee', seat: LEE.seat },
    chain: readonly string[] = leesChain
  ) =>
    takeTheReissueHere(opened, { ...mine, companyKeys: KEY }, proposals, chain, async (x) => {
      kept.push(x);
    });
  /** Whether an inviter is one a seat the account holds signed for this company, as the account reads now. */
  const seatedInviter = (invitedBy: Inviter) =>
    leesChain.includes(invitedBy.statement.seat) &&
    directoryEntrySignedBy(LABEL, ADDRESS, invitedBy.committeeKey, invitedBy.statement);

  it("re-issued by a seat that holds one now, it is kept on the person's device with that seat as their inviter", async () => {
    /* An inviter who has left holds no seat on the account. */
    expect(seatedInviter(asInviter(BO))).toBe(false);
    const made = await reissueInvitationHere(
      ACME,
      ADA,
      { leaf: LEE.seat as Hex, proposals: seatedLee, onTheChain: leesChain },
      ORIGIN,
      writesOver(fromAda)
    );
    const opened = await openInvitationHere(made.link, sendAs('lee'));
    const kept: { inviter: Inviter; invited: SignedSeatInvitation }[] = [];
    await leeTakes(opened, kept);
    /* RED WHEN: the device keeps the new invitation without the seat that signed it, or the other way round. */
    expect(kept).toHaveLength(1);
    expect(kept[0]!.inviter).toEqual(asInviter(ADA));
    expect(kept[0]!.invited.signedBy).toBe(ADA.statement.signingKey);
    /* RED WHEN: a re-issue changes who the seat is for, their name, their role, their vaults, their leaf or the proposal that seated them. */
    expect(kept[0]!.invited.terms).toEqual({ ...original.terms, invitation: made.id, replaces: replacing });
    expect(proposalMadeByHere(replacedBy(kept[0]!.invited)!)).toBe(original.terms.proposal);
    /* RED WHEN: the inviter kept with the re-issue is not a seat the account holds, signed for this company. */
    expect(seatedInviter(kept[0]!.inviter)).toBe(true);
    /* A re-issue offers no new seat: the link makes no seat request. */
    await expect(
      acceptAsSignerHere(
        opened,
        SimulatedCommitments,
        { newKeys: newSeatKeys, seal: async () => undefined, promote: async () => undefined },
        sendAs('lee'),
        'lee',
        async () => WALLET_KEY,
        WALLET.seatAddress
      )
    ).rejects.toThrow(/offers pay, not a seat|not accepted as a signer/u);
  });

  it('a re-issue is refused for a seat that may not invite, a seat the chain does not hold, or an invitation for no seat, and nothing is sent', async () => {
    const sent = wire.length;
    const reissue = (
      seat: Seat,
      inv: SignedSeatInvitation = original,
      chain: readonly string[] = leesChain,
      also: readonly SealedProposal[] = []
    ) =>
      reissueInvitationHere(
        ACME,
        seat,
        {
          leaf: LEE.seat as Hex,
          proposals: [anAddSigner({ signerId: 'sgn_lee', invited: inv }, '0e'.repeat(32) as Hex), ...also],
          onTheChain: chain
        },
        ORIGIN,
        writesOver(fromAda)
      );
    /* RED WHEN: a limited seat's seat or a retired one re-issues an invitation. */
    await expect(
      reissue({ ...ADA, held: { role: 'limited', retired: false, rights: { every: true as const } } })
    ).rejects.toThrow(SeatMayNotInvite);
    await expect(
      reissue({ ...ADA, held: { role: 'admin', retired: true, rights: { every: true as const } } })
    ).rejects.toThrow(SeatMayNotInvite);
    /* RED WHEN: a seat held on another vault re-issues an invitation to Lee's. */
    const elsewhere = { mayApprove: true, everyVault: false, onVaults: ['b2'.repeat(32) as Hex] };
    await expect(reissue({ ...ADA, held: { role: 'admin', retired: false, rights: elsewhere } })).rejects.toThrow(
      /beyond the ones the inviting seat holds/u
    );
    /* RED WHEN: an invitation is re-issued for a leaf the chain does not hold: somebody waiting is withdrawn and invited again instead. */
    await expect(reissue(ADA, original, [ADA.seat])).rejects.toThrow(/not one the company's account holds now/u);
    /* RED WHEN: a seat the chain no longer holds re-issues an invitation, which the person's wallet would then refuse as their inviter. */
    await expect(reissue(ADA, original, [LEE.seat])).rejects.toThrow(
      /Your seat is not one the company's account holds now/u
    );
    /* RED WHEN: an invitation naming no seat, or another company's, is re-issued, so it could seat whoever holds the link. */
    const { leaf: _none, ...noLeaf } = original.terms;
    await expect(reissue(ADA, signSeatInvitation(noLeaf, BO.signingSecret))).rejects.toThrow(SeatMayNotInvite);
    await expect(
      reissue(ADA, signSeatInvitation({ ...original.terms, company: OTHER }, BO.signingSecret))
    ).rejects.toThrow(SeatMayNotInvite);
    /*
     * RED WHEN: the invitation re-issued is whichever the service lists first, when the proposals carry two for the leaf:
     * a record anybody holding the company's key seals could then name the role.
     */
    const asAdmin = signSeatInvitation(asAnAdmin(original.terms), BO.signingSecret);
    await expect(
      reissue(ADA, asAdmin, leesChain, [
        anAddSigner({ signerId: 'sgn_lee', invited: original }, '0d'.repeat(32) as Hex)
      ])
    ).rejects.toThrow(/does not carry an invitation a signer made for them/u);
    expect(wire.length).toBe(sent);
  });

  it('a re-issue from a seat the account no longer holds is not kept, so the person asks a signer who sits to send it again', async () => {
    const made = await reissueInvitationHere(
      ACME,
      ADA,
      { leaf: LEE.seat as Hex, proposals: seatedLee, onTheChain: leesChain },
      ORIGIN,
      writesOver(fromAda)
    );
    const opened = await openInvitationHere(made.link, sendAs('lee'));
    const kept: unknown[] = [];
    /* RED WHEN: a re-issue is kept with an inviter whose seat left between sending it and taking it. */
    await expect(leeTakes(opened, kept, seatedLee, undefined, [LEE.seat])).rejects.toThrow(
      /ask a signer whose seat the account holds/iu
    );
    expect(kept).toHaveLength(0);
  });

  it('a re-issue is kept only for the person signed in and the seat this device holds, and only under its own link', async () => {
    const made = await reissueInvitationHere(
      ACME,
      ADA,
      { leaf: LEE.seat as Hex, proposals: seatedLee, onTheChain: leesChain },
      ORIGIN,
      writesOver(fromAda)
    );
    const opened = await openInvitationHere(made.link, sendAs('lee'));
    const kept: unknown[] = [];
    const take = (mine: { accountId: string; person: string; seat: string }) => leeTakes(opened, kept, seatedLee, mine);
    /* RED WHEN: a re-issue is kept by somebody else signed in, for another seat, or for another company. */
    await expect(take({ accountId: CO, person: 'mallory', seat: LEE.seat })).rejects.toThrow(/for somebody else/u);
    await expect(take({ accountId: CO, person: 'lee', seat: ADA.seat })).rejects.toThrow(/another seat/u);
    await expect(take({ accountId: OTHER, person: 'lee', seat: LEE.seat })).rejects.toThrow(
      /for somebody else, or another company/u
    );
    expect(kept).toEqual([]);
    /* RED WHEN: a re-issue signed for one link is opened under another, or one naming no seat opens at all. */
    const token = newInvitationToken();
    const offerOf = (invited: SignedSeatInvitation) =>
      sealOffer(
        signOffer(
          {
            company: CO,
            companyName: 'Acme',
            label: LABEL,
            account: ADDRESS,
            inboxPublicKey: ACME_INBOX,
            expiresAt: Date.now() + 3_600_000,
            for: { kind: 'reissue', name: invited.terms.name, role: invited.terms.role, invited },
            inviter: asInviter(ADA)
          },
          ADA.signingSecret
        ),
        token
      );
    expect(() =>
      openOffer(
        offerOf(
          signSeatInvitation({ ...original.terms, invitation: invitationIdOf(newInvitationToken()) }, ADA.signingSecret)
        ),
        token
      )
    ).toThrow(InvitationNotOpened);
    const { leaf: _none, ...noLeaf } = original.terms;
    expect(() =>
      openOffer(offerOf(signSeatInvitation({ ...noLeaf, invitation: invitationIdOf(token) }, ADA.signingSecret)), token)
    ).toThrow(InvitationNotOpened);
    expect(
      openOffer(
        offerOf(signSeatInvitation({ ...original.terms, invitation: invitationIdOf(token) }, ADA.signingSecret)),
        token
      ).offer.for.kind
    ).toBe('reissue');
    /* RED WHEN: Lee's device keeps a re-issue that gives his seat another role, or replaces no invitation, than the one his seat was proposed under. */
    const openedAs = (terms: Parameters<typeof signSeatInvitation>[0]) => ({
      token,
      signed: openOffer(
        offerOf(signSeatInvitation({ ...terms, invitation: invitationIdOf(token) }, ADA.signingSecret)),
        token
      ),
      expiresAt: '',
      kind: 'signer' as const
    });
    await expect(leeTakes(openedAs({ ...asAnAdmin(original.terms), replaces: replacing }), kept)).rejects.toThrow(
      /not the one your seat was proposed under/u
    );
    await expect(leeTakes(openedAs({ ...original.terms }), kept)).rejects.toThrow(
      /not the one your seat was proposed under/u
    );
    /* RED WHEN: Lee's device holds a re-issue to whichever invitation the service lists first, where two name his seat. */
    const twice = [
      ...seatedLee,
      anAddSigner(
        { signerId: 'sgn_lee', invited: signSeatInvitation(asAnAdmin(original.terms), BO.signingSecret) },
        '0d'.repeat(32) as Hex
      )
    ];
    await expect(leeTakes(openedAs({ ...original.terms, replaces: replacing }), kept, twice)).rejects.toThrow(
      /not the one your seat was proposed under/u
    );
    expect(kept).toEqual([]);
    await leeTakes(openedAs({ ...original.terms, replaces: replacing }), kept);
    expect(kept).toHaveLength(1);
  });

  it("the person's own entry, filed under the invitation of an inviter who left, is filed again under the re-issued one", async () => {
    const reissued = signSeatInvitation(
      { ...original.terms, invitation: invitationIdOf(newInvitationToken()) },
      ADA.signingSecret
    );
    const filedBefore = { company: CO, version: 1, change: { kind: 'claim' as const, entry: LEE.entry } };
    const put: DirectoryFiling[] = [];
    const api = async (path: string, init?: RequestInit): Promise<unknown> => {
      if (init?.method === 'PUT') {
        put.push(JSON.parse(String(init.body)));
        return {};
      }
      if (path.endsWith('/directory')) return { filings: [filedBefore] };
      throw new Error(`this device asked the service for ${path}`);
    };
    expect(seatOpeningRefusal(LEE.opening)).toBeNull();
    const owedWith = (invited: SignedSeatInvitation): OwedDirectoryEntry => ({
      person: 'lee',
      company: LABEL,
      signed: { committeeKey: LEE.committeeKey, entry: LEE.statement },
      opening: LEE.opening,
      invited
    });
    const fileWith = (invited: SignedSeatInvitation) => {
      let owed: OwedDirectoryEntry | null = owedWith(invited);
      return fileTheOwedDirectoryEntry(
        CO,
        {
          read: () => owed,
          settle: async () => {
            owed = null;
          }
        },
        async () => ({ signingSecret: LEE.signingSecret, viewingKey: KEY }),
        async () => ADA.seat,
        viewOver(readRoutesOver(api, { directory: true, newest: 'none-entered' }), CO)
      );
    };
    /* The entry already filed, carrying the invitation it was filed with, is left alone. */
    const filedWith = openSeatProof(CO, LEE.entry.proof, KEY)!.invited!;
    expect(await fileWith(filedWith)).toBe('already-there');
    expect(put).toEqual([]);
    /* RED WHEN: an entry already filed under another invitation is taken as filed, so it is never believed under the re-issued one. */
    expect(await fileWith(reissued)).toBe('filed');
    expect(put.map((f) => f.version)).toEqual([2]);
    const refiled = put[0]!.change;
    if (refiled.kind !== 'claim') throw new Error('the filing is not a seat claim');
    expect(openSeatProof(CO, refiled.entry.proof, KEY)!.invited).toEqual(reissued);
  });
});
