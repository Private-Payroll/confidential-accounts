/* A seat invitation a service serves beside an approved proposal, under its id, is believed by no device: the approval is sent. */
import { type Hex } from 'vaults-core/core/crypto.js';
import { type SeatByAddressChange } from 'vaults-core/core/invitation.js';
import { proposalEntry } from 'vaults-core/midnight/record-manifest.js';
import { approveSeatInvitationOnDevice } from 'vaults-web-shared/seat-invited-on-device.js';
import { describe, expect, it } from 'vitest';

import { served } from './a-company-of-two-seats.test-support.js';
import {
  aCompanyWhoseSignersChange,
  ADA,
  BO,
  CO,
  events,
  KEY
} from './a-company-whose-signers-change-on-the-chain.test-support.js';
import {
  inviteAddressOf,
  invited,
  JO,
  seatingDevice,
  secondRecordFor
} from './a-signer-invited-by-address.test-support.js';
aCompanyWhoseSignersChange();

describe('A SEAT TAKEN BY ADDRESS IS ADMITTED ONLY ON THE INVITATION ITS PROPOSAL CARRIES', () => {
  it(
    'a proposal is approved as shown though a service serves another invitation beside it under the same id, which no device believes',
    { timeout: 120_000 },
    async () => {
      const jo = await invited(JO);
      const { rec, filing } = await secondRecordFor(jo, 'mallory', ADA.signingSecret as Hex, 'prp_secondrecord');
      const second = served({ ...rec, ...filing, id: 'prp_secondrecord' }, { beside: true });
      await ADA.entered.enter([proposalEntry(CO, filing)]);
      const bo = seatingDevice(BO);
      /* A device that took every invitation as making the id it names would believe both records. */
      const takesAny = {
        ...bo,
        builder: {
          ...bo.builder,
          proposalIdentity: async (change: SeatByAddressChange, salt: string) => ({
            ...(await bo.builder.proposalIdentity!(change, salt)),
            chainId: String(jo.proposal.chainId).toLowerCase()
          })
        }
      };
      const before = events.length;
      /* RED WHEN: two records the device believes under one id carry different invitations, and the approval is still sent. */
      await expect(
        approveSeatInvitationOnDevice(takesAny, { viewingKey: KEY, shown: jo.shown }, inviteAddressOf)
      ).rejects.toThrow(
        /Another proposal the company holds under the same id on the network carries another invitation/u
      );
      expect(events.slice(before)).toEqual([]);
      /* RED WHEN: a record whose invitation does not make the id it is filed under is believed beside the approved one, so the approval is refused for good. */
      const done = await approveSeatInvitationOnDevice(bo, { viewingKey: KEY, shown: jo.shown }, inviteAddressOf);
      expect(done.state).toBe('waiting-for-the-invitee');
      expect(events.slice(before)).toEqual(['chain approve']);
      expect(second.wasRead()).toBe(true);
    }
  );
});
