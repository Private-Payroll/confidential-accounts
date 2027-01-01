// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://identity.payroll.example/"}
/** What a person reads of a conversion in the wallet's window: before the passkey, before it is sent, and at its end. */
import { nativeToken, sampleRawTokenType } from '@midnightntwrk/ledger-v9';
import { Buffer as PolyfillBuffer } from 'buffer/';
import { identityFromSecret, newSecret } from 'midnight-identity/keys/derivation';
import type { ActingChannel } from 'midnight-identity/profile/channel';
import { type ActRequest, type Ask, parseAsk } from 'midnight-identity/profile/request';
import { type ConverterToken, VERIFIED_SAYS } from 'vaults-core/core/converter-tokens.js';
import { standIn } from 'vaults-web-shared/vault-operation.test-support.js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { ownedAddressFor } from '../accounts/owned-address.js';
import { forgetTheEnd, theEndHere } from '../actions/ended-here.js';
import { ACTIONS } from '../actions/registry.js';
import { ActionRunner } from '../actions/runner-screen.js';
import { facadeWith } from '../chain/a-facade-for-balancing.test-support.js';
import type { WalletWorker } from '../chain/wallet-worker-client.js';
import { NETWORK } from '../config.js';
import { SessionProvider } from '../session.js';
import { aBrowserWith } from '../testing/open-wallet.js';
import { recordingChannel } from '../testing/recording-channel.js';
import { cleanup, fireEvent, render, waitFor } from '../testing/render.js';
import { ApproveWindow } from './approve-window.js';
import { ActOver } from './ask-over.js';

Object.assign(globalThis, { Buffer: PolyfillBuffer });

const ORIGIN = 'https://convert.payroll.example';
const TOKEN = sampleRawTokenType();
const LISTED = sampleRawTokenType();
const SECRET = newSecret();
const identity = identityFromSecret(SECRET);

/* Our own list, read by its own reader. */
const listed = vi.hoisted(() => ({ version: 1, networkId: 'preprod', tokens: [] as ConverterToken[] }));
vi.mock('vaults-core/core/converter-tokens.preprod.json', () => ({ default: listed }));

/* The wallet's worker, saying what the real one says of a conversion that goes well, in its order. */
const heard = vi.hoisted(() => ({ asks: [] as unknown[], yes: null as boolean | null, takesItBack: false }));
vi.mock('../chain/the-wallets-worker.js', async (real) => ({
  ...(await real<object>()),
  theWalletsWorker: () =>
    facadeWith<WalletWorker>(['ask'])({
      ask: (name: string, what: unknown, asker: { questions: Record<string, (asks: unknown) => Promise<unknown>> }) => {
        heard.asks.push([name, what]);
        const said = async () => {
          const { questions } = asker;
          await questions['conversion-row']?.({ wants: 'save', txId: 'aa'.repeat(36) });
          heard.yes = (await questions['fee']?.(330_000_000_000_000n)) === true;
          if (!heard.yes)
            return { stopped: { stage: 'asked', txId: 'aa'.repeat(36), hasLeft: false, why: 'declined', short: null } };
          await questions['leave']?.(null);
          if (heard.takesItBack) {
            await questions['not-left']?.(null);
            return { stopped: { stage: 'finished', txId: 'aa'.repeat(36), hasLeft: false, why: null, short: null } };
          }
          return { landed: 'cd'.repeat(32) };
        };
        return { answer: said(), say: () => undefined, letGo: () => undefined };
      }
    })
}));

const askOf = (over: Record<string, unknown> = {}, name = 'wrap'): ActRequest => {
  const read = parseAsk(
    {
      schema: 'midnight-identity/disclosure-request/v1',
      kind: 'act',
      requester: { name: 'Token Converter', rdns: 'example.payroll.convert' },
      purpose: 'To convert your token.',
      nonce: 'n1',
      expiresAt: Date.now() + 20 * 60_000,
      intent: { name, token: TOKEN, amount: '9000000', payment: '11'.repeat(32), lookAgain: 'no', ...over }
    },
    ORIGIN,
    Date.now()
  );
  if (read.kind !== 'act') throw new Error('that asks for no action');
  return read;
};
const find = (mark: string): HTMLElement | null => document.querySelector<HTMLElement>(mark);
const text = (): string => document.body.textContent ?? '';

let answers: unknown[];
const windowFor = async (request: Ask): Promise<void> => {
  render(
    <SessionProvider>
      <ApproveWindow request={request} channel={recordingChannel(answers)} framing={{ of: 'top' }} looking={false} />
    </SessionProvider>
  );
  if (request.kind === 'act') await waitFor(() => expect(find('[data-act-reading]')).toBeNull(), { timeout: 8_000 });
};

/** Opens what the window folds away. */
const howItWorks = async (): Promise<void> => {
  const folded = [...document.querySelectorAll('button')].find((button) => button.textContent === 'How this works');
  if (folded === undefined) throw new Error('nothing is folded');
  fireEvent.click(folded);
  await waitFor(() => expect(find('[data-act-steps]')).not.toBeNull());
};

beforeEach(async () => {
  await aBrowserWith(SECRET);
  answers = [];
  listed.tokens = [];
  heard.asks = [];
  heard.yes = null;
  heard.takesItBack = false;
  forgetTheEnd();
});
afterEach(cleanup);

it('names the token by its whole id, the amount, who receives it and who asked, before the passkey', async () => {
  await windowFor(askOf());
  expect(find('[data-headline]')?.textContent).toBe('Make an unknown token private');
  expect(find('[data-asked-by]')?.textContent).toBe(`Asked by ${ORIGIN}`);
  const shown = find('[data-act-shown]')?.textContent ?? '';
  /* RED WHEN: the passkey is asked for before the person has read what it is for. */
  expect(shown).toContain('Who receives it: you, the private balance of this wallet, in the account that pays.');
  expect(shown).toContain('The page cannot name anyone else.');
  expect(shown).toMatch(/You put in: 9.000.000 of its smallest unit, public\./u);
  expect(shown).toContain(`Token: ${TOKEN}. Unverified.`);
  expect(shown).toContain('Everyone can see: which token, the amount, and your public address.');
  expect(shown).toContain('If you started this payment before, it continues from the account you used then.');
  expect(find('[data-approve-window]')?.hasAttribute('disabled')).toBe(false);
  expect(find('[data-passkey-is-the-approval]')?.textContent).toBe(
    'Approving asks for your passkey. The fee is shown before anything is sent.'
  );
  /* RED WHEN: a person with no company is told of a company, a seat or a vault. */
  expect(text()).not.toMatch(/company|seat|vault/iu);
  /* RED WHEN: the person picks an account as if for a fee, and is not told that what they get goes back to it too. */
  expect(find('[data-accounts-to-choose]')?.closest('section')?.textContent).toContain(
    'What you put in comes from the account you pick here, and what you get goes back to it.'
  );
});

it('names a token on our list, and says verified only of one that is, with what that means', async () => {
  const usd = { token: LISTED, name: 'Test Dollar', symbol: 'tUSD', decimals: 6 };
  listed.tokens = [usd];
  await windowFor(askOf({ token: LISTED, amount: '300500000' }, 'unwrap'));
  expect(find('[data-headline]')?.textContent).toBe('Turn 300.5 tUSD back to public');
  const shown = () => find('[data-act-shown]')?.textContent ?? '';
  expect(shown()).toContain('You put in: 300.5 tUSD, private.');
  expect(shown()).toContain('the public balance of this wallet');
  /* RED WHEN: a token we only listed is said to be verified. */
  expect(shown()).toContain('Unverified: this wallet cannot confirm who issues it.');
  cleanup();
  listed.tokens = [{ ...usd, verified: { issuer: 'Us', how: 'We made it.', on: '2026-12-01' } }];
  await windowFor(askOf({ token: LISTED, amount: '300500000' }));
  expect(shown()).toContain(`Token: tUSD, Test Dollar, issued by Us. Its id is ${LISTED}. Verified.`);
  expect(shown()).toContain(VERIFIED_SAYS);
});

it('refuses NIGHT in place of asking, and tells the page as it is closed', async () => {
  await windowFor(askOf({ token: nativeToken().raw }));
  expect(find('h1')?.textContent).toBe('This wallet does not make NIGHT private');
  /* RED WHEN: the person is asked for a passkey for what this wallet will not do. */
  expect(find('[data-approve]')).toBeNull();
  expect(answers).toEqual([]);
  const close = find('[data-act-refused-at-once]');
  if (close === null) throw new Error('the window cannot be closed');
  fireEvent.click(close);
  expect(answers).toEqual([{ refused: 'not-allowed' }]);
});

it('a look says that it sends nothing, and asks for no account to pay from', async () => {
  await windowFor(askOf({ lookAgain: 'yes' }));
  expect(find('[data-headline]')?.textContent).toBe('Check on making an unknown token private');
  expect(find('[data-act-shown]')?.textContent).toContain('Checking sends nothing.');
  /* RED WHEN: a person who only checks is made to pick who pays. */
  expect(find('[data-accounts-to-choose]')).toBeNull();
  expect(text()).not.toMatch(/\bfee\b/u);
  await howItWorks();
  expect(document.querySelectorAll('[data-act-steps] [data-step]')).toHaveLength(1);
});

it('cannot be approved while its words are still on their way', async () => {
  const own = vi.spyOn(ACTIONS.wrap, 'own').mockReturnValue(new Promise(() => undefined));
  render(
    <SessionProvider>
      <ApproveWindow request={askOf()} channel={recordingChannel(answers)} framing={{ of: 'top' }} looking={false} />
    </SessionProvider>
  );
  await waitFor(() => expect(own).toHaveBeenCalled());
  await waitFor(() => expect(find('[data-act-reading]')).not.toBeNull());
  /* RED WHEN: the passkey can be asked for before the person was shown what it is for. */
  expect(find('[data-approve-window]')?.hasAttribute('disabled')).toBe(true);
  own.mockRestore();
});

it('folds its steps and its checks, and says nothing of them twice', async () => {
  await windowFor(askOf());
  /* RED WHEN: the window before the passkey is again too long to be read. */
  expect(find('[data-act-steps]')).toBeNull();
  expect(find('[data-what-it-does]')).toBeNull();
  await howItWorks();
  expect(document.querySelectorAll('[data-act-steps] [data-step]')).toHaveLength(4);
  expect(find('[data-checked-after-the-passkey]')?.textContent).toContain('and nothing else');
});

/** The window with the wallet open, on an ask that was approved before the passkey or not. */
const running = (request: ActRequest, atOnce: boolean): unknown[] => {
  const sent: unknown[] = [];
  const channel = standIn<ActingChannel>({
    ...recordingChannel(sent),
    step: () => true
  });
  render(
    <SessionProvider>
      <ActionRunner
        request={request}
        action={ACTIONS[request.intent.name]}
        channel={channel}
        identity={identity}
        secret={SECRET}
        consent={{ ok: true }}
        atOnce={atOnce}
        onDecline={() => sent.push('declined')}
        onRefused={() => sent.push('refused')}
        framing={{ of: 'top' }}
        account={2}
        pressOnceOpen={false}
      />
    </SessionProvider>
  );
  return sent;
};
const over = async (sent: unknown[]): Promise<void> => {
  await waitFor(() => expect(sent).toHaveLength(1), { timeout: 8_000 });
  await waitFor(() => expect(theEndHere()).not.toBeNull());
  const end = theEndHere();
  cleanup();
  if (end !== null) render(<ActOver end={end} framed={false} />);
  /* RED WHEN: a person is not told that the wallet is locked again, or where to go on from here. */
  expect(find('[data-act-locked]')?.textContent).toMatch(/locked itself again/u);
};

it('shows the fee with who receives it before it is sent, and then that it is private', async () => {
  const sent = running(askOf(), true);
  await waitFor(() => expect(find('[data-act-confirm]')).not.toBeNull(), { timeout: 8_000 });
  expect(find('[data-act-confirm]')?.textContent).toBe('Check, then send');
  const asked = find('[data-act-read]')?.textContent ?? '';
  /* RED WHEN: the yes that sends it is given without the fee, or without the address that is paid. */
  expect(asked).toContain('Network fee, at most: 0.33 DUST');
  expect(asked).toContain(`Subwallet 2. ${ownedAddressFor(identity, 2, {}, NETWORK).address.bech32}.`);
  expect(find('[data-act-stop]')?.textContent).toBe('Do not send');
  expect(heard.yes).toBeNull();
  const send = find('[data-act-confirm-button]');
  if (send === null) throw new Error('there is nothing to press');
  expect(send.textContent).toBe('Pay and send');
  fireEvent.click(send);
  await over(sent);
  expect(sent).toMatchObject([{ ended: 'done', outcome: { state: 'landed', landed: 'cd'.repeat(32) } }]);
  expect(find('h1')?.textContent).toBe('It is now private');
  expect(text()).toMatch(/The payment: 9.000.000 of its smallest unit, from public to private\./u);
  expect(text()).toContain(`Token: ${TOKEN}.`);
  expect(text()).toContain('Anyone can still see that your public address made this amount private.');
});

it('counts nothing as on its way where the wallet took it back after the yes', async () => {
  heard.takesItBack = true;
  const sent = running(askOf(), true);
  await waitFor(() => expect(find('[data-act-confirm-button]')).not.toBeNull(), { timeout: 8_000 });
  const send = find('[data-act-confirm-button]');
  if (send !== null) fireEvent.click(send);
  await over(sent);
  /* RED WHEN: the page is told that nothing was sent and that one may still arrive, both at once. */
  expect(sent).toMatchObject([{ code: 'not-made', unconfirmed: 0, outcome: { state: 'not-sent' } }]);
  expect(find('h1')?.textContent).toBe('Nothing was sent');
});

it('says that nothing was sent after a no, in its own words and not in those of a company', async () => {
  const sent = running(askOf(), true);
  await waitFor(() => expect(find('[data-act-stop]')?.textContent).toBe('Do not send'), { timeout: 8_000 });
  const no = find('[data-act-stop]');
  if (no !== null) fireEvent.click(no);
  await over(sent);
  expect(sent).toMatchObject([{ ended: 'stopped', code: 'declined', outcome: { state: 'not-sent' } }]);
  expect(find('h1')?.textContent).toBe('Nothing was sent');
  expect(text()).toContain('You said no. Your token has not moved.');
  expect(text()).not.toMatch(/company|vault/iu);
});

it('in a wallet that is already open waits for an Approve of its own, and refuses NIGHT there too', async () => {
  running(askOf(), false);
  await waitFor(() => expect(find('[data-headline]')?.textContent).toBe('Make an unknown token private'));
  expect(find('[data-asked-by]')?.textContent).toContain(ORIGIN);
  expect(heard.asks).toEqual([]);
  cleanup();
  const sent = running(askOf({ token: nativeToken().raw }), true);
  await waitFor(() => expect(find('[data-act-refused-at-once]')).not.toBeNull());
  /* RED WHEN: an ask that was approved some other way goes on to make NIGHT private. */
  expect(find('h1')?.textContent).toBe('This wallet does not make NIGHT private');
  const close = find('[data-act-refused-at-once]');
  if (close !== null) fireEvent.click(close);
  expect(sent).toEqual(['refused']);
  expect(heard.asks).toEqual([]);
});
