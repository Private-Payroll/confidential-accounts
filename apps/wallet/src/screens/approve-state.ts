/*
 * What the approval screen holds while a page asks: the channel the ask arrives on, the opened record, the wallet chosen, the picks and typed details, and the rows built from what the page wants.
 * It listens on the window it is given and reads the stored record; it sends nothing.
 */
import { NETWORK } from 'midnight-identity/network';
import type { ActingChannel, ChannelState } from 'midnight-identity/profile/channel';
import { framingOf, listen } from 'midnight-identity/profile/channel';
import type { AccountAddress, CompanyLabel } from 'midnight-identity/profile/company-label';
import { readCompanyLabel } from 'midnight-identity/profile/company-label';
import type { AttributeDefinition } from 'midnight-identity/profile/definition';
import { check } from 'midnight-identity/profile/definition';
import type { Profile } from 'midnight-identity/profile/model';
import { emptyProfile, selfAssert } from 'midnight-identity/profile/model';
import { drewTheLabelFor } from 'midnight-identity/profile/model';
import type { Ask, Wanting } from 'midnight-identity/profile/request';
import type { Opened } from 'midnight-identity/profile/seal';
import { loadProfile } from 'midnight-identity/profile/store';
import { walletIdOf } from 'midnight-identity/store';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { walletStore } from 'vaults-web-shared/the-wallets-store.js';

import { ownedAddressFor } from '../accounts/owned-address.js';
/* Which wallet a company is OFFERED, which is a rule and a default
 * rather than a refusal: `../accounts/slot-choice.ts`. */
import { chooseSlot } from '../accounts/slot-choice.js';
import { accountNamesOf, openAccountOf } from '../accounts/wallet-names.js';
import type { WalletRecord } from '../actions/definition.js';
import { useConsent } from '../framing.js';
import { checkedChannel } from '../keyring/nothing-secret-crosses.js';
import { profileChanged, type ProfileKept } from '../lib/profile-here.js';
import type { ApproveInputs } from './approve-inputs.js';
import { rowsFor } from './approve-rows.js';
import { isPayingAsk } from './approve-slot.js';
import { accountCarriesTheLabel, useCompanyCheck } from './company-on-chain.js';
import { thisWindow } from './this-window.js';

export function useApproveState(a: ApproveInputs) {
  const { secret, view, now, embedder } = a;
  /** This wallet, by its id: the fingerprint of the secret that is answering. */
  const thisWallet = useMemo(() => walletIdOf(secret), [secret]);
  /* Every press that sends something is gated on what can be seen. In a window of its own this is always yes. */
  const framing = useMemo(() => framingOf(view ?? thisWindow(), embedder), [view, embedder]);
  const [channelState, setChannelState] = useState<ChannelState>({ of: 'waiting' });
  const [channel, setChannel] = useState<ActingChannel | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [opened, setOpened] = useState<Opened | null>(null);
  const [subwallet, setSubwallet] = useState<number>(() => openAccountOf(thisWallet));
  /**
   * Whether the person has touched the picker. The offered wallet is a DEFAULT, and a default that overwrites a
   * deliberate choice is not one.
   */
  const [choseWallet, setChoseWallet] = useState(false);
  const [picked, setPicked] = useState<Record<string, string>>({});
  /**
   * A derived row is declined here, not in `picked`: `picked` maps an attribute to the id of a held record, and a
   * derived value is held by nothing.
   */
  const [refused, setRefused] = useState<Record<string, true>>({});
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [sentAt, setSentAt] = useState<number | null>(null);
  /* The company the keyring answer carried, as that answer carried it: the label is the wallet's own draw when the
   * page is setting a company up, so this is the only place the person can read it. */
  const [givenCompany, setGivenCompany] = useState<{
    readonly company: CompanyLabel;
    readonly account: AccountAddress | null;
  } | null>(null);
  /** The details as shown now: a change the store refuses is made on these. */
  const profileNow = useRef(profile);
  useLayoutEffect(() => {
    profileNow.current = profile;
  }, [profile]);
  const keepProfile = useCallback(
    async (change: (now: Profile) => Profile): Promise<ProfileKept> => {
      const kept = await profileChanged(thisWallet, profileNow.current ?? emptyProfile(now()), change);
      setProfile(kept.profile);
      return kept;
    },
    [now, thisWallet]
  );

  useEffect(() => {
    const target = view ?? thisWindow();
    /* Every message this window sends the page is checked first for a secret of the saved keys it opened. */
    let checked: ActingChannel | null = null;
    const opened2 = listen(
      target,
      now,
      (state) => {
        setChannel(checked);
        setChannelState(state);
      },
      embedder
    );
    checked = checkedChannel(opened2);
    return () => opened2.stop();
  }, [view, now, embedder]);
  /* A request to pay holds the wallet it is being paid from while a press runs and once it is answered. */
  const [walletLocked, setWalletLocked] = useState(false);

  useEffect(() => {
    let alive = true;
    void loadProfile(walletStore().of(thisWallet)).then((state) => {
      if (!alive) return;
      setOpened(state);
      setProfile(state.of === 'profile' ? state.profile : emptyProfile(now()));
    });
    return () => {
      alive = false;
    };
  }, [now, thisWallet]);
  return {
    framing,
    channelState,
    setChannelState,
    channel,
    profile,
    keepProfile,
    opened,
    subwallet,
    setSubwallet,
    choseWallet,
    setChoseWallet,
    picked,
    setPicked,
    refused,
    setRefused,
    typed,
    setTyped,
    problem,
    setProblem,
    sentAt,
    setSentAt,
    givenCompany,
    setGivenCompany,
    thisWallet,
    walletLocked,
    setWalletLocked
  };
}
export type ApproveState = ReturnType<typeof useApproveState>;

export function useWhatIsAsked(a: ApproveInputs & ApproveState) {
  const {
    identity,
    secret,
    registry,
    readLabel,
    framing,
    channelState,
    profile,
    subwallet,
    setSubwallet,
    choseWallet,
    setPicked
  } = a;
  const request: Ask | null = channelState.of === 'request' ? channelState.request : null;
  /* THE COMPANY AN UNLOCK OR A KEYRING ASK NAMES, READ OFF ITS ACCOUNT BY THIS WALLET (`company-on-chain.tsx`). */
  const labelAsked =
    request !== null && (request.kind === 'unlock' || request.kind === 'keyring') ? request.company : null;
  const accountAsked =
    request !== null && (request.kind === 'unlock' || request.kind === 'keyring') ? request.account : null;
  const companyCheck = useCompanyCheck(labelAsked, accountAsked, readLabel);
  const companyOnChain = accountCarriesTheLabel(companyCheck, labelAsked);
  /* A company named beside opening the saved keys: once the check has read, the keys open, with its key only if it carries. */
  const openedCompanyRead =
    request !== null &&
    request.kind === 'keyring' &&
    request.companyIfOnChain === true &&
    companyCheck.of !== 'checking';
  /* The dwell is timed from when this request is on screen, so a page that holds its request back cannot put up a
   * button that is pressable the instant it arrives. */
  const consent = useConsent(framing, request);
  /* A SIGN-IN HAS NO ROWS BECAUSE ITS TYPE HAS NO `wants`, not because this filtered an empty list out of one.
   * `request.ts` is where that is decided. */
  const wanting: Wanting | null =
    request !== null && (request.kind === 'disclosure' || request.kind === 'join') ? request : null;
  /**
   * The chosen wallet, as one value, derived once per choice. Every derived row on this screen comes out of this
   * object, so changing the picker changes every address shown and every address sent, together.
   */
  const owned = useMemo(
    () => ownedAddressFor(identity, subwallet, accountNamesOf(walletIdOf(secret)), NETWORK),
    [identity, subwallet, secret]
  );

  const rows = useMemo(
    () => (wanting === null || profile === null ? [] : rowsFor(wanting, registry, profile, owned)),
    [wanting, profile, registry, owned]
  );

  /**
   * The wallet this screen opens on, and the whole rule. `../accounts/slot-choice.ts` decides it; this is only where it
   * is applied.
   */
  useEffect(() => {
    if (choseWallet || request === null || profile === null || isPayingAsk(request)) return;
    setSubwallet(chooseSlot(profile, request.requester.origin).account);
  }, [choseWallet, request, profile, setSubwallet]);

  /* A remembered grant ticks the boxes in advance and never skips the press. */
  useEffect(() => {
    if (wanting === null || request === null || profile === null) return;
    const grant = profile.grants.find(
      (g) => g.recipient.origin === request.requester.origin && g.subwallet === subwallet
    );
    if (!grant) return;
    const pre: Record<string, string> = {};
    for (const row of rows) {
      const match = row.options.find((held) => grant.values.includes(held.id));
      if (match) pre[row.attribute] = match.id;
    }
    setPicked((current) => ({ ...pre, ...current }));
  }, [wanting, request, profile, subwallet, rows, setPicked]);
  return { request, companyCheck, companyOnChain, openedCompanyRead, consent, wanting, owned, rows };
}
export type WhatIsAsked = ReturnType<typeof useWhatIsAsked>;

export function useRowEntry(a: ApproveInputs & ApproveState & WhatIsAsked) {
  const { registry, now, profile, keepProfile, picked, setPicked, refused, setTyped, setProblem, rows } = a;
  const fill = useCallback(
    (definition: AttributeDefinition, text: string): void => {
      if (profile === null) return;
      const outcome = check(definition, text);
      if (!outcome.ok) {
        setProblem(outcome.says);
        return;
      }
      const add = async (): Promise<void> => {
        const next = await keepProfile((held) => selfAssert(held, registry, definition.name, text, '', now()));
        const added = next.profile.held[next.profile.held.length - 1]!;
        setPicked((current) => ({ ...current, [definition.name]: added.id }));
        setTyped((current) => ({ ...current, [definition.name]: '' }));
        setProblem(next.failed === null ? null : 'That could not be saved.');
      };
      add().catch((e: unknown) => {
        setProblem(e instanceof Error ? e.message : 'That could not be added.');
      });
    },
    [profile, registry, now, keepProfile, setPicked, setProblem, setTyped]
  );

  /*
   * A derived row is missing when it was refused or could not be worked
   * out, and never because nothing was picked: there is no list to pick from.
   */
  const missingRequired = rows.filter(
    (row) =>
      row.required &&
      (row.derived !== null
        ? !(row.derived.ok && refused[row.attribute] !== true)
        : picked[row.attribute] === undefined)
  );
  return { fill, missingRequired };
}
export type RowEntry = ReturnType<typeof useRowEntry>;

export function useWalletRecord(a: ApproveInputs & ApproveState) {
  const { profile } = a;
  /* THIS WALLET'S OWN RECORD OF THE LABELS IT DREW, for an action: read from the record as it stands when asked. The
   * account a company is pinned to is not here: it is kept in the person's saved keys, which the action opens. */
  const profileNow = useRef(profile);
  useLayoutEffect(() => {
    profileNow.current = profile;
  }, [profile]);
  const walletRecord = useMemo(
    (): WalletRecord => ({
      drewTheLabel: (label) => {
        const p = profileNow.current;
        const company = readCompanyLabel(label);
        return p !== null && company !== null && drewTheLabelFor(p, company);
      }
    }),
    []
  );
  return { walletRecord };
}
export type WalletKept = ReturnType<typeof useWalletRecord>;
