/** Who holds a company's account, answered by this wallet off the chain with no press. */
import {
  type AccountSeats,
  frozenKeys,
  isHex64,
  isRecord,
  readSeats,
  RecordsKeyRefused,
  wholeAtLeast
} from './answer-reads.js';
import { readCommitteeKey } from './committee-key.js';
import type { AccountAddress, CompanyLabel } from './company-label.js';
import { readAccountAddress, readCompanyLabel } from './company-label.js';
import { usableOrigin } from './origin.js';
import type { HoldersRequest } from './request.js';
import { seatBarOf } from './seat-bar.js';
import { type WalletIndexer, walletIndexerOf } from './unlock.js';

const HEX64 = /^[0-9a-f]{64}$/u;

/** The answer this wallet gives a holders ask. */
export const HOLDERS_ANSWER_SCHEMA = 'midnight-identity/holders-answer/v1';

/**
 * How many approvals the account asks for, as its own state holds them: its threshold, its map of thresholds, and the
 * bar for changing who is seated that `seatBarOf` works out from those. Public chain facts, from one state.
 */
export interface AccountGovernance {
  /** The approvals the account requires, as its own state holds it. */
  readonly approvals: number;
  /** Each vault's own approvals needed, as the account's map of thresholds holds them: every row but the policy bar's. */
  readonly vaultThresholds: readonly { readonly vault: string; readonly threshold: number }[];
  /** The approvals a policy change needs as the account stores them, or null where none is stored and the threshold stands in. */
  readonly policyBar: number | null;
  /** The approvals a change of who is seated needs: `seatBarOf(approvals, policyBar)`. */
  readonly seatBar: number;
}

/** Who holds a company's account as a wallet read it off the chain, with its approvals and every vault it adopted. */
export interface AccountHolders extends AccountSeats, AccountGovernance {
  /** Every vault the account has adopted and not retired, each 64 lower-case hex characters. */
  readonly adoptedVaults: readonly string[];
  /** Every vault the account retired and has not adopted again, which may still hold money; absent from a reader that does not say. */
  readonly retiredVaults?: readonly string[];
  /** The seat the account's deploy seated (its founding signer), read from the state the deploy left; it never changes. */
  readonly founding: string;
  /** The founding signer's own committee key: the only key a directory entry for the founding seat is believed under. */
  readonly foundingCommittee: readonly { readonly tag: string; readonly value: string }[];
}

/**
 * What the account records about payments, as a wallet read it for the entries it asked about, with every open
 * proposal and the record's size from the same state. Public chain facts.
 */
export interface AccountPaymentFacts {
  /** Every pay key epoch's commitment on the chain, oldest first, as 64 lower-case hex characters. */
  readonly payKeyCommitments: readonly string[];
  /** Each epoch's link to the pay key before it, as the account keeps it beside that epoch, oldest first. */
  readonly payKeyLinks: readonly string[];
  /** The pay keys sealed on the chain to the seat the wallet read for, each as lower-case hex; none for no seat. */
  readonly payKeyWraps: readonly string[];
  /** Of the entries asked about, those the account holds, in the order asked. */
  readonly held: readonly string[];
  /** Of the entries asked about, those the account this one replaces holds; none when it replaces none. */
  readonly heldBefore: readonly string[];
  /** Every proposal the account holds open, by its identity: lower-case hexadecimal, each once. */
  readonly openRounds: readonly string[];
  /** How many entries payments left in the account's record, each payment two; a vault change's mark is not one. */
  readonly entries: number;
}

/** What the account holds under one entry of its map of roles, as 64 lower-case hex characters, or null for nothing. */
export interface AccountRoleEntry {
  readonly key: string;
  readonly value: string | null;
}

/** What this wallet hands back for a holders ask. Everything in it is public, and nothing in it is signed. */
export interface HoldersAnswer {
  readonly schema: typeof HOLDERS_ANSWER_SCHEMA;
  /** The requester's origin as this wallet saw it: a convenience for the requester, never an authority. */
  readonly origin: string;
  readonly company: CompanyLabel;
  readonly account: AccountAddress;
  readonly nonce: string;
  readonly at: number;
  readonly holders: AccountHolders;
  /** Present exactly when the ask asked whether the founding seat has sealed. */
  readonly foundingSealed?: boolean;
  /** Present exactly when the ask named entries of the account's map of roles: each one asked, in the order asked. */
  readonly roles?: readonly AccountRoleEntry[];
  /**
   * The indexer this wallet read all of it through, which a page reads the
   * company's vaults through on its own device. Public: two addresses.
   */
  readonly indexer?: WalletIndexer;
}

/**
 * The approvals an account asks for, as an answer carries them, or null for a shape no wallet writes; a seat bar missing
 * or not the one its threshold and policy bar make is refused, never read as no bar.
 */
const readGovernance = (v: Readonly<Record<string, unknown>> | AccountGovernance): AccountGovernance | null => {
  const approvals = v.approvals;
  if (!wholeAtLeast(approvals, 1) || !Array.isArray(v.vaultThresholds)) return null;
  const rows: { vault: string; threshold: number }[] = [];
  const thresholds: readonly unknown[] = v.vaultThresholds;
  for (const row of thresholds) {
    if (!isRecord(row) || !isHex64(row.vault) || !wholeAtLeast(row.threshold, 0)) return null;
    rows.push(Object.freeze({ vault: row.vault, threshold: row.threshold }));
  }
  if (new Set(rows.map((r) => r.vault)).size !== rows.length) return null;
  const bar = v.policyBar;
  let policyBar: number | null = null;
  if (bar !== null) {
    if (!wholeAtLeast(bar, 0)) return null;
    policyBar = bar;
  }
  const seatBar = seatBarOf(approvals, policyBar);
  if (v.seatBar !== seatBar) return null;
  return {
    approvals,
    vaultThresholds: Object.freeze(rows),
    policyBar,
    seatBar
  };
};

/** Who holds an account, with its rules, as an answer carries it, or null for a shape no wallet writes. */
const readHolders = (value: unknown): AccountHolders | null => {
  const seats = readSeats(value);
  const v = value;
  if (seats === null || !isRecord(v) || !wholeAtLeast(v.approvals, 1) || !Array.isArray(v.adoptedVaults)) return null;
  const adoptedVaults: unknown[] = v.adoptedVaults;
  const retiredVaults: unknown = v.retiredVaults === undefined ? [] : v.retiredVaults;
  if (!Array.isArray(retiredVaults)) return null;
  /* A vault is adopted or retired, never both, and each is named once. */
  const vaults: unknown[] = [...adoptedVaults, ...(retiredVaults as unknown[])];
  if (!vaults.every(isHex64) || new Set(vaults).size !== vaults.length) return null;
  const governance = readGovernance(v);
  if (governance === null) return null;
  if (typeof v.founding !== 'string' || !HEX64.test(v.founding)) return null;
  if (!Array.isArray(v.foundingCommittee) || v.foundingCommittee.length === 0) return null;
  const foundingCommittee: { tag: string; value: string }[] = [];
  for (const k of v.foundingCommittee) {
    const key = readCommitteeKey(k);
    if (key === null) return null;
    foundingCommittee.push({ tag: key.tag, value: key.value });
  }
  return Object.freeze({
    ...seats,
    ...governance,
    adoptedVaults: Object.freeze(vaults.slice(0, adoptedVaults.length)),
    ...(v.retiredVaults === undefined ? {} : { retiredVaults: Object.freeze(vaults.slice(adoptedVaults.length)) }),
    founding: v.founding,
    foundingCommittee: Object.freeze(foundingCommittee)
  });
};

/** What an answer says the account holds under its roles: each entry asked, once, in order, or null for any other shape. */
const readRoles = (value: unknown, asked: readonly string[]): readonly AccountRoleEntry[] | null => {
  if (!Array.isArray(value) || value.length !== asked.length) return null;
  const out: AccountRoleEntry[] = [];
  const entries: readonly unknown[] = value;
  for (const [i, entry] of entries.entries()) {
    if (!isRecord(entry) || entry.key !== asked[i]) return null;
    let held: string | null = null;
    if (entry.value !== null) {
      if (!isHex64(entry.value)) return null;
      held = entry.value;
    }
    out.push(Object.freeze({ key: asked[i]!, value: held }));
  }
  return Object.freeze(out);
};

/** Reads a holders ask and answers it from this wallet's own chain read; refuses when the wallet cannot tell who asked. */
export function holdersAnswerFor(
  request: HoldersRequest,
  holders: AccountHolders,
  at: number,
  foundingSealed?: boolean,
  indexer?: WalletIndexer,
  roles?: readonly AccountRoleEntry[]
): HoldersAnswer {
  if (!usableOrigin(request.requester.origin)) {
    throw new RecordsKeyRefused('This wallet could not tell who asked, so nothing has been handed back.');
  }
  if ((request.foundingSealed === undefined) !== (foundingSealed === undefined)) {
    throw new RecordsKeyRefused(
      "This wallet did not read whether the company's founding seat has sealed, so nothing has been handed back."
    );
  }
  if (readGovernance(holders) === null) {
    throw new RecordsKeyRefused(
      'This wallet did not read the approvals the account asks for, so nothing has been handed back.'
    );
  }
  const rolesAsked = request.roles;
  if (
    (rolesAsked === undefined) !== (roles === undefined) ||
    (roles !== undefined && readRoles(roles, rolesAsked!) === null)
  ) {
    throw new RecordsKeyRefused(
      'This wallet did not read the entries of the account the page asked about, so nothing has been handed back.'
    );
  }
  return Object.freeze({
    schema: HOLDERS_ANSWER_SCHEMA,
    origin: request.requester.origin,
    company: request.company,
    account: request.account,
    nonce: request.nonce,
    at,
    holders: Object.freeze({
      committee: frozenKeys(holders.committee),
      threshold: holders.threshold,
      seats: Object.freeze([...holders.seats]),
      approvals: holders.approvals,
      vaultThresholds: Object.freeze(
        holders.vaultThresholds.map((r) => Object.freeze({ vault: r.vault, threshold: r.threshold }))
      ),
      policyBar: holders.policyBar,
      seatBar: holders.seatBar,
      adoptedVaults: Object.freeze([...holders.adoptedVaults]),
      ...(holders.retiredVaults === undefined ? {} : { retiredVaults: Object.freeze([...holders.retiredVaults]) }),
      founding: holders.founding,
      foundingCommittee: frozenKeys(holders.foundingCommittee)
    }),
    ...(foundingSealed === undefined ? {} : { foundingSealed }),
    ...(roles === undefined ? {} : { roles: readRoles(roles, rolesAsked!)! }),
    ...(indexer === undefined || walletIndexerOf(indexer) === null ? {} : { indexer: walletIndexerOf(indexer)! })
  });
}

/** Who holds an account, as the page read the wallet's answer: with the account the wallet read, which is the one asked about. */
export interface AccountHoldersRead extends AccountHolders {
  readonly account: AccountAddress;
}

export type HoldersRead =
  | {
      readonly ok: true;
      readonly holders: AccountHoldersRead;
      readonly at: number;
      /** Whether the founding seat's sealing key and its wrap of the pay key are on the account, when the page asked. */
      readonly foundingSealed?: boolean;
      /** What the account holds under each entry of its map of roles the page asked about, in the order asked. */
      readonly roles?: readonly AccountRoleEntry[];
      /** The indexer the wallet said it read through, or null when it said none. */
      readonly indexer: WalletIndexer | null;
    }
  | {
      readonly ok: false;
      readonly code: 'not-an-answer' | 'origin-mismatch' | 'nonce-mismatch' | 'other-company';
      readonly says: string;
    };

/**
 * Reads a holders answer on the page against the page's own expectations; nothing in it is signed, so it is worth what
 * the person's own wallet over this page's own channel is worth.
 */
export function readHoldersAnswer(
  message: unknown,
  expecting: {
    readonly atOrigin: string;
    readonly expectingNonce: string;
    readonly company: CompanyLabel;
    readonly account: AccountAddress;
    /** Present when the page asked whether the founding seat has sealed. */
    readonly foundingSealed?: true;
    /** The entries of the account's map of roles the page asked about, when it asked. */
    readonly roles?: readonly string[];
  }
): HoldersRead {
  const body = message;
  if (!isRecord(body) || body.schema !== HOLDERS_ANSWER_SCHEMA) {
    return { ok: false, code: 'not-an-answer', says: 'that is not an answer saying who holds the company.' };
  }
  if (body.origin !== expecting.atOrigin) {
    return {
      ok: false,
      code: 'origin-mismatch',
      says: `this was read for ${String(body.origin)} and arrived at ${expecting.atOrigin}. It is refused.`
    };
  }
  if (body.nonce !== expecting.expectingNonce) {
    return { ok: false, code: 'nonce-mismatch', says: 'this answers a different request from the one that was sent.' };
  }
  if (readCompanyLabel(body.company) !== expecting.company || readAccountAddress(body.account) !== expecting.account) {
    return {
      ok: false,
      code: 'other-company',
      says: 'this says who holds a different company from the one asked about. It is refused.'
    };
  }
  const holders = readHolders(body.holders);
  if (holders === null || typeof body.at !== 'number' || !Number.isSafeInteger(body.at)) {
    return { ok: false, code: 'not-an-answer', says: 'that is not an answer saying who holds the company.' };
  }
  const sealed = body.foundingSealed;
  if (expecting.foundingSealed === undefined ? sealed !== undefined : typeof sealed !== 'boolean') {
    return {
      ok: false,
      code: 'not-an-answer',
      says: 'that answer does not say plainly whether the founding seat has sealed, and only when the page asked.'
    };
  }
  let roles: readonly AccountRoleEntry[] | undefined;
  if (expecting.roles === undefined) {
    if (body.roles !== undefined) {
      return {
        ok: false,
        code: 'not-an-answer',
        says: 'that answer says what the account holds under its roles when nobody asked.'
      };
    }
  } else {
    const read = readRoles(body.roles, expecting.roles);
    if (read === null) {
      return {
        ok: false,
        code: 'not-an-answer',
        says: 'that answer does not say what the account holds under each of the entries asked about.'
      };
    }
    roles = read;
  }
  return {
    ok: true,
    holders: Object.freeze({ ...holders, account: expecting.account }),
    at: body.at,
    ...(typeof sealed === 'boolean' ? { foundingSealed: sealed } : {}),
    ...(roles === undefined ? {} : { roles }),
    indexer: walletIndexerOf(body.indexer)
  };
}
