/**
 * The actions a page may ask a wallet to run whole, by name: each field is an id, an amount or the page's own words, never
 * bytes the page built, and an action or field not named here is refused before anything is shown.
 */

import {
  ADMIT_PERSON_CALLS,
  APPROVE_PROPOSAL_CALLS,
  CHANGE_PERSON_CALLS,
  CHANGE_SUPER_ADMINS_CALLS,
  CHANGE_THRESHOLD_CALLS,
  CHOOSE_COMPANY_SERVICE_CALLS,
  CREATE_VAULT_CALLS,
  FEE_SPONSORED,
  FINISH_COMPANY_CALLS,
  GRANT_READ_CALLS,
  ONE_OFF_PAYMENT_CALLS,
  PAY_RUN_CALLS,
  PRIVATE_DEPOSIT_CALLS,
  PUBLIC_DEPOSIT_CALLS,
  RAISE_RUN_CALLS,
  READER_KEYS_CALLS,
  RECORDS_AND_UPKEEP_CALLS,
  RECOVERY_CALLS,
  RETIRE_VAULT_CALLS,
  ROTATE_VAULT_SECRETS_CALLS,
  SERVICE_CHOICE_READS,
  SET_POLICY_CALLS,
  WITHDRAW_PROPOSAL_CALLS
} from './act-intent-calls.js';

export { FEE_SPONSORED, SERVICE_CHOICE_READS };

export type { CallRoute, IntentFieldKind, IntentShape, OutcomeKind } from './act-intent-shape.js';
export { entersOnly, listsRoute, routeOf, writesIn } from './act-intent-shape.js';

import type { IntentShape } from './act-intent-shape.js';
import { SEAT_INTENTS } from './act-intents-seats.js';
import { UPKEEP_OUTCOME, VAULTS_CHANGED_OUTCOME } from './act-outcomes.js';

/** What a deposit's ask names, private or public: `amount` of `token` into `vault`, which the page calls `called`. */
const WHAT_A_DEPOSIT_NAMES = {
  fields: Object.freeze({
    record: 'record' as const,
    company: 'company' as const,
    account: 'account' as const,
    vault: 'vault' as const,
    token: 'token' as const,
    amount: 'amount' as const,
    called: 'words' as const
  }),
  optional: Object.freeze(['called'])
} as const;

/** Every action a wallet runs, by name. One that names a `vault` may carry `called`, the name the page gives it. */
export const ACT_INTENTS = Object.freeze({
  /**
   * Finish creating the company this wallet drew the label for: its account sent and finished, its pay-record key's
   * proposal written down in the company's records, raised, and the key committed and sealed.
   */
  'finish-company': Object.freeze({
    fields: Object.freeze({ company: 'company' as const }),
    calls: FINISH_COMPANY_CALLS
  }),
  /** Give this seat's vault keys to the company: its directory entry and its vault keys offered and folded. */
  'give-vault-keys': Object.freeze({
    fields: Object.freeze({ record: 'record' as const, company: 'company' as const, account: 'account' as const }),
    calls: RECORDS_AND_UPKEEP_CALLS,
    outcome: UPKEEP_OUTCOME
  }),
  /**
   * Create a vault, or carry on setting one up (`vault`); `title`, `about` and `readers` are the page's words, `retired`
   * the proposal whose retire is undone, and `beside` the unfinished vault the person chose to make another beside.
   */
  'create-vault': Object.freeze({
    fields: Object.freeze({
      record: 'record' as const,
      company: 'company' as const,
      account: 'account' as const,
      vault: 'vault' as const,
      called: 'words' as const,
      title: 'words' as const,
      about: 'words' as const,
      readers: 'words' as const,
      retired: 'record' as const,
      beside: 'vault' as const
    }),
    optional: Object.freeze(['called', 'vault', 'title', 'about', 'readers', 'retired', 'beside']),
    calls: CREATE_VAULT_CALLS,
    outcome: Object.freeze({
      vault: 'vault' as const,
      round: 'code' as const,
      approvals: 'count' as const,
      needed: 'count' as const,
      said: 'code' as const,
      stopped: 'code' as const,
      unfinished: 'count' as const,
      ...UPKEEP_OUTCOME
    })
  }),
  /** Put `amount` of the private token `token` into `vault`, which the page calls `called`: made and sent by the wallet. */
  'private-deposit': Object.freeze({
    ...WHAT_A_DEPOSIT_NAMES,
    calls: PRIVATE_DEPOSIT_CALLS,
    outcome: Object.freeze({
      vault: 'vault' as const,
      state: 'code' as const,
      created: 'vault' as const,
      untilMinute: 'count' as const,
      ...UPKEEP_OUTCOME
    })
  }),
  /**
   * Put `amount` of the public token `token` into `vault`, which the page calls `called`, publicly: made and sent by the
   * wallet. It ends saying where the deposit is: `landed` in a transaction, or not seen and landing by `untilMinute` at most.
   */
  'public-deposit': Object.freeze({
    ...WHAT_A_DEPOSIT_NAMES,
    calls: PUBLIC_DEPOSIT_CALLS,
    outcome: Object.freeze({
      vault: 'vault' as const,
      state: 'code' as const,
      landed: 'vault' as const,
      untilMinute: 'count' as const
    })
  }),
  /**
   * Pay `amount` of `token` out of `vault` to `payee` once, or carry on a one-off already raised (`proposal`); with
   * `vendor`, nothing is paid unless `payee` is the address that vendor entry pays.
   */
  'one-off-payment': Object.freeze({
    fields: Object.freeze({
      record: 'record' as const,
      company: 'company' as const,
      account: 'account' as const,
      vault: 'vault' as const,
      called: 'words' as const,
      token: 'token' as const,
      amount: 'amount' as const,
      payee: 'words' as const,
      payeeName: 'words' as const,
      reason: 'words' as const,
      proposal: 'record' as const,
      vendor: 'record' as const
    }),
    optional: Object.freeze([
      'called',
      'vault',
      'token',
      'amount',
      'payee',
      'payeeName',
      'reason',
      'proposal',
      'vendor'
    ]),
    calls: ONE_OFF_PAYMENT_CALLS,
    outcome: Object.freeze({
      state: 'code' as const,
      charge: 'code' as const,
      approvals: 'count' as const,
      needed: 'count' as const,
      ...UPKEEP_OUTCOME
    })
  }),
  /** A person or vendor added by an unshielded address claims their record from their own wallet, signing for that address. */
  'claim-by-address': Object.freeze({
    fields: Object.freeze({
      company: 'company' as const,
      account: 'account' as const,
      record: 'record' as const,
      token: 'token' as const,
      address: 'words' as const
    }),
    calls: Object.freeze([
      Object.freeze({ method: 'GET' as const, path: '/api/invites/:invitation/offer' }),
      Object.freeze({ method: 'POST' as const, path: '/api/invites/:invitation/accept-payee' })
    ])
  }),
  /** A person or vendor invited by link or private address joins from their own wallet, sealing its signed payee code. */
  'join-by-code': Object.freeze({
    fields: Object.freeze({
      company: 'company' as const,
      account: 'account' as const,
      record: 'record' as const,
      token: 'token' as const
    }),
    calls: Object.freeze([
      Object.freeze({ method: 'GET' as const, path: '/api/invites/:invitation/offer' }),
      Object.freeze({ method: 'POST' as const, path: '/api/invites/:invitation/accept-payee' })
    ])
  }),
  /**
   * Approve, with this seat, the proposal another seat raised, of the kind `kind` names, only when it is exactly what the
   * page's fields show; the wallet opens the proposal itself, raises nothing, and carries out what it may.
   */
  'approve-proposal': Object.freeze({
    fields: Object.freeze({
      record: 'record' as const,
      company: 'company' as const,
      account: 'account' as const,
      proposal: 'record' as const,
      kind: 'words' as const,
      personName: 'words' as const,
      role: 'words' as const,
      address: 'seat' as const,
      scope: 'seat' as const,
      coinKey: 'seat' as const,
      vault: 'vault' as const,
      called: 'words' as const,
      token: 'token' as const,
      amount: 'amount' as const,
      payee: 'words' as const,
      payeeName: 'words' as const,
      reason: 'words' as const,
      vendor: 'record' as const,
      threshold: 'amount' as const,
      leaf: 'seat' as const,
      run: 'record' as const,
      period: 'words' as const,
      form: 'words' as const,
      payees: 'amount' as const,
      total: 'amount' as const,
      salt: 'seat' as const,
      latest: 'amount' as const,
      lastRecovery: 'seat' as const,
      resumesFrom: 'seat' as const,
      root: 'seat' as const,
      seq: 'amount' as const,
      batch: 'seat' as const,
      raisedAt: 'amount' as const,
      periodLimit: 'amount' as const,
      periodStart: 'amount' as const,
      periodLength: 'amount' as const,
      bands: 'words' as const,
      bar: 'amount' as const,
      readers: 'words' as const
    }),
    optional: Object.freeze([
      'personName',
      'role',
      'address',
      'scope',
      'coinKey',
      'vault',
      'called',
      'token',
      'amount',
      'payee',
      'payeeName',
      'reason',
      'vendor',
      'threshold',
      'leaf',
      'run',
      'period',
      'form',
      'payees',
      'total',
      'salt',
      'latest',
      'lastRecovery',
      'resumesFrom',
      'root',
      'seq',
      'batch',
      'raisedAt',
      'periodLimit',
      'periodStart',
      'periodLength',
      'bands',
      'bar',
      'readers'
    ]),
    calls: APPROVE_PROPOSAL_CALLS,
    outcome: Object.freeze({
      state: 'code' as const,
      approvals: 'count' as const,
      needed: 'count' as const,
      charge: 'code' as const,
      said: 'code' as const,
      rotation: 'code' as const,
      vaultSecrets: 'code' as const,
      vaultSecretsWhy: 'code' as const,
      ...VAULTS_CHANGED_OUTCOME,
      ...UPKEEP_OUTCOME
    })
  }),
  /**
   * Send the change of the super admins named `change`, once enough of them signed it, or with none named bring the
   * company's vaults to the super admins its account shows; run by a super admin who may hold no seat.
   */
  'change-super-admins': Object.freeze({
    fields: Object.freeze({
      record: 'record' as const,
      company: 'company' as const,
      account: 'account' as const,
      change: 'seat' as const
    }),
    optional: Object.freeze(['change']),
    calls: CHANGE_SUPER_ADMINS_CALLS,
    outcome: Object.freeze({
      state: 'code' as const,
      changed: 'count' as const,
      left: 'count' as const,
      notHeld: 'count' as const
    })
  }),
  /** Retire `vault` from the company's account, whatever it holds, raising or carrying on the retire. */
  'retire-vault': Object.freeze({
    fields: Object.freeze({
      record: 'record' as const,
      company: 'company' as const,
      account: 'account' as const,
      vault: 'vault' as const,
      called: 'words' as const
    }),
    optional: Object.freeze(['called']),
    calls: RETIRE_VAULT_CALLS,
    outcome: Object.freeze({
      state: 'code' as const,
      approvals: 'count' as const,
      needed: 'count' as const,
      said: 'code' as const,
      ...UPKEEP_OUTCOME
    })
  }),
  /**
   * Change the approvals the account needs to `threshold`, or with `vault` that vault's, once the wallet has checked the
   * chain would carry it out and every vault keeps enough signers who may approve its runs.
   */
  'change-threshold': Object.freeze({
    fields: Object.freeze({
      record: 'record' as const,
      company: 'company' as const,
      account: 'account' as const,
      threshold: 'amount' as const,
      vault: 'vault' as const,
      called: 'words' as const
    }),
    optional: Object.freeze(['called', 'vault']),
    calls: CHANGE_THRESHOLD_CALLS,
    outcome: Object.freeze({
      state: 'code' as const,
      approvals: 'count' as const,
      needed: 'count' as const,
      ...UPKEEP_OUTCOME
    })
  }),
  /** Set `vault`'s spending policy for `token`: four `ceiling:approvals` bands, the period limit, start and length in seconds. */
  'set-spending-policy': Object.freeze({
    fields: Object.freeze({
      record: 'record' as const,
      company: 'company' as const,
      account: 'account' as const,
      vault: 'vault' as const,
      called: 'words' as const,
      token: 'token' as const,
      periodLimit: 'amount' as const,
      periodStart: 'amount' as const,
      periodLength: 'amount' as const,
      bands: 'words' as const
    }),
    optional: Object.freeze(['called']),
    calls: SET_POLICY_CALLS,
    outcome: Object.freeze({
      state: 'code' as const,
      proposal: 'record' as const,
      approvals: 'count' as const,
      needed: 'count' as const,
      ...UPKEEP_OUTCOME
    })
  }),
  /** Change the approvals any spending-policy change needs to `bar`, also the least a change of who is seated needs. */
  'set-policy-bar': Object.freeze({
    fields: Object.freeze({
      record: 'record' as const,
      company: 'company' as const,
      account: 'account' as const,
      bar: 'amount' as const
    }),
    calls: SET_POLICY_CALLS,
    outcome: Object.freeze({
      state: 'code' as const,
      proposal: 'record' as const,
      approvals: 'count' as const,
      needed: 'count' as const,
      ...UPKEEP_OUTCOME
    })
  }),
  /**
   * Raise a payroll run's leg or a retry from a vault, refused unless it pays what the page shows; with no run named the
   * wallet draws it and raises it only on the person's Confirm, and with `proposal` it sends again one written down.
   */
  'raise-run': Object.freeze({
    fields: Object.freeze({
      record: 'record' as const,
      company: 'company' as const,
      account: 'account' as const,
      run: 'record' as const,
      period: 'words' as const,
      list: 'words' as const,
      vault: 'vault' as const,
      called: 'words' as const,
      token: 'token' as const,
      form: 'words' as const,
      payees: 'amount' as const,
      total: 'amount' as const,
      opensAt: 'amount' as const,
      closesAt: 'amount' as const,
      indices: 'words' as const,
      proposal: 'record' as const
    }),
    optional: Object.freeze(['called', 'run', 'list', 'payees', 'total', 'opensAt', 'closesAt', 'indices', 'proposal']),
    calls: RAISE_RUN_CALLS,
    outcome: Object.freeze({
      state: 'code' as const,
      run: 'record' as const,
      proposal: 'record' as const,
      approvals: 'count' as const,
      needed: 'count' as const,
      ...UPKEEP_OUTCOME
    })
  }),
  /**
   * Pay an approved payroll leg or retry from its vault, only while the chain holds it open at its approvals and its
   * window is open; it is charged to the vault's period first when the vault has a spending policy.
   */
  'pay-run': Object.freeze({
    fields: Object.freeze({
      record: 'record' as const,
      company: 'company' as const,
      account: 'account' as const,
      proposal: 'record' as const,
      run: 'record' as const,
      period: 'words' as const,
      list: 'words' as const,
      vault: 'vault' as const,
      called: 'words' as const,
      token: 'token' as const,
      form: 'words' as const,
      payees: 'amount' as const,
      total: 'amount' as const
    }),
    optional: Object.freeze(['called', 'run', 'list']),
    calls: PAY_RUN_CALLS,
    outcome: Object.freeze({
      state: 'code' as const,
      paid: 'count' as const,
      owed: 'count' as const,
      unseen: 'count' as const,
      charge: 'code' as const,
      approvals: 'count' as const,
      needed: 'count' as const,
      ...UPKEEP_OUTCOME
    })
  }),
  /**
   * A recovery of the company's records on the chain and the person's own wallet alone: `raise` one, or `carry` one out
   * from its file's parts; our service is asked for each call's fee, and nothing else, before the person's own wallet pays.
   */
  recovery: Object.freeze({
    fields: Object.freeze({
      record: 'record' as const,
      company: 'company' as const,
      account: 'account' as const,
      step: 'words' as const,
      latest: 'amount' as const,
      proposal: 'record' as const,
      salt: 'seat' as const,
      lastRecovery: 'seat' as const,
      resumesFrom: 'seat' as const,
      root: 'seat' as const,
      seq: 'amount' as const,
      batch: 'seat' as const,
      raisedAt: 'amount' as const
    }),
    optional: Object.freeze(['proposal', 'salt', 'lastRecovery', 'resumesFrom', 'root', 'seq', 'batch', 'raisedAt']),
    calls: RECOVERY_CALLS,
    outcome: Object.freeze({
      state: 'code' as const,
      approvals: 'count' as const,
      needed: 'count' as const,
      proposal: 'record' as const,
      salt: 'record' as const,
      latest: 'record' as const,
      lastRecovery: 'record' as const,
      resumesFrom: 'record' as const,
      root: 'record' as const,
      seq: 'count' as const,
      batch: 'record' as const,
      raisedAt: 'record' as const
    })
  }),
  /** Withdraw a proposal named by its record and kind: a run before its time to be paid, any other by the signer who raised it. */
  'withdraw-proposal': Object.freeze({
    fields: Object.freeze({
      record: 'record' as const,
      company: 'company' as const,
      account: 'account' as const,
      proposal: 'record' as const,
      kind: 'words' as const
    }),
    calls: WITHDRAW_PROPOSAL_CALLS,
    outcome: Object.freeze({ state: 'code' as const, proposal: 'record' as const })
  }),
  /** After a removal, a new secret for `vault` or every adopted vault, its run raised and, at its approvals, set. */
  'rotate-vault-secrets': Object.freeze({
    fields: Object.freeze({
      record: 'record' as const,
      company: 'company' as const,
      account: 'account' as const,
      vault: 'vault' as const,
      called: 'words' as const
    }),
    optional: Object.freeze(['called', 'vault']),
    calls: ROTATE_VAULT_SECRETS_CALLS,
    outcome: Object.freeze({ state: 'code' as const, ...VAULTS_CHANGED_OUTCOME, ...UPKEEP_OUTCOME })
  }),
  /** Admit the employee or vendor (`kind`) waiting under `person`, held to the fingerprint they read out or their signed claim. */
  'admit-person': Object.freeze({
    fields: Object.freeze({
      record: 'record' as const,
      company: 'company' as const,
      account: 'account' as const,
      kind: 'words' as const,
      person: 'record' as const,
      personName: 'words' as const,
      fingerprint: 'words' as const
    }),
    optional: Object.freeze(['fingerprint']),
    calls: ADMIT_PERSON_CALLS,
    outcome: Object.freeze({ state: 'code' as const, ...UPKEEP_OUTCOME })
  }),

  /**
   * Change the record of the employee or vendor (`kind`) under `person` as its next signed version; `clear` names the dates
   * taken off. Nothing changes a month a run has already been raised for.
   */
  'change-person': Object.freeze({
    fields: Object.freeze({
      record: 'record' as const,
      company: 'company' as const,
      account: 'account' as const,
      kind: 'words' as const,
      person: 'record' as const,
      personName: 'words' as const,
      payAmount: 'amount' as const,
      asset: 'token' as const,
      payFrom: 'words' as const,
      classification: 'words' as const,
      classificationFrom: 'words' as const,
      endDate: 'words' as const,
      leavingDate: 'words' as const,
      status: 'words' as const,
      terms: 'words' as const,
      termsAsset: 'token' as const,
      termsAmount: 'amount' as const,
      clear: 'words' as const
    }),
    optional: Object.freeze([
      'payAmount',
      'asset',
      'payFrom',
      'classification',
      'classificationFrom',
      'endDate',
      'leavingDate',
      'status',
      'terms',
      'termsAsset',
      'termsAmount',
      'clear'
    ]),
    calls: CHANGE_PERSON_CALLS,
    outcome: Object.freeze({ state: 'code' as const, ...UPKEEP_OUTCOME })
  }),
  /** File the company's choice of the service its calls go through (`service`: ours, own at `at`, or none). */
  'choose-company-service': Object.freeze({
    fields: Object.freeze({
      record: 'record' as const,
      company: 'company' as const,
      account: 'account' as const,
      service: 'words' as const,
      at: 'words' as const
    }),
    optional: Object.freeze(['at']),
    calls: CHOOSE_COMPANY_SERVICE_CALLS,
    outcome: Object.freeze({
      state: 'code' as const,
      filed: 'count' as const,
      needed: 'count' as const,
      ...UPKEEP_OUTCOME
    })
  }),
  /**
   * Give a read grant from a reader's join `code` at `role`, or take one away from `recipient` (`away`); in force once
   * signers at the seat bar have signed it, and a taking-away changes the company's key.
   */
  'grant-read': Object.freeze({
    fields: Object.freeze({
      record: 'record' as const,
      company: 'company' as const,
      account: 'account' as const,
      recipient: 'seat' as const,
      code: 'words' as const,
      role: 'words' as const,
      away: 'words' as const
    }),
    optional: Object.freeze(['recipient', 'code', 'role', 'away']),
    calls: GRANT_READ_CALLS,
    outcome: Object.freeze({
      state: 'code' as const,
      filed: 'count' as const,
      needed: 'count' as const,
      ...UPKEEP_OUTCOME
    })
  }),
  /** Repair the company's key from this seat when a signer's copy of the newest one does not open; the payout seed is kept. */
  'repair-company-key': Object.freeze({
    fields: Object.freeze({ record: 'record' as const, company: 'company' as const, account: 'account' as const }),
    calls: RECORDS_AND_UPKEEP_CALLS,
    outcome: Object.freeze({ state: 'code' as const, epoch: 'count' as const, ...UPKEEP_OUTCOME })
  }),
  /** Read a company as one of its readers: only the keys the newest read grant wraps to this reader, and nothing is signed. */
  'reader-keys': Object.freeze({
    fields: Object.freeze({ record: 'record' as const, company: 'company' as const, account: 'account' as const }),
    calls: READER_KEYS_CALLS
  }),
  /** Set the company's recovery window to `seconds`, or sign a change to that length still gathering signatures. */
  'set-recovery-window': Object.freeze({
    fields: Object.freeze({
      record: 'record' as const,
      company: 'company' as const,
      account: 'account' as const,
      seconds: 'amount' as const
    }),
    calls: RECORDS_AND_UPKEEP_CALLS,
    outcome: Object.freeze({
      state: 'code' as const,
      signed: 'count' as const,
      needed: 'count' as const,
      ...UPKEEP_OUTCOME
    })
  }),
  ...SEAT_INTENTS
}) satisfies Readonly<Record<string, IntentShape>>;

export type ActIntentName = keyof typeof ACT_INTENTS & string;
