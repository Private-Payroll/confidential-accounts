import type { Hex } from 'vaults-core/core/crypto.js';
import type { ReaderRefusalCode } from 'vaults-core/midnight/secret-readers.js';

/** A vault that is not one its company's account adopted as the chain shows it. Nothing is set up, put in or paid from it. */
export class VaultNotTheCompanys extends Error {
  readonly nothingWasSent = true as const;
  /**
   * `'not-adopted'`: not among the vaults the wallet read the account as adopting; `'retired'`: that, and the vault says it
   * was retired. `'wallet-silent'`: nobody said who holds the company. `'other'`: not set up as the company's.
   */
  constructor(
    readonly vault: Hex,
    why: string,
    readonly kind: 'not-adopted' | 'retired' | 'wallet-silent' | 'other' = 'other'
  ) {
    super(`${why} Nothing was sent.`);
    this.name = 'VaultNotTheCompanys';
  }
}

/** The vault could not be read on this device, and the service is not asked in its place. Nothing was sent. */
export class VaultNotReadHere extends Error {
  readonly nothingWasSent = true as const;
  constructor(
    readonly vault: Hex,
    why: string,
    options?: ErrorOptions
  ) {
    super(`${why} The company's service is not asked in its place. Nothing was sent.`, options);
    this.name = 'VaultNotReadHere';
  }
}

/** Which contract's circuit is not this app's, the circuit when one is named, and why. */
export interface CircuitNotThisBuilds {
  readonly contract: 'vault' | 'account';
  readonly circuit: string | null;
  readonly why: string;
}

/** Where the press ended: the vault started, or a round of its start waiting for other signers' approvals. */
export type VaultCreated = (
  | { readonly vault: Hex; readonly state: 'started' }
  | {
      readonly vault: Hex;
      readonly state: 'awaiting-approvals';
      /** Which round waits, its identity, and how many approvals it has and needs. */
      readonly awaiting: {
        readonly round: 'adoption' | 'first-secret';
        readonly proposal: Hex;
        readonly approvals: number;
        readonly needed: number;
      };
    }
) & {
  /** What this press could not leave in the company's records, a sentence each: its name and description, or a setup
   * proposal the chain holds that was not written down. The start reads none of them, so it carries on. */
  readonly said?: readonly string[];
  /** The kind of each thing in `said`, once each, in order: what a page words in its own language. */
  readonly saidCodes?: readonly SaidCode[];
};

/** The kinds of thing a press can leave unsaid in the company's records and still carry on. */
export const SAID = {
  proposalNotWrittenDown: 'proposal-not-written-down',
  nameNotFiled: 'vault-name-not-filed',
  nameGivenBefore: 'vault-name-given-before',
  notListed: 'vault-not-listed',
  carriedOn: 'earlier-vault-carried-on'
} as const;
export type SaidCode = (typeof SAID)[keyof typeof SAID];

/** Why no vault was built, before anything was sent: what a page words, with what resolves each. */
export const NOT_BUILT = {
  seatUnknown: 'seat-unknown',
  seatNotBelieved: 'seat-not-believed',
  seatMayNotRaise: 'seat-may-not-raise',
  committeeUnread: 'committee-unread',
  committeeNotInstallable: 'committee-not-installable',
  pageOutOfDate: 'page-out-of-date',
  notKeptHere: 'not-kept-here',
  madeElsewhere: 'made-elsewhere',
  neverLanded: 'never-landed'
} as const;
export type NotBuiltCode = (typeof NOT_BUILT)[keyof typeof NOT_BUILT];

/** No vault was built and nothing was sent, for a press refused before building: its `code` is the kind of refusal. */
export class VaultNotBuilt extends Error {
  constructor(
    readonly code: NotBuiltCode,
    why: string
  ) {
    super(why);
    this.name = 'VaultNotBuilt';
  }
}

/**
 * **THE KINDS OF STOP A START CAN MAKE BESIDE THE CHECK OF WHO ITS SECRET IS SEALED TO.**
 * `walletNotAnswered` is the wallet's own ask for the first secret failing.
 */
export const START_STOP = {
  adoptionStale: 'adoption-stale',
  tooFewApprovers: 'too-few-approvers',
  anotherSecret: 'another-secret',
  readersCannotOpen: 'readers-cannot-open',
  readBackOnly: 'read-back-only',
  walletNotAnswered: 'wallet-not-answered',
  leftUnfinished: 'left-unfinished',
  othersNotRead: 'others-not-read'
} as const;
export type StartStopCode = ReaderRefusalCode | (typeof START_STOP)[keyof typeof START_STOP];

/** Which read on this device a start stopped at: the chain at one block, or where the start stands on it. Pressing again
 * can clear either; the stop names the read, never what was read. */
export const START_READ_STOP = { chainUnread: 'chain-unread', standingUnread: 'standing-unread' } as const;
export type StartReadStopCode = (typeof START_READ_STOP)[keyof typeof START_READ_STOP];

/** A vault of the company is not finished and another was asked for: nothing is made until the person says which. */
export class VaultLeftUnfinished extends Error {
  readonly nothingWasSent = true as const;
  readonly stoppedAt = START_STOP.leftUnfinished;
  /** Those with a name, as a person tells one from another. */
  readonly names: readonly string[];
  constructor(
    readonly vault: Hex,
    /** The name it was given, or null. */
    readonly called: string | null,
    /** Every other vault of the company not finished, by its name, or null for one with none. */
    readonly also: readonly (string | null)[] = [],
    alsoAt: readonly Hex[] = []
  ) {
    const all = [{ at: vault, name: called }, ...also.map((name, i) => ({ at: alsoAt[i], name }))];
    /* Two of one name are told apart by how their addresses end, which is all that differs to a person. */
    const names = all.flatMap(({ at, name }) => {
      if (name === null) return [];
      const alone = at === undefined || all.filter((v) => v.name === name).length === 1;
      return [alone ? `"${name}"` : `"${name}" (its address ends in ${at.slice(-6)})`];
    });
    const unnamed = Array.from({ length: all.length - names.length }, () => 'one without a name');
    const named = [...names, ...unnamed].join(', ');
    super(
      `Your company has ${also.length === 0 ? 'a vault' : 'vaults'} not finished: ${named}. ` +
        'Finish setting it up, or make the new one as well. Nothing was sent.'
    );
    this.name = 'VaultLeftUnfinished';
    this.names = names;
  }
}

/** Whether another vault of the company waits could not be told: nothing is made until the person says to go on without it. */
export class VaultsNotLookedAt extends Error {
  readonly nothingWasSent = true as const;
  readonly stoppedAt = START_STOP.othersNotRead;
  constructor(
    /** The company's account: what the person names to go on without the look. */
    readonly account: Hex,
    readonly why: string
  ) {
    super(
      `this wallet could not tell whether your company has a vault that is not finished (${why.replace(/\.$/u, '')}). ` +
        'If it has one, a new vault is made beside it, and that one stays unused until somebody finishes it. Nothing was sent.'
    );
    this.name = 'VaultsNotLookedAt';
  }
}

/** Said once the adoption a removal outran has been closed on the chain: the vault's setter raises it again. */
export const ADOPTION_CLOSED =
  'a signer was removed or replaced after its adoption was raised, so the chain would never carry that adoption out. ' +
  'This device closed it on the chain. Whoever sets the vault up raises it again.';

/** The vault was sent and its start is not finished: this app puts no money into it until it is, and running
 * `createCompanyVault` again carries on from what the chain shows. */
export class VaultStartOwed extends Error {
  /**
   * When the start stopped for a reason of its own: what kind of thing stopped it; or, as a `START_READ_STOP`, which
   * read on this device failed. Absent where pressing again is all that is left and no read is to name.
   */
  readonly stoppedAt?: StartStopCode | StartReadStopCode;
  /** Why it stopped, as a sentence, without the words about finishing the vault's setup around it. */
  readonly why: string;
  constructor(
    readonly vault: Hex,
    why: string,
    stoppedAt?: StartStopCode | StartReadStopCode
  ) {
    super(
      `Setting up this vault did not finish: ${why} ` +
        'This app puts no money into it until it is set up. Finish setting it up to carry on.'
    );
    this.name = 'VaultStartOwed';
    this.why = why;
    if (stoppedAt !== undefined) this.stoppedAt = stoppedAt;
  }
}

/** A change of this vault's secret is open already, or its raise may still land: that one is approved, and no second raised. */
export class AnotherSecretOpen extends VaultStartOwed {}
