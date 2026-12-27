/*
 * Gives an unlock key or answers a keyring ask: each hands the page the key it asked for and writes down that it went, to whom and when.
 * A keyring answer founds a new company first when the page asked it to, and gives nothing if the company cannot be written down.
 */
import { NETWORK } from 'midnight-identity/network';
import { drawCompanyLabel } from 'midnight-identity/profile/company-label';
import { keyringReleaseFor, withTheFounding, withTheKeysRead } from 'midnight-identity/profile/keyring-answer';
import { recordRelease } from 'midnight-identity/profile/model';
import { save } from 'midnight-identity/profile/store';
import { releaseFor } from 'midnight-identity/profile/unlock';

/* This wallet's own receiving addresses, which an unlock answer carries so the page can
 * check whether a payslip was paid to one of them: `../accounts/derived.ts`. */
import { receivingAddressesOf } from '../accounts/derived.js';
import { INDEXER_HTTP_URL, INDEXER_WS_URL } from '../config.js';
import { foundTheCompanyInTheWallet } from '../keyring/found-company.js';
import { keyringMarksFor } from '../keyring/held-keyring.js';
import { refuseIfItCarriesASecret } from '../keyring/nothing-secret-crosses.js';
import { keysReadForThePage } from '../keyring/read-for-the-page.js';
import { whyNotThisWallet } from '../lib/signed-in-here.js';
import { THIS_WALLETS_INDEXER } from './answer-holders.js';
import type { ApproveInputs } from './approve-inputs.js';
import type { ApproveState, WhatIsAsked } from './approve-state.js';

type Held = ApproveInputs & ApproveState & WhatIsAsked;

export type UnlockKeyAnswer = Pick<
  Held,
  | 'request'
  | 'profile'
  | 'channel'
  | 'identity'
  | 'port'
  | 'now'
  | 'companyOnChain'
  | 'setProblem'
  | 'setProfile'
  | 'setSentAt'
>;

export type KeyringAnswer = Pick<
  Held,
  | 'request'
  | 'profile'
  | 'channel'
  | 'identity'
  | 'secret'
  | 'port'
  | 'now'
  | 'thisWallet'
  | 'companyOnChain'
  | 'openedCompanyRead'
  | 'setProblem'
  | 'setProfile'
  | 'setSentAt'
  | 'setGivenCompany'
> & {
  readonly addressesHeld: ReadonlyMap<string, number>;
  readonly releasing: { current: unknown };
};

/**
 * Gives the unlock key the page asked for; kept apart from `answerDisclosure` so a release touches no grant, mints
 * nothing and signs nothing.
 */
export function giveUnlockKey(a: UnlockKeyAnswer): void {
  const { request, profile, channel, identity, port, now, companyOnChain, setProblem, setProfile, setSentAt } = a;
  if (request === null || request.kind !== 'unlock' || profile === null || channel === null || !companyOnChain) return;
  const at = now();
  // `releaseFor` takes the parsed ask, whose origin came from `MessageEvent.origin`, so no page-supplied origin reaches
  // it; the receiving addresses leave only as digests under the page's nonce.
  channel.answer(
    releaseFor(
      identity,
      request,
      at,
      { indexerUri: INDEXER_HTTP_URL, indexerWsUri: INDEXER_WS_URL },
      receivingAddressesOf(identity, NETWORK)
    )
  );

  // Only that a key went, to whom and when: `Release` has no field the key could go in.
  const next = recordRelease(
    profile,
    {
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
    },
    at
  );
  setProfile(next);
  setSentAt(at);
  void save(port, identity, next).catch(() =>
    setProblem('The key was given, and this wallet could not write down that it was.')
  );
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
    port,
    now,
    addressesHeld,
    thisWallet,
    companyOnChain,
    openedCompanyRead,
    releasing,
    setProblem,
    setProfile,
    setSentAt,
    setGivenCompany
  } = a;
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
    const refused = whyNotThisWallet(port, request.requester.origin, thisWallet);
    if (refused !== null) {
      setProblem(`${refused} Nothing has been given.`);
      return;
    }
  }
  releasing.current = request;
  void (async () => {
    let answer;
    let handedOver: (() => void) | undefined;
    try {
      if (request.drawLabel) {
        // The company is founded and its seat kept in the saved keys before anything is answered; only then is the
        // release made, for the label drawn.
        const label = drawCompanyLabel();
        const founded = await foundTheCompanyInTheWallet({ identity, request, label, marks: keyringMarksFor(secret) });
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
        const here = keysReadForThePage({ identity, request, marks: keyringMarksFor(secret) });
        answer = here === null ? released : withTheKeysRead(released, { ...here.read, indexer: THIS_WALLETS_INDEXER });
        handedOver = here?.handedOver;
      }
      refuseIfItCarriesASecret(answer);
    } catch (e) {
      releasing.current = null;
      setProblem(e instanceof Error ? e.message : 'Nothing has been given.');
      return;
    }
    // A company's key in the answer is written down as any is, a just-founded company's included; the keyring key has no
    // company, and nothing about it is written down.
    const next =
      answer.company === null
        ? null
        : recordRelease(
            profile,
            {
              at,
              nonce: request.nonce,
              recipient: {
                origin: request.requester.origin,
                name: request.requester.name,
                rdns: request.requester.rdns
              },
              company: answer.company,
              account: answer.account
            },
            at
          );
    // A founding is written down before it is answered: only a label this record says the wallet drew can be finished
    // here, so a founding that cannot be written down is not answered.
    if (request.drawLabel && next !== null) {
      try {
        await save(port, identity, next);
      } catch {
        releasing.current = null;
        setProblem(
          'This wallet could not write down the company it was starting, so nothing was created and nothing was given. ' +
            "Check that this browser keeps this site's data (not a private window, and with room left), then press again."
        );
        return;
      }
    }
    if (channel.answer(answer)) handedOver?.();
    setSentAt(at);
    setGivenCompany(answer.company === null ? null : { company: answer.company, account: answer.account });
    if (next === null) return;
    setProfile(next);
    if (request.drawLabel) return;
    void save(port, identity, next).catch(() =>
      setProblem('The key was given, and this wallet could not write down that it was.')
    );
  })();
}
