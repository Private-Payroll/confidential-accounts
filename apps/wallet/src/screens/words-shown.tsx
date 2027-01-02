/** The words themselves, and the three typed from the paper that show they were written down. */
import { WalletKinds } from 'midnight-identity/store';
import type { ReactNode } from 'react';
import { useRef, useState } from 'react';
import { Button, Input, Label, useText } from 'vaults-ui';
import { walletStore } from 'vaults-web-shared/the-wallets-store.js';

import { useWaysBack } from '../accounts/can-come-back.js';
import { CoveredWhenHidden } from '../components/covered-when-hidden.js';
import { StatusAlert } from '../components/status.js';
import { TYPED_SECRET } from '../components/typed-secret.js';
import { ErrorNote } from '../components/ui.js';
import { day } from '../lib/day.js';
import { useFocusHere } from '../lib/focus-here.js';
import { whyIn } from '../lib/storage-words.js';
import { ORIGIN } from '../page-origin.js';
import { hrefOf } from '../routes.js';
import type { WayOut } from './words-closed.js';
import { LeaveIt, WhoseWords } from './words-closed.js';

const ASKED = 3;

/**
 * Picks which words are asked for with the browser's random source. Bytes that would make some words likelier are
 * thrown away.
 */
function threeOf(count: number): readonly number[] {
  const picked = new Set<number>();
  const even = 256 - (256 % count);
  while (picked.size < ASKED) {
    const [byte = 0] = crypto.getRandomValues(new Uint8Array(1));
    if (byte < even) picked.add((byte % count) + 1);
  }
  return [...picked].sort((a, b) => a - b);
}

export function TheWords({
  walletId,
  words,
  out
}: {
  readonly walletId: string;
  readonly words: readonly string[];
  readonly out: WayOut;
}): ReactNode {
  const [step, setStep] = useState<'read' | 'kept' | readonly number[]>('read');
  if (step === 'kept') return <Kept walletId={walletId} out={out} />;
  if (step === 'read')
    return <Read walletId={walletId} words={words} out={out} onWritten={() => setStep(threeOf(words.length))} />;
  return (
    <CheckThePaper
      walletId={walletId}
      words={words}
      asked={step}
      onAgain={() => setStep('read')}
      onRight={() => setStep('kept')}
    />
  );
}

function Read({
  walletId,
  words,
  out,
  onWritten
}: {
  readonly walletId: string;
  readonly words: readonly string[];
  readonly out: WayOut;
  readonly onWritten: () => void;
}): ReactNode {
  const say = useText();
  const here = useFocusHere<HTMLHeadingElement>();
  return (
    <div className="flex flex-col gap-4">
      <WhoseWords walletId={walletId} />
      <h1 className="m-0 outline-none" {...here}>
        {say('words.write')}
      </h1>
      <p className="m-0 text-muted-foreground">{say('words.write-where')}</p>
      <div className="print:hidden" translate="no">
        <CoveredWhenHidden>
          <ol className="plain grid grid-flow-col grid-cols-2 grid-rows-12 gap-x-6 gap-y-1" data-words>
            {words.map((word, i) => (
              <li key={i} className="flex gap-3" data-word>
                <span className="w-6 text-end text-muted-foreground tabular-nums">{i + 1}</span>
                <span className="font-medium">{word}</span>
              </li>
            ))}
          </ol>
        </CoveredWhenHidden>
      </div>
      <StatusAlert role={null} title={say('words.never-asked')}>
        {say('words.never-asked-by', { host: new URL(ORIGIN).host })}
      </StatusAlert>
      <p className="m-0 text-sm text-muted-foreground">{say('words.closes')}</p>
      <div className="flex flex-wrap gap-2">
        <Button type="button" onClick={onWritten}>
          {say('words.written')}
        </Button>
        <LeaveIt out={out} />
      </div>
    </div>
  );
}

function CheckThePaper({
  walletId,
  words,
  asked,
  onAgain,
  onRight
}: {
  readonly walletId: string;
  readonly words: readonly string[];
  readonly asked: readonly number[];
  readonly onAgain: () => void;
  readonly onRight: () => void;
}): ReactNode {
  const say = useText();
  const here = useFocusHere<HTMLHeadingElement>();
  // Read from the fields only when they are checked: a field whose value the page sets carries that value in an
  // attribute.
  const fields = useRef<Partial<Record<number, HTMLInputElement | null>>>({});
  const [wrong, setWrong] = useState<readonly number[]>([]);
  const [problem, setProblem] = useState<string | null>(null);

  const check = async (): Promise<void> => {
    const notRight = asked.filter((n) => fields.current[n]?.value.trim().toLowerCase() !== words[n - 1]);
    setWrong(notRight);
    setProblem(null);
    if (notRight.length > 0) return;
    const row = { kind: WalletKinds.words };
    try {
      await walletStore()
        .of(walletId)
        .change([row], () => ({ put: [{ ...row, value: { at: Date.now() } }], answer: undefined }));
      onRight();
    } catch (cause) {
      setProblem(whyIn(say, cause));
    }
  };
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        void check();
      }}
    >
      <WhoseWords walletId={walletId} />
      <h1 className="m-0 outline-none" {...here}>
        {say('words.check')}
      </h1>
      <p className="m-0 text-muted-foreground">{say('words.check-how')}</p>
      {asked.map((n) => (
        <div className="flex flex-col gap-2" key={n}>
          <Label htmlFor={`word-${n}`}>{say('words.number', { n })}</Label>
          <Input
            id={`word-${n}`}
            aria-label={say('words.number', { n })}
            aria-invalid={wrong.includes(n)}
            aria-describedby={wrong.includes(n) ? `not-word-${n}` : undefined}
            ref={(field) => {
              fields.current[n] = field;
            }}
            {...TYPED_SECRET}
          />
          {wrong.includes(n) && (
            <p id={`not-word-${n}`} className="m-0 text-sm text-destructive" role="alert">
              {say('words.wrong', { n })}
            </p>
          )}
        </div>
      ))}
      <ErrorNote message={problem} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit">{say('words.check-now')}</Button>
        <Button type="button" variant="ghost" onClick={onAgain}>
          {say('words.show-again')}
        </Button>
      </div>
    </form>
  );
}

function Kept({ walletId, out }: { readonly walletId: string; readonly out: WayOut }): ReactNode {
  const say = useText();
  const at = useWaysBack(walletId).words;
  const here = useFocusHere<HTMLDivElement>();
  return (
    <div className="flex flex-col gap-4">
      <div className="outline-none" {...here}>
        <StatusAlert tone="success" role="status" title={say('words.kept')}>
          {at === null ? undefined : say('words.kept-when', { day: day(at) })}
        </StatusAlert>
      </div>
      <h1 className="m-0">{say('words.keep-safe')}</h1>
      <p className="m-0 text-muted-foreground">{say('words.not-in-them')}</p>
      <StatusAlert role={null} title={say('words.in-the-middle')}>
        {say('words.close-this')}
      </StatusAlert>
      <div>
        <Button asChild>
          <a href={hrefOf('home')} onClick={out.onLater}>
            {say('words.to-wallet')}
          </a>
        </Button>
      </div>
    </div>
  );
}
