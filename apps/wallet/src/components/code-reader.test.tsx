// @vitest-environment jsdom
import { toBase64Url } from 'midnight-identity/passkey/bytes';
import QRCode from 'qrcode';
import { standIn } from 'vaults-web-shared/vault-operation.test-support.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { runOf } from '../lib/code-run.js';
import { act, cleanup, configure, fireEvent, render, screen, waitFor } from '../testing/render.js';
import { ScanInput } from './code-reader.js';

/* A real QR code, drawn by the library the panels use, goes from a stubbed camera frame through the real decoder to
 * `onPayload`. Only the browser's own parts are stood in for: the camera, the video element, the frames and the canvas. */

/** A real QR code for `payload`, as the RGBA pixels a camera frame would carry. */
function qrFrame(payload: string | Uint8Array): ImageData {
  const qr = QRCode.create(typeof payload === 'string' ? payload : [{ data: payload, mode: 'byte' }], {
    errorCorrectionLevel: typeof payload === 'string' ? 'M' : 'L'
  });
  const size = qr.modules.size;
  const scale = 4;
  const margin = 4 * scale;
  const dim = size * scale + margin * 2;
  const data = new Uint8ClampedArray(dim * dim * 4).fill(255);
  for (let row = 0; row < size; row += 1) {
    for (let col = 0; col < size; col += 1) {
      if (!qr.modules.get(row, col)) continue;
      for (let dy = 0; dy < scale; dy += 1) {
        for (let dx = 0; dx < scale; dx += 1) {
          const at = ((margin + row * scale + dy) * dim + (margin + col * scale + dx)) * 4;
          data[at] = 0;
          data[at + 1] = 0;
          data[at + 2] = 0;
        }
      }
    }
  }
  return standIn<ImageData>({ data, width: dim, height: dim });
}

const PAYLOAD = 'AZUia94oJS7zQAlnmtC4mJKjSwIKTzDrnKYGA60UbNcSAAABo';

const nothing = (): void => undefined;
/** What the camera sees at each look. */
const sees = (frame: () => ImageData) =>
  vi
    .spyOn(HTMLCanvasElement.prototype, 'getContext')
    .mockReturnValue(standIn<CanvasRenderingContext2D>({ drawImage: nothing, getImageData: frame }));
let frames: FrameRequestCallback[] = [];
const pumpFrame = (): void => {
  const next = frames.shift();
  next?.(0);
};

const stopSpy = vi.fn();
const fakeStream = standIn<MediaStream>({ getTracks: () => [standIn<MediaStreamTrack>({ stop: stopSpy })] });

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
  frames = [];
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    frames.push(cb);
    return frames.length;
  });
  vi.stubGlobal('cancelAnimationFrame', nothing);
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia: vi.fn().mockResolvedValue(fakeStream) }
  });
  /* jsdom's media elements do not play; the component only needs them to
   * accept a stream and report a decodable frame. */
  Object.defineProperty(HTMLMediaElement.prototype, 'play', {
    configurable: true,
    value: () => Promise.resolve()
  });
  Object.defineProperty(HTMLMediaElement.prototype, 'srcObject', {
    configurable: true,
    set: nothing,
    get: () => null
  });
  Object.defineProperty(HTMLMediaElement.prototype, 'readyState', {
    configurable: true,
    get: () => 4 /* HAVE_ENOUGH_DATA */
  });
  for (const side of ['videoWidth', 'videoHeight'])
    Object.defineProperty(HTMLVideoElement.prototype, side, { configurable: true, get: () => 720 });
  sees(() => qrFrame(PAYLOAD));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  Reflect.deleteProperty(HTMLMediaElement.prototype, 'play');
  Reflect.deleteProperty(HTMLMediaElement.prototype, 'srcObject');
  Reflect.deleteProperty(HTMLMediaElement.prototype, 'readyState');
  Reflect.deleteProperty(HTMLVideoElement.prototype, 'videoWidth');
  Reflect.deleteProperty(HTMLVideoElement.prototype, 'videoHeight');
  Reflect.deleteProperty(navigator, 'mediaDevices');
});

const READER = './code-in-a-picture.js';
const press = () => fireEvent.click(screen.getByText('Use this device’s camera'));

describe('the reader of codes, which is loaded when the camera is asked for', () => {
  afterEach(() => {
    vi.doUnmock(READER);
  });

  it('scans once it has come, however late, and the camera waits for it', async () => {
    let come = nothing;
    vi.doMock(READER, async (real) => {
      await new Promise<void>((resolve) => {
        come = resolve;
      });
      return real();
    });
    const onPayload = vi.fn();
    render(<ScanInput label="the code" actionLabel="Use it" onPayload={onPayload} />);
    press();
    await new Promise((r) => setTimeout(r, 20));
    /* RED WHEN: the camera is on while nothing here can read what it sees. */
    expect(navigator.mediaDevices.getUserMedia).not.toHaveBeenCalled();
    come();
    await waitFor(() => expect(document.querySelector('video')).not.toBeNull());
    pumpFrame();
    await waitFor(() => expect(onPayload).toHaveBeenCalledWith(PAYLOAD));
  });

  it('that cannot be loaded is told, with the camera never started and the typed way still there', async () => {
    vi.doMock(READER, () => {
      throw new TypeError('Failed to fetch dynamically imported module: https://wallet.example/assets/x.js');
    });
    const onPayload = vi.fn();
    render(<ScanInput label="the code" actionLabel="Use it" onPayload={onPayload} />);
    press();
    /* RED WHEN: a press does nothing a person can see, or shows them the address of a file. */
    expect((await screen.findByRole('alert')).textContent).toBe(
      'The part of this wallet that reads a code from the camera could not be loaded, so the camera was not started. ' +
        'Try again, or paste it instead.'
    );
    expect(navigator.mediaDevices.getUserMedia).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Paste it instead'));
    fireEvent.change(screen.getByLabelText('the code'), { target: { value: PAYLOAD } });
    fireEvent.click(screen.getByText('Use it'));
    expect(onPayload).toHaveBeenCalledWith(PAYLOAD);
    /* The next press asks for it again, and scans. */
    vi.doUnmock(READER);
    press();
    await waitFor(() => expect(document.querySelector('video')).not.toBeNull());
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('the camera path actually scans', () => {
  it('drives a QR frame through the real decoder to onPayload, then releases the camera', async () => {
    const onPayload = vi.fn();
    render(<ScanInput label="the code" actionLabel="Use it" onPayload={onPayload} />);

    fireEvent.click(screen.getByText('Use this device’s camera'));
    /* The video only exists once the stream lands — and the loop must start
     * anyway, which is exactly what the earlier version failed to do. */
    await waitFor(() => expect(document.querySelector('video')).not.toBeNull());
    expect(frames.length).toBeGreaterThan(0);

    pumpFrame();
    await waitFor(() => expect(onPayload).toHaveBeenCalledWith(PAYLOAD));
    expect(onPayload).toHaveBeenCalledTimes(1);
    /* Decoding stops the camera — through the effect's cleanup, the one
     * place the stream is released. */
    await waitFor(() => expect(stopSpy).toHaveBeenCalled());
    expect(document.querySelector('video')).toBeNull();
  });

  it('a frame with no code keeps looking instead of giving up', async () => {
    sees(() => standIn<ImageData>({ data: new Uint8ClampedArray(400).fill(255), width: 10, height: 10 }));
    const onPayload = vi.fn();
    render(<ScanInput label="the code" actionLabel="Use it" onPayload={onPayload} />);
    fireEvent.click(screen.getByText('Use this device’s camera'));
    await waitFor(() => expect(document.querySelector('video')).not.toBeNull());
    pumpFrame();
    pumpFrame();
    expect(onPayload).not.toHaveBeenCalled();
    /* Still scheduled — the loop is alive. */
    expect(frames.length).toBeGreaterThan(0);
  });

  it('"Stop the camera" stops the tracks and brings the button back', async () => {
    render(<ScanInput label="the code" actionLabel="Use it" onPayload={nothing} />);
    fireEvent.click(screen.getByText('Use this device’s camera'));
    await waitFor(() => expect(document.querySelector('video')).not.toBeNull());
    fireEvent.click(screen.getByText('Stop the camera'));
    expect(stopSpy).toHaveBeenCalled();
    expect(document.querySelector('video')).toBeNull();
    expect(screen.getByText('Use this device’s camera')).toBeTruthy();
  });

  it('starts also where the page is drawn twice over, as it is while the wallet is worked on', async () => {
    configure({ reactStrictMode: true });
    render(<ScanInput label="the code" actionLabel="Use it" onPayload={nothing} />);
    configure({ reactStrictMode: false });
    press();
    /* RED WHEN: the button does nothing at all, and says nothing. */
    await waitFor(() => expect(document.querySelector('video')).not.toBeNull());
  });

  it('a permission granted after the screen has gone does not leave the camera running', async () => {
    let grant: (stream: MediaStream) => void = nothing;
    vi.mocked(navigator.mediaDevices.getUserMedia).mockReturnValue(
      new Promise((resolve) => {
        grant = resolve;
      })
    );
    const view = render(<ScanInput label="the code" actionLabel="Use it" onPayload={nothing} />);
    press();
    await waitFor(() => expect(navigator.mediaDevices.getUserMedia).toHaveBeenCalled());
    view.unmount();
    grant(fakeStream);
    await waitFor(() => expect(stopSpy).toHaveBeenCalled());
  });
});

describe('a run of codes', () => {
  const some = (length: number): Uint8Array => crypto.getRandomValues(new Uint8Array(length));

  it('is gathered as it changes, in any order, told as it goes, and given whole once, with another run passed over', async () => {
    const whole = some(700);
    const [a, b, c] = runOf(whole).map((code) => qrFrame(code));
    const [other] = runOf(some(700)).map((code) => qrFrame(code));
    const seen = [b, b, other, c, a].filter((frame) => frame !== undefined);
    let look = 0;
    sees(() => seen[look++] ?? qrFrame('nothing more'));
    const onPayload = vi.fn();
    render(<ScanInput label="the code" actionLabel="Use it" onPayload={onPayload} />);
    press();
    await waitFor(() => expect(document.querySelector('video')).not.toBeNull());
    const told: string[] = [];
    for (let i = 0; i < 4; i += 1) {
      act(pumpFrame);
      told.push(screen.getByRole('status').textContent.replace(' Keep it pointed at the codes.', ''));
    }
    expect(told).toEqual(['1 of 3 read.', '1 of 3 read.', '1 of 3 read.', '2 of 3 read.']);
    expect(onPayload).not.toHaveBeenCalled();
    act(pumpFrame);
    /* RED WHEN: a device opens what two runs of codes made together, or goes on scanning what it has. */
    expect(onPayload.mock.calls).toEqual([[toBase64Url(whole)]]);
    await waitFor(() => expect(stopSpy).toHaveBeenCalled());
  });

  it('that is typed is given without the spaces a person or a line break puts in', () => {
    const onPayload = vi.fn();
    Reflect.deleteProperty(navigator, 'mediaDevices');
    render(<ScanInput label="the code" actionLabel="Use it" onPayload={onPayload} />);
    fireEvent.change(screen.getByLabelText('the code'), { target: { value: ' AZUia9\n4oJS7 ' } });
    fireEvent.click(screen.getByText('Use it'));
    expect(onPayload).toHaveBeenCalledWith('AZUia94oJS7');
    /* RED WHEN: a browser's own spelling check sends a part of the wallet to a server. */
    expect(screen.getByLabelText('the code').getAttribute('spellcheck')).toBe('false');
  });
});
