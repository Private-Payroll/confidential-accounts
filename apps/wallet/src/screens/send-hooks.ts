/** The send screen's wake lock, paying wallet and doors. */
import type { Identity, Secret } from 'midnight-identity';
import { walletIdOf } from 'midnight-identity/store';
import { useEffect, useMemo, useState } from 'react';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import { useText } from 'vaults-ui';

import { ownedAddressFor } from '../accounts/owned-address.js';
import { accountNamesOf, openAccountOf } from '../accounts/wallet-names.js';
import { sendRecordsFor } from '../chain/pending.js';
import type { RehearsalScenario } from '../chain/rehearsal.js';
import type { Recipient } from '../chain/send.js';
import { AmountError, parseRecipient, starsFromNight } from '../chain/send.js';
import type { SendWiring } from '../chain/send-context.js';
import { liveChain } from '../chain/the-live-chain.js';
import { NETWORK } from '../config.js';

/** The part of the browser's wake lock used here, which the project's types lack. Where it is refused, the person
 * is told to keep the screen on. */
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
    const walletId = walletIdOf(secret);
    return { names: accountNamesOf(walletId), account: openAccountOf(walletId) };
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
            pending: sendRecordsFor(secret, account),
            chain: liveChain
          }
        : wiring.rehearsalDoorsFor(identity, account, scenario),
    [wiring, mode, identity, secret, account, scenario]
  );
  return doors;
}

export type Parsed<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: string };
const tryParse = <T>(parse: () => T, why: (e: unknown) => string = messageOf): Parsed<T> => {
  try {
    return { ok: true, value: parse() };
  } catch (e) {
    return { ok: false, error: why(e) };
  }
};

/** The recipient and amount the person has typed, each parsed as they type. */
export function useSendForm() {
  const say = useText();
  const [recipientText, setRecipientText] = useState('');
  const [amountText, setAmountText] = useState('');

  /* Read back at each keystroke: the kind of address, the exact amount, or the refusal in its own words. */
  const recipientInfo: Parsed<Recipient> | null = useMemo(
    () => (recipientText.trim() ? tryParse(() => parseRecipient(recipientText, NETWORK)) : null),
    [recipientText]
  );
  const amountInfo: Parsed<bigint> | null = useMemo(
    () =>
      amountText.trim()
        ? tryParse(
            () => starsFromNight(amountText),
            (e) => {
              if (!(e instanceof AmountError)) return messageOf(e);
              return e.readings === undefined
                ? say(`send.amount.${e.code}`)
                : say('send.amount.two-ways-by-a-dot', { ...e.readings });
            }
          )
        : null,
    [amountText, say]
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
