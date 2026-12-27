/** An invitation made before the company's key changes is still opened and accepted after it. */
import type { Hex } from 'vaults-core/core/crypto.js';
import { describe, expect, it, vi } from 'vitest';
vi.mock('midnight-identity/network', async (original) =>
  (await import('../testing/a-test-network.js')).aBuildForTheTestNetwork(original)
);

import { answerDigestOf, answerOpenedWith, AnswerToAnOldInvitation } from 'vaults-core/core/answer-opened.js';
import type { CompanyKeys } from 'vaults-core/core/company-key.js';
import { newSymmetricKey } from 'vaults-core/core/crypto.js';
import {
  acceptanceProofOf,
  invitationIdOf,
  invitationLink,
  type InvitationOffer,
  newInvitationToken,
  openOffer,
  sealOffer,
  signOffer,
  signSeatInvitation,
  tokenOfLink
} from 'vaults-core/core/invitation.js';
import { inboxPublicKey, sealToInbox } from 'vaults-core/core/sealed-records.js';
import { invitationSecret } from 'vaults-core/core/seat-invite-proof.js';
import type { DirectoryFiling } from 'vaults-core/midnight/seat-directory.js';
import { CompanyKeyBeingChanged } from 'vaults-web-shared/company-key-here.js';
import { inviteHere } from 'vaults-web-shared/invitation-on-device.js';
import { type InvitationSend } from 'vaults-web-shared/invitation-refusals.js';
import {
  acceptAsPayeeHere,
  acceptAsSignerHere,
  openInvitationHere
} from 'vaults-web-shared/invitation-taken-on-device.js';
import { writesOver } from 'vaults-web-shared/testing/writes-over-a-send.js';

import { CompanyReadsAt } from '../db/company-at.js';
import { signerOfferOf } from '../testing/a-signer-offer-as-a-link-opens-it.js';
import {
  ACME,
  ACME_INBOX,
  aCompanyOfTwoSeats,
  ADA,
  ADDRESS,
  CO,
  DANA,
  danasCode,
  fromAda,
  KEY,
  LABEL,
  ORIGIN,
  readCompany,
  sendAs
} from './a-company-of-two-seats.test-support.js';

aCompanyOfTwoSeats();

describe("AN INVITATION ACROSS A CHANGE OF THE COMPANY'S KEY", () => {
  /* The company's keys on Ada's device once its key has changed to epoch 1. */
  const KEY1 = newSymmetricKey() as Hex;
  const keysAt1: CompanyKeys = {
    epoch: 1,
    key: KEY1,
    newest: 1,
    keyAt: (e) => (e === 0 ? KEY : KEY1),
    sealing: () => ({ key: KEY1, epoch: 1 }),
    answered: new Map()
  };
  const paused: CompanyKeys = {
    ...keysAt1,
    sealing: () => {
      throw new CompanyKeyBeingChanged("the company's key is being changed");
    }
  };
  /** The service holding a change of the company's key a seated signer filed at a huge epoch, for as long as `run` takes. */
  const withAHugeChangeOfKey = async (run: () => Promise<void>) => {
    const readOf = CompanyReadsAt.prototype.read;
    const withHuge = (filed: readonly DirectoryFiling[]): DirectoryFiling[] => {
      const huge: DirectoryFiling = {
        company: CO,
        version: filed.length + 1,
        // @ts-expect-error a change of key naming only its epoch is the invalid input the service holds
        change: { kind: 'rotate', epoch: Number.MAX_SAFE_INTEGER }
      };
      return [...filed, huge];
    };
    const served = vi.spyOn(CompanyReadsAt.prototype, 'read').mockImplementation(function (this: CompanyReadsAt, fn) {
      return readOf.call(this, (reads) =>
        fn({ ...reads, directoryFilingsOf: async () => withHuge(await reads.directoryFilingsOf()) })
      );
    });
    try {
      await run();
    } finally {
      served.mockRestore();
    }
  };

  it('an invitation names the inbox and key epoch of the key in force on this device, and none while that key is being changed', async () => {
    const made = await inviteHere(
      { ...ACME, viewingKey: keysAt1 },
      ADA,
      'signer',
      { name: 'Ivy', role: 'approver', person: 'ivy' },
      ORIGIN,
      writesOver(fromAda)
    );
    const opened = await openInvitationHere(made.link, sendAs(null));
    /* RED WHEN: the offer names an inbox other than the one the key in force makes, so a removed signer could read the answer. */
    expect(opened.signed.offer.inboxPublicKey).toBe(inboxPublicKey(KEY1, CO));
    /* RED WHEN: the seat's secret is made under an older key than the inbox the answer is sealed to. */
    const { seat } = signerOfferOf(opened.signed.offer.for);
    expect(seat.secret).toBe(invitationSecret(KEY1, CO, seat.nonce, 'Ivy', 'approver', made.id as Hex));
    /* RED WHEN: the invitation's key epoch is not signed into its filing and kept with it. */
    expect((await readCompany((reads) => reads.invitationById(made.id)))!.keyEpoch).toBe(1);
    /* RED WHEN: an invitation is made while the company's key is being changed, naming an inbox the leaver holds. */
    await expect(
      inviteHere(
        { ...ACME, viewingKey: paused },
        ADA,
        'signer',
        { name: 'Jo', role: 'approver', person: 'jo' },
        ORIGIN,
        writesOver(fromAda)
      )
    ).rejects.toThrow(CompanyKeyBeingChanged);
    await expect(
      inviteHere({ ...ACME, viewingKey: paused }, ADA, 'employee', DANA, ORIGIN, writesOver(fromAda))
    ).rejects.toThrow(CompanyKeyBeingChanged);
  });

  it('a huge-epoch change filed by a seated signer refuses no invitation or answer at the service; the device still refuses an answer to an old invitation', async () => {
    const payee = await inviteHere(
      ACME,
      ADA,
      'employee',
      { ...DANA, email: 'kai@acme.co', name: 'Kai' },
      ORIGIN,
      writesOver(fromAda)
    );
    const payeeOpened = await openInvitationHere(payee.link, sendAs(null));
    const signer = await inviteHere(
      ACME,
      ADA,
      'signer',
      { name: 'Lu', role: 'approver', person: 'lu' },
      ORIGIN,
      writesOver(fromAda)
    );
    const waiting = sealToInbox({}, ACME_INBOX);
    await withAHugeChangeOfKey(async () => {
      /* RED WHEN: the service reads the company's key from a filing no device believes, so one signer stops every invitation. */
      await expect(
        inviteHere(ACME, ADA, 'employee', { ...DANA, email: 'mo@acme.co', name: 'Mo' }, ORIGIN, writesOver(fromAda))
      ).resolves.toMatchObject({ id: expect.any(String) });
      await expect(
        inviteHere(ACME, ADA, 'signer', { name: 'Nia', role: 'approver', person: 'nia' }, ORIGIN, writesOver(fromAda))
      ).resolves.toMatchObject({ id: expect.any(String) });
      /* RED WHEN: the service refuses a payee's answer or a seat request because of that filing. */
      await expect(acceptAsPayeeHere(payeeOpened, danasCode(), sendAs('kai'))).resolves.toBeDefined();
      expect((await readCompany((reads) => reads.handoversFor([payee.person!], 'employee')))[0] ?? null).not.toBeNull();
      const r = await sendAs('lu')(`/api/invites/${signer.id}/accept-signer`, {
        method: 'POST',
        body: JSON.stringify({
          acceptance: acceptanceProofOf(tokenOfLink(signer.link)!),
          waiting
        })
      });
      expect(r.status).toBe(201);
    });
    /* RED WHEN: a device that holds a newer key takes an answer sealed to the older inbox that no change of the key named as waiting. */
    expect(() => answerOpenedWith(keysAt1, waiting, CO)).toThrow(AnswerToAnOldInvitation);
    /* The control: the same answer, named as waiting by the change of the key, is taken. */
    const named: CompanyKeys = { ...keysAt1, answered: new Map([[0, new Set([answerDigestOf(waiting)])]]) };
    expect(answerOpenedWith(named, waiting, CO).epoch).toBe(0);
  });

  it("an offer past the expiry its inviter signed is refused on the invitee's device, whatever the service says", async () => {
    const token = newInvitationToken();
    const offer = (expiresAt: number) => ({
      company: CO,
      companyName: 'Acme',
      label: LABEL,
      account: ADDRESS,
      inboxPublicKey: ACME_INBOX,
      expiresAt,
      for: {
        kind: 'employee' as const,
        person: 'emp_y',
        name: 'Y',
        title: 'T',
        email: null,
        asset: 'TEST',
        baseAmount: 1n,
        startDate: '2026-10-01'
      },
      inviter: { committeeKey: ADA.committeeKey, statement: ADA.statement, opening: ADA.opening }
    });
    const served =
      (expiresAt: number): InvitationSend =>
      async () => ({
        status: 200,
        body: {
          kind: 'employee',
          offer: sealOffer(signOffer(offer(expiresAt), ADA.signingSecret), token),
          expiresAt: new Date(Date.now() + 86_400_000).toISOString()
        }
      });
    const link = invitationLink(ORIGIN, token);
    await expect(openInvitationHere(link, served(Date.now() + 60_000))).resolves.toMatchObject({ token });
    /* RED WHEN: an offer past the expiry its inviter signed is opened because the service says it is still open. */
    await expect(openInvitationHere(link, served(Date.now() - 1))).rejects.toThrow(/has expired/u);
    /* RED WHEN: an offer that says nothing of when it expires is opened. */
    expect(() => openOffer(sealOffer(signOffer({ ...offer(0) }, ADA.signingSecret), token), token)).toThrow(
      /until when it may be answered/u
    );
    /* RED WHEN: an offer opened before its expiry is still answered after it. */
    const opened = {
      token,
      signed: signOffer(offer(Date.now() - 1), ADA.signingSecret),
      expiresAt: '',
      kind: 'employee' as const
    };
    let sent = 0;
    const notAsked = (what: string) => (): never => {
      throw new Error(`an expired offer reached for ${what}`);
    };
    await expect(
      acceptAsPayeeHere(opened, danasCode(), async () => {
        sent += 1;
        return { status: 201, body: {} };
      })
    ).rejects.toThrow(/has expired/u);
    const invited = signSeatInvitation(
      { company: CO, invitation: invitationIdOf(token), person: 'ivy', name: 'Ivy', role: 'approver' },
      ADA.signingSecret as Hex
    );
    const seatOffer: InvitationOffer = {
      ...offer(Date.now() - 1),
      for: {
        kind: 'signer',
        name: 'Ivy',
        role: 'approver',
        seat: { nonce: '01'.repeat(32), secret: '02'.repeat(32) },
        invited
      }
    };
    /* RED WHEN: a seat offer opened before its expiry is still answered after it. */
    await expect(
      acceptAsSignerHere(
        { token, signed: signOffer(seatOffer, ADA.signingSecret), expiresAt: '', kind: 'signer' },
        {
          signerLeaf: notAsked('a leaf'),
          signerPublicKey: notAsked('a public key'),
          allVaults: notAsked('every vault'),
          inviteAddressOf: notAsked('an invite address')
        },
        {
          newKeys: notAsked('new seat keys'),
          seal: async () => notAsked('a sealed seat')(),
          promote: async () => notAsked('a promoted seat')()
        },
        async () => {
          sent += 1;
          return { status: 200, body: {} };
        },
        'ivy',
        async () => {
          throw new Error('the wallet was asked');
        },
        async () => {
          throw new Error('the wallet was asked');
        }
      )
    ).rejects.toThrow(/has expired/u);
    expect(sent).toBe(0);
  });
});
