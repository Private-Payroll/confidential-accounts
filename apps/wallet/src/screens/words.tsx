/** The page of one wallet's 24 words: closed until its passkey, then the words, then three of them typed from the paper. */
import type { ReactNode } from 'react';
import { useState } from 'react';
import { useText } from 'vaults-ui';
import { walletStore } from 'vaults-web-shared/the-wallets-store.js';

import { type FlowChrome, Shell } from '../components/ui.js';
import { whyIn } from '../lib/storage-words.js';
import type { WayOut } from './words-closed.js';
import { ClosedPage } from './words-closed.js';
import { TheWords } from './words-shown.js';

type Asked = 'not-yet' | 'asking' | 'not-used' | { readonly failed: string };

export function WordsPage({
  walletId,
  reveal,
  open,
  waiting = false,
  onLater
}: {
  readonly walletId: string;
  /** Asks for a passkey of this wallet and spells its words; null when it was not used. */
  readonly reveal: () => Promise<readonly string[] | null>;
  /** The keys of this wallet while they are in the page: the words go when they do, however it was closed. */
  readonly open: FlowChrome | null;
  /** A company waits in the tab that opened this one. */
  readonly waiting?: boolean;
  /** For a wallet made a moment ago, which has no other page yet. */
  readonly onLater?: () => void;
}): ReactNode {
  const say = useText();
  const [words, setWords] = useState<readonly string[] | null>(null);
  const [asked, setAsked] = useState<Asked>('not-yet');
  if (open === null && words !== null) setWords(null);

  const show = async (): Promise<void> => {
    setAsked('asking');
    try {
      const spelled = await reveal();
      setAsked(spelled === null ? 'not-used' : 'not-yet');
      if (spelled !== null) setWords(spelled);
    } catch (cause) {
      setAsked({ failed: whyIn(say, cause) });
    }
  };

  const out: WayOut = { waiting, ...(onLater === undefined ? {} : { onLater }) };
  return (
    <Shell narrow {...(open === null ? {} : { flow: open })}>
      {open !== null && words !== null ? (
        <TheWords walletId={walletId} words={words} out={out} />
      ) : (
        <ClosedPage
          walletId={walletId}
          hasPasskey={walletStore().passkeysOf(walletId).length > 0}
          asking={asked === 'asking'}
          notUsed={asked === 'not-used'}
          problem={typeof asked === 'object' ? asked.failed : null}
          show={() => void show()}
          out={out}
        />
      )}
    </Shell>
  );
}
