// @vitest-environment jsdom
import { Buffer as PolyfillBuffer } from 'buffer/';
import type { Placement } from 'midnight-identity';
import { identityFromSecret, newSecret, splitSecret } from 'midnight-identity';
import { walletIdOf, WalletKinds } from 'midnight-identity/store';
import type { TestBrowser } from 'midnight-identity/store/browser-store.test-support';
import { networkRecord } from 'vaults-core/core/networks.js';
import { walletStore } from 'vaults-web-shared/the-wallets-store.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { placePieces } from '../accounts/pieces.js';
import { BalanceEnginesContext } from '../chain/balance-context.js';
import type { BalanceEngine } from '../chain/balance-state.js';
import { readSends, sendRecordsFor } from '../chain/pending.js';
import type { PendingOutcome } from '../chain/send-record.js';
import { beingMade } from '../chain/sends-being-made.js';
import type { FollowsSends } from '../chain/sends-followed-here.js';
import { NETWORK } from '../config.js';
import { wordsHref } from '../routes.js';
import { aBrowserWith } from '../testing/open-wallet.js';
import { openReceive } from '../testing/receive-opened.js';
import { act, cleanup, fireEvent, render, screen, waitFor } from '../testing/render.js';
import { aFreshBrowser, aSecondTab, aWalletHere } from '../testing/wallets-here.js';
import { Home } from './home.js';
import { PendingSendsCard } from './home-payments.js';

/* The home screen marks an account secured only on this account's own record, never on a record of another one. */

/* Under jsdom only the npm `buffer` polyfill, which a browser gets as well, passes the crypto libraries' `Uint8Array` checks. */
(globalThis as { Buffer?: unknown }).Buffer = PolyfillBuffer;

const NOTICE = 'This wallet has no way back yet.';
const TICK = 'This wallet has recovery pieces';

const PLACEMENTS: readonly Placement[] = [
  { label: 'My Google account', holder: 'google:me' },
  { label: 'Printed card', holder: 'paper' },
  { label: 'Old laptop', holder: 'device:old' }
];

const VERIFICATION = { 'google:me': 'never', paper: null, 'device:old': 'never' } as const;

let browser: TestBrowser;
beforeEach(async () => {
  cleanup();
  browser = await aFreshBrowser();
});

describe('the home screen and the standing notice', () => {
  it('shows the notice when nothing is on record', () => {
    const secret = newSecret();
    render(<Home identity={identityFromSecret(secret)} secret={secret} />);
    expect(screen.getByText(NOTICE)).toBeTruthy();
    expect(screen.queryByText(TICK)).toBeNull();
  });

  it('shows the notice against a record cut from a DIFFERENT secret', async () => {
    /* The stale-record story: this browser held account B once; account A is
     * unlocked now. B's proof of backup must not become A's. */
    const mine = newSecret();
    const other = newSecret();
    await aWalletHere({ secret: other });
    await placePieces(other, await splitSecret(other, PLACEMENTS, 2), VERIFICATION);
    render(<Home identity={identityFromSecret(mine)} secret={mine} />);
    expect(screen.getByText(NOTICE)).toBeTruthy();
    expect(screen.queryByText(TICK)).toBeNull();
  });

  it('shows the tick for a record proved against the unlocked secret', async () => {
    const secret = newSecret();
    await aWalletHere({ secret });
    await placePieces(secret, await splitSecret(secret, PLACEMENTS, 2), {
      'google:me': Date.now(),
      paper: null,
      'device:old': 'never'
    });
    render(<Home identity={identityFromSecret(secret)} secret={secret} />);
    expect(screen.getByText(TICK)).toBeTruthy();
    expect(screen.queryByText(NOTICE)).toBeNull();
    /* RED WHEN: pieces that cannot be asked and pieces not asked yet are told in the same words, or either reads as fine. */
    expect(screen.getAllByText(/unknown, can’t be checked/)).toHaveLength(1);
    expect(screen.getAllByText(/not yet checked/)).toHaveLength(1);
  });

  it('renders the notice, not a blank page, over a garbage record', () => {
    const secret = newSecret();
    localStorage.setItem(
      'midnight-identity:secured',
      JSON.stringify({
        fingerprint: 'xx',
        threshold: 2,
        pieces: [null],
        rebuiltAt: 1
      })
    );
    render(<Home identity={identityFromSecret(secret)} secret={secret} />);
    expect(screen.getByText(NOTICE)).toBeTruthy();
  });

  /* The two addresses sit in the receive dialog, which is portalled to `document.body`. */
  it('shows both ends of both addresses, two kinds', () => {
    const secret = newSecret();
    render(<Home identity={identityFromSecret(secret)} secret={secret} />);
    openReceive();
    const shielded = document.querySelector('[data-addr="shielded"] .address-short');
    expect(shielded?.querySelector('.net')?.textContent).toMatch(new RegExp(`^mn_shield-addr_${NETWORK}1$`));
    expect(shielded?.querySelectorAll('.end')).toHaveLength(2);
    const unshielded = document.querySelector('[data-addr="unshielded"] .address-short');
    expect(unshielded?.querySelector('.net')?.textContent).toMatch(new RegExp(`^mn_addr_${NETWORK}1$`));
    expect(unshielded?.querySelectorAll('.end')).toHaveLength(2);
  });
});

describe('a wallet that came here, and the partial map', () => {
  it('a wallet from another device that came with no way back is warned of like any other', async () => {
    const secret = newSecret();
    await aWalletHere({ secret: secret, arrived: 'paired' });
    render(<Home identity={identityFromSecret(secret)} secret={secret} />);
    /* RED WHEN: a person is told that the other device may know, and loses both. */
    expect(screen.getByText(NOTICE)).toBeTruthy();
    expect(screen.queryByText(TICK)).toBeNull();
  });

  it('a PARTIAL record says these are the pieces you used, and that others may exist', async () => {
    const secret = newSecret();
    await aWalletHere({ secret });
    await placePieces(
      secret,
      await splitSecret(secret, PLACEMENTS, 2),
      {
        'google:me': Date.now(),
        paper: Date.now(),
        'device:old': Date.now()
      },
      { partial: true }
    );
    render(<Home identity={identityFromSecret(secret)} secret={secret} />);
    expect(screen.getByText(TICK)).toBeTruthy();
    expect(screen.queryByText(NOTICE)).toBeNull();
    expect(
      screen.getByText(/put back from 3 pieces\. There may be others this browser does not know about/u)
    ).toBeTruthy();
    /* And a partial map never claims the wizard's evidence. */
    expect(screen.queryByText(/read back from\s+its card/)).toBeNull();
  });
});

describe('an older set of pieces', () => {
  it('a replaced set of the SAME account still reads as its own history', async () => {
    const secret = newSecret();
    await aWalletHere({ secret });
    await placePieces(secret, await splitSecret(secret, PLACEMENTS, 2), VERIFICATION);
    const AGAIN: readonly Placement[] = [
      { label: 'My iCloud', holder: 'icloud:me' },
      { label: 'Printed again', holder: 'paper' }
    ];
    await placePieces(secret, await splitSecret(secret, AGAIN, 2), {
      'icloud:me': 'never',
      paper: null
    });
    render(<Home identity={identityFromSecret(secret)} secret={secret} />);
    expect(screen.getByText('An earlier set was replaced, and its pieces still work.')).toBeTruthy();
  });
});

describe('THE CARRIED QUESTION, a pending send lives on the home screen', () => {
  const secret = newSecret();
  const records = sendRecordsFor(secret, 0);
  const paid = (key = 'idA') =>
    records.write(
      {
        identifiers: [key],
        kind: 'unshielded',
        recipientBech32: `mn_addr_stagenet1someoneelsewhoiswaiting${key}`,
        stars: 1_500_000_000n,
        feeSpecks: 681_461_485_385_268n,
        ttlAt: Date.now() + 60 * 60 * 1000,
        parts: [1],
        feeSpent: ['7'],
        fromBlock: '1'
      },
      new Map()
    );
  /** The worker as the card asks it: it answers each payment it is given with `outcome`, or nothing yet. */
  const says = (outcome: PendingOutcome | null, onceMore: PendingOutcome | null = null) => {
    const letGo = vi.fn();
    const follow = vi.fn<FollowsSends['follow']>((_, sends, heard) => {
      if (outcome !== null) for (const { identifiers } of sends) heard(identifiers[0] ?? '', outcome);
      return letGo;
    });
    return { follow, letGo, lookOnceMore: vi.fn<FollowsSends['lookOnceMore']>(async () => onceMore) };
  };
  const silent = says(null);
  const theCard = (follows: FollowsSends = silent, of = secret) => (
    <PendingSendsCard identity={identityFromSecret(of)} secret={of} follows={follows} />
  );

  beforeEach(async () => {
    silent.follow.mockClear();
    browser = await aBrowserWith(secret);
  });

  it('tells of a payment that stopped after its screen was left, in the words of its refusal, until it was seen', async () => {
    const note = beingMade(walletIdOf(secret), { recipientBech32: 'mn_addr_stagenet1recipient', stars: 25_000_000n });
    render(theCard());
    expect(screen.queryByText(/A payment did not go through\./u)).toBeNull();
    act(() => note.stopped({ name: 'refused', code: 'went-wrong', message: 'our own words' }));
    /* RED WHEN: a person who left the screen is never told that nothing was sent. */
    expect(await screen.findByText(/A payment did not go through\./u)).toBeTruthy();
    expect(screen.getByText(/This payment was not sent, and no money moved\./u)).toBeTruthy();
    fireEvent.click(screen.getByText('Understood'));
    await waitFor(() => expect(screen.queryByText(/A payment did not go through\./u)).toBeNull());
  });

  it('renders nothing, asks nothing and so opens no wallet when nothing is pending', () => {
    const { container } = render(theCard());
    expect(container.textContent).toBe('');
    expect(silent.follow).not.toHaveBeenCalled();
  });

  it('an unresolved payment is carried, watched, and warns against sending again', async () => {
    await paid();
    render(theCard());
    expect(screen.getByText(/A payment is still confirming\./u)).toBeTruthy();
    // RED WHEN: NIGHT is shown in a spelling the amount box refuses.
    expect(screen.getByText(/1500 tNIGHT/u)).toBeTruthy();
    expect(screen.getByText(/Do not send this payment\s*again/u)).toBeTruthy();
    expect(screen.getByText(/watching the chain/u)).toBeTruthy();
  });

  it('resolves itself on mount, and the answer stays until understood, which hides it and keeps the record', async () => {
    await paid();
    const landed = says({ name: 'sent', at: 1 });
    render(theCard(landed));
    expect(await screen.findByText(/That payment went through\./u)).toBeTruthy();
    expect(screen.queryByText(/still confirming/iu)).toBeNull();
    fireEvent.click(screen.getByText('Understood'));
    await waitFor(() => expect(screen.queryByText(/went through/u)).toBeNull());
    expect((await readSends(secret)).records).toMatchObject([{ key: 'idA', understood: true }]);
    /* RED WHEN: a payment whose end the chain itself has said goes on being asked about. */
    expect(landed.follow).toHaveBeenCalledTimes(1);
    expect(landed.letGo).toHaveBeenCalledTimes(1);
  });

  it('a chain answer of FAILURE is said as failed, in words that are true of the money', async () => {
    await paid();
    render(theCard(says({ name: 'failed', at: 1, reason: 'The network refused it, in words for a person.' })));
    expect(await screen.findByText(/A payment did not go through\./u)).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain('The network refused it, in words for a person.');
  });

  const told = () => screen.getByRole('alert').textContent ?? '';

  it('one that never went through says that the money is here and may be paid again, and is still asked about', async () => {
    await paid();
    const never = says({ name: 'never', at: 1 });
    render(theCard(never));
    expect(await screen.findByText(/A payment never went through/u)).toBeTruthy();
    expect(told()).toMatch(
      /It never went through\. The money is still in this wallet\. You can pay it again\..*goes on checking/u
    );
    /* RED WHEN: a payment told as never gone through is asked about no more, so a later landing is never heard. */
    await waitFor(() =>
      expect(never.follow.mock.lastCall?.[1]).toMatchObject([{ identifiers: ['idA'], isEnded: true }])
    );
    fireEvent.click(screen.getByText('Understood'));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(never.letGo).toHaveBeenCalledTimes(2);
  });

  it('one that landed after all is shown once more though it was understood, and says what that means', async () => {
    await paid();
    await records.settle('idA', { name: 'never', at: 1 });
    render(theCard());
    fireEvent.click(screen.getByText('Understood'));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    await records.settle('idA', { name: 'sent', at: 2 });
    /* RED WHEN: a person who may have paid twice is not told. */
    expect(await screen.findByText(/That payment went through\./u)).toBeTruthy();
    expect(told()).toMatch(/If you paid it again, it was paid twice/u);
  });

  it('one the node called final and nobody has seen says so, and does not claim the chain confirmed it', async () => {
    await paid();
    await records.settle('idA', { name: 'sent', at: 1, unseen: true });
    render(theCard());
    const card = screen.getByRole('status').textContent ?? '';
    expect(card).toMatch(/The network took this payment.*has not yet seen for itself how it ended/u);
    expect(card).not.toMatch(/Confirmed on the chain|went through/u);
  });

  it.each([
    [undefined, /cannot tell whether it went through.*Ask the person you paid.*private payment/u],
    [true as const, /DUST set aside for its fee has been spent, so it may well have gone through/u]
  ])('one nobody can say of offers one button, never Understood', async (feeGone, says_) => {
    await paid();
    await records.settle('idA', { name: 'unconfirmed', at: 1, ...(feeGone && { feeGone }) });
    render(theCard());
    expect(told()).toMatch(says_);
    expect(told()).toContain('idA');
    expect(told()).not.toMatch(/That payment went through|did not go through|Understood/u);
    /* RED WHEN: Understood hides a payment whose like is then refused for ever. */
    expect(screen.queryByText('Understood')).toBeNull();
    expect(screen.getByText('I have checked, let me pay this again')).toBeTruthy();
  });

  it('that button has the chain asked once more, and only then lets the payment be made again', async () => {
    await paid();
    await records.settle('idA', { name: 'unconfirmed', at: 1 });
    const unread = says(null);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { rerender } = render(theCard(unread));
    fireEvent.click(screen.getByText('I have checked, let me pay this again'));
    /* RED WHEN: the press frees a second payment though the network could not be asked. */
    expect(await screen.findByText(/This did not work, so nothing has changed/u)).toBeTruthy();
    expect((await readSends(secret)).records[0]?.outcome?.name).toBe('unconfirmed');
    const notThere = says(null, { name: 'let-go', at: 2 });
    rerender(theCard(notThere));
    fireEvent.click(screen.getByText('I have checked, let me pay this again'));
    expect(await screen.findByText(/Still not known: you may now pay again/u)).toBeTruthy();
    expect(notThere.lookOnceMore).toHaveBeenCalledWith(
      expect.objectContaining({ identifiers: ['idA'], feeSpent: ['7'] })
    );
    vi.mocked(console.warn).mockRestore();
  });

  it('that button, pressed on one that has landed meanwhile, says that it went through', async () => {
    await paid();
    await records.settle('idA', { name: 'unconfirmed', at: 1 });
    render(theCard(says(null, { name: 'sent', at: 2 })));
    fireEvent.click(screen.getByText('I have checked, let me pay this again'));
    expect(await screen.findByText(/That payment went through\./u)).toBeTruthy();
  });

  it('one that left while the wallet could not be saved says that its money may show as still here', async () => {
    await paid();
    await records.leftUnsaved('idA');
    render(theCard());
    /* RED WHEN: a person sees the money of a payment on its way as theirs, with no word on why. */
    expect(screen.getByRole('status').textContent).toMatch(/may show its money as still here/u);
  });

  const madeAgain = async (outcome: PendingOutcome): Promise<void> => {
    await paid();
    const { records: [first] = [] } = await readSends(secret);
    await records.settle('idA', outcome);
    const same = { recipientBech32: first!.recipientBech32, stars: BigInt(first!.stars) };
    const { key: _, account: __, submittedAt: ___, outcome: ____, understood: _____, again: ______, ...about } = first!;
    const draft = {
      ...about,
      ...same,
      parts: [1],
      feeSpent: ['7'],
      fromBlock: '1',
      feeSpecks: 1n,
      identifiers: ['idB']
    };
    await records.write(draft, await records.atThePress(same));
  };
  it.each([
    [{ name: 'never', at: 1 } as const, /A payment never went through/u],
    [{ name: 'let-go', at: 1 } as const, /Still not known whether this payment went through/u],
    [{ name: 'failed', at: 1, reason: 'Refused.' } as const, /A payment did not go through/u]
  ])(
    'a payment that ended as $name and was made again says when, and no more that it may be paid',
    async (outcome, title) => {
      await madeAgain(outcome);
      render(theCard());
      const card = (await screen.findByText(title)).closest('[role="alert"]')!;
      /* RED WHEN: a card left open tells the person, or somebody else at the wallet, to pay what was paid since. */
      expect(card.textContent).not.toMatch(/You can pay it again|lets you pay it again|you may now pay again/u);
      expect(card.textContent).toMatch(/You sent the same amount to the same address again on .*do not pay it again/u);
      expect(card.textContent).toMatch(/submitted \d/u);
      await records.settle('idB', { name: 'never', at: 2 });
      /* RED WHEN: a payee stays unpaid because of a second payment that failed too. */
      await waitFor(() => expect(card.textContent).not.toMatch(/You sent the same amount/u));
    }
  );

  it('one not known any more, made again since, says when beside its button to pay', async () => {
    await madeAgain({ name: 'failed', at: 1, reason: 'Refused.', atTheDoor: true });
    await records.settle('idA', { name: 'unconfirmed', at: 2 });
    render(theCard());
    const card = (await screen.findByText(/It is not known whether a payment went through/u)).closest(
      '[role="alert"]'
    )!;
    /* RED WHEN: the one card that offers to pay again does not say that it was paid again already. */
    expect(card.textContent).toMatch(/You sent the same amount to the same address again on .*do not pay it again/u);
  });

  it('one the node refused says that it is still looked for, and is, also once it was understood', async () => {
    await paid();
    await records.settle('idA', { name: 'failed', at: 1, reason: 'The network did not accept it.', atTheDoor: true });
    silent.letGo.mockClear();
    render(theCard());
    expect(told()).toMatch(/This wallet checks for about two hours, while its home page is open/u);
    fireEvent.click(screen.getByText('Understood'));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    /* RED WHEN: a payment a dishonest node passed on lands with nobody looking. */
    expect(silent.letGo).not.toHaveBeenCalled();
    expect(silent.follow.mock.lastCall?.[1]).toMatchObject([{ identifiers: ['idA'], isEnded: true }]);
  });

  it('payments of two accounts are asked about apart', async () => {
    await paid();
    await sendRecordsFor(secret, 4).write(
      {
        identifiers: ['idD'],
        kind: 'unshielded',
        recipientBech32: 'mn_addr_stagenet1another',
        stars: 1n,
        feeSpecks: 1n,
        ttlAt: Date.now() + 60 * 60 * 1000,
        parts: [1],
        feeSpent: ['8'],
        fromBlock: '2'
      },
      new Map()
    );
    render(theCard());
    const asked = silent.follow.mock.calls.map(([account, sends]) => [account, sends.map((one) => one.identifiers[0])]);
    expect(asked).toEqual(
      expect.arrayContaining([
        [0, ['idA']],
        [4, ['idD']]
      ])
    );
  });

  it('shows what another tab sends, settles and hides, with nothing pressed here', async () => {
    render(theCard());
    const tab = await aSecondTab(browser, secret);
    const theirs = tab.sendRecordsFor(secret, 0);
    const draft = {
      identifiers: ['idB'],
      kind: 'unshielded' as const,
      recipientBech32: 'mn_addr_stagenet1someoneelse',
      stars: 25_000_000n,
      feeSpecks: 1n,
      ttlAt: Date.now() + 60 * 60 * 1000,
      parts: [1],
      feeSpent: ['7'],
      fromBlock: '1'
    };
    await theirs.write(draft, await theirs.atThePress(draft));
    expect(await screen.findByText(/A payment is still confirming\./u)).toBeTruthy();
    await theirs.settle('idB', { name: 'sent', at: 1 });
    expect(await screen.findByText(/That payment went through\./u)).toBeTruthy();
    await tab.understoodSend(secret, 'idB');
    await waitFor(() => expect(screen.queryByText(/went through/u)).toBeNull());
    tab.store.close();
  });

  it('a record that cannot be opened says where to look, and Understood lets it go', async () => {
    const row = { kind: WalletKinds.sends, sub: ['idA'], until: Date.now() + 86_400_000, value: 'not a payment' };
    await walletStore()
      .of(walletIdOf(secret))
      .change([row], () => ({ put: [row], answer: undefined }));
    render(theCard());
    // RED WHEN: it is drawn as nothing, while the send screen sends the person here for it.
    expect(screen.getByRole('alert').textContent).toMatch(/Ask the people you paid recently.*Press Understood/u);
    fireEvent.click(screen.getByText('Understood'));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(await readSends(secret)).toEqual({ records: [], unread: [] });
  });

  it('an Understood that could not be kept says so, and may be pressed again', async () => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await paid();
    await records.settle('idA', { name: 'sent', at: 1 });
    render(theCard());
    browser.fill('for-good');
    fireEvent.click(screen.getByText('Understood'));
    expect(await screen.findByText(/could not be saved just now/u)).toBeTruthy();
    browser.fill('freed');
    fireEvent.click(screen.getByText('Understood'));
    await waitFor(() => expect(screen.queryByText(/went through/u)).toBeNull());
    warned.mockRestore();
  });

  it("another wallet's pending payment is not carried here", async () => {
    await paid();
    const mine = newSecret();
    await walletStore().openRoot(await aWalletHere({ secret: mine }));
    const { container } = render(theCard(silent, mine));
    expect(container.textContent).toBe('');
    expect(silent.follow).not.toHaveBeenCalled();
  });

  it('payments that were not read are never shown as none', () => {
    render(theCard(silent, newSecret()));
    expect(screen.getByRole('alert').textContent).toMatch(/could not be read/u);
  });

  it('the Home screen itself carries the card', async () => {
    await paid();
    /* No worker runs in this test, so nothing is settled and the card still shows. */
    render(<Home identity={identityFromSecret(secret)} secret={secret} />);
    expect(screen.getByText(/A payment is still confirming\./u)).toBeTruthy();
  });
});

/* What the home screen holds, in its own order. */

describe('the order Home reads in, and the two rules inside it', () => {
  it('the backup alert sits ABOVE the balance, and vanishes entirely once secured', async () => {
    /* RED WHEN: the warning that costs everything is not first, or stays once the account is secured. */
    const secret = newSecret();
    const { container } = render(<Home identity={identityFromSecret(secret)} secret={secret} />);
    const alert = screen.getByText(NOTICE);
    const hero = container.querySelector('[data-hero]')!;
    /* DOCUMENT_POSITION_FOLLOWING: the hero comes after the alert. */
    expect(alert.compareDocumentPosition(hero) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    cleanup();
    await aWalletHere({ secret });
    await placePieces(secret, await splitSecret(secret, PLACEMENTS, 2), VERIFICATION);
    render(<Home identity={identityFromSecret(secret)} secret={secret} />);
    expect(screen.queryByText(NOTICE)).toBeNull();
    /* Not merely hidden: gone, so nothing is pushing the balance down. */
    expect(document.querySelector('[data-hero]')).not.toBeNull();
  });

  it('SEND IS A LINK AND NEVER A POPUP: one surface approves anything that moves money', () => {
    /* RED WHEN: Send opens a dialog here in place of the send screen, a second way to approve. */
    const secret = newSecret();
    render(<Home identity={identityFromSecret(secret)} secret={secret} />);
    const send = screen.getByText('Send').closest('a');
    expect(send?.getAttribute('href')).toBe('#/send');
    fireEvent.click(send!);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it('Receive IS a popup, and it moves nothing: no form, no approval, no way to spend', () => {
    const secret = newSecret();
    render(<Home identity={identityFromSecret(secret)} secret={secret} />);
    openReceive();
    const panel = document.querySelector('[role="dialog"]')!;
    expect(panel).not.toBeNull();
    /* RED WHEN: the receive panel takes an amount, submits anything, or links to more than the wallet's own words. */
    expect(panel.querySelectorAll('form')).toHaveLength(0);
    expect(panel.querySelectorAll('input')).toHaveLength(0);
    const links = [...panel.querySelectorAll('a[href]')].map((link) => link.getAttribute('href'));
    expect(links).toEqual([wordsHref(walletIdOf(secret))]);
    /* And both payable addresses are in it. */
    expect(panel.querySelector('[data-addr="unshielded"]')).not.toBeNull();
    expect(panel.querySelector('[data-addr="shielded"]')).not.toBeNull();
  });

  /* A planned part is named with no date and no promise; *soon* alone is allowed. */
  it('Earn ships as a deliberate “coming soon”, and commits to no date', () => {
    const secret = newSecret();
    render(<Home identity={identityFromSecret(secret)} secret={secret} />);
    fireEvent.click(screen.getByText('Earn'));
    const panel = document.querySelector('[role="dialog"]')!;
    expect(panel.textContent).toMatch(/staking and yield/);
    expect(panel.textContent).toMatch(/no date for it/);
    expect(panel.textContent).not.toMatch(
      /shortly|coming (?:up|next)|\bQ[1-4]\b|next (?:month|week|year|release)|20\d\d/i
    );
  });

  it('every “view all” is a LINK TO A PLACE, never an inline drawer', () => {
    /* RED WHEN: the way to Activity is a button or a drawer in place of a link to its own route. */
    const secret = newSecret();
    render(<Home identity={identityFromSecret(secret)} secret={secret} />);
    expect(screen.getByLabelText('View all activity').closest('a')?.getAttribute('href')).toBe('#/activity');
    expect(screen.getByText('Contacts').closest('a')?.getAttribute('href')).toBe('#/address-book');
  });

  it('recent activity says it has not ASKED, never that there are no payments', () => {
    /* RED WHEN: the screen says there are no payments, when nothing has read them. */
    const secret = newSecret();
    render(<Home identity={identityFromSecret(secret)} secret={secret} />);
    expect(screen.getByText(/Payment history is not read on this screen yet/)).toBeTruthy();
    expect(screen.getByText(/Nothing above is a statement that no payments exist/)).toBeTruthy();
  });
});

/* When this browser got this account: one sentence, about this browser alone. */
describe('the device card says the one true thing, and never a roster', () => {
  const COUNT = /\b(devices?|other devices?|and possibly others|\d+\s+devices?)\b/i;

  it('an account CREATED here says so, dated, in one sentence', async () => {
    const secret = newSecret();
    await aWalletHere({ secret: secret });
    render(<Home identity={identityFromSecret(secret)} secret={secret} />);
    const card = screen.getByLabelText('When this browser got this account');
    expect(card.textContent).toMatch(/^Created in this browser on \S/);
    /* RED WHEN: the screen counts or lists devices, which it cannot know and nobody could revoke. */
    expect(card.textContent).not.toMatch(COUNT);
  });

  it('an account PAIRED here says LINKED, never created, because it was not', async () => {
    const secret = newSecret();
    await aWalletHere({ secret: secret, arrived: 'paired' });
    render(<Home identity={identityFromSecret(secret)} secret={secret} />);
    const card = screen.getByLabelText('When this browser got this account');
    expect(card.textContent).toMatch(/^Linked on \S/);
    expect(card.textContent).not.toMatch(/[Cc]reated/);
    expect(card.textContent).not.toMatch(COUNT);
  });

  it('a RECOVERED account, no record either way, says NOTHING rather than a wrong date', () => {
    /* RED WHEN: a recovered browser, which holds no such record, says anything of when it got the account. */
    const secret = newSecret();
    render(<Home identity={identityFromSecret(secret)} secret={secret} />);
    expect(screen.queryByLabelText('When this browser got this account')).toBeNull();
  });

  it("a FOREIGN creation record borrows nobody's history: the same rule as arrival", async () => {
    await aWalletHere({ secret: newSecret() });
    const mine = newSecret();
    render(<Home identity={identityFromSecret(mine)} secret={mine} />);
    expect(screen.queryByLabelText('When this browser got this account')).toBeNull();
  });

  it('created here and landed again from another device is still one sentence: created, the older fact', async () => {
    const secret = newSecret();
    await aWalletHere({ secret });
    await aWalletHere({ secret, arrived: 'paired' });
    render(<Home identity={identityFromSecret(secret)} secret={secret} />);
    const card = screen.getByLabelText('When this browser got this account');
    expect(card.textContent).toMatch(/^Created in this browser on \S/);
    expect(card.textContent).not.toMatch(/Linked on/);
  });
});

describe('naming is what creates an account', () => {
  it('the pencil offers to NAME an unnamed slot and to RENAME a named one', async () => {
    /* RED WHEN: the control does not say whether it makes a new account or names one. */
    const secret = newSecret();
    await aWalletHere({ secret });
    render(<Home identity={identityFromSecret(secret)} secret={secret} />);
    expect(screen.getByLabelText('Name this wallet')).toBeTruthy();
    expect(screen.queryByLabelText('Rename this wallet')).toBeNull();

    fireEvent.click(screen.getByLabelText('Name this wallet'));
    fireEvent.change(screen.getByLabelText('A name for the main wallet'), {
      target: { value: 'Everything' }
    });
    fireEvent.click(screen.getByText('Save the name'));

    expect(await screen.findByLabelText('Rename this wallet')).toBeTruthy();
    expect(screen.queryByLabelText('Name this wallet')).toBeNull();
  });

  it('a name that a full browser does not save is said to be unsaved, in the form, and stays typed', async () => {
    const secret = newSecret();
    await aWalletHere({ secret, name: 'Before' });
    render(<Home identity={identityFromSecret(secret)} secret={secret} />);
    fireEvent.click(screen.getByLabelText('Name this wallet'));
    const typed = screen.getByLabelText<HTMLInputElement>('A name for the main wallet');
    fireEvent.change(typed, { target: { value: 'Everything' } });
    browser.fill('for-good');
    fireEvent.click(screen.getByText('Save the name'));
    /* RED WHEN: the form closes over a name that was not saved, and the old name comes back at the next start. */
    expect(await screen.findByText('The name was not saved')).toBeTruthy();
    expect(typed.value).toBe('Everything');
    browser.fill('freed');
    fireEvent.click(screen.getByText('Save the name'));
    expect(await screen.findByLabelText('Rename this wallet')).toBeTruthy();
  });
});

describe('the private balance line is honest about the mechanism', () => {
  it('says money sent privately appears there, and does not say that nothing can send it', () => {
    /* RED WHEN: the sentence says nothing can send this wallet a private token, or does not say where one appears. */
    const secret = newSecret();
    const engine: BalanceEngine = (_identity, _account, tell) => {
      tell({ name: 'synced', night: 0n, asOf: Date.now(), others: {} });
      return () => undefined;
    };
    const inert: BalanceEngine = () => () => undefined;
    render(
      <BalanceEnginesContext.Provider value={{ shielded: engine, unshielded: inert, dust: inert }}>
        <Home identity={identityFromSecret(secret)} secret={secret} />
      </BalanceEnginesContext.Provider>
    );
    fireEvent.click(screen.getByText('Check the balance'));
    const line = document.querySelector('[data-kind="shielded"]')!;
    expect(line.querySelector('.balance-big')?.textContent).toContain('0');
    expect(line.textContent).toMatch(/Money sent to you privately appears here/);
    expect(line.textContent).toMatch(/minted by a contract/);
    /* It must not promise arrivals. */
    expect(line.textContent).not.toMatch(/will arrive|on its way|check back/i);
    /* RED WHEN the sentence says again that nothing can send private money
     * here, which is false once a contract-minted token can be. */
    expect(line.textContent).not.toMatch(/nothing can send it/i);
    expect(line.textContent).toMatch(/any other\s+token on its own line/);
  });
});

describe('the home screen names its network only through the network record', () => {
  const recorded = networkRecord(NETWORK);
  const engineThatSyncs: BalanceEngine = (_identity, _account, tell) => {
    tell({ name: 'synced', night: 5_000_000_000n, asOf: Date.now(), others: {} });
    return () => undefined;
  };
  const inert: BalanceEngine = () => () => undefined;
  const renderChecked = (): void => {
    const secret = newSecret();
    render(
      <BalanceEnginesContext.Provider value={{ shielded: inert, unshielded: engineThatSyncs, dust: inert }}>
        <Home identity={identityFromSecret(secret)} secret={secret} />
      </BalanceEnginesContext.Provider>
    );
    fireEvent.click(screen.getByText('Check the balance'));
  };

  it('the Receive popup names the faucet by the record label, where the record has one', () => {
    expect(recorded.endpoints?.faucet).toBeTruthy();
    const secret = newSecret();
    render(<Home identity={identityFromSecret(secret)} secret={secret} />);
    openReceive();
    const popup = document.querySelector('[role="dialog"]')!;
    /* RED WHEN the sentence writes a network by a literal ("the stagenet
     * faucet") instead of the record's label. */
    expect(popup.textContent).toContain(`and the ${recorded.label} faucet pays only here`);
  });

  it('the conversion note quotes no measurement dated on one network', () => {
    renderChecked();
    const note = screen.getByText(/1 NIGHT = 1,000,000 STARs/);
    /* RED WHEN the note says again that the split was measured on one named
     * network on one date, which is not true of any other network. */
    expect(note.textContent).not.toMatch(/measured|19 Aug|stagenet/i);
    expect(note.textContent).toMatch(/Foundation/);
  });
});
