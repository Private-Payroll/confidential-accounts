/** A wallet's state as data and buttons, for tests that drive it without the screens; and a ceremony's raw answers. */
import type { ChallengeStore, verifyAssertion } from 'midnight-identity';
import type { Passkey } from 'midnight-identity/passkey/verify';
import { walletIdOf } from 'midnight-identity/store';
import type { ReactNode } from 'react';

import { SessionProvider, useSession } from '../session.js';
import { act, render, screen } from './render.js';

let pressed: Promise<unknown> = Promise.resolve();
/** Waits until what the last button started has ended, so that "it did not happen" is said of an act that is over. */
export const untilThePressEnds = (): Promise<void> =>
  act(async () => {
    await pressed;
  });

function Probe(): ReactNode {
  const held = useSession();
  const { phase, lock } = held;
  const presses: Readonly<Record<string, () => unknown>> = {
    create: () => held.createAccount(),
    unlock: () => held.unlock(),
    adopt: () => held.adoptPasskey(),
    lock,
    forget: () => {
      held.startOver();
    },
    prove: () => held.proveItIsYou(),
    keep: () => held.keepHereAgain(),
    again: () => {
      held.tryAgain();
    }
  };
  return (
    <div>
      <div data-testid="phase">{phase.name}</div>
      <div data-testid="error">{held.error ?? ''}</div>
      <div data-testid="why">{phase.name === 'broken' || phase.name === 'closed' ? phase.code : ''}</div>
      <div data-testid="proved">{phase.name === 'gone' ? String(phase.proved) : ''}</div>
      {/* The open secret itself, never what the store happens to hold. */}
      <div data-testid="open-id">
        {phase.name === 'unlocked' || phase.name === 'gone' ? walletIdOf(phase.secret) : ''}
      </div>
      <div data-testid="wallets">
        {held.wallets.map((w) => `${w.name ?? '(unnamed)'}${w.current ? '*' : ''}`).join(' | ')}
      </div>
      {held.wallets.map((w, i) => (
        <button key={w.id} type="button" onClick={() => held.switchTo(w.id)}>
          {`switch-${i}`}
        </button>
      ))}
      {Object.entries(presses).map(([name, press]) => (
        <button
          key={name}
          type="button"
          onClick={() => {
            pressed = Promise.resolve(press());
          }}
        >
          {name}
        </button>
      ))}
    </div>
  );
}

export const mountTheSession = (challenges?: ChallengeStore): void => {
  render(
    <SessionProvider {...(challenges ? { challenges } : {})}>
      <Probe />
    </SessionProvider>
  );
};

/** What the probe shows under a name. */
export const shown = (name: string): string => screen.getByTestId(name).textContent ?? '';

export const registrationFixture = {
  credentialId: 'cred-1',
  personHandle: 'cGVyc29uLTE',
  clientDataJSON: new Uint8Array(),
  authenticatorData: new Uint8Array(),
  publicKeySpki: new Uint8Array([1, 2, 3]),
  publicKeyAlgorithm: -7,
  transports: []
};

export const assertionFixture = (credentialId: string) => ({
  credentialId,
  clientDataJSON: new Uint8Array(),
  authenticatorData: new Uint8Array(),
  signature: new Uint8Array(),
  userHandle: 'cGVyc29uLTE'
});

/** What a sign-in that verified answers, for the passkey that signed. */
export const verifiedAs = (passkey: Passkey): Awaited<ReturnType<typeof verifyAssertion>> => ({
  personHandle: passkey.personHandle,
  signCount: passkey.signCount,
  userVerified: true,
  backedUpNow: passkey.backedUpNow,
  passkey
});
