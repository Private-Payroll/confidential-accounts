/** A short code drawn as a QR code, with its text form under it. */
import type { ReactNode } from 'react';
import { useEffect, useMemo, useState } from 'react';
import { useText } from 'vaults-ui';

import { CopyButton } from './ui.js';

/** The text form of a code, for a device with no camera. */
export function AsText({ payload, testId }: { readonly payload: string; readonly testId: string }): ReactNode {
  const say = useText();
  return (
    <details className="reveal">
      <summary>{say('code.as-text')}</summary>
      <div className="mono qr-text" data-testid={testId}>
        {payload}
      </div>
      <CopyButton text={payload} label={say('code.copy')} />
    </details>
  );
}

/** One picture of a code, drawn on this device from what this device made. */
export function CodePicture({ svg, caption }: { readonly svg: string; readonly caption: string }): ReactNode {
  return <div className="qr-panel" role="img" aria-label={caption} dangerouslySetInnerHTML={{ __html: svg }} />;
}

/** Said in the place of a picture that did not come: the text form is there all the same. */
export function PictureNotDrawn(): ReactNode {
  const say = useText();
  return (
    <p className="m-0 text-sm" role="status">
      {say('code.not-drawn')}
    </p>
  );
}

/** How a code is drawn: how much of it may be spoiled, and the white around it. */
interface Look {
  readonly errorCorrectionLevel: 'L' | 'M';
  readonly margin: number;
}
type Drawn = readonly string[] | 'not-drawn';

/**
 * Each of these as a picture, or null while they are drawn. What draws them loads with the first one shown.
 *
 * @param codes the same list each time it is drawn, or they are drawn again.
 */
export function useDrawnCodes(codes: readonly (string | Uint8Array)[], look: Look): Drawn | null {
  const { errorCorrectionLevel, margin } = look;
  const [drawn, setDrawn] = useState<{ readonly of: unknown; readonly as: Drawn } | null>(null);
  useEffect(() => {
    let stale = false;
    const shows = (as: Drawn): void => {
      if (!stale) setDrawn({ of: codes, as });
    };
    import('qrcode')
      .then(({ default: draw }) => {
        const options = { type: 'svg', errorCorrectionLevel, margin } as const;
        return Promise.all(
          codes.map((data) => draw.toString(typeof data === 'string' ? data : [{ data, mode: 'byte' }], options))
        );
      })
      .then(shows, (cause: unknown) => {
        console.warn('A code could not be drawn.', cause);
        shows('not-drawn');
      });
    return () => {
      stale = true;
    };
  }, [codes, errorCorrectionLevel, margin]);
  return drawn?.of === codes ? drawn.as : null;
}

const ONE_CODE: Look = { errorCorrectionLevel: 'M', margin: 1 };

export function QrPanel({
  payload,
  caption,
  testId,
  bare = false
}: {
  readonly payload: string;
  readonly caption: string;
  readonly testId: string;
  /** Leaves out the text form and its copy button, for a caller that already shows both. */
  readonly bare?: boolean;
}): ReactNode {
  const codes = useMemo(() => [payload], [payload]);
  const drawn = useDrawnCodes(codes, ONE_CODE);
  const svg = drawn?.[0];
  return (
    <div className="qr-block">
      {drawn === 'not-drawn' ? (
        <PictureNotDrawn />
      ) : (
        <>
          {svg !== undefined && <CodePicture svg={svg} caption={caption} />}
          <p className="muted small qr-caption">{caption}</p>
        </>
      )}
      {!bare && <AsText payload={payload} testId={testId} />}
    </div>
  );
}
