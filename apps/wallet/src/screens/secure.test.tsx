// @vitest-environment jsdom
import { newSecret } from 'midnight-identity/keys/derivation';
import { splitSecret } from 'midnight-identity/recovery/pieces';
import { walletIdOf } from 'midnight-identity/store';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { piecesOf, placePieces } from '../accounts/pieces.js';
import { nameAccount } from '../accounts/wallet-names.js';
import { InASession } from '../testing/in-a-session.js';
import { cleanup, fireEvent, render, screen, waitFor } from '../testing/render.js';
import { aFreshBrowser, aWalletHere } from '../testing/wallets-here.js';
import { Secure } from './secure.js';
import { DEFAULT_CANDIDATES, holderOf, planFromCandidates } from './secure-plan.js';

const mount = (secret: Uint8Array): void => {
  render(<Secure secret={secret} />);
};

beforeEach(async () => {
  cleanup();
  await aFreshBrowser();
});

/** Walk: plan → cut → tick all cards → continue → read the chosen piece's
 * bytes off the cards view we captured before leaving it → type → finish. */
async function driveToDone(): Promise<void> {
  fireEvent.click(screen.getByText('Cut the wallet into pieces'));
  await waitFor(() => expect(screen.getByTestId('piece-bytes-0')).toBeTruthy());
  await placesAndProves();
}
/** From the cards to the end. */
async function placesAndProves(): Promise<void> {
  const bytesByIndex = [0, 1, 2].map((i) =>
    (screen.getByTestId(`piece-bytes-${i}`).textContent ?? '').replace(/\s+/g, '')
  );
  for (const box of screen.getAllByRole('checkbox')) fireEvent.click(box);
  fireEvent.click(screen.getByText(/are placed, continue/));
  /* The prove step names which piece it wants; no bytes are on screen. */
  const prompt = await screen.findByText(/Read one piece back from its card/);
  expect(prompt).toBeTruthy();
  const which = Number((screen.getByText(/^piece \d+: /).textContent?.match(/piece (\d+)/) ?? [])[1]) - 1;
  fireEvent.change(screen.getByRole('textbox'), { target: { value: bytesByIndex[which] } });
  fireEvent.click(screen.getByText(/, finish$/));
  await waitFor(() => expect(screen.getByText('Recovery pieces made.')).toBeTruthy());
}

describe('the suggested plan, reorder-proof', () => {
  it('is 2-of-3 from suggestDefault, and never this device, said on screen', () => {
    mount(newSecret());
    expect(screen.getByTestId('threshold').textContent).toContain('2');
    expect(screen.getByTestId('threshold').textContent).toContain('of 3');
    expect(screen.queryByDisplayValue(/this browser/)).toBeNull();
    expect(screen.getByText(/never includes the device you are using/)).toBeTruthy();
  });

  it('drops the this-device candidate WHEREVER it sits in the list', () => {
    /* The old assertion passed for the wrong reason: the device candidate was
     * fourth and slice(0,3) dropped it regardless. Put it FIRST. */
    const candidates = [...DEFAULT_CANDIDATES];
    const device = candidates.pop();
    if (!device) throw new Error('fixture broke');
    expect(device.isThisDevice).toBe(true);
    const plan = planFromCandidates([device, ...candidates]);
    expect(plan.rows).toHaveLength(3);
    expect(plan.rows.some((r) => r.detail === device.detail)).toBe(false);
  });

  it('the candidate list genuinely contains a this-device entry to drop', () => {
    expect(DEFAULT_CANDIDATES.some((c) => c.isThisDevice)).toBe(true);
  });
});

describe('the rules, live, in the library’s own words', () => {
  it('warns loudly at N-of-N, at the moment the numbers are chosen', () => {
    mount(newSecret());
    fireEvent.click(screen.getByLabelText('More pieces needed'));
    expect(screen.getByText(/Lose any one of them/)).toBeTruthy();
    expect((screen.getByText('Cut the wallet into pieces') as HTMLButtonElement).disabled).toBe(false);
  });

  it('the SAME place under two different kinds is ONE holder', () => {
    mount(newSecret());
    const kinds = screen.getAllByLabelText('Kind of place');
    const details = screen.getAllByLabelText('Who controls it');
    /* Another kind, another case and other spacing, and the same login in the world. */
    fireEvent.change(kinds[0]!, { target: { value: 'cloud' } });
    fireEvent.change(details[0]!, { target: { value: 'my Google Drive' } });
    fireEvent.change(kinds[1]!, { target: { value: 'file' } });
    fireEvent.change(details[1]!, { target: { value: 'My  google DRIVE' } });
    expect(screen.getByText(/Two pieces in one place are one piece/)).toBeTruthy();
    expect((screen.getByText('Cut the wallet into pieces') as HTMLButtonElement).disabled).toBe(true);
  });

  it('other direction: different places under one kind do NOT collide', () => {
    expect(holderOf({ kind: 'cloud', detail: 'Drive A' })).not.toBe(holderOf({ kind: 'cloud', detail: 'Drive B' }));
    /* And the kind carries nothing: same detail, any kinds, one holder. */
    expect(holderOf({ kind: 'cloud', detail: ' My Drive ' })).toBe(holderOf({ kind: 'file', detail: 'my  drive' }));
  });

  it('an empty detail is refused with checkPlan’s who-controls-it sentence', () => {
    mount(newSecret());
    const details = screen.getAllByLabelText('Who controls it');
    fireEvent.change(details[0]!, { target: { value: '   ' } });
    expect(screen.getByText(/does not say who controls it/)).toBeTruthy();
  });
});

describe('the passkey before the pieces', () => {
  it('and what follows it hold the wallet open: the cut, and again the writing down', async () => {
    const secret = newSecret();
    await aWalletHere({ secret });
    const held: Promise<unknown>[] = [];
    const whileWorking = <T,>(work: Promise<T>): Promise<T> => {
      held.push(work);
      return work;
    };
    render(
      <InASession idle={{ soon: false, stayOpen: () => undefined, whileWorking }}>
        <Secure secret={secret} />
      </InASession>
    );
    fireEvent.click(screen.getByText('Cut the wallet into pieces'));
    /* RED WHEN: a wallet locks itself between the passkey and the pieces, or before where they are is kept. */
    expect(held).toHaveLength(1);
    await waitFor(() => expect(screen.getByTestId('piece-bytes-0')).toBeTruthy());
    await placesAndProves();
    expect(held).toHaveLength(2);
  });

  it('that is not used cuts nothing and says so, and leaves the plan as it was', async () => {
    render(
      <InASession askAgain={() => Promise.resolve(null)}>
        <Secure secret={newSecret()} />
      </InASession>
    );
    fireEvent.click(screen.getByLabelText('More pieces needed'));
    fireEvent.click(screen.getByText('Cut the wallet into pieces'));
    /* RED WHEN: whoever sits down at an open wallet cuts it into pieces and takes them away. */
    expect(await screen.findByText('Your passkey was not used, so nothing was made.')).toBeTruthy();
    expect(screen.queryByTestId('piece-bytes-0')).toBeNull();
    expect(screen.getByTestId('threshold').textContent).toContain('any 3 of 3');
  });

  it('covers the pieces on the screen while the tab is hidden, and never on paper', async () => {
    mount(newSecret());
    fireEvent.click(screen.getByText('Cut the wallet into pieces'));
    const piece = await screen.findByTestId('piece-bytes-0');
    const covered = () => piece.closest('[data-covered]');
    expect(covered()).toBeNull();
    const state = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    fireEvent(document, new Event('visibilitychange'));
    /* RED WHEN: a phone's list of open apps shows the pieces, or a card printed as the page is hidden comes out empty. */
    await waitFor(() => expect(covered()?.className).toContain('[@media_screen]:invisible'));
    expect(piece.textContent).not.toBe('');
    state.mockReturnValue('visible');
    fireEvent(document, new Event('visibilitychange'));
    await waitFor(() => expect(covered()).toBeNull());
    state.mockRestore();
  });
});

describe('cards and printing', () => {
  it('every card has its OWN print button and there is no print-the-set button', async () => {
    mount(newSecret());
    fireEvent.click(screen.getByText('Cut the wallet into pieces'));
    await waitFor(() => expect(screen.getByTestId('piece-bytes-0')).toBeTruthy());
    expect(screen.getAllByText('Print this card')).toHaveLength(3);
    expect(screen.queryByText('Print the cards')).toBeNull();
    /* Each card says on its face that it must be kept apart. */
    expect(screen.getAllByText(/keep apart from the others/)).toHaveLength(3);
    /* And no card predicts. */
    expect(screen.queryByText(/still put it back/)).toBeNull();
  });

  it('printing one card marks exactly that card for the print stylesheet', async () => {
    /* Read inside the print job: what is marked at that moment is what lands on paper. */
    const targetsAtPrintTime: string[][] = [];
    const printSpy = vi.spyOn(window, 'print').mockImplementation(() => {
      targetsAtPrintTime.push(
        Array.from(
          document.querySelectorAll('.print-target [data-testid^="piece-bytes-"]'),
          (el) => el.getAttribute('data-testid') ?? ''
        )
      );
    });
    mount(newSecret());
    fireEvent.click(screen.getByText('Cut the wallet into pieces'));
    await waitFor(() => expect(screen.getByTestId('piece-bytes-0')).toBeTruthy());
    fireEvent.click(screen.getAllByText('Print this card')[1]!);
    await waitFor(() => expect(printSpy).toHaveBeenCalledTimes(1));
    /* One job ran, and at that moment exactly ONE card was the target: the
     * card whose own button was pressed. */
    expect(targetsAtPrintTime).toEqual([['piece-bytes-1']]);
    /* And the flag does not linger to leak into the NEXT print job. */
    await waitFor(() => expect(document.querySelectorAll('.print-target')).toHaveLength(0));
    printSpy.mockRestore();
  });
});

describe('the finish consumes evidence', () => {
  it('cuts without writing, refuses wrong bytes, accepts the card’s bytes, then records', async () => {
    const secret = newSecret();
    await aWalletHere({ secret });
    mount(secret);
    fireEvent.click(screen.getByText('Cut the wallet into pieces'));
    await waitFor(() => expect(screen.getByTestId('piece-bytes-0')).toBeTruthy());
    expect(piecesOf(walletIdOf(secret))).toBeNull();

    const bytesByIndex = [0, 1, 2].map((i) =>
      (screen.getByTestId(`piece-bytes-${i}`).textContent ?? '').replace(/\s+/g, '')
    );
    for (const box of screen.getAllByRole('checkbox')) fireEvent.click(box);
    fireEvent.click(screen.getByText(/are placed, continue/));
    await screen.findByText(/Read one piece back from its card/);

    /* No piece bytes are on screen at the proof step. */
    expect(screen.queryByTestId('piece-bytes-0')).toBeNull();
    /* Still nothing recorded. */
    expect(piecesOf(walletIdOf(secret))).toBeNull();

    /* RED WHEN: a browser sends a piece to its spelling check, or offers it to whoever types next. */
    const marks = ['spellcheck', 'autocomplete', 'autocapitalize', 'autocorrect', 'translate'];
    expect(marks.map((mark) => screen.getByRole('textbox').getAttribute(mark))).toEqual([
      'false',
      'off',
      'none',
      'off',
      'no'
    ]);

    /* Wrong bytes: refused, still nothing recorded. */
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'AAAA BBBB CCCC' } });
    fireEvent.click(screen.getByText(/, finish$/));
    expect(await screen.findByText(/does not match piece/)).toBeTruthy();
    expect(piecesOf(walletIdOf(secret))).toBeNull();

    /* The right bytes, read back from the card we captured. */
    const which = Number((screen.getByText(/^piece \d+: /).textContent?.match(/piece (\d+)/) ?? [])[1]) - 1;
    fireEvent.change(screen.getByRole('textbox'), { target: { value: bytesByIndex[which] } });
    fireEvent.click(screen.getByText(/, finish$/));
    await waitFor(() => expect(screen.getByText('Recovery pieces made.')).toBeTruthy());

    const record = piecesOf(walletIdOf(secret));
    expect(record).not.toBeNull();
    /* Paper is null; every other home is 'never'. */
    const paper = record?.pieces.find((p) => p.label.startsWith('Printed on paper'));
    const cloud = record?.pieces.find((p) => p.label.startsWith('A cloud account'));
    expect(paper?.lastVerified).toBeNull();
    expect(cloud?.lastVerified).toBe('never');
  });
});

it('asks the browser to keep the wallet once its pieces are placed, and is done though it refuses', async () => {
  const persist = vi.fn(() => Promise.reject(new Error('not here')));
  Object.defineProperty(navigator, 'storage', {
    configurable: true,
    value: { persist, persisted: () => Promise.resolve(false) }
  });
  const said = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  const secret = newSecret();
  await aWalletHere({ secret });
  mount(secret);
  await driveToDone();
  // RED WHEN: a wallet somebody took the trouble to secure may still be cleared by a browser that was never asked.
  await waitFor(() => expect(persist).toHaveBeenCalledTimes(1));
  said.mockRestore();
});

it('says of pieces that brought the wallet back that they did, never that they were cut and read back here', async () => {
  const secret = newSecret();
  await aWalletHere({ secret });
  const places = ['drive', 'safe'].map((holder) => ({ label: holder, holder }));
  await placePieces(secret, await splitSecret(secret, places, 2), { drive: 1, safe: 1 }, { partial: true });
  mount(secret);
  /* RED WHEN: a person who used two of their pieces is told that two are all there are, and that this wallet proved them. */
  expect(screen.getByText(/put back from 2 pieces\. There may be others/u)).toBeTruthy();
  expect(screen.queryByText(/read back from its card/u)).toBeNull();
});

describe('re-cutting', async () => {
  it('states the fact, names the old pieces, and keeps them on the record', async () => {
    const secret = newSecret();
    await aWalletHere({ secret });
    mount(secret);
    await driveToDone();

    cleanup();
    mount(secret);
    expect(screen.getByText('This wallet has recovery pieces.')).toBeTruthy();
    /* The fact, not an instruction, and the old holders by label. */
    expect(screen.getByText(/adds a way in and never removes one/)).toBeTruthy();
    expect(screen.getByText(/A cloud account of mine: my own cloud drive/)).toBeTruthy();
    expect(screen.queryByText(/collect and destroy/i)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Make a new set' }));
    await driveToDone();
    const record = piecesOf(walletIdOf(secret));
    expect(record?.superseded).toHaveLength(1);
    expect(record?.superseded[0]?.pieces.map((p) => p.label).join(' ')).toContain('cloud account');
  });
});

describe('the sheet: names ride with the map, and printing it prints it alone', async () => {
  it('the secured screen offers the sheet; the sheet carries the checked names and the caveat', async () => {
    const secret = newSecret();
    await nameAccount(await aWalletHere({ secret }), 1, 'Client money');
    mount(secret);
    await driveToDone();

    cleanup();
    mount(secret);
    fireEvent.click(screen.getByText('Print the sheet…'));

    /* The map and the names, on one page. */
    expect(screen.getByText('Where your pieces are')).toBeTruthy();
    expect(screen.getByText('Wallet names on this account')).toBeTruthy();
    expect(screen.getByText('“Client money”')).toBeTruthy();
    expect(screen.getByText('Subwallet 1')).toBeTruthy();
    /* The honest half, printed ON the sheet: it is a snapshot. */
    expect(screen.getAllByText(/names given or changed after it was made are not on\s+it/i).length).toBeGreaterThan(0);
    /* And a print button whose job is this page. */
    const printSpy = vi.spyOn(window, 'print').mockImplementation(() => undefined);
    fireEvent.click(screen.getByText('Print this sheet'));
    expect(printSpy).toHaveBeenCalledTimes(1);
    printSpy.mockRestore();
    /* No piece bytes anywhere near the sheet. */
    expect(/[A-Za-z0-9_-]{40,}/.test(document.body.textContent ?? '')).toBe(false);
  });

  it('a STRANGER’s names never reach the sheet, on paper', async () => {
    /* RED WHEN: another wallet's names, left in the place this wallet then uses, are printed on its sheet. */
    await nameAccount(await aWalletHere(), 2, 'Savings');
    const secret = newSecret();
    await aWalletHere({ secret: secret, passkeys: [] });
    mount(secret);
    await driveToDone();

    cleanup();
    mount(secret);
    fireEvent.click(screen.getByText('Print the sheet…'));
    expect(screen.getByText('Where your pieces are')).toBeTruthy();
    expect(screen.queryByText('“Savings”')).toBeNull();
    expect(screen.queryByText('Wallet names on this account')).toBeNull();
  });
});
