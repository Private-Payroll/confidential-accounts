// The company as one step of an action reads it, and the gate every send of the step passes first: the company is
// still as the step read it, moved only by what the step declared, and still adopts each vault a send pays into.
import type { AccountHoldersRead } from 'midnight-identity/profile/records-key';
import {
  type CompanyView,
  companyViewFor,
  type HeldReader,
  type ViewHeld,
  viewHeldOver
} from 'vaults-web-shared/company-view.js';
import type { ViewDoors } from 'vaults-web-shared/company-view-doors.js';
import {
  adopts,
  CompanyChangedMeanwhile,
  type HoldersMove,
  holdersStandingOf,
  SIGNERS_MOVED,
  VaultNotAdopted
} from 'vaults-web-shared/company-view-probe.js';
import { THE_STEP_SENT } from 'vaults-web-shared/company-view-written.js';
import { type ServiceCall, serviceSource } from 'vaults-web-shared/records-source.js';
import { type AnsweredCall, serviceCallOf } from 'vaults-web-shared/service-asks.js';

import type { Words } from './definition.js';

/** The company as this wallet reads it for a step. */
export type WalletView = CompanyView<AccountHoldersRead>;

/** The doors every view this wallet opens is given: the device's own stores, how it believes the directory and its own reads of the company on the chain included. */
export type WalletViewDoors = ViewDoors<AccountHoldersRead> &
  Required<Pick<ViewDoors<AccountHoldersRead>, 'kept' | 'directory' | 'chain'>>;

/** How a step gets its view of `company`: its doors, and how the view reads which records the company's anchor holds. */
export type ViewFor = (company: string, doors: WalletViewDoors, held: HeldReader) => ViewHeld<AccountHoldersRead>;

export { VaultNotAdopted };

/** What the person is told when another signer changed the company while the step ran, before anything was handed over. */
export const COMPANY_CHANGED: Words = Object.freeze({ key: 'act.reach.why.company-changed' });

/** What the person is told when a signer joined or left while a call was made ready, before anything was handed over. */
export const SIGNERS_CHANGED: Words = Object.freeze({ key: 'act.reach.why.signers-changed' });

/** `COMPANY_CHANGED`, once the action had already handed something over: what was sent stands, and nothing more was sent. */
export const COMPANY_CHANGED_AFTER_SENDING: Words = Object.freeze({
  key: 'act.reach.why.company-changed-after-sending'
});

/** What the person is told when a vault money was to go into is no longer the company's. */
export const VAULT_NOT_ADOPTED: Words = Object.freeze({ key: 'act.reach.why.vault-not-adopted' });

/** A transaction this wallet sends itself, through the runner's door: checked first, and counted once it is handed over. */
export interface StraightDoor {
  /** Checks the company again, for a send that waited (a fee confirmed) since the door opened; throws when it moved. */
  ready(): Promise<void>;
  /** Says the transaction was handed to the chain or to the company's own service. */
  handedOver(): void;
  /** Says that the transaction handed over can never land, whoever sends it. */
  refusedForGood?(): void;
  /** Whether an earlier transaction of this action went through. */
  wentBefore?(): boolean;
}

/**
 * When the company is read again for a send of the wallet's own: as the send starts and again when it asks, or only when
 * it asks, for a send that always asks before anybody is asked for a fee and before anything leaves.
 */
export type CompanyReadAgain = 'as-it-starts' | 'when-it-asks';

/**
 * What a refusal at the gate makes of the action: its words (none when the check itself failed), and the marks on what
 * is thrown, `nothingWasSent` only when nothing of the action was handed over before.
 */
export const gateRefusal = (e: unknown, handedOver: number) => {
  const words =
    e instanceof VaultNotAdopted
      ? VAULT_NOT_ADOPTED
      : e instanceof CompanyChangedMeanwhile
        ? handedOver > 0
          ? COMPANY_CHANGED_AFTER_SENDING
          : e.moved.includes(SIGNERS_MOVED)
            ? SIGNERS_CHANGED
            : COMPANY_CHANGED
        : null;
  return {
    words,
    marks: { thisSendNotSent: true as const, ...(handedOver === 0 ? { nothingWasSent: true as const } : {}) }
  };
};

/** The runner's call for one step, as its views read through it: a refusal is thrown with the service's words and code. */
export const serviceCallOver = (call: AnsweredCall): ServiceCall =>
  serviceCallOf((path, init) => call(init.method, path, init.body));

/** A send a step says moves who holds the company, named exactly: the circuit and the contract of a call to the chain. */
export type MovingSend = { readonly circuit: string; readonly contract: string };

const keyOf = (s: MovingSend): string => `${s.circuit} ${s.contract.toLowerCase()}`;

/** One view the step holds, with the holders its last read found and the standing its next opening starts from. */
interface Held {
  readonly company: string;
  readonly view: ViewHeld<AccountHoldersRead>;
  readonly at: { checked: AccountHoldersRead | null; movedTo: string | null };
}

/** One move a step declared, under every send that may carry it out: the first of them to go takes it, and the rest drop it. */
interface Moving {
  readonly move: HoldersMove;
  readonly keys: string[];
}

/**
 * The views one step opened, and the gate its sends pass. `inTurn` is the step's call to the service as its views make
 * it, each in its turn; `direct` is the same call made inside a turn already held, as the gate's own reads are.
 */
export class StepViews {
  private readonly held: Held[] = [];
  private readonly opened: WalletView[] = [];
  private readonly moving = new Map<string, Moving>();

  constructor(private readonly calls: { readonly inTurn: ServiceCall; readonly direct: ServiceCall }) {}

  /** The step's view of `company`, held for the gate as well as for the step. */
  readonly viewFor: ViewFor = (company, doors, held) => {
    const at: Held['at'] = { checked: null, movedTo: null };
    const read: WalletViewDoors = { ...doors, holders: async () => (at.checked = await doors.holders()) };
    const view = viewHeldOver((from) => {
      if (from !== undefined && at.movedTo !== null) from.moveHolders(at.movedTo);
      at.movedTo = null;
      const opened = companyViewFor(serviceSource(this.calls.inTurn, company), read, held, from);
      this.opened.push(opened);
      return opened;
    });
    this.held.push({ company, view, at });
    return view;
  };

  /** The step's word that the first of `sends` to go moves who holds the company by `move` (`StepContext.movesWhoHolds`). */
  readonly movesWhoHolds = (sends: readonly MovingSend[], move: HoldersMove): void => {
    const entry: Moving = { move, keys: sends.map(keyOf) };
    for (const k of entry.keys) this.moving.set(k, entry);
  };

  /* The move declared for `send`, taken off every send it was declared under. */
  private take(send: MovingSend | undefined): HoldersMove | null {
    const entry = send === undefined ? undefined : this.moving.get(keyOf(send));
    if (entry === undefined) return null;
    for (const k of entry.keys) if (this.moving.get(k) === entry) this.moving.delete(k);
    return entry.move;
  }

  /* A send that went nowhere: its own key no longer carries the move, and every other key it was declared under still does. */
  private drop(send: MovingSend | undefined): void {
    if (send === undefined) return;
    const k = keyOf(send);
    const entry = this.moving.get(k);
    if (entry === undefined) return;
    this.moving.delete(k);
    entry.keys.splice(entry.keys.indexOf(k), 1);
  }

  /** Whether a view of the step found that another signer changed the company. */
  changed(): boolean {
    return this.opened.some((v) => v.endedAs === 'changed');
  }

  /** What the moves declared for `sends` do together, in order, without taking them: null when none was declared. */
  private movesFor(sends: readonly MovingSend[]): HoldersMove | null {
    const entries = [
      ...new Set(sends.map((s) => this.moving.get(keyOf(s))).filter((e): e is Moving => e !== undefined))
    ];
    if (entries.length === 0) return null;
    return (<H extends Parameters<HoldersMove>[0]>(before: H): H =>
      entries.reduce((h, e) => e.move(h), before)) as HoldersMove;
  }

  /**
   * The gate: every view finds the company as the step read it and each vault in `into` adopted, now and after `sends`,
   * so no call pays into a vault another call of it retires; a step that held views and has none left is refused.
   */
  async check(into: readonly { readonly vault: string }[] = [], sends: readonly MovingSend[] = []): Promise<void> {
    const moved = into.length === 0 ? null : this.movesFor(sends);
    let checked = 0;
    for (const { company, view, at } of this.held) {
      const now = view.current();
      if (now.ended !== null) continue;
      const holders = await now.stillAsRead(serviceSource(this.calls.direct, company));
      at.checked = holders;
      checked += 1;
      const after = moved === null ? holders : moved(holders);
      for (const { vault } of into)
        if (!adopts(holders, vault) || !adopts(after, vault)) throw new VaultNotAdopted(vault);
    }
    if (checked === 0 && (into.length > 0 || this.held.length > 0)) {
      throw into.length > 0
        ? new VaultNotAdopted(into[0]!.vault)
        : new CompanyChangedMeanwhile(['no view of the company was left to check this send against']);
    }
  }

  /**
   * The step handed over a transaction of the calls `sends`: each view it holds is opened again, from the same reading,
   * before it is next used; the reading's holders are moved by every move the step declared for those calls, in order.
   */
  sent(sends: readonly MovingSend[] = []): void {
    const taken = sends.map((s) => this.take(s)).filter((m): m is HoldersMove => m !== null);
    const declared =
      taken.length === 0
        ? null
        : ((<H extends Parameters<HoldersMove>[0]>(before: H): H =>
            taken.reduce((h, m) => m(h), before)) as HoldersMove);
    for (const { view, at } of this.held) {
      const now = view.current();
      if (now.ended !== null) continue;
      if (declared !== null && at.checked !== null) at.movedTo = holdersStandingOf(declared(at.checked));
      now.end(THE_STEP_SENT, 'sent');
    }
  }

  /**
   * `sends` went nowhere: the move declared for each is dropped from it, so no later send by that way takes it; a send
   * by another way it was declared under still takes it.
   */
  notSent(sends: readonly MovingSend[] = []): void {
    for (const s of sends) this.drop(s);
  }

  /** What stops the action once the step is over: another signer's change a view found. */
  stoppedWith(handedOver: number): Words | null {
    return this.changed() ? (handedOver === 0 ? COMPANY_CHANGED : COMPANY_CHANGED_AFTER_SENDING) : null;
  }

  /** The step is over: nothing more is read or written through its views. */
  end(): void {
    for (const view of this.opened) view.end('the step it was read for ended');
  }
}
