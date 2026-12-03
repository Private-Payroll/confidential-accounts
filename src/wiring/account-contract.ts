/** Which contract an account is read at: its own durable record, or the address a deploy handed over moments ago. */
import type { AddressSource } from '../core/ledger.js';
import type { WiringName } from '../core/provenance.js';
import type { SealedAccount } from '../core/types.js';

/** What the product has recorded about one account's contract. */
export interface RecordedContract {
  readonly address: string | null;
  readonly source: AddressSource | null;
  readonly wiring: WiringName | null;
}

/** What an account's record says of its contract: the address with the two facts that vouch for it. */
export const recordedContractOf = (
  account: Pick<SealedAccount, 'contractAddress' | 'addressSource' | 'wiring'>
): RecordedContract => ({
  address: account.contractAddress ?? null,
  source: account.addressSource ?? null,
  wiring: account.wiring ?? null
});

/**
 * The address to read `accountId`'s contract at, or null when nothing is recorded; never an invented address.
 * @throws when the address was not assigned by a chain, or was recorded by another ledger than `running`.
 */
export function contractForAccount(
  accountId: string,
  recorded: RecordedContract | null,
  running: WiringName
): string | null {
  if (!recorded || recorded.address === null || recorded.address.trim() === '') return null;
  if (recorded.source !== 'chain') {
    throw new Error(
      `account "${accountId}" has a contract address that no chain assigned - it was ` +
        'invented by whatever wrote the record, or the record predates anything that ' +
        'noted where the address came from. An invented address has the same shape as a ' +
        'real one, so asking about it returns "no state" rather than an error, and this ' +
        'company would read as empty instead of as unreadable. The account has to be ' +
        'opened on the chain this deployment talks to before its records can be read ' +
        'back.'
    );
  }

  if (recorded.wiring !== running) {
    throw new Error(
      `account "${accountId}" was recorded by a ${recorded.wiring ?? 'ledger nothing noted'} ` +
        `and this deployment is running the ${running} ledger. A record is read back by ` +
        'the ledger that wrote it; reading this one here would answer about a contract ' +
        'this deployment was never talking to.'
    );
  }

  return recorded.address;
}

/** Holds a deploy's address only until the account's durable record carries it, so two places never answer differently. */
export class ContractBook {
  private readonly justOpened = new Map<string, string>();

  /** @param recorded the product's durable record for an account, read on every look-up. */
  constructor(
    private readonly recorded: (accountId: string) => Promise<RecordedContract | null>,
    private readonly running: WiringName
  ) {}

  /** The address to read this account's contract at, or null: the durable record first, the handover only instead of one. */
  lookUp = async (accountId: string): Promise<string | null> => {
    // A failed read keeps the handover; a refusal drops it, or a record that refuses always would keep an unvouched address.
    const recorded = await this.recorded(accountId);
    let durable: string | null;
    try {
      durable = contractForAccount(accountId, recorded, this.running);
    } catch (e) {
      this.justOpened.delete(accountId);
      throw e;
    }
    if (durable !== null) {
      this.justOpened.delete(accountId);
      return durable;
    }
    return this.justOpened.get(accountId) ?? null;
  };

  /** Called by the ledger the instant a deploy assigns an address, so the product's next look-up can answer. */
  record = async (accountId: string, address: string): Promise<void> => {
    this.justOpened.set(accountId, address);
  };
}

/** The book that reads each account's contract from `store`'s record of it, for a process running `running`. */
export const contractBookOver = (
  store: {
    readonly getAccount: (
      accountId: string
    ) => Promise<Pick<SealedAccount, 'contractAddress' | 'addressSource' | 'wiring'> | null>;
  },
  running: WiringName
): ContractBook =>
  new ContractBook(async (id) => {
    const a = await store.getAccount(id);
    return a ? recordedContractOf(a) : null;
  }, running);
