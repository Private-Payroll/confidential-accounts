/*
 * Answers a disclosure, a sign-in or a join: it sorts what the person ticked into what is sent and what is declined, signs the answer, seals it to the inviting company's key for a join, hands it to the page and writes down what went.
 * It sends nothing when the answer cannot be sealed.
 */
import type { AttributeName } from 'midnight-identity/profile/definition';
import { mint } from 'midnight-identity/profile/disclosure';
/* The envelope an acceptance travels in, and the wire contract that
 * decides its shape. Nothing else in this app seals anything to a stranger. */
import { sealToInbox } from 'midnight-identity/profile/inbox';
import type { Profile, Recipient, Sent } from 'midnight-identity/profile/model';
import { grantTo, recordDisclosure } from 'midnight-identity/profile/model';
import { save } from 'midnight-identity/profile/store';

import { openWalletId } from '../accounts/wallets-held.js';
import { unshieldedAddressFor } from '../chain/unshielded.js';
import { rememberSignIn } from '../lib/signed-in-here.js';
import type { ApproveInputs } from './approve-inputs.js';
import type { ApproveState, WhatIsAsked } from './approve-state.js';

export type DisclosureAnswer = Pick<
  ApproveInputs & ApproveState & WhatIsAsked,
  | 'request'
  | 'profile'
  | 'channel'
  | 'rows'
  | 'picked'
  | 'refused'
  | 'subwallet'
  | 'identity'
  | 'port'
  | 'now'
  | 'thisWallet'
  | 'setProblem'
  | 'setProfile'
  | 'setSentAt'
>;

export function disclosedAndDeclined(
  a: Pick<DisclosureAnswer, 'rows' | 'picked' | 'refused'> & { readonly profile: Profile }
): { readonly disclosed: Sent[]; readonly declined: AttributeName[] } {
  const { rows, picked, refused, profile } = a;
  const disclosed: Sent[] = [];
  const declined: AttributeName[] = [];
  for (const row of rows) {
    const definition = row.definition;
    /* A derived row is computed only here, from the slot in the picker, so the value sent is the one the screen showed. */
    if (definition !== null && row.derived !== null) {
      if (!row.derived.ok || refused[row.attribute] === true) {
        declined.push(row.attribute);
        continue;
      }
      disclosed.push({
        /* Not a held id, because nothing is held. `model.ts`'s `Sent` says why this is a label and never a key:
         * `changed` skips a send whose assertion is the wallet's, so nothing ever looks it up. */
        id: definition.name,
        about: definition.name,
        says: { of: 'value', value: row.derived.value },
        /* Worked out by this wallet and said by nobody: `self` here would tell a recipient the person typed something
         * that nothing they could type would change. */
        asserted: { by: 'wallet' }
      });
      continue;
    }
    const id = picked[row.attribute];
    const held = id === undefined ? undefined : profile.held.find((h) => h.id === id);
    if (held === undefined) {
      declined.push(row.attribute);
      continue;
    }
    disclosed.push({
      id: held.id,
      about: held.about,
      says: held.says,
      asserted: held.asserted
    });
  }
  return { disclosed, declined };
}

type Minted = ReturnType<typeof mint>;

/** The profile with this answer in its history and, for anything but a sign-in, its grant. */
function writtenDown(a: {
  readonly request: {
    readonly kind: Parameters<typeof recordDisclosure>[3]['kind'];
    readonly nonce: Parameters<typeof recordDisclosure>[3]['nonce'];
    readonly requester: Recipient;
  };
  readonly profile: Profile;
  readonly subwallet: DisclosureAnswer['subwallet'];
  readonly disclosed: Sent[];
  readonly declined: AttributeName[];
  readonly signedBytes: Minted['signedBytes'];
  readonly response: Minted['response'];
  readonly at: number;
}): Profile {
  const { request, profile, subwallet, disclosed, declined, signedBytes, response, at } = a;
  const recipient: Recipient = {
    origin: request.requester.origin,
    name: request.requester.name,
    rdns: request.requester.rdns
  };
  /* A sign-in does not touch the grant: `grantTo` replaces the value list, so an empty one would erase what the person
   * had already agreed this site may see. */
  /* A grant names held values only: a derived one is computed, not held, and `grantTo` refuses it. */
  const grantedIds = disclosed.filter((s) => s.asserted.by !== 'wallet').map((s) => s.id);
  let next = request.kind === 'sign-in' ? profile : grantTo(profile, recipient, subwallet, grantedIds, at);
  /* The history records content, not pointers. */
  next = recordDisclosure(
    next,
    recipient,
    subwallet,
    {
      at,
      kind: request.kind,
      nonce: request.nonce,
      sent: disclosed,
      declined,
      /* The exact bytes that were signed, carried straight from `mint`: nothing on this screen re-serialises them. */
      signed: {
        bytes: signedBytes,
        signature: response.signature,
        verifyingKey: response.verifyingKey,
        scheme: response.scheme
      }
    },
    at
  );
  return next;
}

export function answerDisclosure(a: DisclosureAnswer): void {
  const {
    identity,
    port,
    now,
    channel,
    profile,
    setProfile,
    subwallet,
    picked,
    refused,
    setProblem,
    setSentAt,
    thisWallet,
    request,
    rows
  } = a;
  if (request === null || profile === null || channel === null) return;
  /* An unlock never comes here, as the type says: it signs nothing, so it has no payload to mint and no entry to write. */
  if (request.kind === 'unlock') return;
  /* Neither does a keyring ask: it gives keys and signs nothing. */
  if (request.kind === 'keyring') return;
  /* Nor a committee change: it signs a change to a company's rules and discloses nothing (`approve-committee.tsx`). */
  if (request.kind === 'committee') return;
  /* Nor a records-key ask: it signs one statement and discloses nothing, and its one door is its own
   * screen (`approve-records-key.tsx`). */
  if (request.kind === 'records-key') return;
  /* Nor a holders ask: it hands back public chain facts and signs nothing, and its one door is its own
   * screen (`answer-holders.tsx`), which answers without a press. */
  if (request.kind === 'holders') return;
  /* Nor a creation: this wallet does not sign a deploy a page built, and refuses it on its own screen. */
  if (request.kind === 'creation') return;
  /* Nor a join code: it signs one code and discloses nothing, and its one door is its own screen
   * (`approve-join-code.tsx`). */
  if (request.kind === 'join-code') return;
  /* Nor an action: it runs whole on its own screen (`actions/runner-screen.tsx`), which hands back what it
   * builds and discloses nothing. */
  if (request.kind === 'act') return;
  const { disclosed, declined } = disclosedAndDeclined({ rows, picked, refused, profile });
  const at = now();
  const address = unshieldedAddressFor(identity, subwallet);
  /* A sign-in is the same signed payload with `disclosed` and `declined` empty: same bytes, same verifier. */
  const { response, signedBytes } = mint(identity, subwallet, {
    origin: request.requester.origin,
    nonce: request.nonce,
    address,
    at,
    disclosed,
    declined,
    requesterSaidItWas: { name: request.requester.name, rdns: request.requester.rdns }
  });

  /* An acceptance is sealed before it is sent and before anything is written down (`profile/inbox.ts`). */
  let outgoing;
  try {
    outgoing = request.kind === 'join' ? sealToInbox(JSON.stringify(response), request.inboxPublicKey) : response;
  } catch (e) {
    setProblem(
      e instanceof Error ? `${e.message} Nothing has been sent.` : 'That could not be sealed, so nothing has been sent.'
    );
    return;
  }
  channel.answer(outgoing);
  /* THIS WALLET ANSWERED THAT PAGE'S SIGN-IN, so a company's key it asks for next is given by this wallet and by no
   * other held here, and every later ask from that page opens this wallet, by its place in this browser. */
  let noted = true;
  if (request.kind === 'sign-in') {
    try {
      rememberSignIn(port, request.requester.origin, thisWallet, openWalletId());
    } catch {
      noted = false;
    }
  }

  const next = writtenDown({ request, profile, subwallet, disclosed, declined, signedBytes, response, at });
  setProfile(next);
  setSentAt(at);
  if (!noted) {
    setProblem(
      'It was sent, and this wallet could not note that it answered this sign-in. Until a ' +
        "later sign-in to that page is noted, this browser's note of which wallet answered it may be " +
        "out of date: another wallet here may be let give that page a company's key, and this one " +
        'may be refused.'
    );
  }
  void save(port, identity, next).catch(() =>
    setProblem('It was sent, and this wallet could not write down that it was.')
  );
}
