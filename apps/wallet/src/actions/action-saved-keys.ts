/* The person's saved keys for one action: opened once on a step's first use, kept through the page, let go at the end. */
import type { ActStop, KeptOver, StepAt } from 'midnight-identity/profile/channel';

import type { Keyring } from '../../../../packages/web-shared/src/keyring-blob.js';
import {
  type HeldHere,
  type HeldKeyring,
  keyringMarksFor,
  openHeldKeyring,
  SavedKeysRefused,
  type SealedAgain
} from '../keyring/held-keyring.js';
import { ActionStopped, RELAY_PATIENCE_MS, type RunOf } from './action-run-shapes.js';
import type { ActKeyring, Held } from './definition.js';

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
  readonly sending: <T>(send: () => T) => T;
  readonly inTurn: <T>(next: () => Promise<T>) => Promise<T>;
  readonly keep: (at: StepAt, sealed: SealedAgain['sealed'], ifVersion: number) => Promise<KeptOver>;
}

/** One action's saved keys, as its steps and its end reach them. */
export interface ActionSavedKeys {
  savedKeysAt(at: StepAt): ActKeyring | null;
  opened(): HeldHere | null;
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
  const openSavedKeys = (): HeldKeyring => {
    const h = doors.keys();
    if (opened !== null) return opened;
    if (request.person === undefined || request.keyring === undefined) throw new ActionStopped('step-failed');
    try {
      opened = openHeldKeyring({
        identity: h.identity,
        ask: { requester: request.requester, person: request.person },
        handedIn: request.keyring,
        marks: marks ?? keyringMarksFor(h.secret)
      });
      ownCompany = ownCompanyIn(opened.read());
    } catch (e) {
      if (e instanceof SavedKeysRefused) throw new ActionStopped(e.why);
      throw e;
    }
    return opened;
  };
  /* A seal the saved keys refuse (an older copy, opened to read only) stops the action by name, as an open does. */
  const sealedAgain = (change: (current: Keyring) => Keyring): SealedAgain => {
    try {
      return openSavedKeys().seal(change);
    } catch (e) {
      if (e instanceof SavedKeysRefused) throw new ActionStopped(e.why);
      throw e;
    }
  };
  const keepOne = async (at: StepAt, change: (current: Keyring) => Keyring): Promise<void> => {
    const latched = doors.latched();
    if (latched !== null) throw new ActionStopped(latched);
    if (doors.closed() || stop.aborted) throw new ActionStopped('stopped');
    if (now() >= deadline) throw new ActionStopped('out-of-time');
    const again = sealedAgain(change);
    let answered: Promise<KeptOver>;
    try {
      answered = doors.sending(() => doors.keep(at, again.sealed, again.ifVersion));
    } catch (e) {
      again.notKept();
      throw e;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const patience = new Promise<'late'>((resolve) => {
      timer = setTimeout(() => resolve('late'), Math.max(0, Math.min(RELAY_PATIENCE_MS, deadline - now())));
    });
    const outcome: KeptOver | 'late' = await Promise.race([answered, patience]).finally(() => clearTimeout(timer));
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
  const keepInTurn = (at: StepAt, change: (current: Keyring) => Keyring): Promise<void> =>
    doors.inTurn(() => keepOne(at, change));
  return {
    savedKeysAt: (at: StepAt): ActKeyring | null =>
      request.keyring === undefined
        ? null
        : Object.freeze({
            open: openSavedKeys,
            keep: (change: (current: Keyring) => Keyring) => keepInTurn(at, change)
          }),
    opened: () => opened,
    ownCompanyOf: (k) => ownCompany ?? ownCompanyIn(k),
    letGo: () => {
      opened?.letGo();
    }
  };
}
