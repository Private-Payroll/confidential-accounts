import type { Identity, Secret } from 'midnight-identity';
import { useEffect, useMemo, useState } from 'react';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';

import { ownedAddressFor } from '../accounts/owned-address.js';
import { loadSubwallets } from '../accounts/storage.js';
import { isWalletAccount, MAIN_ACCOUNT } from '../accounts/subwallets.js';
import { pendingGuardFor } from '../chain/pending.js';
import type { RehearsalScenario } from '../chain/rehearsal.js';
import type { Recipient } from '../chain/send.js';
import { parseRecipient, starsFromNight } from '../chain/send.js';
import type { SendWiring } from '../chain/send-context.js';
import { liveChain } from '../chain/the-live-chain.js';
import { NETWORK } from '../config.js';

/**
 * The two members of the browser's wake lock this file uses, which the project's types do not carry. A browser that
 * refuses it still proves: the person is then told to keep the screen awake themselves.
 */
interface WakeSentinel {
  readonly release: () => Promise<void>;
}
interface WakeLockApi {
  readonly request: (kind: 'screen') => Promise<WakeSentinel>;
}
const wakeLockApi = (): WakeLockApi | null => {
  const holder = navigator as Navigator & { wakeLock?: WakeLockApi };
  return holder.wakeLock ?? null;
};

/** `idle` before and after; `held` while the browser keeps the screen on; `unheld` when it refused or has no such API. */
export type WakeState = 'idle' | 'held' | 'unheld';

/** Holds the screen awake while `proving` is true, and says whether the browser agreed. */
export function useWakeLock(proving: boolean): WakeState {
  const [wake, setWake] = useState<WakeState>('idle');
  useEffect(() => {
    const api = proving ? wakeLockApi() : null;
    if (api === null) return undefined;
    let sentinel: WakeSentinel | null = null;
    let gone = false;
    /* A refusal is a state, caught here: the send still proves, and the screen asks the person instead. */
    void api.request('screen').then(
      (granted) => {
        if (gone) {
          void granted.release().catch(() => {
            /* releasing twice is fine */
          });
          return;
        }
        sentinel = granted;
        setWake('held');
      },
      () => {
        setWake('unheld');
      }
    );
    /* Released when proving ends, however it ends — a terminal state, a
     * failure, or the screen going away under it. */
    return () => {
      gone = true;
      setWake('idle');
      void sentinel?.release().catch(() => {
        /* the browser took it back */
      });
    };
  }, [proving]);
  if (!proving) return 'idle';
  return wakeLockApi() === null ? 'unheld' : wake;
}

/** The wallet this screen pays from: the account last used on the home screen, and the address it owns. */
export function usePayingWallet(
  identity: Identity,
  secret: Secret
): {
  readonly account: number;
  readonly owned: ReturnType<typeof ownedAddressFor>;
} {
  /* The paying wallet is the one open on the home screen: this screen pays only from the wallet it names. */
  const [{ names, account }] = useState(() => {
    const stored = loadSubwallets(secret);
    return {
      names: stored.names,
      account: isWalletAccount(stored.lastUsed) ? stored.lastUsed : MAIN_ACCOUNT
    };
  });
  const owned = useMemo(() => ownedAddressFor(identity, account, names, NETWORK), [identity, account, names]);
  return { account, owned };
}

/** The doors this send runs through: the real chain, or the pretend one for the chosen scenario. */
export function useSendDoors(
  wiring: SendWiring,
  mode: 'live' | 'rehearsal',
  identity: Identity,
  secret: Secret,
  account: number,
  scenario: RehearsalScenario
) {
  const doors = useMemo(
    () =>
      mode === 'live' && wiring.live
        ? /* The live doors take their pending record here, where the secret is, and the chain the send is watched on. */
          {
            ...wiring.live.doorsFor(identity, account),
            pending: pendingGuardFor(secret, account),
            chain: liveChain
          }
        : wiring.rehearsalDoorsFor(identity, account, scenario),
    [wiring, mode, identity, secret, account, scenario]
  );
  return doors;
}

export type Parsed<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: string };
const tryParse = <T>(parse: () => T): Parsed<T> => {
  try {
    return { ok: true, value: parse() };
  } catch (e) {
    return { ok: false, error: messageOf(e) };
  }
};

/** The recipient and amount the person has typed, each parsed as they type. */
export function useSendForm() {
  const [recipientText, setRecipientText] = useState('');
  const [amountText, setAmountText] = useState('');

  /* Read back at each keystroke: the kind of address, the exact amount, or the refusal in its own words. */
  const recipientInfo: Parsed<Recipient> | null = useMemo(
    () => (recipientText.trim() ? tryParse(() => parseRecipient(recipientText, NETWORK)) : null),
    [recipientText]
  );
  const amountInfo: Parsed<bigint> | null = useMemo(
    () => (amountText.trim() ? tryParse(() => starsFromNight(amountText)) : null),
    [amountText]
  );

  const ready = recipientInfo?.ok === true && amountInfo?.ok === true;
  return {
    recipientText,
    setRecipientText,
    amountText,
    setAmountText,
    recipientInfo,
    amountInfo,
    ready
  };
}
