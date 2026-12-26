/** The actions that change who is seated on a company's account, or what a seat may do. */
import {
  ADD_SIGNER_BY_CODE_CALLS,
  ADMIT_SIGNER_CALLS,
  CHANGE_ROLE_CALLS,
  INVITE_CALLS,
  RAISE_WAITING_SIGNER_CALLS,
  REISSUE_INVITATION_CALLS,
  REMOVE_SIGNER_CALLS,
  SEAT_INVITED_CALLS,
  TAKE_REISSUE_CALLS,
  WITHDRAW_WAITING_SIGNER_CALLS
} from './act-intent-calls.js';
import type { CallRoute, IntentShape } from './act-intent-shape.js';
import { UPKEEP_OUTCOME, VAULTS_CHANGED_OUTCOME } from './act-outcomes.js';

/** Every action that changes who is seated, or a seat's role, by name. */
export const SEAT_INTENTS = Object.freeze({
  /** Invite an employee, a vendor or a signer (`kind`) with this seat, the person's details sealed; a signer's link stays in the wallet. */
  invite: Object.freeze({
    fields: Object.freeze({
      record: 'record' as const,
      company: 'company' as const,
      account: 'account' as const,
      token: 'token' as const,
      kind: 'words' as const,
      personName: 'words' as const,
      email: 'words' as const,
      title: 'words' as const,
      startDate: 'words' as const,
      endDate: 'words' as const,
      classification: 'words' as const,
      address: 'words' as const,
      asset: 'token' as const,
      amount: 'amount' as const,
      terms: 'words' as const,
      termsAsset: 'token' as const,
      termsAmount: 'amount' as const,
      role: 'words' as const,
      scope: 'seat' as const,
      threshold: 'amount' as const,
      vaults: 'words' as const
    }),
    optional: Object.freeze([
      'token',
      'email',
      'title',
      'startDate',
      'endDate',
      'classification',
      'address',
      'asset',
      'amount',
      'terms',
      'termsAsset',
      'termsAmount',
      'role',
      'scope',
      'threshold',
      'vaults'
    ]),
    calls: INVITE_CALLS,
    outcome: Object.freeze({
      state: 'code' as const,
      approvals: 'count' as const,
      needed: 'count' as const,
      ...UPKEEP_OUTCOME
    })
  }),
  /** A signer invited by address takes the seat from their own wallet, proving `seatInvited` with the address's coin key. */
  'seat-invited': Object.freeze({
    fields: Object.freeze({
      company: 'company' as const,
      account: 'account' as const,
      record: 'record' as const,
      token: 'token' as const
    }),
    calls: SEAT_INVITED_CALLS
  }),
  /** Remove a signer (`leaf`), with the approvals the account needs once they are gone (none or 0 keeps them). */
  'remove-signer': Object.freeze({
    fields: Object.freeze({
      record: 'record' as const,
      company: 'company' as const,
      account: 'account' as const,
      leaf: 'seat' as const,
      threshold: 'amount' as const
    }),
    optional: Object.freeze(['threshold']),
    calls: REMOVE_SIGNER_CALLS,
    outcome: Object.freeze({
      state: 'code' as const,
      approvals: 'count' as const,
      needed: 'count' as const,
      rotation: 'code' as const,
      vaultSecrets: 'code' as const,
      vaultSecretsWhy: 'code' as const,
      ...VAULTS_CHANGED_OUTCOME,
      ...UPKEEP_OUTCOME
    })
  }),
  /** Admit a signer (`signer`) whose own wallet took their seat by address: roster filed with them, the company's key wrapped to them. */
  'admit-signer': Object.freeze({
    fields: Object.freeze({
      record: 'record' as const,
      company: 'company' as const,
      account: 'account' as const,
      signer: 'record' as const,
      personName: 'words' as const
    }),
    calls: ADMIT_SIGNER_CALLS,
    outcome: Object.freeze({ state: 'code' as const, ...UPKEEP_OUTCOME })
  }),
  /** Withdraw the person waiting for a seat (`signer`) whom no proposal can still seat, as the wallet reads the chain. */
  'withdraw-waiting-signer': Object.freeze({
    fields: Object.freeze({
      record: 'record' as const,
      company: 'company' as const,
      account: 'account' as const,
      signer: 'record' as const,
      personName: 'words' as const
    }),
    calls: WITHDRAW_WAITING_SIGNER_CALLS,
    outcome: Object.freeze({ state: 'code' as const, ...UPKEEP_OUTCOME })
  }),
  /** Sign again, every term unchanged, the invitation of the person seated at `leaf`, under a new link shown only in the wallet. */
  'reissue-invitation': Object.freeze({
    fields: Object.freeze({
      record: 'record' as const,
      company: 'company' as const,
      account: 'account' as const,
      leaf: 'seat' as const,
      personName: 'words' as const
    }),
    calls: REISSUE_INVITATION_CALLS,
    outcome: Object.freeze({ state: 'code' as const, ...UPKEEP_OUTCOME })
  }),
  /** Keep a re-issued invitation (`token`) in the wallet of the person it is for; nothing is sent. */
  'take-reissue': Object.freeze({
    fields: Object.freeze({
      company: 'company' as const,
      account: 'account' as const,
      record: 'record' as const,
      token: 'token' as const
    }),
    calls: TAKE_REISSUE_CALLS,
    outcome: Object.freeze({ state: 'code' as const })
  }),
  /** File an invitation and a seat request from a person's join `code`, at an admin `role`; the fingerprint shows in the wallet. */
  'add-signer-by-code': Object.freeze({
    fields: Object.freeze({
      record: 'record' as const,
      company: 'company' as const,
      account: 'account' as const,
      code: 'join-code' as const,
      personName: 'words' as const,
      role: 'words' as const
    }),
    calls: ADD_SIGNER_BY_CODE_CALLS,
    outcome: Object.freeze({ state: 'code' as const, signer: 'record' as const, ...UPKEEP_OUTCOME })
  }),
  /** Raise the proposal to seat the person waiting under `signer`, once `readOut` is the fingerprint their request makes. */
  'raise-waiting-signer': Object.freeze({
    fields: Object.freeze({
      record: 'record' as const,
      company: 'company' as const,
      account: 'account' as const,
      signer: 'record' as const,
      personName: 'words' as const,
      readOut: 'words' as const
    }),
    calls: RAISE_WAITING_SIGNER_CALLS,
    outcome: Object.freeze({ state: 'code' as const, ...UPKEEP_OUTCOME })
  }),
  /**
   * Change a signer's role (`leaf`, `role`): the seat's removal first, then, pressed again, an invitation at the new role on
   * the same vaults, its link kept in the wallet. Tells the page the step (`stage`).
   */
  'change-role': Object.freeze({
    fields: Object.freeze({
      record: 'record' as const,
      company: 'company' as const,
      account: 'account' as const,
      leaf: 'seat' as const,
      role: 'words' as const,
      address: 'words' as const,
      personName: 'words' as const
    }),
    calls: CHANGE_ROLE_CALLS,
    outcome: Object.freeze({
      stage: 'code' as const,
      state: 'code' as const,
      approvals: 'count' as const,
      needed: 'count' as const,
      rotation: 'code' as const,
      vaultSecrets: 'code' as const,
      vaultSecretsWhy: 'code' as const,
      ...VAULTS_CHANGED_OUTCOME,
      ...UPKEEP_OUTCOME
    })
  }),
  /** Drop the role change this wallet keeps for one seat (`leaf`); nothing is sent, and a removal already raised stays. */
  'drop-role-change': Object.freeze({
    fields: Object.freeze({
      record: 'record' as const,
      company: 'company' as const,
      account: 'account' as const,
      leaf: 'seat' as const
    }),
    calls: Object.freeze([]) as readonly CallRoute[],
    outcome: Object.freeze({ state: 'code' as const })
  })
}) satisfies Readonly<Record<string, IntentShape>>;
