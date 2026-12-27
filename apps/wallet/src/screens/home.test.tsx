// @vitest-environment jsdom
import { Buffer as PolyfillBuffer } from 'buffer/';
import { IDBFactory } from 'fake-indexeddb';
import type { Placement } from 'midnight-identity';
import { identityFromSecret, newSecret, splitSecret } from 'midnight-identity';
import { networkRecord } from 'vaults-core/core/networks.js';
import { beforeEach, describe, expect, it } from 'vitest';

import { saveArrival, saveCreation, saveSecuredSetup } from '../accounts/storage.js';
import { forgetOpenWallet } from '../accounts/wallets-held.js';
import type { BalanceEngine } from '../chain/balance.js';
import { BalanceEnginesContext } from '../chain/balance-context.js';
import type { PendingDraft } from '../chain/pending.js';
import { loadPendingSends, writePendingSend } from '../chain/pending.js';
import { NETWORK } from '../config.js';
import { cleanup, fireEvent, render, screen } from '../testing/render.js';
import { Home } from './home.js';
import { PendingSendsCard } from './home-wallet-cards.js';

/* The home screen marks an account secured only on this account's own record, never on a record of another one. */

/* Under jsdom only the npm `buffer` polyfill, which a browser gets as well, passes the crypto libraries' `Uint8Array` checks. */
(globalThis as { Buffer?: unknown }).Buffer = PolyfillBuffer;

const NOTICE = /If you lose this device, the money in this wallet is gone/;
const TICK = /Account secured/;

const PLACEMENTS: readonly Placement[] = [
  { label: 'My Google account', holder: 'google:me' },
  { label: 'Printed card', holder: 'paper' },
  { label: 'Old laptop', holder: 'device:old' }
];

const VERIFICATION = { 'google:me': 'never', paper: null, 'device:old': 'never' } as const;

beforeEach(() => {
  cleanup();
  localStorage.clear();
  (globalThis as { indexedDB?: unknown }).indexedDB = new IDBFactory();
  /* The open compartment is module state and outlives a test. */
  forgetOpenWallet();
});

describe('the home screen and the standing notice — §7.7', () => {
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
    await saveSecuredSetup(other, await splitSecret(other, PLACEMENTS, 2), VERIFICATION);
    render(<Home identity={identityFromSecret(mine)} secret={mine} />);
    expect(screen.getByText(NOTICE)).toBeTruthy();
    expect(screen.queryByText(TICK)).toBeNull();
  });

  it('shows the tick for a record proved against the unlocked secret', async () => {
    const secret = newSecret();
    await saveSecuredSetup(secret, await splitSecret(secret, PLACEMENTS, 2), {
      'google:me': Date.now(),
      paper: null,
      'device:old': 'never'
    });
    render(<Home identity={identityFromSecret(secret)} secret={secret} />);
    expect(screen.getByText(TICK)).toBeTruthy();
    expect(screen.queryByText(NOTICE)).toBeNull();
    /* RED WHEN: pieces that cannot be asked and pieces not asked yet are told in the same words, or either reads as fine. */
    expect(screen.getAllByText(/unknown — can’t be checked/)).toHaveLength(1);
    expect(screen.getAllByText(/not yet checked/)).toHaveLength(1);
  });

  it('renders the notice — not a blank page — over a garbage record', () => {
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
  it('shows both ends of BOTH addresses — two kinds', () => {
    const secret = newSecret();
    render(<Home identity={identityFromSecret(secret)} secret={secret} />);
    fireEvent.click(screen.getByText('Receive'));
    const shielded = document.querySelector('[data-addr="shielded"] .address-short');
    expect(shielded?.querySelector('.net')?.textContent).toMatch(new RegExp(`^mn_shield-addr_${NETWORK}1$`));
    expect(shielded?.querySelectorAll('.end')).toHaveLength(2);
    const unshielded = document.querySelector('[data-addr="unshielded"] .address-short');
    expect(unshielded?.querySelector('.net')?.textContent).toMatch(new RegExp(`^mn_addr_${NETWORK}1$`));
    expect(unshielded?.querySelectorAll('.end')).toHaveLength(2);
  });
});

describe('the third state, and the partial map — §7.15', () => {
  it('just recovered with no record: says it does not know, never that the money is gone', () => {
    /* RED WHEN: a person who has just proved their pieces is told that their account exists only in this browser. */
    const secret = newSecret();
    render(<Home identity={identityFromSecret(secret)} secret={secret} justRecovered />);
    expect(screen.queryByText(NOTICE)).toBeNull();
    expect(screen.queryByText(TICK)).toBeNull();
    expect(screen.getByText(/just put back from its pieces/)).toBeTruthy();
    expect(screen.getByText(/cannot tell you whether the account is secured/)).toBeTruthy();
  });

  it('an ARRIVED account: says the answer lives on the other machine, durably — §7.15', () => {
    /* RED WHEN: a paired browser says the account exists only here, or ticks pieces it knows nothing of, after a reload as well. */
    const secret = newSecret();
    saveArrival(secret);
    render(<Home identity={identityFromSecret(secret)} secret={secret} />);
    expect(screen.queryByText(NOTICE)).toBeNull();
    expect(screen.queryByText(TICK)).toBeNull();
    expect(screen.getByText(/arrived from another device on/)).toBeTruthy();
    expect(screen.getByText(/This browser cannot tell, and does not\s+guess/)).toBeTruthy();
  });

  it("a FOREIGN arrival record borrows nobody's history — the notice stands", () => {
    /* The same discipline on the arrival fact: it names its account by
     * fingerprint and is null for any other. */
    saveArrival(newSecret());
    const mine = newSecret();
    render(<Home identity={identityFromSecret(mine)} secret={mine} />);
    expect(screen.getByText(NOTICE)).toBeTruthy();
    expect(screen.queryByText(/arrived from another device/)).toBeNull();
  });

  it('a PARTIAL record says these are the pieces you used, and that others may exist', async () => {
    const secret = newSecret();
    await saveSecuredSetup(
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
    expect(screen.getByText(/put back from 3\s+pieces fetched from where they were placed/)).toBeTruthy();
    expect(screen.getByText(/there may be others this browser does not\s+know about/)).toBeTruthy();
    /* And a partial map never claims the wizard's evidence. */
    expect(screen.queryByText(/read back from\s+its card/)).toBeNull();
  });
});

describe('a foreign superseded set is a different account’s map', () => {
  it('splits history from a kept stranger’s map, and says whose is whose', async () => {
    /* Another account's record folded under this one's, as browsers that recovered over an account still hold it. */
    const strangers = newSecret();
    await saveSecuredSetup(strangers, await splitSecret(strangers, PLACEMENTS, 2), VERIFICATION);
    const strangersRecord: {
      fingerprint: string;
      threshold: number;
      pieces: unknown[];
      rebuiltAt: number;
    } = JSON.parse(localStorage.getItem('midnight-identity:secured') ?? '');
    localStorage.clear();

    const mine = newSecret();
    const MY_PLACES: readonly Placement[] = [
      { label: 'My iCloud', holder: 'icloud:me' },
      { label: 'Printed', holder: 'paper' }
    ];
    await saveSecuredSetup(mine, await splitSecret(mine, MY_PLACES, 2), {
      'icloud:me': 'never',
      paper: null
    });
    const mineRecord: Record<string, unknown> = JSON.parse(localStorage.getItem('midnight-identity:secured') ?? '');
    mineRecord['superseded'] = [
      {
        fingerprint: strangersRecord.fingerprint,
        threshold: strangersRecord.threshold,
        pieces: strangersRecord.pieces,
        rebuiltAt: strangersRecord.rebuiltAt,
        supersededAt: Date.now()
      }
    ];
    localStorage.setItem('midnight-identity:secured', JSON.stringify(mineRecord));

    render(<Home identity={identityFromSecret(mine)} secret={mine} />);
    expect(screen.getByText(TICK)).toBeTruthy();
    /* Not "an earlier set of this account's" — a different account's. */
    expect(screen.queryByText(/earlier set was replaced/)).toBeNull();
    expect(screen.getByText(/A different account’s piece list is also on file/)).toBeTruthy();
    expect(screen.getByText(/belong to an\s+account that was on this browser before/)).toBeTruthy();
    /* Kept, named by label — destroying a map is never ours to do. */
    expect(screen.getByText(/My Google account/)).toBeTruthy();
  });

  it('a replaced set of the SAME account still reads as its own history', async () => {
    const secret = newSecret();
    await saveSecuredSetup(secret, await splitSecret(secret, PLACEMENTS, 2), VERIFICATION);
    const AGAIN: readonly Placement[] = [
      { label: 'My iCloud', holder: 'icloud:me' },
      { label: 'Printed again', holder: 'paper' }
    ];
    await saveSecuredSetup(secret, await splitSecret(secret, AGAIN, 2), {
      'icloud:me': 'never',
      paper: null
    });
    render(<Home identity={identityFromSecret(secret)} secret={secret} />);
    expect(screen.getByText(/One earlier set was replaced — its pieces still work/)).toBeTruthy();
    expect(screen.queryByText(/A different account’s piece list is also on file/)).toBeNull();
  });
});

describe('THE CARRIED QUESTION — a pending send lives on the home screen', () => {
  const pendingDraft = (over: Partial<PendingDraft> = {}): PendingDraft => ({
    identifiers: ['idA'],
    account: 0,
    kind: 'unshielded' as const,
    recipientBech32: 'mn_addr_stagenet1someoneelsewhoiswaiting',
    stars: 25_000_000n,
    feeSpecks: 681_461_485_385_268n,
    ttlAt: Date.now() + 60 * 60 * 1000,
    ...over
  });

  it('renders nothing when nothing is pending — most days this card does not exist', () => {
    const secret = newSecret();
    const { container } = render(
      <PendingSendsCard
        secret={secret}
        resolution={{
          status: async () => {
            throw new Error('must not be asked');
          },
          newestBlockTime: async () => Date.now(),
          now: Date.now
        }}
      />
    );
    expect(container.textContent).toBe('');
  });

  it('an unresolved payment is carried, watched, and warns against sending again', () => {
    const secret = newSecret();
    writePendingSend(secret, pendingDraft());
    render(
      <PendingSendsCard
        secret={secret}
        resolution={{
          status: async () => ({ found: false }),
          newestBlockTime: async () => Date.now(),
          now: Date.now
        }}
      />
    );
    expect(screen.getByText(/A payment is still confirming\./u)).toBeTruthy();
    expect(screen.getByText(/25 tNIGHT/u)).toBeTruthy();
    expect(screen.getByText(/Do not send this payment\s*again/u)).toBeTruthy();
    expect(screen.getByText(/watching the chain/u)).toBeTruthy();
  });

  it('resolves itself on mount — nobody pressing anything — and the answer stays until dismissed', async () => {
    const secret = newSecret();
    writePendingSend(secret, pendingDraft());
    render(
      <PendingSendsCard
        secret={secret}
        resolution={{
          status: async () => ({ found: true, status: 'SUCCESS' }),
          newestBlockTime: async () => Date.now(),
          now: Date.now
        }}
      />
    );
    /* The resolution runs in the mount effect; the answer replaces the warning. */
    expect(await screen.findByText(/That payment went through\./u)).toBeTruthy();
    expect(screen.queryByText(/still confirming/iu)).toBeNull();
    /* Seen and dismissed — the record's work is done. */
    fireEvent.click(screen.getByText('Understood'));
    expect(screen.queryByText(/went through/u)).toBeNull();
    expect(loadPendingSends(secret)).toEqual([]);
  });

  it("a chain answer of FAILURE is said as failed, in the stored reason's words", async () => {
    const secret = newSecret();
    writePendingSend(secret, pendingDraft());
    render(
      <PendingSendsCard
        secret={secret}
        resolution={{
          status: async () => ({ found: true, status: 'FAILURE' }),
          newestBlockTime: async () => Date.now(),
          now: Date.now
        }}
      />
    );
    expect(await screen.findByText(/A payment did not go through\./u)).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toMatch(/FAILURE/u);
  });

  it("another account's pending payment is not carried here", () => {
    const mine = newSecret();
    const theirs = newSecret();
    writePendingSend(theirs, pendingDraft());
    const { container } = render(
      <PendingSendsCard
        secret={mine}
        resolution={{
          status: async () => {
            throw new Error('must not be asked');
          },
          newestBlockTime: async () => Date.now(),
          now: Date.now
        }}
      />
    );
    expect(container.textContent).toBe('');
  });

  it('the Home screen itself carries the card', () => {
    const secret = newSecret();
    writePendingSend(secret, pendingDraft());
    /* No resolution prop on Home — but with the indexer unreachable from a
     * test, resolution silently resolves nothing; the card still shows. */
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
    await saveSecuredSetup(secret, await splitSecret(secret, PLACEMENTS, 2), VERIFICATION);
    render(<Home identity={identityFromSecret(secret)} secret={secret} />);
    expect(screen.queryByText(NOTICE)).toBeNull();
    /* Not merely hidden — gone, so nothing is pushing the balance down. */
    expect(document.querySelector('[data-hero]')).not.toBeNull();
  });

  it('SEND IS A LINK AND NEVER A POPUP — one surface approves anything that moves money', () => {
    /* RED WHEN: Send opens a dialog here in place of the send screen, a second way to approve. */
    const secret = newSecret();
    render(<Home identity={identityFromSecret(secret)} secret={secret} />);
    const send = screen.getByText('Send').closest('a');
    expect(send?.getAttribute('href')).toBe('#/send');
    fireEvent.click(send!);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it('Receive IS a popup, and it moves nothing — no form, no approval, no way to spend', () => {
    const secret = newSecret();
    render(<Home identity={identityFromSecret(secret)} secret={secret} />);
    fireEvent.click(screen.getByText('Receive'));
    const panel = document.querySelector('[role="dialog"]')!;
    expect(panel).not.toBeNull();
    /* RED WHEN: the receive panel takes an amount, submits anything or links out of itself. */
    expect(panel.querySelectorAll('form')).toHaveLength(0);
    expect(panel.querySelectorAll('input')).toHaveLength(0);
    expect(panel.querySelectorAll('a[href]')).toHaveLength(0);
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

  it('recent activity says it has not ASKED — never that there are no payments', () => {
    /* RED WHEN: the screen says there are no payments, when nothing has read them. */
    const secret = newSecret();
    render(<Home identity={identityFromSecret(secret)} secret={secret} />);
    expect(screen.getByText(/Payment history is not read on this screen yet/)).toBeTruthy();
    expect(screen.getByText(/Nothing above is a statement that no payments exist/)).toBeTruthy();
  });
});

/* When this browser got this account: one sentence, about this browser alone. */
describe('the device card says the one true thing, and never a roster', () => {
  const COUNT = /\b(devices?|other machines?|and possibly others|\d+\s+devices?)\b/i;

  it('an account CREATED here says so, dated, in one sentence', () => {
    const secret = newSecret();
    saveCreation(secret);
    render(<Home identity={identityFromSecret(secret)} secret={secret} />);
    const card = screen.getByLabelText('When this browser got this account');
    expect(card.textContent).toMatch(/^Created in this browser on \S/);
    /* RED WHEN: the screen counts or lists devices, which it cannot know and nobody could revoke. */
    expect(card.textContent).not.toMatch(COUNT);
  });

  it('an account PAIRED here says LINKED — never created, because it was not', () => {
    const secret = newSecret();
    saveArrival(secret);
    render(<Home identity={identityFromSecret(secret)} secret={secret} />);
    const card = screen.getByLabelText('When this browser got this account');
    expect(card.textContent).toMatch(/^Linked on \S/);
    expect(card.textContent).not.toMatch(/[Cc]reated/);
    expect(card.textContent).not.toMatch(COUNT);
  });

  it('a RECOVERED account — no record either way — says NOTHING rather than a wrong date', () => {
    /* RED WHEN: a recovered browser, which holds no such record, says anything of when it got the account. */
    const secret = newSecret();
    render(<Home identity={identityFromSecret(secret)} secret={secret} />);
    expect(screen.queryByLabelText('When this browser got this account')).toBeNull();
  });

  it("a FOREIGN creation record borrows nobody's history — the same rule as arrival", () => {
    saveCreation(newSecret());
    const mine = newSecret();
    render(<Home identity={identityFromSecret(mine)} secret={mine} />);
    expect(screen.queryByLabelText('When this browser got this account')).toBeNull();
  });

  it('a damaged record shows nothing, never a guess — a read does not repair in place', () => {
    localStorage.setItem('midnight-identity:created', '{not json');
    const mine = newSecret();
    render(<Home identity={identityFromSecret(mine)} secret={mine} />);
    expect(screen.queryByLabelText('When this browser got this account')).toBeNull();
    /* And the damage is left where it is: this read repairs nothing. */
    expect(localStorage.getItem('midnight-identity:created')).toBe('{not json');
  });

  it('created AND linked is still ONE sentence — created wins, as the older fact', () => {
    /* Reachable by pairing an account back onto the browser it began on. Two
     * true sentences is still an enumeration, which is what the rule forbids. */
    const secret = newSecret();
    saveCreation(secret);
    saveArrival(secret);
    render(<Home identity={identityFromSecret(secret)} secret={secret} />);
    const card = screen.getByLabelText('When this browser got this account');
    expect(card.textContent).toMatch(/^Created in this browser on \S/);
    expect(card.textContent).not.toMatch(/Linked on/);
  });
});

describe('naming is what creates an account', () => {
  it('the pencil offers to NAME an unnamed slot and to RENAME a named one', () => {
    /* RED WHEN: the control does not say whether it makes a new account or names one. */
    const secret = newSecret();
    render(<Home identity={identityFromSecret(secret)} secret={secret} />);
    expect(screen.getByLabelText('Name this wallet')).toBeTruthy();
    expect(screen.queryByLabelText('Rename this wallet')).toBeNull();

    fireEvent.click(screen.getByLabelText('Name this wallet'));
    fireEvent.change(screen.getByLabelText('A name for the main wallet'), {
      target: { value: 'Everything' }
    });
    fireEvent.click(screen.getByText('Save the name'));

    expect(screen.getByLabelText('Rename this wallet')).toBeTruthy();
    expect(screen.queryByLabelText('Name this wallet')).toBeNull();
  });
});

describe('the private balance line is honest about the mechanism', () => {
  it('says money sent privately appears there, and does not say that nothing can send it', () => {
    /* RED WHEN: the sentence says nothing can send this wallet a private token, or does not say where one appears. */
    const secret = newSecret();
    const engine: BalanceEngine = (_identity, _account, tell) => {
      tell({ name: 'synced', night: 0n, asOf: Date.now() });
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
    tell({ name: 'synced', night: 5_000_000_000n, asOf: Date.now() });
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
    fireEvent.click(screen.getByText('Receive'));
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
