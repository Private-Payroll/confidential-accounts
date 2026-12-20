/* Entries of saved keys as a wallet keeps them, for tests of the saved keys. */
import {
  type AccountAddress,
  type CompanyLabel,
  readAccountAddress,
  readCompanyLabel
} from 'midnight-identity/profile/company-label';

import { ROSTER_ID } from '../../../src/core/roster-record.js';
import type { KeptSeatInvitation } from './invitation-on-device.js';
import type { SavedCreation } from './keyring-blob.js';

const HEX = (b: string) => b.repeat(32);

export const labelOf = (text: string): CompanyLabel => {
  const label = readCompanyLabel(text);
  if (label === null) throw new Error(`${text} is not a company's label`);
  return label;
};
export const LABEL = labelOf(`co_${'a'.repeat(64)}`);
const SEALED = { iv: HEX('01').slice(0, 24), tag: '' as const, body: HEX('02') };
const SIGNER = 'sgn_founding01';
/* A first roster or state as the founding seat files it: version 1, wrapped to nobody, signed by the seat. */
const firstRecordOf = <K extends 'roster' | 'state'>(kind: K, id: K extends 'roster' ? typeof ROSTER_ID : '0') => ({
  company: 'acc_A',
  kind,
  id,
  version: 1 as const,
  keyEpoch: 0 as const,
  sealed: SEALED,
  wrapped: [] as [],
  filedBy: { publicKey: HEX('05'), signature: HEX('06').repeat(2) }
});
const foundingAccountOf = (label: CompanyLabel) => ({
  id: 'acc_founded00001',
  createdAt: '2026-01-01T00:00:00.000Z',
  keyEpoch: 0 as const,
  signerCount: 1 as const,
  memberUserIds: ['usr_a'],
  pendingSigners: [] as [],
  wrappedKeys: [{ ...SEALED, signerId: SIGNER, ephemeral: HEX('08') }],
  inboxPublicKey: HEX('09'),
  sealedPolicy: SEALED,
  contractAddress: null,
  addressSource: null,
  companyLabel: label,
  wiring: null
});
export const aCreation = (accountId: string, label: CompanyLabel = LABEL): SavedCreation => ({
  accountId,
  person: 'usr_a',
  label,
  foundingKey: { tag: 'schnorr', value: HEX('ab') },
  request: {
    name: 'Acme Ltd',
    signers: [{ name: 'Priya', role: 'admin' }],
    threshold: 1,
    companyLabel: label,
    foundingKey: { tag: 'schnorr', value: HEX('ab') },
    founding: {
      seat: { signerId: SIGNER, signingPublicKey: HEX('61'), wrappingPublicKey: HEX('62'), leaf: HEX('63') },
      account: foundingAccountOf(label),
      roster: firstRecordOf('roster', ROSTER_ID),
      state: firstRecordOf('state', '0'),
      start: { payKeyCommitment: HEX('65') }
    }
  },
  made: true,
  deploy: null,
  signed: null,
  recorded: false
});

const ACCOUNT: AccountAddress = (() => {
  const account = readAccountAddress(HEX('6d'));
  if (account === null) throw new Error("that is not a company's account");
  return account;
})();

/** A signer's invitation by address, kept with its link's token, as the inviting wallet keeps it. */
export const aKeptSeatInvitation = (id: string, token: string): KeptSeatInvitation => ({
  company: 'acc_A',
  id,
  token,
  link: 'https://app.example/join',
  offer: {
    offer: {
      company: 'acc_A',
      companyName: 'Acme Ltd',
      label: LABEL,
      account: ACCOUNT,
      inboxPublicKey: HEX('09'),
      expiresAt: 4_102_444_800_000,
      for: {
        kind: 'signer',
        name: 'Ravi',
        role: 'approver',
        seat: { nonce: HEX('0a'), secret: HEX('0b') },
        invited: {
          terms: { company: 'acc_A', invitation: id, person: 'usr_b', name: 'Ravi', role: 'approver' },
          signedBy: HEX('0c'),
          signature: HEX('0d').repeat(2)
        },
        byAddress: { address: 'mn_addr_ravi', proposalSalt: HEX('0e') }
      },
      inviter: {
        committeeKey: { tag: 'schnorr', value: HEX('81') },
        statement: {
          account: HEX('6d'),
          signingKey: HEX('0c'),
          wrappingKey: HEX('0f'),
          seat: HEX('10'),
          signature: HEX('11')
        },
        opening: {
          publicKey: HEX('12'),
          scope: HEX('13'),
          blinding: HEX('14'),
          walletKey: { tag: 'schnorr', value: HEX('81') },
          salt: HEX('15')
        }
      }
    },
    signature: HEX('16').repeat(2)
  }
});
