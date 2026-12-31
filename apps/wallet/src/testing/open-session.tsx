/** A wallet opened in a test by a passkey that signs, with everything its screens are given. */
import type { Secret } from 'midnight-identity/keys/derivation';
import type { Passkey } from 'midnight-identity/passkey/verify';
import type { ReactNode } from 'react';
import { walletStore } from 'vaults-web-shared/the-wallets-store.js';
import { vi } from 'vitest';

import type { Session } from '../session.js';
import { SessionProvider, useSession } from '../session.js';
import { aPasskeyThatAnswers, type PasskeyThatAnswers } from './a-passkey-that-answers.js';
import { act, render } from './render.js';
import { aWalletHere } from './wallets-here.js';

export interface OpenSession extends PasskeyThatAnswers {
  readonly walletId: string;
  /** What the screens were last given. */
  readonly now: () => Session;
}

/** Waits by turns of its own, since a test of the time stops the timers that the testing library waits by. */
export async function until(isSo: () => boolean, otherwise: () => string): Promise<void> {
  for (let turn = 0; !isSo(); turn += 1) {
    if (turn === 500) throw new Error(otherwise());
    await act(() => new Promise<void>((resolve) => void setTimeout(resolve, 10)));
  }
}

/** Waits until the wallet is in this phase. */
export const reachesPhase = (now: () => Session, name: Session['phase']['name']): Promise<void> =>
  until(
    () => now().phase.name === name,
    () => `the wallet is ${now().phase.name}, not ${name}`
  );

/** Draws these screens over whatever this browser holds, and answers what they were last given. */
export function aSession(screens?: ReactNode): () => Session {
  let last: Session | null = null;
  const Held = (): ReactNode => {
    const session = useSession();
    last = session;
    return screens;
  };
  render(
    <SessionProvider>
      <Held />
    </SessionProvider>
  );
  return () => {
    if (last === null) throw new Error('nothing was drawn');
    return last;
  };
}

/** Keeps a wallet with one passkey, draws these screens over it, and unlocks it. */
export async function anOpenSession({
  secret,
  saysWhose = true,
  syncs = false,
  others = [],
  screens
}: {
  readonly secret?: Secret;
  readonly saysWhose?: boolean;
  readonly syncs?: boolean;
  /** Passkeys the wallet has beside the one that opens it. */
  readonly others?: readonly Passkey[];
  readonly screens?: ReactNode;
} = {}): Promise<OpenSession> {
  vi.stubGlobal('PublicKeyCredential', class {});
  const answering = await aPasskeyThatAnswers('cred-1', { saysWhose, syncs });
  const walletId = await aWalletHere({
    passkeys: [...others, answering.passkey],
    ...(secret === undefined ? {} : { secret })
  });
  const now = aSession(screens);
  await reachesPhase(now, 'locked');
  await act(() => now().unlock({ onlyTheOpenWallet: true }));
  await reachesPhase(now, 'unlocked');
  await until(
    () =>
      walletStore()
        .passkeysOf(walletId)
        .some((p) => p.signCount === 1),
    () => 'the sign-in is not saved'
  );
  answering.prompt.mockClear();
  return { ...answering, walletId, now };
}
