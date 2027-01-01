// @vitest-environment jsdom
/** A long part shown as codes that change by themselves, at a speed that harms nobody, and as text for a device with no camera. */
import { toBase64Url } from 'midnight-identity/passkey/bytes';
import QRCode from 'qrcode';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { EACH_SHOWN_MS } from '../lib/code-run.js';
import { act, cleanup, fireEvent, render, screen, waitFor } from '../testing/render.js';
import { CodeRun } from './code-run.js';

const some = (length: number): string => toBase64Url(crypto.getRandomValues(new Uint8Array(length)));
const shows = (payload: string) => render(<CodeRun payload={payload} caption="Point it here" testId="it" />);
const drawn = (): Promise<HTMLElement> => screen.findByRole('img', { name: 'Point it here' });
const passes = (times: number): void => {
  act(() => void vi.advanceTimersByTime(times * EACH_SHOWN_MS));
};
const at = (): string => document.querySelector('[data-code-run] > p')?.textContent ?? '';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('changes by itself through every code and round again, and stands still while it is paused', async () => {
  const payload = some(900);
  shows(payload);
  const first = (await drawn()).innerHTML;
  expect(at()).toBe('Code 1 of 3');
  passes(1);
  expect(at()).toBe('Code 2 of 3');
  /* RED WHEN: the number changes and the picture under it does not. */
  expect((await drawn()).innerHTML).not.toBe(first);
  passes(2);
  expect(at()).toBe('Code 1 of 3');
  fireEvent.click(screen.getByText('Pause'));
  passes(5);
  expect(at()).toBe('Code 1 of 3');
  fireEvent.click(screen.getByText('Previous'));
  expect(at()).toBe('Code 3 of 3');
  fireEvent.click(screen.getByText('Play'));
  passes(1);
  expect(at()).toBe('Code 1 of 3');
  fireEvent.click(screen.getByText('Next'));
  passes(5);
  /* RED WHEN: a code that a person turned to goes on by itself before it is read. */
  expect(at()).toBe('Code 2 of 3');
  expect(screen.getByTestId('it').textContent).toBe(payload);
});

it('waits for a press where the person asked their device for less movement', async () => {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('prefers-reduced-motion') }));
  shows(some(900));
  await drawn();
  passes(5);
  /* RED WHEN: codes flash at somebody whom that makes ill. */
  expect(at()).toBe('Code 1 of 3');
  expect(screen.getByText('Press Next once the other device has read this one.')).toBeTruthy();
});

it('says so when the picture cannot be drawn, and leaves the text', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  const drawing = vi.spyOn(QRCode, 'toString').mockRejectedValue(new TypeError('it did not load'));
  for (const payload of [some(900), some(32)]) {
    shows(payload);
    /* RED WHEN: a person holds a camera to a page that has no picture and says nothing of it. */
    expect(await screen.findByText(/^The picture could not be drawn/u)).toBeTruthy();
    expect(screen.queryByText(/They change by themselves/u)).toBeNull();
    expect(screen.getByTestId('it').textContent).toBe(payload);
    cleanup();
  }
  drawing.mockRestore();
});

it('is one still code where the part is short', async () => {
  shows(some(32));
  await waitFor(() => expect(screen.getByRole('img')).toBeTruthy());
  expect(document.querySelector('[data-code-run]')).toBeNull();
  expect(screen.queryByText('Pause')).toBeNull();
});
