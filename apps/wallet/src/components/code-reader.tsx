/** Reads what the other device shows, by this device's camera or typed. The two digits that a person compares never pass here. */
import { toBase64Url } from 'midnight-identity/passkey/bytes';
import type { ReactNode } from 'react';
import { useEffect, useRef, useState } from 'react';
import { Button, useText } from 'vaults-ui';

import { type Gathered, isOfARun, RunGathered } from '../lib/code-run.js';
import { describeFailure } from '../lib/failure-text.js';
import type { codeInAPicture } from './code-in-a-picture.js';
import { TYPED_SECRET } from './typed-secret.js';
import { ErrorNote } from './ui.js';

type Reader = typeof codeInAPicture;

/** What reads a code in a picture, or null when it could not be loaded. */
const readerLoaded = (): Promise<Reader | null> =>
  import('./code-in-a-picture.js').then(
    (loaded) => loaded.codeInAPicture,
    (cause: unknown) => {
      console.warn('The reader of codes could not be loaded.', cause);
      return null;
    }
  );

/**
 * One look in this many uses the picture as it is. The others soften it first, since a picture as it is reads slowly in
 * poor light.
 */
const EACH_AS_IT_IS = 4;

/** The middle of what the camera sees, as large a square as there is: it is what the person is shown. */
function middleOf(video: HTMLVideoElement, canvas: HTMLCanvasElement): ImageData | null {
  const side = Math.min(video.videoWidth, video.videoHeight);
  canvas.width = side;
  canvas.height = side;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (context === null || side === 0) return null;
  const [left, top] = [(video.videoWidth - side) / 2, (video.videoHeight - side) / 2];
  context.drawImage(video, left, top, side, side, 0, 0, side, side);
  return context.getImageData(0, 0, side, side);
}

/** Reads a part the other device shows, a run of codes or one, by the camera where there is one or by typing it. */
export function ScanInput({
  label,
  actionLabel,
  onPayload,
  disabled
}: {
  readonly label: string;
  readonly actionLabel: string;
  onPayload(text: string): void;
  readonly disabled?: boolean;
}): ReactNode {
  const say = useText();
  const [isTyping, setIsTyping] = useState(false);
  const [read, setRead] = useState<Gathered | null>(null);
  const run = useRef(new RunGathered());
  const [typed, setTyped] = useState('');
  const [stream, setStream] = useState<MediaStream | null>(null);
  const reader = useRef<Reader | null>(null);
  const [cameraProblem, setCameraProblem] = useState<string | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const mountedRef = useRef(true);
  /* The latest handler, so a parent's re-render does not restart the camera. */
  const onPayloadRef = useRef(onPayload);
  useEffect(() => {
    onPayloadRef.current = onPayload;
  });

  useEffect(() => {
    // Set again, since effects are run twice over in development.
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const startCamera = async (): Promise<void> => {
    setCameraProblem(null);
    reader.current ??= await readerLoaded();
    if (!mountedRef.current) return;
    if (reader.current === null) {
      setCameraProblem(say('code.no-reader'));
      return;
    }
    try {
      const granted = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } }
      });
      /* A permission granted AFTER this input has gone away must not leave
       * the camera running for the life of the page. */
      if (!mountedRef.current) {
        granted.getTracks().forEach((track) => track.stop());
        return;
      }
      setStream(granted);
    } catch (e) {
      setCameraProblem(describeFailure(e));
    }
  };

  /* Wired after the <video> mounts, never in the click handler, where the ref is still null after an await.
   * Its cleanup is the one place the stream is stopped: on unmount, on stop and on a decode. */
  useEffect(() => {
    if (stream === null) return undefined;
    const video = videoRef.current;
    if (video === null) {
      /* The video renders whenever a stream is set, so this cannot happen —
       * but a stream nobody is looking at must still not stay live. */
      stream.getTracks().forEach((track) => track.stop());
      return undefined;
    }
    video.srcObject = stream;
    void Promise.resolve(video.play()).catch(() => {
      /* autoplay refusals are fine */
    });

    /** The part, once a code or the last of a run was read. */
    const takes = (code: Uint8Array): string | null => {
      if (!isOfARun(code)) return new TextDecoder().decode(code).trim() || null;
      const now = run.current.add(code);
      if (now !== null) setRead(now);
      return now?.whole == null ? null : toBase64Url(now.whole);
    };
    const canvas = document.createElement('canvas');
    let looks = 0;
    let live = true;
    let frame: number | null = null;
    const look = (): void => {
      if (!live) return;
      const picture = video.readyState === video.HAVE_ENOUGH_DATA ? middleOf(video, canvas) : null;
      const code =
        picture && reader.current?.(picture.data, picture.width, picture.height, looks % EACH_AS_IT_IS !== 0);
      if (picture !== null) looks += 1;
      const whole = code ? takes(code) : null;
      if (whole !== null) {
        live = false;
        setStream(null); /* cleanup below stops the tracks */
        onPayloadRef.current(whole);
        return;
      }
      frame = requestAnimationFrame(look);
    };
    frame = requestAnimationFrame(look);

    return () => {
      live = false;
      if (frame !== null) cancelAnimationFrame(frame);
      stream.getTracks().forEach((track) => track.stop());
    };
  }, [stream]);

  const cameraPossible = typeof navigator !== 'undefined' && Boolean(navigator.mediaDevices?.getUserMedia);

  const stop = (): void => setStream(null);
  return (
    <div className="scan-input flex flex-col gap-3">
      {stream !== null && (
        <div className="scan-video-wrap">
          <video ref={videoRef} className="scan-video" playsInline muted aria-label={say('code.camera-sees')} />
          <p className="m-0 mt-2 text-sm" role="status">
            {read !== null && <strong>{say('code.read', { have: read.have, of: read.of })} </strong>}
            {say('code.keep-pointed')}
          </p>
        </div>
      )}
      <ErrorNote message={cameraProblem} />
      <div className="flex flex-wrap gap-2">
        {cameraPossible && stream === null && (
          <Button type="button" disabled={disabled} onClick={() => void startCamera()}>
            {say('code.use-camera')}
          </Button>
        )}
        {cameraPossible && !isTyping && (
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              stop();
              setIsTyping(true);
            }}
          >
            {say('code.type-instead')}
          </Button>
        )}
        {stream !== null && (
          <Button type="button" variant="ghost" onClick={stop}>
            {say('code.stop-camera')}
          </Button>
        )}
      </div>
      {(isTyping || !cameraPossible) && (
        <form
          className="flex flex-col gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            const text = typed.replace(/\s+/gu, '');
            if (text === '') return;
            setTyped('');
            onPayload(text);
          }}
        >
          <textarea
            rows={3}
            {...TYPED_SECRET}
            aria-label={label}
            placeholder={say('code.type-exactly')}
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
          />
          <div>
            <Button type="submit" disabled={disabled === true || typed.trim() === ''}>
              {actionLabel}
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}
