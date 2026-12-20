/**
 * The actions a page may ask a wallet to run whole, by name: each field is an id, an amount or the page's own words, never
 * bytes the page built, and an action or field not named here is refused before anything is shown.
 */

/** What one field of an action may be; `words` is the page's own text, shown as the page's and never read as fact. */
export type IntentFieldKind =
  'company' | 'account' | 'vault' | 'seat' | 'amount' | 'token' | 'record' | 'words' | 'join-code';

/**
 * A call to the service an action may ask the page to make for it, `:name` standing for one path segment; `sends` and
 * `sendsWith: 'tx'` mark a call that hands a transaction to the chain. Every answer is checked before it is relied on.
 */
export interface CallRoute {
  readonly method: 'GET' | 'PUT' | 'POST';
  readonly path: string;
  readonly sends?: boolean;
  /** A call to it sends only when its body carries a transaction under this name. */
  readonly sendsWith?: 'tx';
  /**
   * A POST that only reads: the service answers it and keeps nothing of it. Every other call that is not a GET writes,
   * and the wallet counts it as something that left it.
   */
  readonly reads?: true;
  /** The only query parameters a call to it may carry, each once with a plain value; none unless named. */
  readonly query?: readonly string[];
}

/**
 * What one part of an action's outcome may be: sixty-four hex characters (a vault's address, or a transaction the chain
 * names), a whole number, a short code, or the name of one of the company's records (a run or a proposal it raised).
 */
export type OutcomeKind = 'vault' | 'count' | 'code' | 'record';

/** The fields one action takes (each required unless `optional`), and the only relays and calls the page may make for it. */
export interface IntentShape {
  readonly fields: Readonly<Record<string, IntentFieldKind>>;
  /** The fields an ask may leave out; every other field is required. */
  readonly optional?: readonly string[];
  readonly relays?: readonly string[];
  /** The service calls the page makes for this action; any other is refused by both sides. */
  readonly calls?: readonly CallRoute[];
  /** What the action's end may tell the page besides its counts, all of it public: the only parts it may carry. */
  readonly outcome?: Readonly<Record<string, OutcomeKind>>;
}

const SEGMENT = /^[A-Za-z0-9._~-]{1,128}$/u;

/**
 * The route of `shape` a call matches, or null: same method, same path segment by segment, each `:name` one plain segment;
 * encoded, empty or dot segments, and a query the route does not name, match nothing.
 */
/** Whether `shape` lists `route` itself: the same method and the same path, as written in its list. */
export const listsRoute = (shape: IntentShape, route: Pick<CallRoute, 'method' | 'path'>): boolean =>
  (shape.calls ?? []).some((c) => c.method === route.method && c.path === route.path);

export function routeOf(shape: IntentShape, method: string, path: string): CallRoute | null {
  if (typeof path !== 'string' || path.length > 512 || !path.startsWith('/api/')) return null;
  const [bare, query, more] = path.split('?');
  if (more !== undefined) return null;
  const parts = bare!.split('/').slice(1);
  if (parts.some((p) => !SEGMENT.test(p) || p === '.' || p === '..')) return null;
  const asked = query === undefined ? [] : query.split('&').map((q) => q.split('='));
  if (asked.some((q) => q.length !== 2 || !/^[a-z]{1,16}$/u.test(q[0]!) || !SEGMENT.test(q[1]!))) return null;
  const names = asked.map((q) => q[0]!);
  if (new Set(names).size !== names.length) return null;
  for (const route of shape.calls ?? []) {
    if (route.method !== method) continue;
    const want = route.path.split('/').slice(1);
    if (want.length !== parts.length) continue;
    if (!names.every((n) => (route.query ?? []).includes(n))) continue;
    if (want.every((w, i) => (w.startsWith(':') ? true : w === parts[i]))) return route;
  }
  return null;
}

/**
 * Whether one call to `route` with `body` hands a transaction to the chain, by the one rule wallet and page count sends
 * by; a body that does not read as JSON counts as a send, since it cannot be shown to carry nothing.
 */
export function sendsIn(route: CallRoute, body: string | undefined): boolean {
  if (route.sends !== true) return false;
  if (route.sendsWith === undefined) return true;
  if (body === undefined) return false;
  try {
    const read: unknown = JSON.parse(body);
    const carried: unknown = read === null || typeof read !== 'object' ? undefined : Reflect.get(read, route.sendsWith);
    return typeof carried === 'string' && carried.length > 0;
  } catch {
    return true;
  }
}

import {
  ADMIT_PERSON_CALLS,
  APPROVE_PROPOSAL_CALLS,
  CHANGE_PERSON_CALLS,
  CHANGE_THRESHOLD_CALLS,
  CHOOSE_COMPANY_SERVICE_CALLS,
  CREATE_VAULT_CALLS,
  FEE_SPONSORED,
  FEE_SPONSORED_DONE,
  FINISH_COMPANY_CALLS,
  FINISH_COMPANY_RELAYS,
  GRANT_READ_CALLS,
  ONE_OFF_PAYMENT_CALLS,
  PAY_RUN_CALLS,
  PRIVATE_DEPOSIT_CALLS,
  RAISE_RUN_CALLS,
  READER_KEYS_CALLS,
  RECORDS_AND_UPKEEP_CALLS,
  RETIRE_VAULT_CALLS,
  ROTATE_VAULT_SECRETS_CALLS,
  SERVICE_CHOICE_READS,
  SET_POLICY_CALLS,
  WITHDRAW_PROPOSAL_CALLS
} from './act-intent-calls.js';

export { FEE_SPONSORED, FEE_SPONSORED_DONE, FINISH_COMPANY_RELAYS, SERVICE_CHOICE_READS };

import { SEAT_INTENTS } from './act-intents-seats.js';
import { UPKEEP_OUTCOME, VAULTS_CHANGED_OUTCOME } from './act-outcomes.js';

/** Every action a wallet runs, by name. */
export const ACT_INTENTS = Object.freeze({
  /**
   * Finish creating the company this wallet drew the label for: its account sent and finished, its pay-record key's
   * proposal written down in the company's records, raised, and the key committed and sealed.
   */
  'finish-company': Object.freeze({
    fields: Object.freeze({ company: 'company' as const }),
    relays: FINISH_COMPANY_RELAYS,
    calls: FINISH_COMPANY_CALLS
  }),
  /** Give this seat's vault keys to the company: its directory entry and its vault keys offered and folded. */
  'give-vault-keys': Object.freeze({
    fields: Object.freeze({ record: 'record' as const, company: 'company' as const, account: 'account' as const }),
    calls: RECORDS_AND_UPKEEP_CALLS,
    outcome: UPKEEP_OUTCOME
  }),
  /**
   * Create a vault, or carry on setting one up (`vault`); `title`, `about` and `readers` are the page's words. With
   * `retired`, the vault is adopted again under the proposal its retire carried out.
   */
  'create-vault': Object.freeze({
    fields: Object.freeze({
      record: 'record' as const,
      company: 'company' as const,
      account: 'account' as const,
      vault: 'vault' as const,
      title: 'words' as const,
      about: 'words' as const,
      readers: 'words' as const,
      retired: 'record' as const
    }),
    optional: Object.freeze(['vault', 'title', 'about', 'readers', 'retired']),
    calls: CREATE_VAULT_CALLS,
    outcome: Object.freeze({
      vault: 'vault' as const,
      round: 'code' as const,
      approvals: 'count' as const,
      needed: 'count' as const,
      said: 'code' as const,
      stopped: 'code' as const,
      ...UPKEEP_OUTCOME
    })
  }),
  /** Put `amount` of the private token `token` into `vault`: built, proved and paid in the wallet, sent through the page. */
  'private-deposit': Object.freeze({
    fields: Object.freeze({
      record: 'record' as const,
      company: 'company' as const,
      account: 'account' as const,
      vault: 'vault' as const,
      token: 'token' as const,
      amount: 'amount' as const
    }),
    calls: PRIVATE_DEPOSIT_CALLS,
    outcome: Object.freeze({
      vault: 'vault' as const,
      state: 'code' as const,
      created: 'vault' as const,
      ...UPKEEP_OUTCOME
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
      token: 'token' as const,
      amount: 'amount' as const,
      payee: 'words' as const,
      payeeName: 'words' as const,
      reason: 'words' as const,
      proposal: 'record' as const,
      vendor: 'record' as const
    }),
    optional: Object.freeze(['vault', 'token', 'amount', 'payee', 'payeeName', 'reason', 'proposal', 'vendor']),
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
  /** Retire `vault` from the company's account, whatever it holds, raising or carrying on the retire. */
  'retire-vault': Object.freeze({
    fields: Object.freeze({
      record: 'record' as const,
      company: 'company' as const,
      account: 'account' as const,
      vault: 'vault' as const
    }),
    optional: Object.freeze([]),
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
      vault: 'vault' as const
    }),
    optional: Object.freeze(['vault']),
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
      token: 'token' as const,
      periodLimit: 'amount' as const,
      periodStart: 'amount' as const,
      periodLength: 'amount' as const,
      bands: 'words' as const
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
      token: 'token' as const,
      form: 'words' as const,
      payees: 'amount' as const,
      total: 'amount' as const,
      opensAt: 'amount' as const,
      closesAt: 'amount' as const,
      indices: 'words' as const,
      proposal: 'record' as const
    }),
    optional: Object.freeze(['run', 'list', 'payees', 'total', 'opensAt', 'closesAt', 'indices', 'proposal']),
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
      token: 'token' as const,
      form: 'words' as const,
      payees: 'amount' as const,
      total: 'amount' as const
    }),
    optional: Object.freeze(['run', 'list']),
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
   * from its file's parts; the person's own wallet pays each call's fee, so the page is asked for no call or relay.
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
    calls: Object.freeze([]) as readonly CallRoute[],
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
      vault: 'vault' as const
    }),
    optional: Object.freeze(['vault']),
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
