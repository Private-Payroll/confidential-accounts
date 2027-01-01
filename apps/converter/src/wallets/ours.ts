/** Our own wallet, shown in a frame of this page. It makes, signs and sends a conversion itself, and pays its own person alone. */
import { CONVERSION_STEPS, type ConversionStep, conversionTold } from 'midnight-identity/profile/act-intents-converter';
import type { Visibility } from 'midnight-identity/profile/addresses-and-balances';
import { randomBytes, toHex } from 'vaults-core/core/crypto.js';
import { actInTheWallet, type ActOutcome } from 'vaults-web-shared/wallet-act.js';
import { askWalletForBalances, WalletDidNotShowAddressesAndBalances } from 'vaults-web-shared/wallet-balances.js';
import { walletInThisPage } from 'vaults-web-shared/wallet-frame.js';
import { type Openable, openWalletDialog, WalletClosed, type WalletRefusal } from 'vaults-web-shared/wallet-sign-in.js';

import { askToBeKept, keepAsked, keepOver } from '../kept.js';
import { endOf, notBegun } from './end-of.js';
import type {
  Asked,
  Connected,
  ConnectStop,
  Conversion,
  ConversionEnd,
  PageStop,
  PageWallet,
  Running,
  RunStep,
  SideHeld,
  Wanted
} from './wallet.js';

/** What this page calls itself to the wallet, which shows it as untrusted text beside the address it saw. */
const PAGE = Object.freeze({ name: 'Token Converter', rdns: 'token-converter' });
/** What it says each ask is for, shown in the same way. */
const PURPOSE = Object.freeze({
  holdings: 'So this page can list the tokens you can convert.',
  convert: 'To convert the amount you entered on this page.',
  look: 'To find out what became of a payment you started on this page.'
});

const INTENT = { in: 'wrap', back: 'unwrap' } as const;
/** What this page shows at each step of the wallet's own list. */
const SHOWN_AT: Readonly<Record<ConversionStep, RunStep>> = {
  look: 'looking',
  begin: 'reading',
  prove: 'proving',
  pay: 'paying',
  arrive: 'waiting'
};

/** What a wallet that never took an ask is told as. */
const NOT_TAKEN = {
  declined: 'declined',
  unreadable: 'not-understood',
  'not-allowed': 'not-allowed',
  'no-wallet-tab': 'no-window',
  busy: 'busy'
} as const satisfies Partial<Record<WalletRefusal['of'], PageStop | 'declined'>>;

type NotTaken = (typeof NOT_TAKEN)[keyof typeof NOT_TAKEN] | 'too-late';

const isNamed = (of: string): of is keyof typeof NOT_TAKEN => Object.hasOwn(NOT_TAKEN, of);

/** Why the wallet did not take the ask, or null where it may have taken it: a window that was lost, closed or silent. */
function notTaken(refusal: WalletRefusal): NotTaken | null {
  if (refusal.of === 'expired') return refusal.while === 'open' ? null : 'too-late';
  return isNamed(refusal.of) ? NOT_TAKEN[refusal.of] : null;
}

const whyNotConnected = (e: unknown): ConnectStop => {
  if (e instanceof WalletDidNotShowAddressesAndBalances) return 'answer-not-believed';
  return e instanceof WalletClosed ? (notTaken(e.refusal) ?? 'no-answer') : 'failed';
};

/** What the page may say of a payment the wallet was asked for once and never answered about. */
function unanswered(e: unknown, isLook: boolean): ConversionEnd {
  const refusal = e instanceof WalletClosed ? e.refusal : null;
  const why = refusal === null ? null : notTaken(refusal);
  /* A look that was not taken says nothing of the payment, which stays as it was. */
  if (why !== null) return isLook ? endOf('not-known', why, ['look']) : endOf('not-sent', why, ['new']);
  if (refusal?.of === 'answer-not-read') return endOf('not-known', refusal.of, ['look']);
  return endOf('not-known', refusal?.of === 'gave-up' ? 'stopped-by-you' : 'window-lost', ['look']);
}

/** What the wallet's own record says of the payment, and what that leaves to offer. */
function told(outcome: ActOutcome, isLook: boolean): ConversionEnd {
  const { state, why, landed } = conversionTold({
    ...(outcome.outcome === undefined ? {} : { outcome: outcome.outcome }),
    ...(outcome.of === 'stopped' && outcome.code !== undefined ? { code: outcome.code } : {})
  });
  switch (state) {
    case 'landed':
      return endOf(state, null, ['new'], { landed });
    case 'refused':
    case 'never-landed':
    case 'not-sent':
      return endOf(state, why, ['new']);
    case 'another-open':
      /* Told of a first ask, this one was not begun. Told of a look, it says nothing of what became of it before. */
      return endOf(state, why, isLook ? ['look', 'clear'] : ['new']);
    case 'no-record':
      return endOf(state, why, ['look', 'clear']);
    case 'may-still-land':
      return endOf(state, why, ['look']);
    case 'not-known':
      return endOf(state, why ?? (outcome.of === 'stopped' ? 'window-lost' : null), ['look']);
  }
}

/** Our wallet, served from `walletOrigin`. `view` is where its window opens: a frame in this page. */
export function ourWallet(
  walletOrigin: string,
  view: Openable = walletInThisPage(window),
  atOrigin: string = window.location.origin
): PageWallet {
  const connect = async (): Promise<Connected> => {
    if (walletOrigin === '') return { of: 'stopped', why: 'not-set-up' };
    const dialog = openWalletDialog(view, walletOrigin);
    try {
      const ask = { ...PAGE, atOrigin, purpose: PURPOSE.holdings };
      const { shown } = await askWalletForBalances(view, walletOrigin, ask, dialog);
      const side = (visibility: Visibility): SideHeld =>
        shown.read[visibility] === null
          ? { of: 'not-read' }
          : {
              of: 'read',
              tokens: shown.balances
                .filter((held) => held.visibility === visibility)
                .map(({ token, amount }) => ({ id: token, amount: BigInt(amount) }))
            };
      return {
        of: 'connected',
        holdings: { public: side('public'), private: side('private'), dust: 'not-told' }
      };
    } catch (e) {
      return { of: 'stopped', why: whyNotConnected(e) };
    } finally {
      dialog.giveUp();
    }
  };

  /** Asks the wallet about one payment. Only `convert` asks with `isLook` false, once, for a number it has just kept. */
  const ask = async (
    conversion: Conversion,
    isLook: boolean,
    { step }: Pick<Running, 'step'>
  ): Promise<ConversionEnd> => {
    const { id, way, token, amount } = conversion;
    const steps = CONVERSION_STEPS[isLook ? 'look' : 'payment'];
    step('asking');
    const dialog = openWalletDialog(view, walletOrigin);
    let end: ConversionEnd;
    try {
      const outcome = await actInTheWallet(
        view,
        walletOrigin,
        {
          ...PAGE,
          purpose: isLook ? PURPOSE.look : PURPOSE.convert,
          intent: { name: INTENT[way], token, amount: String(amount), payment: id, lookAgain: isLook ? 'yes' : 'no' },
          onStep: (at) => {
            /* A wallet that counts its steps otherwise says nothing this page can show, so what is shown stays. */
            const its = at.steps === steps.length ? steps[at.step - 1] : undefined;
            if (its !== undefined) step(SHOWN_AT[its]);
          }
        },
        dialog
      );
      end = told(outcome, isLook);
    } catch (e) {
      dialog.giveUp();
      end = unanswered(e, isLook);
    }
    if (!end.next.includes('new')) return end;
    await keepOver(conversion).catch(() => {
      /* The payment stays unfinished here, and the next look ends it the same way. */
    });
    return end;
  };

  const convert = async (wanted: Wanted, running: Running): Promise<Asked> => {
    const conversion: Conversion = {
      ...wanted,
      id: toHex(randomBytes(32)),
      wallet: 'ours',
      startedAt: Date.now()
    };
    void askToBeKept();
    try {
      /* Kept before the window opens: whatever becomes of this page then, the payment is only ever looked for. */
      await keepAsked(conversion);
    } catch (e) {
      return notBegun(conversion, e);
    }
    running.begun(conversion);
    return { conversion, end: await ask(conversion, false, running) };
  };

  return {
    name: 'ours',
    connect,
    holdings: connect,
    convert,
    again: null,
    look: (conversion, running) => ask(conversion, true, running),
    clear: (conversion) =>
      keepOver(conversion).then(
        () => true,
        () => {
          /* What was not written stays unfinished, and the page says that it does. */
          return false;
        }
      )
  };
}
