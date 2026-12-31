/*
 * Gives an unlock key or answers a keyring ask: each writes down that the key asked for goes, to whom and when, and hands it over.
 * A keyring answer founds a new company first when the page asked it to, and gives nothing if the company cannot be written down.
 */
import { NETWORK } from 'midnight-identity/network';
import type { Answer } from 'midnight-identity/profile/channel';
import { drawCompanyLabel } from 'midnight-identity/profile/company-label';
import { keyringReleaseFor, withTheFounding, withTheKeysRead } from 'midnight-identity/profile/keyring-answer';
import { recordRelease, type Release } from 'midnight-identity/profile/model';
import { releaseFor } from 'midnight-identity/profile/unlock';
import type { useText } from 'vaults-ui';

/* This wallet's own receiving addresses, which an unlock answer carries so the page can
 * check whether a payslip was paid to one of them: `../accounts/derived.ts`. */
import { receivingAddressesOf } from '../accounts/derived.js';
import { INDEXER_HTTP_URL, INDEXER_WS_URL } from '../config.js';
import { foundTheCompanyInTheWallet } from '../keyring/found-company.js';
import { keyringMarksFor, MARK_UNREAD } from '../keyring/keyring-marks.js';
import { refuseIfItCarriesASecret } from '../keyring/nothing-secret-crosses.js';
import { keysReadForThePage } from '../keyring/read-for-the-page.js';
import { whyNotThisWallet } from '../lib/signed-in-here.js';
import { THIS_WALLETS_INDEXER } from './answer-holders.js';
import type { ApproveInputs } from './approve-inputs.js';
import type { ApproveState, WhatIsAsked } from './approve-state.js';
import { type Answering, type Giving, handOver, lineKept } from './approve-written-first.js';

type Held = ApproveInputs & ApproveState & WhatIsAsked & Answering;

export type UnlockKeyAnswer = Pick<
  Held,
  'request' | 'profile' | 'channel' | 'identity' | 'now' | 'companyOnChain' | 'giving'
>;

export type KeyringAnswer = Pick<
  Held,
  | 'request'
  | 'profile'
  | 'channel'
  | 'identity'
  | 'secret'
  | 'now'
  | 'thisWallet'
  | 'companyOnChain'
  | 'openedCompanyRead'
  | 'giving'
  | 'setGivenCompany'
> & {
  readonly addressesHeld: ReadonlyMap<string, number>;
  readonly releasing: { current: unknown };
  readonly say: ReturnType<typeof useText>;
};

const GIVEN_AND_NOT_WRITTEN = 'The key was given, and this wallet could not write down that it was.';

/** Writes down the release that `answer` gives, where there is one, then hands it over; answers whether it went. */
async function writtenThenGiven(
  giving: Giving,
  channel: NonNullable<Held['channel']>,
  what: {
    readonly answer: Answer;
    readonly at: number;
    readonly given: Release | null;
    /** What else the person is told once it has gone. */
    readonly says: string | null;
  }
): Promise<boolean> {
  const { answer, at, given } = what;
  const kept = channel.over() || given === null || (await lineKept(giving, (held) => recordRelease(held, given, at)));
  if (!handOver(giving, channel, answer, at)) return false;
  const says = kept ? what.says : GIVEN_AND_NOT_WRITTEN;
  if (says !== null) giving.setProblem(says);
  return true;
}

/**
 * Gives the unlock key the page asked for; kept apart from `answerDisclosure` so a release touches no grant, mints
 * nothing and signs nothing.
 */
export function giveUnlockKey(a: UnlockKeyAnswer): void {
  const { request, profile, channel, identity, now, companyOnChain, giving } = a;
  if (request === null || request.kind !== 'unlock' || profile === null || channel === null || !companyOnChain) return;
  const at = now();
  // `releaseFor` takes the parsed ask, whose origin came from `MessageEvent.origin`, so no page-supplied origin reaches
  // it; the receiving addresses leave only as digests under the page's nonce.
  const answer = releaseFor(
    identity,
    request,
    at,
    { indexerUri: INDEXER_HTTP_URL, indexerWsUri: INDEXER_WS_URL },
    receivingAddressesOf(identity, NETWORK)
  );

  // Only that a key went, to whom and when: `Release` has no field the key could go in.
  const given: Release = {
    at,
    nonce: request.nonce,
    recipient: {
      origin: request.requester.origin,
      name: request.requester.name,
      rdns: request.requester.rdns
    },
    // So a later ask for the same company from a different host is shown as such; read to warn, never into a key.
    company: request.company,
    account: request.account
  };
  giving.answerOnce(async () => {
    await writtenThenGiven(giving, channel, { answer, at, given, says: null });
  });
}

/**
 * Gives the keyring the page asked for; `keyringReleaseFor` refuses an ask naming an address no account here holds,
 * whatever state the button is in, and saved keys handed in are answered only with what they hold that is not secret.
 */
export function giveKeyring(a: KeyringAnswer): void {
  const {
    request,
    profile,
    channel,
    identity,
    secret,
    now,
    addressesHeld,
    thisWallet,
    companyOnChain,
    openedCompanyRead,
    releasing,
    giving,
    setGivenCompany,
    say
  } = a;
  const { setProblem, keepProfile } = giving;
  if (
    request === null ||
    request.kind !== 'keyring' ||
    profile === null ||
    channel === null ||
    releasing.current === request
  )
    return;
  /* A company's key goes only once its account has been read and carries its label. */
  if (request.company !== null && !companyOnChain && !openedCompanyRead) return;
  const { companyIfOnChain: _opened, ...alone } = request;
  const asked =
    request.companyIfOnChain === true && !companyOnChain ? { ...alone, company: null, account: null } : request;
  const at = now();
  // With no address named, this browser's note of which wallet answered the page's last sign-in is the only gate, so it
  // is checked here as well as on the button.
  if (request.signedInAs === null) {
    const refused = whyNotThisWallet(request.requester.origin, thisWallet);
    if (refused !== null) {
      setProblem(`${refused} Nothing has been given.`);
      return;
    }
  }
  releasing.current = request;
  let markUnread = false;
  const marks = keyringMarksFor(secret, () => {
    markUnread = true;
  });
  void (async () => {
    let answer;
    let handedOver: (() => void) | undefined;
    try {
      if (request.drawLabel) {
        // The company is founded and its seat kept in the saved keys before anything is answered; only then is the
        // release made, for the label drawn.
        const label = drawCompanyLabel();
        const founded = await foundTheCompanyInTheWallet({ identity, request, label, marks });
        answer = withTheKeysRead(
          withTheFounding(
            keyringReleaseFor(
              identity,
              request,
              at,
              (address) => addressesHeld.has(address),
              () => label
            ),
            { founded: founded.founded, sealed: founded.sealed, ifVersion: founded.ifVersion }
          ),
          { ...founded.read, indexer: THIS_WALLETS_INDEXER }
        );
      } else {
        const released = keyringReleaseFor(identity, asked, at, (address) => addressesHeld.has(address));
        const here = keysReadForThePage({ identity, request, marks });
        answer = here === null ? released : withTheKeysRead(released, { ...here.read, indexer: THIS_WALLETS_INDEXER });
        handedOver = here?.handedOver;
        // The page is given nothing before this device has noted the copy of the saved keys it opened.
        await here?.noted;
      }
      refuseIfItCarriesASecret(answer);
    } catch (e) {
      releasing.current = null;
      const why = e instanceof Error ? e.message : 'Nothing has been given.';
      setProblem(markUnread ? `${why} ${say(MARK_UNREAD)}` : why);
      return;
    }
    // A company's key in the answer is written down as any is, a just-founded company's included; the keyring key has no
    // company, and nothing about it is written down.
    const given: Release | null =
      answer.company === null
        ? null
        : {
            at,
            nonce: request.nonce,
            recipient: {
              origin: request.requester.origin,
              name: request.requester.name,
              rdns: request.requester.rdns
            },
            company: answer.company,
            account: answer.account
          };
    // A founding is written down before it is answered: only a label this record says the wallet drew can be finished
    // here, so a founding that cannot be written down is not answered.
    const founding = request.drawLabel ? given : null;
    if (founding !== null && (await keepProfile((held) => recordRelease(held, founding, at))).failed !== null) {
      releasing.current = null;
      setProblem(
        'This wallet could not write down the company it was starting, so nothing was created and nothing was given. ' +
          "Check that this browser keeps this site's data (not a private window, and with room left), then press again."
      );
      return;
    }
    giving.answerOnce(async () => {
      const says = markUnread ? say(MARK_UNREAD) : null;
      const release = founding === null ? given : null;
      if (!(await writtenThenGiven(giving, channel, { answer, at, given: release, says }))) return;
      handedOver?.();
      setGivenCompany(answer.company === null ? null : { company: answer.company, account: answer.account });
    });
  })();
}
