/* The same invitation signed again and served under another id is one invitation: the proposal is approved and its seat
   admitted. */
import { type Hex } from 'vaults-core/core/crypto.js';
import { proposalEntry } from 'vaults-core/midnight/record-manifest.js';
import { admitSignerHere } from 'vaults-web-shared/roster-filed-here.js';
import { approveSeatInvitationOnDevice } from 'vaults-web-shared/seat-invited-on-device.js';
import { describe, expect, it } from 'vitest';

import { keptNow, served } from './a-company-of-two-seats.test-support.js';
import {
  aCompanyWhoseSignersChange,
  ADA,
  BO,
  CO,
  companyNow,
  events,
  KEY
} from './a-company-whose-signers-change-on-the-chain.test-support.js';
import {
  inviteAddressOf,
  invited,
  seatingDevice,
  seatTaken,
  secondRecordFor,
  WES,
  withCommitments
} from './a-signer-invited-by-address.test-support.js';
aCompanyWhoseSignersChange();

describe('A SEAT TAKEN BY ADDRESS IS ADMITTED ONLY ON THE INVITATION ITS PROPOSAL CARRIES', () => {
  it(
    'a proposal is approved and its seat admitted though a service serves the same invitation again, under another id with another signature',
    { timeout: 120_000 },
    async () => {
      const wes = await invited(WES);
      const again = await secondRecordFor(wes, WES.name, ADA.signingSecret as Hex, 'prp_signedagain1', {
        signedAgain: true
      });
      const signedAgain = served({ ...again.rec, ...again.filing, id: 'prp_signedagain1' }, { beside: true });
      await ADA.entered.enter([proposalEntry(CO, again.filing)]);
      const before = events.length;
      /* RED WHEN: two records whose invitations differ only in their signature are told apart, so every approver is refused for good. */
      const done = await approveSeatInvitationOnDevice(
        seatingDevice(BO),
        { viewingKey: KEY, shown: wes.shown },
        inviteAddressOf
      );
      expect([done.state, events.slice(before)]).toEqual(['waiting-for-the-invitee', ['chain approve']]);
      expect(signedAgain.wasRead()).toBe(true);
      const signerId = await seatTaken(WES, wes);
      const late = await secondRecordFor(wes, WES.name, ADA.signingSecret as Hex, 'prp_signedagain2', {
        signedAgain: true
      });
      await keptNow.proposal({ ...late.rec, ...late.filing, id: 'prp_signedagain2', status: 'executed' });
      await ADA.entered.enter([proposalEntry(CO, late.filing)]);
      /* RED WHEN: a copy of the approved invitation signed again, filed after the seat, stops the person from ever being admitted. */
      await admitSignerHere(withCommitments(ADA), { signerId, readOut: '', name: WES.name });
      expect((await companyNow()).signers.find((x) => x.name === WES.name)).toMatchObject({ status: 'active' });
    }
  );
});
