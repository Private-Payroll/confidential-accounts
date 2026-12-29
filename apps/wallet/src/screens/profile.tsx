// The My profile screen.
import type { Secret } from 'midnight-identity/keys/derivation';
import type { Registry } from 'midnight-identity/profile/attributes';
import { REGISTRY } from 'midnight-identity/profile/attributes';
import type { Profile } from 'midnight-identity/profile/model';
import { changed, emptyProfile, ProfileError } from 'midnight-identity/profile/model';
import type { Opened } from 'midnight-identity/profile/seal';
import { changeProfile, loadProfile } from 'midnight-identity/profile/store';
import { StorageError, walletIdOf } from 'midnight-identity/store';
import type { ReactNode } from 'react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, useText } from 'vaults-ui';
import { walletStore } from 'vaults-web-shared/the-wallets-store.js';

import { StatusAlert } from '../components/status.js';
import { UnopenableDetails } from '../components/unopenable-details.js';
import { whyIn } from '../lib/storage-words.js';
import { hrefOf } from '../routes.js';
import { AttributeSection } from './profile-fields.js';
import { SentRecord, StaleList } from './profile-history.js';

// Home rather than back one step: a reload costs an unlock, so the browser's back is no way out.
function BackToWallet(): ReactNode {
  return (
    <p className="m-0">
      <Button asChild variant="ghost" size="sm">
        <a href={hrefOf('home')}>← Back to your wallet</a>
      </Button>
    </p>
  );
}

function useProfile(walletId: string) {
  const say = useText();
  const [profile, setProfile] = useState<Profile | null>(null);
  const [state, setState] = useState<Opened | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    void loadProfile(walletStore().of(walletId)).then((opened) => {
      if (!alive) return;
      setState(opened);
      setProfile(opened.of === 'profile' ? opened.profile : emptyProfile(Date.now()));
    });
    return () => {
      alive = false;
    };
  }, [walletId]);

  /** Makes a change on the details as they are kept now, and answers what refuses it, or null. */
  const guarded = useCallback(
    async (change: (now: Profile) => Profile): Promise<string | null> => {
      try {
        setProfile(await changeProfile(walletStore().of(walletId), change));
        return null;
      } catch (e) {
        if (e instanceof ProfileError) return e.message;
        return e instanceof StorageError ? whyIn(say, e) : 'That could not be done.';
      }
    },
    [say, walletId]
  );

  const stale = useMemo(() => (profile === null ? [] : changed(profile)), [profile]);

  return { profile, state, problem, setProblem, guarded, stale };
}

function Unopenable({ state }: { readonly state: Extract<Opened, { readonly of: 'unopenable' }> }): ReactNode {
  return (
    <>
      <BackToWallet />
      <h1>My profile</h1>
      <UnopenableDetails code={state.code}>Nothing has been changed or deleted.</UnopenableDetails>
      <p style={{ marginTop: '1.5rem' }}>
        <a href={hrefOf('home')}>← Back to your wallet</a>
      </p>
    </>
  );
}

/** Every field comes from the registry; nothing here knows an attribute's name. */
export function ProfileScreen({
  secret,
  registry = REGISTRY
}: {
  readonly secret: Secret;
  /** Replaceable, so a test can drive the screen with one more entry. */
  readonly registry?: Registry;
}): ReactNode {
  const { profile, state, problem, setProblem, guarded, stale } = useProfile(walletIdOf(secret));

  if (profile === null || state === null) {
    return (
      <>
        <h1>My profile</h1>
        <p className="muted">Opening…</p>
      </>
    );
  }

  // A store that could not be opened is shown, never replaced by an empty profile.
  if (state.of === 'unopenable') return <Unopenable state={state} />;

  return (
    <>
      <BackToWallet />
      <h1>My profile</h1>
      <p className="lede">
        Facts about you, kept in this browser and nowhere else. They are encrypted here, no server of ours ever sees
        them, and nothing leaves this wallet unless you approve it, one detail at a time.
      </p>

      {problem !== null && (
        <StatusAlert tone="danger" title="Not saved">
          {problem}
        </StatusAlert>
      )}
      <StaleList stale={stale} />

      {registry.all.map((definition) => (
        <AttributeSection
          key={definition.name}
          definition={definition}
          profile={profile}
          registry={registry}
          guarded={guarded}
          setProblem={setProblem}
        />
      ))}

      <SentRecord profile={profile} />

      <p style={{ marginTop: '1.5rem' }}>
        <a href={hrefOf('home')}>← Back to your wallet</a>
      </p>
    </>
  );
}
