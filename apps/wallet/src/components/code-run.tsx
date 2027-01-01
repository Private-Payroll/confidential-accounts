/** A part of a pairing as the other device's camera reads it: one code, or a run of codes that change by themselves. */
import { fromBase64Url } from 'midnight-identity/passkey/bytes';
import type { ReactNode } from 'react';
import { useEffect, useMemo, useState } from 'react';
import { Button, useText } from 'vaults-ui';

import { BYTES_IN_A_CODE, EACH_SHOWN_MS, runOf } from '../lib/code-run.js';
import { AsText, CodePicture, PictureNotDrawn, QrPanel, useDrawnCodes } from './qr.js';

interface Shown {
  /** What this device made, as text. */
  readonly payload: string;
  readonly caption: string;
  readonly testId: string;
}

/** Whether the person asked their device for less movement: the codes then change only when they press. */
const wantsLessMotion = (): boolean =>
  typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Lightly guarded, since a run is read again and again: that keeps each code small enough for a poor camera. */
const OF_A_RUN = { errorCorrectionLevel: 'L', margin: 4 } as const;

export function CodeRun(shown: Shown): ReactNode {
  const whole = useMemo(() => fromBase64Url(shown.payload), [shown.payload]);
  return whole.length <= BYTES_IN_A_CODE ? (
    <QrPanel {...shown} />
  ) : (
    <Run key={shown.payload} {...shown} whole={whole} />
  );
}

function Run({ payload, caption, testId, whole }: Shown & { readonly whole: Uint8Array }): ReactNode {
  const say = useText();
  const codes = useMemo(() => runOf(whole), [whole]);
  const drawn = useDrawnCodes(codes, OF_A_RUN);
  const svgs = drawn === 'not-drawn' ? null : drawn;
  const [at, setAt] = useState(0);
  const [isPaused, setIsPaused] = useState(wantsLessMotion);
  const of = codes.length;
  const step = (by: number): void => setAt((now) => (now + by + of) % of);
  const runs = !isPaused && svgs !== null;
  useEffect(() => {
    if (!runs) return undefined;
    const each = setInterval(() => setAt((now) => (now + 1) % of), EACH_SHOWN_MS);
    return () => {
      clearInterval(each);
    };
  }, [runs, of]);
  const svg = svgs?.[at];
  if (drawn === 'not-drawn')
    return (
      <div className="qr-block" data-code-run={of}>
        <PictureNotDrawn />
        <AsText payload={payload} testId={testId} />
      </div>
    );
  return (
    <div className="qr-block" data-code-run={of}>
      {svg !== undefined && <CodePicture svg={svg} caption={caption} />}
      <p className="m-0 mt-2 font-medium">{say('code.of', { n: at + 1, of })}</p>
      <p className="muted small qr-caption">{say(isPaused ? 'code.press-next' : 'code.change')}</p>
      <div className="mt-2 flex flex-wrap justify-center gap-2">
        <Button type="button" size="sm" variant="outline" onClick={() => setIsPaused(!isPaused)}>
          {say(isPaused ? 'code.go-on' : 'code.pause')}
        </Button>
        {[
          [-1, 'code.previous'],
          [1, 'code.next']
        ].map(([by, name]) => (
          <Button
            key={name}
            type="button"
            size="sm"
            variant="outline"
            onClick={() => {
              setIsPaused(true);
              step(Number(by));
            }}
          >
            {say(String(name))}
          </Button>
        ))}
      </div>
      <AsText payload={payload} testId={testId} />
    </div>
  );
}
