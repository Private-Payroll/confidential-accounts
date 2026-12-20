/** A proposal file: what a proposal carries from one device to the next, and the one check of its shape every device runs. */
import { readCompanyLabel } from 'midnight-identity/profile/company-label';
import { type SuperAdminChangeOnTheWire, whyNotInstallable } from 'midnight-identity/profile/request';

import { HEX64 } from '../../../src/core/crypto.js';
import type { ResumesFrom } from '../../../src/midnight/record-tree.js';
import type { GovernanceOnTheWire } from './governed-call-builder.js';

/** What names a proposal file, so a file of any other kind is never read as one. */
export const PROPOSAL_FILE_FORMAT = 'confidential-accounts/proposal-file/v1';

/** A governance proposal as its raiser hands it to the other signers; nothing in it is believed until the chain holds its identity open. */
export interface ProposalFile {
  readonly format: typeof PROPOSAL_FILE_FORMAT;
  /** The company as its records name it; for a change of the super admins, the company's label, which wallets derive their keys from. */
  readonly company: string;
  readonly account: string;
  readonly change: GovernanceOnTheWire | SuperAdminChangeOnTheWire;
  readonly salt: string;
  readonly chainId: string;
  readonly summary: string;
  /** A recovery's: the header it resumes from, whose head its change names; the change also names the last time it may be carried out. */
  readonly resumesFrom?: ResumesFrom;
  /** A recovery's: when its raiser made the header its batch names, in milliseconds, so the raising seat can make it again. */
  readonly raisedAt?: string;
  /** A change of the super admins only: each joining key's signature over the change, made with that key. */
  readonly joined?: readonly JoiningSignature[];
  /** A change of the super admins only: the wallets' signatures on each contract's maintenance update, as collected so far. */
  readonly signatures?: readonly SuperAdminSignature[];
}

type Key = { readonly tag: string; readonly value: string };

type Loose<Name extends string> = Readonly<Partial<Record<Name, unknown>>>;
type LooseFile = Loose<keyof ProposalFile>;
type LooseChange = Loose<
  'kind' | 'resumesFrom' | 'latest' | 'lastRecovery' | 'batch' | 'from' | 'committee' | 'threshold' | 'contracts'
>;

const isObject = (v: unknown): v is object => typeof v === 'object' && v !== null;
const isWhole = (v: unknown): v is number => Number.isSafeInteger(v);
const isKey = (v: unknown): v is Key => {
  const k: Loose<'tag' | 'value'> | null = isObject(v) ? v : null;
  return k !== null && typeof k.tag === 'string' && typeof k.value === 'string';
};

/** A joining key's own signature over the change's bytes: proof that somebody holds the key before it is put on any contract. */
export interface JoiningSignature {
  readonly key: Key;
  readonly signature: string;
}

/** One wallet's signature on one contract's maintenance update, at one place on the committee holding that contract. */
export interface SuperAdminSignature {
  readonly address: string;
  /** The contract's counter it was signed at, in decimal. */
  readonly counter: string;
  /** The place on the contract's committee whose key made it. */
  readonly index: number;
  readonly signature: Key;
}

const KINDS = new Set([
  'add-signer',
  'threshold',
  'vault-threshold',
  'spending-policy',
  'policy-bar',
  'recover-anchor',
  'super-admins'
]);
const HEX = /^[0-9a-f]+$/u;
const HEX128 = /^[0-9a-f]{128}$/u;
const DIGITS = /^[0-9]{1,20}$/u;
const RAISED_AT = /^[1-9][0-9]{0,14}$/u;

/** Why this is not a proposal file this device can read, or null; every value is checked again against the chain before anything is built. */
export function proposalFileRefusal(f: unknown): string | null {
  const x: LooseFile | null = isObject(f) ? f : null;
  if (x === null || x.format !== PROPOSAL_FILE_FORMAT) {
    return 'this file is not a proposal handed over by a signer of a company. Ask the signer who raised it to send the file again';
  }
  if (typeof x.company !== 'string' || x.company.length === 0)
    return 'the file names no company. Ask the signer who raised it to send it again';
  for (const [name, v] of [
    ['account', x.account],
    ['salt', x.salt],
    ['identity', x.chainId]
  ] as const) {
    if (typeof v !== 'string' || !HEX64.test(v))
      return `the proposal's ${name} in the file is not thirty-two bytes. Ask the signer who raised it to send it again`;
  }
  if (typeof x.summary !== 'string')
    return 'the file says nothing of what the proposal changes. Ask the signer who raised it to send it again';
  const change: LooseChange | null = isObject(x.change) ? x.change : null;
  if (change === null || !KINDS.has(String(change.kind))) {
    return 'the file names a change this page does not carry out. Reload the page to use the current version, then open the file again';
  }
  const superAdmins = change.kind === 'super-admins';
  if (!superAdmins && (x.joined !== undefined || x.signatures !== undefined)) {
    return "the file carries super admins' signatures on a signers' proposal, which never carries or counts them. Do not approve it; ask the signer who raised it";
  }
  if (superAdmins) return superAdminFileRefusal(x, change);
  if (change.kind === 'recover-anchor') {
    const r: Loose<keyof ResumesFrom> | null = isObject(x.resumesFrom) ? x.resumesFrom : null;
    const head = change.resumesFrom;
    if (
      r === null ||
      !isWhole(r.seq) ||
      r.seq < 0 ||
      typeof r.head !== 'string' ||
      !HEX64.test(r.head) ||
      typeof r.root !== 'string' ||
      !HEX64.test(r.root)
    ) {
      return "the file does not say which batch of the company's records the recovery resumes from. Ask the signer who raised it to send it again";
    }
    if (typeof head !== 'string' || head !== r.head) {
      return 'the batch the file says the recovery resumes from is not the one its change names. Do not approve it; ask the signer who raised it';
    }
    const latest = change.latest;
    if (typeof latest !== 'string' || !/^[1-9][0-9]*$/u.test(latest)) {
      return 'the file does not say until when the recovery may be carried out. Ask the signer who raised it to send it again';
    }
    const lastRecovery = change.lastRecovery;
    if (typeof lastRecovery !== 'string' || !HEX64.test(lastRecovery)) {
      return (
        "the file does not say which recovery of the company's records was the latest carried out when it was raised. " +
        'Ask the signer who raised it to send it again'
      );
    }
    const batch = change.batch;
    if (typeof batch !== 'string' || !HEX64.test(batch)) {
      return "the file does not name the batch the recovery's raiser made. Ask the signer who raised it to send it again";
    }
    if (typeof x.raisedAt !== 'string' || !RAISED_AT.test(x.raisedAt)) {
      return 'the file does not say when the recovery was raised. Ask the signer who raised it to send it again';
    }
  }
  return null;
}

/** The file's text, as a signer saves and sends it. */
export const proposalFileText = (f: ProposalFile): string => `${JSON.stringify(f, null, 2)}\n`;

const UNREADABLE = 'this file could not be read as a proposal. Ask the signer who raised it to send the file again';

/** Whether a value is a proposal file this device can read (`proposalFileRefusal` has nothing to say of it). */
export const isProposalFile = (v: unknown): v is ProposalFile => proposalFileRefusal(v) === null;

/** A proposal file read from its text, or refused in words that say what to do (`proposalFileRefusal`). */
export function proposalFileRead(text: string): ProposalFile {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(UNREADABLE);
  }
  if (isProposalFile(parsed)) return parsed;
  throw new Error(proposalFileRefusal(parsed) ?? UNREADABLE);
}

/** Why this file's change of the super admins cannot be read, or null when its shape can. Nothing in it is believed yet. */
function superAdminFileRefusal(x: LooseFile, c: LooseChange): string | null {
  const ask = 'Ask the super admin who raised it to send it again';
  if (readCompanyLabel(x.company) === null) return `the file does not name the company by its label. ${ask}`;
  const keysOk = (keys: unknown): boolean =>
    Array.isArray(keys) && keys.every((k: unknown) => isKey(k) && HEX.test(k.value));
  const from: Loose<keyof SuperAdminChangeOnTheWire['from']> | null = isObject(c.from) ? c.from : null;
  if (from === null || !keysOk(from.committee) || !Number.isSafeInteger(from.threshold)) {
    return `the file does not say who held the company's account when the change was raised. ${ask}`;
  }
  /* The one install rule every door that installs a committee asks. */
  const notInstallable = whyNotInstallable({ committee: c.committee, threshold: c.threshold });
  if (notInstallable !== null) return `the committee the file names cannot be installed: ${notInstallable}`;
  const contracts = c.contracts;
  if (
    !Array.isArray(contracts) ||
    contracts.length === 0 ||
    !contracts.every((entry: unknown, i: number) => {
      const k: Loose<'contract' | 'address' | 'counter'> | null = isObject(entry) ? entry : null;
      return (
        k !== null &&
        (k.contract === 'account') === (i === 0 && k.address === x.account) &&
        (k.contract === 'account' || k.contract === 'vault') &&
        typeof k.address === 'string' &&
        HEX64.test(k.address) &&
        typeof k.counter === 'string' &&
        DIGITS.test(k.counter)
      );
    })
  ) {
    return `the file does not name each contract the change moves, the account first, with its counter. ${ask}`;
  }
  if (new Set(contracts.map((k: { readonly address: unknown }) => k.address)).size !== contracts.length)
    return `the file names one contract twice. ${ask}`;
  if (
    x.joined !== undefined &&
    (!Array.isArray(x.joined) ||
      !x.joined.every((entry: unknown) => {
        const j: Loose<'key' | 'signature'> | null = isObject(entry) ? entry : null;
        return j !== null && keysOk([j.key]) && typeof j.signature === 'string' && HEX128.test(j.signature);
      }))
  ) {
    return `a joining key's signature in the file cannot be read. ${ask}`;
  }
  if (x.signatures !== undefined && (!Array.isArray(x.signatures) || signatureListRefusal(x.signatures) !== null)) {
    return `a super admin's signature in the file cannot be read. ${ask}`;
  }
  return null;
}

/** Why a list of signatures is not one this device reads or sends, or null: a gap, or an entry that is not a signature at a whole place. */
export function signatureListRefusal(list: readonly unknown[]): string | null {
  if (!Array.isArray(list)) return 'the signatures are not a list';
  for (let i = 0; i < list.length; i += 1) {
    if (!(i in list)) return 'the list of signatures has a gap in it';
    const item = list[i];
    const s: Loose<keyof SuperAdminSignature> | null = isObject(item) ? item : null;
    if (
      s === null ||
      typeof s.address !== 'string' ||
      !HEX64.test(s.address.toLowerCase()) ||
      typeof s.counter !== 'string' ||
      !DIGITS.test(s.counter) ||
      !isWhole(s.index) ||
      s.index < 0 ||
      !isKey(s.signature) ||
      !HEX.test(s.signature.value)
    ) {
      return "an entry in the list of signatures is not a signature on a contract's update";
    }
  }
  return null;
}
