/** A vault's spending policy, set and read on a signer's own device: a sealed company record that only a signer's device opens. */
import type { AccountGovernance, AccountRoleEntry } from 'midnight-identity/profile/records-key';
import { MOST_ROLES_ASKED } from 'midnight-identity/profile/request';

import { type AssetId, assetIdHex } from '../../../src/core/assets.js';
import { epochInForce, type KeysHeld } from '../../../src/core/company-key.js';
import { type Hex, HEX64, newBlinding } from '../../../src/core/crypto.js';
import { type SealedCompanyRecord, verifiedCompanyFiler } from '../../../src/midnight/sealed-record-wire.js';
import {
  openSpendingPolicy,
  PolicyNotOpenedHere,
  policyOpeningFor,
  type PolicyOpeningOnTheWire,
  policyTermsFromWire,
  policyTermsToWire,
  sealSpendingPolicy,
  type SpendingPolicySecrets
} from '../../../src/midnight/spending-policy-record.js';
import { type GovernanceDoors, type GovernedOutcome, governOnDevice } from './company-change-on-device.js';
import type { SpendingPolicyKeys } from './governed-call-builder.js';
import { refusedBeforeSending } from './hand-over.js';
import { openTheRoundHere } from './round-opened-here.js';
import { firstPayKeyHere } from './run-rebuilt-here.js';
import {
  bandsInForceHere,
  believedSigners,
  believedVersions,
  commitmentHere,
  commitmentsWhenWanted,
  highestBandOf,
  keysHere,
  policiesOf,
  type PolicyTermsOnTheWire,
  type SpendingPoliciesHere,
  type SpendingPolicyDoors
} from './spending-policy-read-here.js';
import type { VaultBuilderClient } from './vault-worker-client.js';

export { type PoliciesResealed, sealPoliciesToNewSignersHere } from './policies-resealed-here.js';
export { PolicyNotOpenedHere };

/** What the company's account holds under given keys, read by the person's own wallet and never from the company's service. */
export const chainReadThroughTheWallet =
  (
    ask: (roles: readonly string[]) => Promise<{ readonly roles?: readonly AccountRoleEntry[] }>
  ): SpendingPoliciesHere['onChain'] =>
  async (keys) => {
    const asked = [...new Set(keys.map((k) => String(k).toLowerCase()))];
    if (asked.length === 0) return new Map();
    if (!asked.every((k) => HEX64.test(k)))
      throw new PolicyNotOpenedHere('This device asked the chain about a key that is not thirty-two bytes.');
    if (asked.length > MOST_ROLES_ASKED) {
      throw new PolicyNotOpenedHere(
        `Your wallet is asked about at most ${MOST_ROLES_ASKED} of the account's entries at once, and this asks about ${asked.length}.`
      );
    }
    const read = await ask(asked);
    const roles = read.roles;
    if (roles === undefined || roles.length !== asked.length || roles.some((r, i) => r.key !== asked[i])) {
      throw new PolicyNotOpenedHere(
        "Your wallet did not say what the company's account holds under every entry this device asked about."
      );
    }
    return new Map(roles.map((r) => [r.key, r.value]));
  };

const sameTerms = (a: PolicyTermsOnTheWire, b: PolicyTermsOnTheWire): boolean =>
  a.periodLimit === b.periodLimit &&
  a.periodStart === b.periodStart &&
  a.periodLength === b.periodLength &&
  a.bands.length === b.bands.length &&
  a.bands.every((x, i) => x.ceiling === b.bands[i]!.ceiling && x.approvals === b.bands[i]!.approvals);

/** The terms written the one way a policy record writes them, refused unless the contract could open them. */
const termsChecked = (terms: PolicyTermsOnTheWire): PolicyTermsOnTheWire =>
  policyTermsToWire(policyTermsFromWire(terms));

/** The opening to raise for these terms: a filed one this device believes and that is sealed to the seats believed now, else a new one. */
async function openingToRaise(
  doors: SpendingPolicyDoors & { readonly keyEpoch: number },
  vault: string,
  asset: Hex,
  terms: PolicyTermsOnTheWire,
  keys: SpendingPolicyKeys,
  onChain: string | null
): Promise<PolicyOpeningOnTheWire> {
  const policies = policiesOf(doors.records);
  const [versions, served, signers] = await Promise.all([
    believedVersions(doors, keys.policyKey),
    policies.versions(keys.policyKey),
    believedSigners(doors)
  ]);
  const sealedTo = [...new Set(signers.map((x) => x.id.toLowerCase()))].sort().join(',');
  const commitmentOf = commitmentsWhenWanted(doors, versions, vault, asset);
  const sameHere: { rec: SealedCompanyRecord; secrets: SpendingPolicySecrets }[] = [];
  for (const rec of [...versions].sort((a, b) => b.version - a.version)) {
    let secrets: SpendingPolicySecrets;
    try {
      secrets = openSpendingPolicy(rec, policies.me).secrets;
    } catch {
      continue;
    }
    if (secrets.vault !== vault.toLowerCase() || secrets.asset !== asset || !sameTerms(secrets.opening.terms, terms))
      continue;
    /* Every version of these terms is checked against the chain before any is reused. */
    if (onChain !== null && (await commitmentOf(secrets.opening)).toLowerCase() === onChain.toLowerCase()) {
      throw new PolicyNotOpenedHere('This vault already has exactly this spending policy for this currency.');
    }
    sameHere.push({ rec, secrets });
  }
  for (const { rec, secrets } of sameHere) {
    /* Reused only when every seat believed now can open it, and nobody else can. */
    if ([...new Set(rec.wrapped.map((w) => String(w.signerId).toLowerCase()))].sort().join(',') !== sealedTo) continue;
    return secrets.opening;
  }
  const opening: PolicyOpeningOnTheWire = { terms, blinding: newBlinding() };
  /* The next version after every one the store holds, believed or not: a version number is never filed twice. */
  const newest = served.reduce((n, r) => Math.max(n, r.version), 0);
  await policies.file(
    sealSpendingPolicy({
      company: doors.accountId,
      id: keys.policyKey,
      version: newest + 1,
      keyEpoch: epochInForce(doors.viewingKey, doors.keyEpoch),
      secrets: { vault: vault.toLowerCase(), asset, opening },
      signers
    })
  );
  return opening;
}

/** What setting a policy or the approvals a policy change needs asks of this device. */
export type PolicyGovernanceDoors = GovernanceDoors & {
  readonly builder: GovernanceDoors['builder'] & Pick<VaultBuilderClient, 'policyBarKey'>;
  /** The filing keys of the seats a removal is raised for and not yet carried out; without it, no seat is read as leaving. */
  readonly leaving?: () => Promise<ReadonlySet<string>>;
};

/** Refuses a change to a vault's spending policy that this device cannot tell from the same terms under a new blinding, or that a leaver filed. */
export async function refusePolicyChangeHere(
  here: SpendingPolicyDoors,
  vault: string,
  asset: Hex,
  keys: SpendingPolicyKeys,
  proposed?: { readonly commitment: string; readonly leaving?: () => Promise<ReadonlySet<string>> }
): Promise<void> {
  const policies = policiesOf(here.records);
  const onChain = (await policies.onChain([keys.policyKey])).get(keys.policyKey.toLowerCase()) ?? null;
  const versions = await believedVersions(here, keys.policyKey);
  const commitmentOf = commitmentsWhenWanted(here, versions, vault, asset);
  let inForce: PolicyOpeningOnTheWire | null = null;
  if (onChain !== null) {
    try {
      inForce = (
        await policyOpeningFor(
          versions,
          policies.me,
          { vault: vault as Hex, asset, commitment: onChain as Hex },
          commitmentOf
        )
      ).secrets.opening;
    } catch (e) {
      if (!(e instanceof PolicyNotOpenedHere)) throw e;
      throw new PolicyNotOpenedHere(
        'This device cannot open the spending policy this vault holds now for this currency, so it ' +
          "does not change it: a change it cannot compare with the policy in force could start the vault's period total again. " +
          'A signer who may set spending policies and can read the policy in force re-seals it from their own device; then try ' +
          'again. Nothing was filed or sent.'
      );
    }
  }
  if (proposed === undefined) return;
  const found = await policyOpeningFor(
    versions,
    policies.me,
    { vault: vault as Hex, asset, commitment: proposed.commitment as Hex },
    commitmentOf
  );
  if (
    inForce !== null &&
    proposed.commitment.toLowerCase() !== String(onChain).toLowerCase() &&
    sameTerms(inForce.terms, found.secrets.opening.terms)
  ) {
    throw new PolicyNotOpenedHere(
      'This proposal sets exactly the spending policy this vault already has for this currency, ' +
        "under a new blinding, which would start the vault's period total again. Do not approve it; withdraw it."
    );
  }
  const filer = verifiedCompanyFiler(versions.find((v) => v.version === found.version)!);
  const leaving = proposed.leaving === undefined ? new Set<string>() : await proposed.leaving();
  if (filer !== null && [...leaving].some((k) => k.toLowerCase() === filer.toLowerCase())) {
    throw new PolicyNotOpenedHere(
      'The spending policy this proposal sets was filed by a signer whose removal is raised, and ' +
        'the terms the company keeps after a signer leaves are set by a signer who stays. Do not approve it: a signer who ' +
        'stays sets the policy from their own device.'
    );
  }
}

/** The approvals a policy change is carried out at: the seat bar the person's own wallet read, which the chain enforces whatever this says. */
const policyBarFrom = (held: AccountGovernance): number => held.seatBar;

/** The steps another signer's device takes on a policy another seat raised: approve only, stop before the carrying out, or carry out only. */
export interface PolicySteps {
  readonly approveOnly?: string;
  readonly stopBeforeCarry?: boolean;
  readonly carryOnly?: boolean;
  readonly before?: () => Promise<void>;
}

const stepsOf = (o: PolicySteps) => ({
  ...(o.approveOnly === undefined ? {} : { approveOnly: o.approveOnly }),
  ...(o.stopBeforeCarry === undefined ? {} : { stopBeforeCarry: o.stopBeforeCarry }),
  ...(o.carryOnly === undefined ? {} : { carryOnly: o.carryOnly })
});

/** One policy for one vault and currency taken through `governOnDevice`, each device counting its highest band before every send. */
async function policyGoverned(
  doors: PolicyGovernanceDoors,
  here: SpendingPolicyDoors,
  at: { readonly vault: string; readonly asset: Hex; readonly keys: SpendingPolicyKeys },
  opening: PolicyOpeningOnTheWire,
  commitment: string,
  steps: PolicySteps
): Promise<GovernedOutcome> {
  const { vault, asset, keys } = at;
  const { assetBlinding: blinding, payKey } = await firstPayKeyHere(here.records, here.accountId, here.viewingKey);
  return governOnDevice(doors, {
    viewingKey: here.viewingKey,
    change: { kind: 'spending-policy', vault, assetKey: keys.assetKey, commitment },
    summary: "Set this vault's spending policy for one currency",
    body: { vault: vault as Hex, assetKey: keys.assetKey as Hex, commitment: commitment as Hex },
    before: async () => {
      await refusePolicyChangeHere(here, vault, asset, keys, {
        commitment,
        ...(doors.leaving === undefined ? {} : { leaving: doors.leaving })
      });
      await steps.before?.();
    },
    bar: policyBarFrom,
    highestBand: highestBandOf(opening.terms),
    bandsInForce: () => bandsInForceHere(here),
    carry: (opened) => ({
      circuit: 'setPolicy',
      vault,
      commitment,
      proposal: opened.chainId,
      proposalSalt: opened.salt,
      asset,
      assetBlinding: blinding,
      payKey,
      policy: opening
    }),
    ...stepsOf(steps)
  });
}

/** What this device reads a spending policy from: the company's records, under the company's key in force. */
const policyDoorsOf = (
  doors: PolicyGovernanceDoors,
  viewingKey: KeysHeld,
  what: string
): SpendingPolicyDoors & { keyEpoch: number } => {
  if (doors.records === undefined) {
    throw new PolicyNotOpenedHere(
      `This page cannot read the company's records, so it cannot ${what} a spending policy. Reload the page.`
    );
  }
  return { records: doors.records, accountId: doors.accountId, viewingKey, keyEpoch: doors.filing.keyEpoch };
};

/** Raises one vault's spending policy for one currency as far as this device can, and approves or carries it out once the chain allows. */
export async function setSpendingPolicyOnDevice(
  doors: PolicyGovernanceDoors,
  input: { viewingKey: KeysHeld; vault: string; asset: AssetId; terms: PolicyTermsOnTheWire } & PolicySteps
): Promise<GovernedOutcome> {
  const here = policyDoorsOf(doors, input.viewingKey, 'set');
  if (!/^[0-9a-f]{64}$/iu.test(input.vault)) throw new PolicyNotOpenedHere("That is not a vault's address.");
  const vault = input.vault.toLowerCase();
  const asset = assetIdHex(input.asset) as Hex;
  const terms = termsChecked(input.terms);
  const keys = await keysHere(here, vault, asset);
  /* Before anything is filed: a device that cannot open the policy in force changes nothing. */
  await refusePolicyChangeHere(here, vault, asset, keys);
  const onChain = (await policiesOf(here.records).onChain([keys.policyKey])).get(keys.policyKey.toLowerCase()) ?? null;
  const opening = await openingToRaise(here, vault, asset, terms, keys, onChain);
  const commitment = await commitmentHere(here, vault, asset)(opening);
  return policyGoverned(doors, here, { vault, asset, keys }, opening, commitment, input);
}

/** A spending policy another seat raised, as this device opened it from the proposal and the company's records. */
interface PolicyProposed {
  /** The proposal's identity on the chain. */
  readonly chainId: string;
  /** What the proposal commits the vault's policy for the currency to. */
  readonly commitment: string;
  /** The policy that commitment opens to: the believed version that makes it. */
  readonly opening: PolicyOpeningOnTheWire;
}

/** A spending policy another seat raised, as this device read it: the currency it is for, beside what `PolicyProposed` holds. */
export interface PolicyRead extends PolicyProposed {
  /** The currency the proposal sets the policy for, found among those this device was asked to try by the key the proposal commits to. */
  readonly asset: AssetId;
}

/** Opens the proposal `proposal` from the company's records: it must set a policy on `vault` that opens to a version this device believes. */
async function proposedHere(
  doors: PolicyGovernanceDoors,
  input: { viewingKey: KeysHeld; proposal: string; vault: string; among: readonly AssetId[] },
  named: string
): Promise<PolicyRead> {
  const here = policyDoorsOf(doors, input.viewingKey, 'approve');
  if (!/^[0-9a-f]{64}$/iu.test(input.vault)) throw new PolicyNotOpenedHere("That is not a vault's address.");
  const vault = input.vault.toLowerCase();
  const opened = await openTheRoundHere(
    doors.service,
    doors.accountId,
    input.proposal,
    input.viewingKey,
    false,
    doors.records,
    doors.leaves,
    false,
    'set-spending-policy'
  );
  const g = opened.governance as { kind?: string; vault?: string; assetKey?: string; commitment?: string } | undefined;
  if (
    g?.kind !== 'spending-policy' ||
    String(g.vault).toLowerCase() !== vault ||
    typeof g.assetKey !== 'string' ||
    typeof g.commitment !== 'string'
  ) {
    throw new PolicyNotOpenedHere(`This proposal does not set a spending policy on ${named}, so it was not approved.`);
  }
  let found: { readonly asset: Hex; readonly policyKey: string } | null = null;
  for (const candidate of input.among) {
    const asset = assetIdHex(candidate) as Hex;
    const keys = await keysHere(here, vault, asset);
    if (keys.assetKey.toLowerCase() === g.assetKey.toLowerCase()) {
      found = { asset, policyKey: keys.policyKey };
      break;
    }
  }
  if (found === null)
    throw new PolicyNotOpenedHere(`This proposal does not set a spending policy on ${named}, so it was not approved.`);
  let opening: PolicyOpeningOnTheWire;
  try {
    const versions = await believedVersions(here, found.policyKey);
    opening = (
      await policyOpeningFor(
        versions,
        policiesOf(here.records).me,
        { vault: vault as Hex, asset: found.asset, commitment: g.commitment as Hex },
        commitmentsWhenWanted(here, versions, vault, found.asset)
      )
    ).secrets.opening;
  } catch (e) {
    if (!(e instanceof PolicyNotOpenedHere)) throw e;
    throw new PolicyNotOpenedHere(
      "None of the company's records of this vault's spending policy opens the policy this proposal " +
        'sets, so this device cannot say what it would approve. The signer who raised it re-seals it from their own device.',
      { cause: e }
    );
  }
  return {
    chainId: String(opened.chainId).toLowerCase(),
    commitment: g.commitment.toLowerCase(),
    opening,
    asset: found.asset as AssetId
  };
}

/** Reads the spending policy a proposal sets on this device, from a version of the policy's record it believes; reads and files nothing else. */
export function policyReadHere(
  doors: PolicyGovernanceDoors,
  input: { viewingKey: KeysHeld; proposal: string; vault: string; among: readonly AssetId[] }
): Promise<PolicyRead> {
  return proposedHere(doors, input, 'the vault shown in a currency this device knows');
}

/** Opens the spending policy a proposal sets and refuses unless its terms are exactly the `terms` the person was shown. */
export async function policyProposedHere(
  doors: PolicyGovernanceDoors,
  input: { viewingKey: KeysHeld; proposal: string; vault: string; asset: AssetId; terms: PolicyTermsOnTheWire }
): Promise<PolicyProposed> {
  const terms = termsChecked(input.terms);
  const { chainId, commitment, opening } = await proposedHere(
    doors,
    { ...input, among: [input.asset] },
    'the vault and currency shown'
  );
  if (!sameTerms(opening.terms, terms)) {
    throw new PolicyNotOpenedHere(
      'The spending policy this proposal sets is not the one shown, so it was not approved. Reload the page.'
    );
  }
  return { chainId, commitment, opening };
}

/** Approves or carries out a spending policy another seat raised, as the proposal opens; nothing is filed. */
export async function approveSpendingPolicyOnDevice(
  doors: PolicyGovernanceDoors,
  input: {
    viewingKey: KeysHeld;
    proposal: string;
    vault: string;
    asset: AssetId;
    terms: PolicyTermsOnTheWire;
  } & PolicySteps & { readonly approveOnly: string }
): Promise<GovernedOutcome> {
  const proposed = await policyProposedHere(doors, input);
  if (proposed.chainId !== input.approveOnly.toLowerCase()) {
    throw new PolicyNotOpenedHere(
      'The proposal under that name is not the one the chain holds for this change, so it was not approved.'
    );
  }
  const here = policyDoorsOf(doors, input.viewingKey, 'approve');
  const vault = input.vault.toLowerCase();
  const asset = assetIdHex(input.asset) as Hex;
  const keys = await keysHere(here, vault, asset);
  return policyGoverned(doors, here, { vault, asset, keys }, proposed.opening, proposed.commitment, input);
}

/** Changes the approvals any spending policy change needs, as far as this device can; with `approveOnly` it raises nothing. */
export function setPolicyBarOnDevice(
  doors: PolicyGovernanceDoors,
  input: { viewingKey: KeysHeld; newBar: number; seated: number } & PolicySteps
): Promise<GovernedOutcome> {
  if (!Number.isInteger(input.newBar) || input.newBar < 1) {
    return Promise.reject(
      refusedBeforeSending(new Error('a change to a spending policy needs at least one approval. Nothing was sent.'))
    );
  }
  if (input.newBar > input.seated) {
    return Promise.reject(
      refusedBeforeSending(
        new Error(
          `a change to a spending policy cannot need more approvals than the ${input.seated} signers the ` +
            'company has seated. Seat more signers first, or choose a smaller number. Nothing was sent.'
        )
      )
    );
  }
  return governOnDevice(doors, {
    viewingKey: input.viewingKey,
    change: { kind: 'policy-bar', bar: String(input.newBar) },
    summary: `Make any change to a spending policy need ${input.newBar} of ${input.seated} approvals`,
    body: { newPolicyBar: input.newBar },
    bar: policyBarFrom,
    ...(input.before === undefined ? {} : { before: () => input.before!() }),
    ...stepsOf(input)
  });
}
