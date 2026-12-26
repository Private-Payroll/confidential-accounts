/* An invitation by address taken up again raises its own record, though a service serves another seat's record for the
   same address and rights beside it. */
import { type Hex, signingPublicKeyOf, toHex } from 'vaults-core/core/crypto.js';
import {
  invitationIdOf,
  invitationProposalSalt,
  seatByAddressChangeOf,
  signSeatInvitation
} from 'vaults-core/core/invitation.js';
import type { SignedProposalFiling } from 'vaults-core/core/proposal-filing.js';
import { scopeOfRole } from 'vaults-core/core/seat-rights.js';
import { proposalEntry, signManifestEntry } from 'vaults-core/midnight/record-manifest.js';
import { raiseSeatInvitationOnDevice } from 'vaults-web-shared/seat-invited-on-device.js';
import { describe, expect, it } from 'vitest';

import { fromAda, readCompany, served } from './a-company-of-two-seats.test-support.js';
import {
  aCompanyWhoseSignersChange,
  ADA,
  BO,
  CO,
  KEY,
  type Seat
} from './a-company-whose-signers-change-on-the-chain.test-support.js';
import {
  addressOf,
  coinKeyAt,
  inviteAddressOf,
  seatingDevice,
  VAL
} from './a-signer-invited-by-address.test-support.js';
aCompanyWhoseSignersChange();

describe('A SEAT TAKEN BY ADDRESS IS ADMITTED ONLY ON THE INVITATION ITS PROPOSAL CARRIES', () => {
  it(
    "RED WHEN: an invitation by address taken up again, while a service serves another seat's record for the same address and rights naming another person, raises that record in place of its own",
    { timeout: 120_000 },
    async () => {
      const coin = coinKeyAt(addressOf(VAL.fill));
      const addressSalt = toHex(new Uint8Array(32).fill(0x6a)) as Hex;
      const invite = {
        address: inviteAddressOf(coin, addressSalt).toLowerCase() as Hex,
        salt: addressSalt,
        scope: scopeOfRole('approver')
      };
      const made = async (s: Seat, name: string, fill: number) => {
        const terms = {
          company: CO,
          invitation: invitationIdOf(toHex(new Uint8Array(32).fill(fill)) as Hex),
          person: `adr_${fill}`,
          name,
          role: 'approver' as const,
          invite
        };
        const proposalSalt = invitationProposalSalt({ terms, signedBy: signingPublicKeyOf(s.signingSecret as Hex) });
        const { chainId } = await seatingDevice(s).builder.proposalIdentity!(
          seatByAddressChangeOf(invite),
          proposalSalt
        );
        return {
          invited: signSeatInvitation(
            { ...terms, proposal: String(chainId).toLowerCase() as Hex },
            s.signingSecret as Hex
          ),
          proposalSalt
        };
      };
      /* `s`'s device makes its filing, and the connection drops before the service is reached; the filing is handed back. */
      const filedNotRaised = async (s: Seat, x: Awaited<ReturnType<typeof made>>): Promise<SignedProposalFiling> => {
        const device = seatingDevice(s);
        let filed: SignedProposalFiling | null = null;
        const dropped = {
          ...device,
          service: {
            ...device.service,
            file: async (_account: string, body: { proposal: SignedProposalFiling }) => {
              filed = body.proposal;
              throw new Error('the connection dropped');
            }
          }
        };
        await expect(
          raiseSeatInvitationOnDevice(
            dropped,
            { viewingKey: KEY, ...x, name: VAL.name, coinPublicKey: coin },
            inviteAddressOf
          )
        ).rejects.toThrow(/connection dropped/u);
        return filed!;
      };
      const adas = await made(ADA, VAL.name, 0x71);
      const first = await filedNotRaised(ADA, adas);
      expect(
        (
          await fromAda(`/api/accounts/${CO}/proposals`, {
            method: 'POST',
            body: JSON.stringify({
              proposal: first,
              salt: adas.proposalSalt,
              entries: [signManifestEntry(CO, proposalEntry(CO, first), ADA.signingSecret as Hex)]
            })
          })
        ).status
      ).toBe(200);
      const held = (await readCompany((reads) => reads.listProposals())).find((p) => p.id === first.id)!;
      /* Another seat's filing of its own invitation for the same address and rights, naming another person, is served beside Ada's, never raised. */
      const bos = await made(BO, 'mallory', 0x72);
      const other = await filedNotRaised(BO, bos);
      const beside = served({ ...held, ...other, status: 'open' }, { beside: true });
      await BO.entered.enter([proposalEntry(CO, other)]);
      const done = await raiseSeatInvitationOnDevice(
        seatingDevice(ADA),
        { viewingKey: KEY, ...adas, name: VAL.name, coinPublicKey: coin },
        inviteAddressOf
      );
      expect(String(done.round?.chainId).toLowerCase()).toBe(adas.invited.terms.proposal);
      expect(beside.wasRead()).toBe(true);
    }
  );
});
