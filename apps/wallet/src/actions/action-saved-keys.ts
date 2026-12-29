/* The person's saved keys for one action: opened once on a step's first use, kept through the page, let go at the end. */
import type { ActStop, KeptOver, StepAt } from 'midnight-identity/profile/channel';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import { withinItsTime } from 'vaults-core/midnight/payer-time.js';
import type { Keyring } from 'vaults-web-shared/keyring-blob.js';

import { type HeldHere, openHeldKeyring, SavedKeysRefused, type SealedAgain } from '../keyring/held-keyring.js';
import { keyringMarksFor, MARK_UNREAD } from '../keyring/keyring-marks.js';
import type { SeatsLookedFor } from '../keyring/seat-never-taken.js';
import { ActionStopped, LETTING_GO_MS, PAGE_PATIENCE_MS, type RunOf } from './action-run-shapes.js';
import type { ActKeyring, Held, Words } from './definition.js';

const NOTE_PATIENCE_MS = 3_000;

/** What one action's saved keys are handed by the run that owns them. */
export interface ActionSavedKeysDoors {
  readonly run: Pick<RunOf, 'request' | 'marks' | 'stop'>;
  /** The opened wallet; throws once the action has ended. */
  readonly keys: () => Held;
  readonly now: () => number;
  readonly deadline: number;
  /** The stop a refused or unanswered send latched, or null. */
  readonly latched: () => ActStop | null;
  readonly closed: () => boolean;
  /** Latches `why`, closes the action and tells its screen. */
  readonly latch: (why: ActStop) => void;
  /** Latches a stop with words of its own, before anything more is handed over. */
  readonly latchWith: (words: Words) => ActStop;
  /** Shows words once the action is over. */
  readonly show: (words: Words) => void;
  readonly sending: <T>(send: () => T) => T;
  readonly inTurn: <T>(next: () => Promise<T>) => Promise<T>;
  readonly keep: (at: StepAt, sealed: SealedAgain['sealed'], ifVersion: number) => Promise<KeptOver>;
}

/** One action's saved keys, as its steps and its end reach them. */
export interface ActionSavedKeys {
  savedKeysAt(at: StepAt): ActKeyring | null;
  /** The saved keys the action's end tells the page of, or null where none was opened or what the page keeps is not known. */
  toldAtTheEnd(): HeldHere | null;
  /** Lets go of the seats the steps named, last of all: one that cannot be kept so stays for the next act, said in the
   * console, and never changes how the action ends. `outside` settles when the action is cut short. */
  seatsLetGo(at: StepAt, outside: Promise<ActStop>): Promise<void>;
  /** Waits until this device has noted the copy it opened; nothing to wait for before one is. @throws ActionStopped */
  noted(): Promise<void> | null;
  /** Waits, a few seconds at most, for the note of the copy last kept: the page may close this window at the end. */
  keptNoted(): Promise<void>;
  /** The action's own company: as read when the saved keys were first opened, else from `k`. */
  ownCompanyOf(k: Keyring): string | null;
  letGo(): void;
}

/** The saved keys of the action `doors` describe. */
export function actionSavedKeys(doors: ActionSavedKeysDoors): ActionSavedKeys {
  const { now, deadline } = doors;
  const { request, marks, stop } = doors.run;
  let opened: HeldHere | null = null;
  /*
   * The action's own company, by its record: the intent names it, or (for finishing a company) the creation the saved
   * keys hold for the intent's label names it, read when they are first opened, before the finish lets it go.
   */
  const ownCompanyIn = (k: Keyring): string | null => {
    const record = request.intent.fields['record'];
    if (typeof record === 'string') return record;
    const label = request.intent.fields['company'];
    const creation = Object.values({ ...(k.creationsSetAside ?? {}), ...(k.creations ?? {}) }).find(
      (c) => c.label === label
    );
    return creation === undefined ? null : creation.accountId;
  };
  let ownCompany: string | null = null;
  let toLetGo: SeatsLookedFor = new Map();
  /* Set while a copy without those seats is with the page and not said to be kept: the page may have written it or not. */
  let unsure = false;
  const openSavedKeys = (): HeldHere => {
    const h = doors.keys();
    if (opened !== null) return opened;
    if (request.person === undefined || request.keyring === undefined) throw new ActionStopped('step-failed');
    try {
      opened = openHeldKeyring({
        identity: h.identity,
        ask: { requester: request.requester, person: request.person },
        handedIn: request.keyring,
        marks: marks ?? keyringMarksFor(h.secret, () => doors.show({ key: MARK_UNREAD }))
      });
      ownCompany = ownCompanyIn(opened.read());
    } catch (e) {
      if (e instanceof SavedKeysRefused) throw new ActionStopped(e.why);
      throw e;
    }
    return opened;
  };
  /* A seal the saved keys refuse (an older copy, opened to read only) stops the action by name, as an open does. */
  const sealedAgain = (seal: (held: HeldHere) => SealedAgain): SealedAgain => {
    try {
      return seal(openSavedKeys());
    } catch (e) {
      if (e instanceof SavedKeysRefused) throw new ActionStopped(e.why);
      throw e;
    }
  };
  /* A copy that could not be noted could be taken for the newest again after an older one, so the act goes no further. */
  const noted = (): Promise<void> | null =>
    opened?.noted?.catch((cause: unknown) => {
      if (cause instanceof ActionStopped) throw cause;
      if (cause instanceof SavedKeysRefused) {
        doors.latch(cause.why);
        throw new ActionStopped(cause.why);
      }
      throw new ActionStopped(
        doors.latchWith({ key: 'act.saved-keys.why.not-noted', values: { says: messageOf(cause) } })
      );
    }) ?? null;
  const keepOne = async (at: StepAt, seal: (held: HeldHere) => SealedAgain): Promise<void> => {
    const latched = doors.latched();
    if (latched !== null) throw new ActionStopped(latched);
    if (doors.closed() || stop.aborted) throw new ActionStopped('stopped');
    if (now() >= deadline) throw new ActionStopped('out-of-time');
    openSavedKeys();
    await noted();
    const again = sealedAgain(seal);
    let answered: Promise<KeptOver>;
    try {
      answered = doors.sending(() => doors.keep(at, again.sealed, again.ifVersion));
    } catch (e) {
      again.notKept();
      throw e;
    }
    const outcome = await withinItsTime(
      answered,
      Math.max(0, Math.min(PAGE_PATIENCE_MS, deadline - now())),
      () => 'late' as const
    );
    if (typeof outcome === 'object') {
      again.kept(outcome.version);
      return;
    }
    again.notKept();
    if (outcome === 'gone') throw new ActionStopped('stopped');
    /* Handed over and not said to be kept: the page may still write them, and this wallet does not count them as newest. */
    const why = outcome === 'refused' ? 'keep-refused' : 'no-keep-answer';
    doors.latch(why);
    throw new ActionStopped(why);
  };
  const keepInTurn = (at: StepAt, seal: (held: HeldHere) => SealedAgain): Promise<void> =>
    doors.inTurn(() => keepOne(at, seal));
  const lettingGo = async (at: StepAt): Promise<void> => {
    await keepInTurn(at, (held) => {
      const again = held.letSeatsGo(toLetGo);
      unsure = true;
      return again;
    });
    unsure = false;
  };
  return {
    savedKeysAt: (at: StepAt): ActKeyring | null =>
      request.keyring === undefined
        ? null
        : Object.freeze({
            open: openSavedKeys,
            noted: async () => {
              await noted();
            },
            keep: (change: (current: Keyring) => Keyring) => keepInTurn(at, (held) => held.seal(change)),
            letSeatsGo: (reads: SeatsLookedFor) => {
              toLetGo = new Map([...toLetGo, ...reads]);
            }
          }),
    toldAtTheEnd: () => (unsure ? null : opened),
    seatsLetGo: async (at: StepAt, outside: Promise<ActStop>): Promise<void> => {
      if (toLetGo.size === 0) return;
      const cut = outside.then((why): never => {
        throw new ActionStopped(why);
      });
      try {
        await withinItsTime(Promise.race([lettingGo(at), cut]), LETTING_GO_MS, () => {
          throw new Error('the page did not say in time that it kept them');
        });
      } catch (cause) {
        console.warn('A seat that was never taken stays in your saved keys until your next action here.', cause);
      }
    },
    noted,
    keptNoted: async () => {
      const noting = opened?.keptNoted() ?? null;
      if (noting !== null) await withinItsTime(noting, NOTE_PATIENCE_MS, () => undefined);
    },
    ownCompanyOf: (k) => ownCompany ?? ownCompanyIn(k),
    letGo: () => {
      opened?.letGo();
    }
  };
}
