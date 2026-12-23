/** The one answer, for every door, to whether money may go into a vault. */
import { bare } from 'vaults-core/midnight/account-deploy.js';

/**
 * What a door must have read before it answers whether money goes into a vault: the chain as it is now, but for the
 * record of each contract's creation. No committee is among them: who holds a contract's rules never stops money.
 */
export interface FundingFacts {
  /** What a refusal calls this vault to the person reading it. */
  readonly label: string;
  /** What the door is refusing, in its own words, which opens every sentence: `no money goes into vault 'x'`. */
  readonly what: string;
  /** Whether the chain answered for the vault's state. Who holds its rules is never asked. */
  readonly vault: ContractAnswer;
  /** The reading of the vault's circuits against this build's; `null` when they are this build's. */
  readonly vaultCircuits: string | null;
  /** The account the vault's ledger is pinned to, or `null` when the vault's state could not be read as a vault's. */
  readonly pinnedAccount: string | null;
  /** Whether the vault's ledger shows it started: a secret its account approved, every signer's sealed copy on the chain. */
  readonly started: boolean;
  /** Whether the chain answered for the state of the account that vault pays out on. Who holds its rules is never asked. */
  readonly account: ContractAnswer;
  /** The reading of that account's circuits against this build's. */
  readonly accountCircuits: string | null;
  /** The account this vault must be pinned to for its money to be the company's. */
  readonly companyAccount: string;
  /**
   * Whether this service's own record holds each contract as born held, read at its deploy; `null` at a door that keeps
   * no such record, and then nothing is funded. Never inferred from the chain, where a stranger could deploy one.
   */
  readonly bornHeld: { readonly vault: boolean; readonly account: boolean } | null;
}

/** Whether the chain answered for a contract's state: `absent` when it holds nothing there, `unreachable` when it could not be asked. */
export type ContractAnswer =
  { readonly state: 'answered' } | { readonly state: 'absent' | 'unreachable'; readonly why: string };

/** Why no money goes in, and what kind of thing is in the way. */
export interface FundingRefusal {
  readonly why: string;
  /** Always false: no refusal here is about who holds a contract, so none is resolved by a handover. */
  readonly heldByOthers: boolean;
  /** Set when the thing in the way is the account rather than the vault. */
  readonly accountNotReady?: 'not-handed-over' | 'not-vouched' | 'unknown';
  /** Set when the vault is the company's in every other way and its start is missing; creating it again finishes it. */
  readonly notStarted?: true;
}

/** Why a contract the chain did not answer for is not funded, or null when it answered. */
const unansweredRefusal = (read: ContractAnswer, what: string, refusing: string): string | null =>
  read.state === 'answered'
    ? null
    : `${refusing}: the chain could not be asked about ${what} (${read.why}). Nothing was sent; try again when the chain answers.`;

/**
 * Born held by the company's committee, as this service's own record says: a contract held by another key first could
 * have swapped a circuit, rewritten its state and put the circuit back, and only the record tells the two apart.
 */
const bornHeldRefusal = (inTheRecord: boolean | null, what: string, refusing: string): string | null => {
  if (inTheRecord === true) return null;
  return inTheRecord === null
    ? `${refusing}: this tool keeps no record of how ${what} were created, and money goes only into a vault and an ` +
        "account this service read at their creation as held by the company's committee. Nothing was sent."
    : `${refusing}: ${what} were not read by this service at their creation as held by the company's committee ` +
        'from their first transaction, so what they accepted before the committee held them cannot be vouched for. ' +
        'Nothing was sent.';
};

/**
 * The one answer to whether money may go into a vault, which every door asks: the vault answered for, born held, on
 * this build's circuits, pinned to the company's account and started; then the account answered for, born held, on this build's.
 */
export function refusalToPutMoneyIn(facts: FundingFacts): FundingRefusal | null {
  return asFarAsTheVault(facts) ?? andTheAccount(facts);
}

/** The conditions about the vault alone; a door carrying money always asks `refusalToPutMoneyIn` instead. */
export function asFarAsTheVault(facts: FundingFacts): FundingRefusal | null {
  return vaultIsTheCompanys(facts) ?? notStartedRefusal(facts);
}

/**
 * The vault is the company's: answered for, born held, on this build's circuits and pinned to this company's account.
 * Separate because a vault's start is raised only once it is true.
 */
export function vaultIsTheCompanys(facts: FundingFacts): FundingRefusal | null {
  const vaultRules = `the rules of vault '${facts.label}'`;
  const unanswered = unansweredRefusal(facts.vault, vaultRules, facts.what);
  if (unanswered !== null) return { why: unanswered, heldByOthers: false };

  const born = bornHeldRefusal(facts.bornHeld === null ? null : facts.bornHeld.vault, vaultRules, facts.what);
  if (born !== null) return { why: born, heldByOthers: false };

  if (facts.vaultCircuits !== null) return { why: facts.vaultCircuits, heldByOthers: false };

  if (facts.pinnedAccount === null) {
    return {
      why: `${facts.what}: its state on the chain cannot be read as a vault's. Nothing was sent.`,
      heldByOthers: false
    };
  }
  if (bare(facts.pinnedAccount) !== bare(facts.companyAccount)) {
    return {
      why:
        `${facts.what}: it is pinned to an account other than the company's, so money in it would be paid ` +
        "out on somebody else's approvals. Nothing was sent.",
      heldByOthers: false
    };
  }
  return null;
}

/** The vault is started. */
function notStartedRefusal(facts: FundingFacts): FundingRefusal | null {
  if (facts.started) return null;
  return {
    why:
      `${facts.what}: the company's account has not yet adopted it and approved its first secret, with every ` +
      "signer's sealed copy of that secret on the chain, and the vault itself takes no money until then. " +
      'Nothing was sent.',
    heldByOthers: false,
    notStarted: true
  };
}

/** The account every vault pays out on: answered for, born held and on this build's circuits; `unknown` when unasked. */
function andTheAccount(facts: FundingFacts): FundingRefusal | null {
  const accountRules = "the rules of this company's account, which every vault pays out on,";
  const unanswered = unansweredRefusal(facts.account, accountRules, facts.what);
  if (unanswered !== null) return { why: unanswered, heldByOthers: false, accountNotReady: 'unknown' };
  const accountBorn = bornHeldRefusal(
    facts.bornHeld === null ? null : facts.bornHeld.account,
    accountRules,
    facts.what
  );
  if (accountBorn !== null) return { why: accountBorn, heldByOthers: false, accountNotReady: 'not-vouched' };
  if (facts.accountCircuits !== null) {
    return { why: facts.accountCircuits, heldByOthers: false, accountNotReady: 'not-vouched' };
  }
  return null;
}
