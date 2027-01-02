/** Where a call this device proved goes once finished: from the person's own wallet to the chain, or through the service the
 * company hosts itself. Our service sends nothing; it is told what it keeps, and reads the chain. */

import { saysNothingWasSent } from 'vaults-core/core/nothing-was-sent.js';
import type { AccountDeployExpectations } from 'vaults-core/midnight/account-deploy.js';
import type {
  refusalForCommitteeChange,
  refusalForCreationInsert,
  VaultDeployExpectations
} from 'vaults-core/wiring/deploy-and-handover-submission.js';
import type { PublicDepositExpectations } from 'vaults-core/wiring/deposit-submission.js';
import type { VaultCallKind } from 'vaults-core/wiring/vault-call-checks.js';

export { saysNothingWasSent };

/** Which way a finished call goes: from the person's own wallet, or through the company's own service at its address. */
type HandOverWay = 'chain' | 'company-service';

/** The calls the wallet sends: one call to the company's account, a registry write, or a call on a vault. */
type ChainCallKind = 'account-call' | 'registry-put' | VaultCallKind;

/** What every transaction the wallet sends names. */
interface NamedSend {
  /** The contract it acts on: the company's account, a vault, or the one it deploys. */
  readonly contract: string;
  readonly circuit: string;
  /** For anything done to a vault, the company's account the vault is pinned to. */
  readonly account?: string;
  /** For the account's own call that adopts a vault, that vault, which the call's name and contract do not say. */
  readonly adopts?: string;
}

/**
 * What a transaction the wallet sends must be, checked by the wallet before anyone is asked for its fee. A kind that
 * makes or re-keys a contract carries what it is held to.
 */
export type ChainCall = NamedSend &
  (
    | { readonly kind: ChainCallKind | 'deposit' }
    | { readonly kind: 'public-deposit'; readonly expect: Pick<PublicDepositExpectations, 'addressOf'> }
    | { readonly kind: 'account-deploy'; readonly expect: AccountDeployExpectations }
    | { readonly kind: 'creation-step'; readonly expect: Parameters<typeof refusalForCreationInsert>[1] }
    | { readonly kind: 'vault-deploy'; readonly expect: VaultDeployExpectations }
    | { readonly kind: 'committee-change'; readonly expect: Parameters<typeof refusalForCommitteeChange>[1] }
  );

/** What a step that keeps its finished call says, and is told, as that call is sent. */
export interface CallKept {
  /** Set when an earlier press handed these very bytes over, so no ending of this one says the call was not sent. */
  readonly heldBefore: boolean;
  /**
   * Set while no payer is to be asked for these bytes again, and why: a fee it may already have added can still land,
   * or it said when it can pay again.
   */
  readonly payerNotAsked?: string;
  /**
   * Called before a fee payer is asked, with null because there is no answer yet, and again once it has added a fee,
   * with the time that fee ends, epoch ms.
   */
  readonly feeAdded: (until: number | null) => Promise<void>;
  /**
   * Called instead when the payer said no and so added no fee: with the time it said it can pay again, epoch ms, or
   * null.
   */
  readonly payerSaidNo: (again: number | null) => Promise<void>;
}

/** Whether the chain shows what a call does, whichever copy of it landed: the read its step waits on. */
export type ShownAlready = () => Promise<boolean>;

export interface HandOver {
  readonly path: HandOverWay;
  /** On the company's own service, its address, as the company chose it. */
  readonly at?: string;
  /**
   * Set when no call may be handed over this way: what refuses it, and what resolves it. Every hand-over then
   * refuses before anything is sent; an action that hands nothing over is not stopped by it.
   */
  readonly refused?: string;
  /**
   * Sends a finished call with its fee paid, from the person's own wallet or through the company's own service; absent
   * where neither is reached. `shown` is looked at before the person is asked for a fee from their own DUST.
   */
  readonly toChain?: (tx: string, call: ChainCall, kept?: CallKept, shown?: ShownAlready) => Promise<void>;
}

/** The company's service could not be reached: no answer came back at all. `nothingWasSent` only when the call carried
 * no transaction; one that did may have reached the service, and whether it did is read from the chain, never assumed. */
export class ServiceNotReached extends Error {
  readonly unreached = true as const;
  readonly nothingWasSent: boolean;
  constructor(message: string, nothingWasSent: boolean) {
    super(message);
    this.name = 'ServiceNotReached';
    this.nothingWasSent = nothingWasSent;
  }
}

/** Whether an error says the service could not be reached; read by its mark, so it holds across the page and the wallet. */
export const serviceNotReached = (
  e: unknown
): e is { readonly unreached: true; readonly nothingWasSent: boolean; readonly message: string } =>
  e !== null && typeof e === 'object' && (e as { unreached?: unknown }).unreached === true;

/** Refused before anything was paid or sent. */
export class NotHandedOver extends Error {
  readonly nothingWasSent = true as const;
  constructor(message: string) {
    super(message);
    this.name = 'NotHandedOver';
  }
}

/** Marks a refusal of its own kind as one made before anything was paid or sent. */
export const refusedBeforeSending = <E extends Error>(e: E): E & { readonly nothingWasSent: true } =>
  Object.assign(e, { nothingWasSent: true as const });

/** Marks the network's refusal of a call that does not run on the contract as it stands now, though it did when it was made. */
export const refusedAsOutrun = <E extends Error>(e: E): E => Object.assign(e, { callOutrun: true as const });

/** Whether an error, or one it was raised for, carries that mark; read by the mark, so it holds across bundles. */
export const callWasOutrun = (e: unknown): boolean => {
  for (
    let at = e, deep = 0;
    typeof at === 'object' && at !== null && deep < 8;
    at = Reflect.get(at, 'cause'), deep += 1
  )
    if (Reflect.get(at, 'callOutrun') === true) return true;
  return false;
};

/** What the network's refusal of a call's own proof means for what the call was to pay. */
export const PROOF_NOT_TAKEN = 'the proof was not valid, so the network did not take it and nothing was paid by it';

/** Marks the network's refusal of a call whose own proof does not hold: these bytes can never land, whoever sends them. */
export const refusedForItsProof = <E extends Error>(e: E): E => Object.assign(e, { proofRefused: true as const });

/** Whether an error carries that mark. Of another transaction for the same thing it says nothing. */
export const proofWasRefused = (e: unknown): boolean =>
  typeof e === 'object' && e !== null && Reflect.get(e, 'proofRefused') === true;

/**
 * A call that left this device and that the chain does not show yet: a fee payer has held it, or the network may have it.
 * It is never told as not sent, and only the chain says how it ended.
 */
export class MayStillLand extends Error {
  readonly nothingWasSent = false as const;
  constructor(said: string, options?: ErrorOptions) {
    super(
      `${said.replace(/\.\s*$/u, '')}. The call may still go through: open this again later, and it will say where it ` +
        'stands on the chain.',
      options
    );
    this.name = 'MayStillLand';
  }
}

/** The step keeps no record of its own before it sends: what the chain holds is the record. */
export const THE_CHAIN_IS_THE_RECORD = 'the-chain-is-the-record';

/** The step names no read of its own, so the call is looked for on the chain by its own identifiers alone. */
export const ONLY_BY_ITS_IDENTIFIERS = 'only-by-its-identifiers';

/** The step wrote its record before it handed the call over. */
export const RECORDED_ALREADY = 'recorded-already';

export interface HandOverStep {
  readonly tx: string;
  readonly call: ChainCall;
  /** What is kept before anyone is asked to pay for the call or to send it, or why there is nothing to keep. */
  readonly before: (() => Promise<unknown>) | typeof THE_CHAIN_IS_THE_RECORD | typeof RECORDED_ALREADY;
  /** For a call whose finished bytes the step keeps, what is said and told as they are sent. */
  readonly kept?: CallKept;
  /** How the chain shows what the call does, so nobody is asked to pay for it again. */
  readonly shown: ShownAlready | typeof ONLY_BY_ITS_IDENTIFIERS;
}

/**
 * Keeps the step's record, then hands its finished call over the way `over` names. How the call ended is read from the
 * chain by the step, never from a service.
 *
 * @throws `nothingWasSent` before the call leaves this device, and `MayStillLand` once it may have left.
 */
export async function handedOver(over: HandOver, { tx, call, before, kept, shown }: HandOverStep): Promise<void> {
  if (over.refused !== undefined) throw new NotHandedOver(over.refused);
  if (over.toChain === undefined) {
    throw new NotHandedOver(
      over.path === 'chain'
        ? 'this device reaches no wallet to send the call. Nothing was sent.'
        : "this device cannot send the call to the company's own service. Nothing was sent."
    );
  }
  if (typeof before === 'function') await before();
  await over.toChain(tx, call, kept, shown === ONLY_BY_ITS_IDENTIFIERS ? undefined : shown);
}
