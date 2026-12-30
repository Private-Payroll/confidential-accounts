/**
 * The actions on a company's settings a page may ask a wallet to run: the service its calls go through, where its
 * payments are proved, who may read it, its key and its recovery window. Each is what `ACT_INTENTS` says an action is.
 */
import {
  CHOOSE_COMPANY_SERVICE_CALLS,
  GRANT_READ_CALLS,
  READER_KEYS_CALLS,
  RECORDS_AND_UPKEEP_CALLS
} from './act-intent-calls.js';
import type { IntentShape } from './act-intent-shape.js';
import { UPKEEP_OUTCOME } from './act-outcomes.js';

export const SETTINGS_INTENTS = Object.freeze({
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
  /** File where the company's payments are proved (`prover`): on the device, at its own server (`at`), or at a hosted service (`service`). */
  'choose-company-prover': Object.freeze({
    fields: Object.freeze({
      record: 'record' as const,
      company: 'company' as const,
      account: 'account' as const,
      prover: 'words' as const,
      at: 'words' as const,
      service: 'words' as const
    }),
    optional: Object.freeze(['at', 'service']),
    calls: CHOOSE_COMPANY_SERVICE_CALLS,
    outcome: Object.freeze({ state: 'code' as const, ...UPKEEP_OUTCOME })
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
  })
}) satisfies Readonly<Record<string, IntentShape>>;
