/** The signers of an account deployed from this machine, drawn from real entropy and kept in a file the repository leaves out:
 * an identity worked out by a formula here would be one any reader could compute, and two are a threshold. */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { fromHex, type Hex, newBlinding, newSigningKeypair } from 'vaults-core/core/crypto.js';

/** An account id becomes a file name, so it can hold neither a dot nor a slash: one that did could leave the folder or stand in
 * for another account's file. */
const ID_RULE = /^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){1,47}$/;

export function assertPreviewAccountId(accountId: string): string {
  if (typeof accountId !== 'string' || !ID_RULE.test(accountId)) {
    throw new Error(
      `"${String(accountId)}" is not a usable account id for a signer file. It becomes a ` +
        'FILENAME under .midnight/, so it is lowercase letters, digits and single hyphens, ' +
        '2 to 48 characters, starting and ending with a letter or digit — an id carrying a ' +
        'slash or a dot is one that can escape the directory or shadow another account.'
    );
  }
  return accountId;
}

/** Where one account's demo signer material lives. Per network AND per account. */
export const previewSignersFile = (stateDir: string, network: string, accountId: string): string =>
  join(stateDir, `${network}-preview-signers-${assertPreviewAccountId(accountId)}.json`);

/** One device's identity: the two values its leaf is committed from. */
export interface PreviewSigner {
  /** 32 bytes from `newSigningKeypair`. The contract hashes this into a public key. */
  signingSecret: Hex;
  /** 32 bytes from `newBlinding`. What makes the published leaf inert. */
  blinding: Hex;
}

/** A is the founding seat, B is seated through the bootstrap window and C through an approved proposal; with D and E somebody
 * can be removed from the middle. */
export const PREVIEW_SIGNER_IDS = ['A', 'B', 'C', 'D', 'E'] as const;
export type PreviewSignerId = (typeof PREVIEW_SIGNER_IDS)[number];

export type PreviewSigners = Record<PreviewSignerId, PreviewSigner>;

const ofEachSigner = (make: (id: PreviewSignerId) => PreviewSigner): PreviewSigners => ({
  A: make('A'),
  B: make('B'),
  C: make('C'),
  D: make('D'),
  E: make('E')
});

interface PreviewSignersRecord {
  /** What wrote it, so a person reading the file knows what it is for. */
  note: string;
  network: string;
  accountId: string;
  createdAt: string;
  signers: PreviewSigners;
}

/** Reads the file, refusing one that is cut short or edited: a signer whose leaf is not in the tree is otherwise refused minutes
 * later, on chain, as no signer of a contract that deployed perfectly. */
export function parsePreviewSigners(raw: unknown, file: string): PreviewSigners {
  const field = (of: unknown, name: string): unknown =>
    typeof of === 'object' && of !== null ? Reflect.get(of, name) : undefined;
  const ok = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v);
  return ofEachSigner((id) => {
    const s = field(field(raw, 'signers'), id);
    const [signingSecret, blinding] = [field(s, 'signingSecret'), field(s, 'blinding')];
    if (!ok(signingSecret) || !ok(blinding)) {
      throw new Error(
        `${file} does not carry usable material for signer ${id}. Each of the five signers ` +
          'needs a `signingSecret` and a `blinding` of 64 hex characters. Delete the file to ' +
          'have a new set generated — every signer already seated on chain under the old ' +
          'material becomes unreachable when you do, so a redeploy comes with it.'
      );
    }
    return { signingSecret, blinding };
  });
}

/** Reads this account's signers, or makes them once. A file that exists is always reused: making new ones would strand every
 * signer already seated on chain. One machine stands in for five devices here, so all five secrets are on this disk. */
export function readOrCreatePreviewSigners(
  stateDir: string,
  network: string,
  accountId: string
): { signers: PreviewSigners; file: string; created: boolean } {
  const file = previewSignersFile(stateDir, network, accountId);
  if (existsSync(file)) {
    return { signers: parsePreviewSigners(JSON.parse(readFileSync(file, 'utf8')), file), file, created: false };
  }
  const signers = ofEachSigner(() => ({ signingSecret: newSigningKeypair().secret, blinding: newBlinding() }));
  const record: PreviewSignersRecord = {
    note:
      'Demo signer material for an account deployed from this machine, drawn from real entropy ' +
      'and kept out of the repository: nothing in the repository may grant a seat on an account. ' +
      'Deleting this file strands every signer already seated on chain from it.',
    network,
    accountId,
    createdAt: new Date().toISOString(),
    signers
  };
  if (!existsSync(stateDir)) mkdirSync(stateDir, { recursive: true });
  // 0o600, as the wallet seed is written: this is key material on a shared disk.
  writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
  return { signers, file, created: true };
}

/** The two values as the private state and the leaf circuits want them. */
export const signerBytes = (s: PreviewSigner): { secretKey: Uint8Array; blinding: Uint8Array } => ({
  secretKey: fromHex(s.signingSecret),
  blinding: fromHex(s.blinding)
});
