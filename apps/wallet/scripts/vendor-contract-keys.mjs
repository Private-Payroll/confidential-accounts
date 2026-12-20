// This build's contract keys the wallet serves, copied from the compile and pinned, each checked against what the compile expects.
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

/** The files each contract circuit is proved with, as the wallet serves them and where the compile under contracts/`compiled`
 * wrote them; with `verifierOnly`, the verifier key alone, which a deploy installs for a circuit the wallet never proves. */
export const accountFilesOf = (circuits, folder, compiled = 'managed', verifierOnly = false) =>
  circuits.flatMap((circuit) => [
    ...(verifierOnly
      ? []
      : [
          {
            served: `${folder}/${circuit}.prover`,
            built: path.join('contracts', compiled, 'keys', `${circuit}.prover`),
            circuit
          }
        ]),
    {
      served: `${folder}/${circuit}.verifier`,
      built: path.join('contracts', compiled, 'keys', `${circuit}.verifier`),
      circuit
    },
    ...(verifierOnly
      ? []
      : [
          {
            served: `${folder}/${circuit}.bzkir`,
            built: path.join('contracts', compiled, 'zkir', `${circuit}.bzkir`),
            circuit
          }
        ])
  ]);

/** Copies the registry's circuits the wallet proves from the registry's own compile, checked as the account's are; with no
 * compiled registry it refuses by name and copies nothing. Returns how many it refused and whether its folder was walked. */
export async function vendorRegistryKeys({
  repoRoot,
  keysDir,
  circuits,
  folder,
  artefacts,
  repin = false,
  log = console.log,
  followsTheCompile = false
}) {
  const compiled = path.join(repoRoot, 'contracts', 'managed-registry', 'contract', 'index.js');
  if (!existsSync(compiled)) {
    log("  !! REFUSED the registry's keys: there is no compiled registry at contracts/managed-registry.");
    log('     `npm run compact` builds it with its keys. The keys above are still pinned.');
    return { refused: 1, walked: false };
  }
  const { expectedVk } = await import(pathToFileURL(compiled).href);
  log(
    `  The private registry's circuits this wallet proves (${circuits.length}), copied from contracts/managed-registry:`
  );
  const refused = vendorAccountKeys({
    repoRoot,
    keysDir,
    circuits,
    folder,
    expectedVk,
    artefacts,
    repin,
    log,
    compiled: 'managed-registry',
    followsTheCompile
  });
  return { refused, walked: true };
}

/** Copies and pins each circuit's files from the compile, refusing one whose files are missing, whose verifier is not the one
 * `expectedVk` pins, or that changed under a pin (unless `repin` or `followsTheCompile`); a refused circuit writes no file. */
export function vendorAccountKeys({
  repoRoot,
  keysDir,
  circuits,
  folder,
  expectedVk,
  artefacts,
  repin = false,
  log = console.log,
  compiled = 'managed',
  verifierOnly = false,
  followsTheCompile = false
}) {
  let refused = 0;
  for (const circuit of circuits) {
    const files = accountFilesOf([circuit], folder, compiled, verifierOnly);
    const missing = files.filter((f) => !existsSync(path.join(repoRoot, f.built)));
    if (missing.length > 0) {
      log(
        `  !! REFUSED ${circuit}: ${missing.map((f) => f.built).join(', ')} not on disk. \`npm run compact\` builds them.`
      );
      refused += 1;
      continue;
    }
    const read = files.map((f) => ({ ...f, bytes: readFileSync(path.join(repoRoot, f.built)) }));
    const verifier = read.find((f) => f.served.endsWith('.verifier'));
    const wanted = typeof expectedVk?.[circuit] === 'string' ? expectedVk[circuit].toLowerCase() : undefined;
    if (wanted === undefined || sha256(verifier.bytes) !== wanted) {
      log(`  !! REFUSED ${circuit}: its verifier key hashes to ${sha256(verifier.bytes)}, but the compiled`);
      log(`     contract expects ${wanted ?? 'no key for it'}. The keys on disk are not this compile's; run`);
      log('     `npm run compact` again. Nothing was written for this circuit.');
      refused += 1;
      continue;
    }
    const changed = read.filter((f) => artefacts[f.served] && artefacts[f.served].sha256 !== sha256(f.bytes));
    if (changed.length > 0 && !repin && !followsTheCompile) {
      for (const f of changed) {
        log(`  !! REFUSED ${f.served}: the compile now holds ${sha256(f.bytes)}, but this wallet pinned`);
        log(`     ${artefacts[f.served].sha256}. A proving key that changes underneath the wallet is the`);
        log('     thing pinning exists to catch. Re-run with --repin only on purpose, once the contract');
        log('     change that made new keys is known.');
      }
      refused += 1;
      continue;
    }
    for (const f of read) {
      if (artefacts[f.served] && artefacts[f.served].sha256 !== sha256(f.bytes)) {
        log(
          `  ${repin ? 'REPINNED' : 'TAKEN'} ${f.served}: ${artefacts[f.served].sha256} -> ${sha256(f.bytes)} (${repin ? '--repin, deliberate' : "this build's, not yet released"})`
        );
      }
      const target = path.join(keysDir, f.served);
      mkdirSync(path.dirname(target), { recursive: true });
      copyFileSync(path.join(repoRoot, f.built), target);
      artefacts[f.served] = { bytes: f.bytes.length, sha256: sha256(f.bytes) };
      log(`  ${f.served.padEnd(32)} ${String(f.bytes.length).padStart(10)} bytes  sha256 ${sha256(f.bytes)}`);
    }
  }
  return refused;
}

/**
 * Every file of this build's contracts the wallet serves, with where the compile wrote it: the account circuits it holds,
 * the vault circuits it proves whole and the verifier key alone of every other one a vault deploys, and the registry's.
 */
export const contractFilesServed = ({ account, vaultProved, vaultDeployed, registry, folders }) => [
  ...accountFilesOf(account, folders.account),
  ...accountFilesOf(vaultProved, folders.vault, 'managed-vault'),
  ...accountFilesOf(
    vaultDeployed.filter((c) => !vaultProved.includes(c)),
    folders.vault,
    'managed-vault',
    true
  ),
  ...accountFilesOf(registry, folders.registry, 'managed-registry')
];

/**
 * Whether a contract's keys that changed since they were pinned are taken without --repin: only while the newest version
 * on the released list is the unreleased one and pins the manifest this compile wrote; a released version's keys never change.
 */
export const keysFollowTheCompile = ({ released, unreleased, contract, manifest }) =>
  unreleased !== undefined && released[0]?.version === unreleased && released[0]?.manifests?.[contract] === manifest;

/** The SHA-256 of the manifest a contract's compile wrote, or null when it wrote none. */
export const compiledManifestOf = (repoRoot, compiled) => {
  const file = path.join(repoRoot, 'contracts', compiled, 'compiler', 'contract-manifest.json');
  return existsSync(file) ? sha256(readFileSync(file)) : null;
};
