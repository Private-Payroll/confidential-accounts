/** What one action is for the wallet that runs it. */
import type { Identity, Secret } from 'midnight-identity/keys/derivation';
import type { ActEnded, StepAt } from 'midnight-identity/profile/channel';
import type { ReadKeysReleased } from 'midnight-identity/profile/read-keys-release';
import type { ActIntent } from 'midnight-identity/profile/request';
import type { MoreMessages } from 'vaults-ui';
import type { Keyring } from 'vaults-web-shared/keyring-blob.js';
import type {
  CreationRecordSource,
  FeeSource,
  InvitationSource,
  SuperAdminChangeSource
} from 'vaults-web-shared/service-asks.js';

import type { HeldKeyring } from '../keyring/held-keyring.js';
import type { SeatsLookedFor } from '../keyring/seat-never-taken.js';
import type * as InItsOwnWordsModule from './in-its-own-words.js';
import type { CompanyReadAgain, StepViews, StraightDoor, ViewFor } from './step-views.js';

/* What one action is for the wallet that runs it: what the window shows before the passkey, what is checked after it, and its steps.
 * A step sends its own transactions. A step that needs to know what landed reads the chain. */

/** Words on a screen: a key into the wallet's language files, and what goes into it. */
export interface Words {
  readonly key: string;
  readonly values?: Readonly<Record<string, string | number>>;
}

/**
 * One line shown before the passkey, and whose words it is: `wallet` for what this wallet read itself, `page` for what
 * only the page says, `action` for the action's own account of what it will do or check, which is neither.
 */
export interface ShownLine extends Words {
  readonly from: 'wallet' | 'page' | 'action';
}

/** The wallet once the passkey has opened it. Held only while the action runs. */
export interface Held {
  readonly identity: Identity;
  readonly secret: Secret;
  /** This wallet's own record of the labels it drew for companies, when the screen running the action has it. */
  readonly wallet?: WalletRecord;
  /** The account the person chose in the window, which an action that pays pays from; absent when the screen gives none. */
  readonly account?: number;
}

/** This wallet's own record of a company, kept in its own storage and never read from the page; the account a company is pinned to is read only through `company-pin.ts`. */
export interface WalletRecord {
  /** Whether this wallet released a key for `label` before the company had any account: it drew the label. */
  drewTheLabel(label: string): boolean;
}

/**
 * A step found that what it acts on is not what this wallet can stand behind: the action stops with `words` on the window.
 * `code`, when given, is a short code of lower-case words that the stop carries to the page with the words' key and never their values.
 */
export class StepRefused extends Error {
  readonly words: Words;
  readonly code?: string;
  constructor(words: Words, code?: string, options?: ErrorOptions) {
    super(`the step refused: ${words.key}`, options);
    this.name = 'StepRefused';
    this.words = words;
    if (code !== undefined) this.code = code;
  }
}

/**
 * An error's class name as a refusal's code, in lower-case words joined by hyphens, or `error` for a name that makes none;
 * its message is never read, so no secret, key, address or amount reaches the page through it.
 */
export const codeOfError = (e: unknown): string => {
  const name = String(
    (typeof e === 'object' || typeof e === 'function') && e !== null && 'name' in e ? (e.name ?? '') : ''
  );
  const code = name.replace(/([a-z0-9])([A-Z])/gu, '$1-$2').toLowerCase();
  return /^[a-z]+(?:-[a-z]+){0,7}$/u.test(code) ? code : 'error';
};

/**
 * The person's saved keys for a step that reads or changes them: `open` opens the sealed copy the page handed in once, and `keep` seals a change one write on and hands it to the page.
 * @throws ActionStopped (`keys-did-not-open`, `older-keys`, `keep-refused`, `no-keep-answer`); a change that drops or alters a seat already held fails the step.
 */
export interface ActKeyring {
  open(): HeldKeyring;
  keep(change: (current: Keyring) => Keyring): Promise<void>;
  /** Waits until this device has noted the copy it opened: for a step that sends by a door of its own. @throws ActionStopped */
  noted?(): Promise<void>;
  /** Names the seats that were never taken and can no longer be, as `reads` shows them, for the run to let go of last of all. Absent, every seat stays. */
  letSeatsGo?(reads: SeatsLookedFor): void;
}

/**
 * What a step is given: the action, the opened wallet, where it is, how to hand a transaction over, its one view of a company and the asks made before there is one, and the saved keys.
 * A step taken up again works out what is done from the chain, never from an earlier run's counts: a transaction that was sent and not yet seen may still land.
 */
export interface StepContext {
  readonly intent: ActIntent;
  /** The page that asked, as the channel saw it: what a key this wallet derives for a company is asked for by. */
  readonly asker: { readonly origin: string; readonly name: string; readonly rdns: string };
  /** The site's name for the person the page is signed in as, when the ask carried their saved keys; null otherwise. */
  readonly person: string | null;
  /** The opened wallet. Reading it after the action has ended throws: a step still running then is cut off. */
  readonly held: Held;
  readonly at: StepAt;
  /** Aborted when the person presses Stop or the action runs out of time. A step stops building when it is. */
  readonly signal: AbortSignal;
  /** Milliseconds the action has left to run. Absent, the step is under no limit it can read. */
  timeLeft?(): number;
  /**
   * The step's one view of a company, built by the runner over its calls: the step names the company, the doors it reads who holds it through and how it reads which records the anchor holds.
   * Everything the step reads of the company is read once through it and every write is checked first; it ends with the step.
   */
  readonly viewFor: ViewFor;
  /** The invitations the step asks about before it is one of the company's members, with no view and no check of the company first: their offers, acceptances, seats and the company's directory. */
  readonly invitations: InvitationSource;
  /**
   * Says, before the step sends it, that the first of `sends` to go moves who holds the company, and how (`move`), so the views expect exactly that move and the step's next write is not refused as another signer's change.
   * Each send is named exactly, by the circuit and the contract of the call the wallet sends. A send that goes nowhere drops the move.
   */
  readonly movesWhoHolds: StepViews['movesWhoHolds'];
  /**
   * The runner's one door for a transaction this wallet sends itself, into a vault (`into`, every vault it deposits into) or not: the views read the company again first and after `door.ready()`, and `door.handedOver()` counts it handed over.
   * `calls` names every chain call it carries, in order, for the moves the step declared; a deposit goes only into a vault the account adopts as read and as those calls move it, and another signer's change throws before anything is sent.
   */
  sendStraight<T>(
    send: (door: StraightDoor) => Promise<T>,
    into?: readonly { readonly vault: string }[],
    calls?: readonly { readonly circuit: string; readonly contract: string }[],
    readAgain?: CompanyReadAgain
  ): Promise<T>;
  /** Says, once the step has read the person's seat, whether proposing counts as this seat's approval, so the window can say it does. */
  proposingApproves?(approves: boolean): void;
  /** Says what the step is doing now, one stage at a time, shown beside it while it runs; null for nothing to say. */
  doing?(stage: StepStage | null): void;
  /** Says that this wallet itself handed one transaction to the chain or to the company's own service without the page, which cannot see it; it counts as handed over and not confirmed when the action stops, and closes `confirm`. */
  sentByTheWallet(): void;
  /** Adds to what the action's end tells the page: only the parts the action's entry lists, all of them public. */
  tell(outcome: Readonly<Record<string, string | number>>): void;
  /** Hands the page, at the end of an action that ends done, the read keys a reader's grant in force wraps to it, for the action's one company; only the `reader-keys` action's end carries them, and a later call replaces an earlier one. */
  releaseReadKeys(keys: ReadKeysReleased): void;
  /** Words the wallet's own window shows when the action ends done, such as a fingerprint to read out or an invitation's link; they stay in the wallet and each call adds its words after the earlier ones. */
  show(words: Words): void;
  /**
   * Shows the person, in this window, what a step read with the seat's keys that the approval is about, and resolves once they press Confirm: the one wait on the person after the passkey, with no second passkey.
   * It is asked at most once in an action and only before anything is handed over, else it throws `ActionStopped`, as it does when the person presses Stop or the action stops while it waits; a step signs exactly the value it showed. With `about`, the window says it is about an earlier deposit.
   */
  confirm(lines: readonly Words[], about?: 'earlier'): Promise<void>;
  /**
   * Asks the person, in this window, whether this wallet pays a network fee (`fee`, in SPECKs) from their own DUST, and resolves true only when they press its button; a no ends the action here as Stop does, a yes pays every later fee no larger than `fee`.
   * A window that cannot ask resolves false. @throws ActionStopped when the action is stopped or runs out of time while it waits.
   */
  confirmFee?(lines: readonly Words[], fee?: bigint): Promise<boolean>;
  /** Whether the person said no to a network fee, after which every send and call is refused. */
  saidNoToAFee?(): boolean;
  /**
   * Asks the person, in this window, whether to prove a payment on this device after its proving service failed, and resolves
   * true only when they press its button. @throws ActionStopped when the action is stopped or runs out of time meanwhile.
   */
  proveHereInstead?(lines: readonly Words[]): Promise<boolean>;
  /** Says how many payments a proving service could still send that this wallet has not sent itself, or null when it holds
   * none: while it holds any, every stop of the action says so. */
  heldByAService?(notSentHere: number | null): void;
  /** The fee routes of our service, through the page, for a call whose fee alone it is asked to pay. Absent in a run with no page. */
  readonly fees?: FeeSource;
  /** The person chose to always pay network fees from their own DUST: no fee payer is asked, and each fee is still shown first. */
  readonly paysOwnFees?: boolean;
  /** Our service's record of a company being created, through the page. Absent in a run with no page. */
  readonly creation?: CreationRecordSource;
  /** The changes of the super admins our service keeps, through the page. Absent in a run with no page. */
  readonly superAdmins?: SuperAdminChangeSource;
  /** Names the write of this person's entry in the network's private registry as owed: the run calls `write` once after the last step has passed, within a time limit, and whatever it does never changes how the action ends. */
  registryEntryOwed?(write: (context: StepContext) => Promise<void>): void;
  /** The person's saved keys, or null when the ask carried none. */
  readonly keyring: ActKeyring | null;
}

/** What a running step is doing now, as the window says beside it. */
export type StepStage =
  | 'building-vault'
  | 'awaiting-network'
  | 'adopting-vault'
  | 'opening-pool'
  | 'setting-secret'
  | 'checking-records'
  | 'encrypting-secrets'
  | 'encrypting-pay-key'
  | 'anchoring-records'
  | { readonly provingAt: string };

/** How a step that did not fail ended, said by the step where it decides it: what it left to others or to a later press is never said as done. */
export type StepEnd =
  | 'done'
  /** There was nothing for it to do. */
  | 'not-needed'
  /** It did nothing here and is not over: another press runs it. */
  | 'not-run'
  /** What it does waits for more signers to approve or sign. */
  | 'needs-approvals'
  /** What it does is for one other signer to carry out or sign. */
  | 'waits-for-signer'
  /** Part of its work is left, though it stopped nothing. */
  | 'not-finished';

export interface ActionStep {
  /** The step's short form, whose detail and note `step-words.ts` holds. */
  readonly title: Words;
  /** Runs the step; it is done unless it returns another end. */
  run(context: StepContext): Promise<StepEnd | void>;
}

/** A title and the lines under it. */
export interface Said {
  readonly title: Words;
  readonly lines: readonly Words[];
}

/** What an action says of one ask for itself, where its windows' common words, which speak of a company, are not true of it. */
export interface OwnWords {
  /** Its sentences by language, which come with it and not with the first download. */
  readonly more: MoreMessages;
  /** What draws them. */
  readonly parts: Pick<typeof InItsOwnWordsModule, 'OwnHeadline' | 'OwnWordsShown'>;
  readonly title: Words;
  /** Why this wallet refuses the ask before the person is asked to approve it, or null where it does not. */
  readonly refused: Said | null;
  /** What is checked after the passkey, as the window lists it before. */
  readonly checks: readonly Words[];
  /** What stands beside Approve, before the passkey. */
  readonly approving: Words;
  /**
   * The words above the list of accounts, before the passkey, where the common words do not say all that the choice
   * decides.
   */
  readonly paysFrom?: Words;
  /** What stands over the steps while they run. */
  readonly running: Words;
  /** What its end says, from what was told to the page and the words the action stopped with. */
  ended(ended: ActEnded, says: Words | null): Said;
}

export interface ActionDefinition {
  /** The window's headline, given `{origin}`. */
  readonly headline: string;
  /** (a) What the window shows before the passkey, from reads that need no seed. */
  shown(intent: ActIntent): Promise<readonly ShownLine[]>;
  /** (b) What is checked after the passkey, as the window lists it before. */
  readonly checks: readonly Words[];
  /** (b) The checks of this one ask, where they depend on what it names; absent, `checks`. */
  checksFor?(intent: ActIntent): readonly Words[];
  /** (b) The checks themselves: `null` when every one holds, else what did not. */
  check(intent: ActIntent, held: Held): Promise<Words | null>;
  /** (c) The steps, in order. */
  steps(intent: ActIntent): readonly ActionStep[];
  /** The action sends one transaction at most, so its fee question does not mention later fees. */
  readonly sendsOnce?: true;
  /** It asks the person, with the account, the receiver and the fee, right before it sends. */
  readonly asksBeforeItSends?: true;
  /** Whether this one ask pays nothing at all, not even a fee, though the action can pay. */
  paysNothingFor?(intent: ActIntent): boolean;
  /** What its fee question asks: whether to send what it shows, fee and all, in place of whether to pay a fee alone. */
  readonly feeAsks?: 'send';
  /**
   * The action's own words for this ask, loaded when it is asked for. Until they have loaded, the common headline is
   * shown and nothing can be approved.
   */
  own?(intent: ActIntent): Promise<OwnWords>;
}
