// The network's own proving keys and parameters the wallet serves: where each is fetched from and what each must hash to.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { CONTRACT_TABLE } from 'vaults-contracts/contract-sources';

import { WALLET_DIR } from './vendor-places.mjs';

/* The bucket the SDK's prover fetches its ledger keys and parameters from; it serves no browser (CORS is off), so only this
 * script dials it and the app proves from its own origin. */
const BUCKET = 'https://midnight-s3-fileshare-dev-eu-west-1.s3.eu-west-1.amazonaws.com';
/* The trusted-setup publication host, which serves the SRS parameters; each size is fetched from both hosts and must match. */
const SRS = 'https://srs.midnight.network';

/* The ledger's own circuits the wallet proves with, read from the file the wallet serves them by, three files each. */
export const LEDGER_CIRCUITS = Object.values(
  JSON.parse(readFileSync(path.join(WALLET_DIR, 'src', 'chain', 'ledger-keys.json'), 'utf8'))
);
/* The hash the ledger release declares in its source for every file of its own circuits; a file hashing to anything else is
 * refused, since the node refuses a ledger key that is not the release's. */
export const LEDGER_DECLARED = Object.freeze({
  'zswap/9/spend.prover': '19d234b5c68b7212ad6b0ec9334a95594748154128f3704eb576bcc843cc5c45',
  'zswap/9/spend.verifier': '544554effd7ae9fb9063be52a9ec2a986756301071fcd97bb4598fb45a335658',
  'zswap/9/spend.bzkir': '7cb5bbcf67cb212a3336fb439a77e8f32f0aa8a56185c8e1247d6cbfc7300205',
  'zswap/9/output.prover': 'd992b04f13c3fd432f55fb8bfe6466d87bc181f1a2acf233ec228030bbdd4ed8',
  'zswap/9/output.verifier': '72e8074856f2f5c504ade25a86a2b8902c64aeb9497c4c8e6b26dea842a0ab08',
  'zswap/9/output.bzkir': '91dc8b401dd8385e8d29eaac018c70b578505f48c7952452ef319bc397fa1f1b',
  'zswap/9/sign.prover': 'fe7268dd2bdd107f862f881ac3c5bc71a6df77ce80bfed51cf71514648e660e0',
  'zswap/9/sign.verifier': 'e39a727caa0de167e6dd6122a9e3b758fecf48f9093ab77c0309648de8ce07e1',
  'zswap/9/sign.bzkir': '37ea2094516e145a738126307cf92bd293f7cb524b1ccd49fa6f3225a9ec3a50',
  'dust/10/spend.prover': '3dff9f54add761350ad02621a425d67fe3d656c8145fef8ef147870489ffdc81',
  'dust/10/spend.verifier': 'd15a1295780549f534287a39c938005e1faa3232be21861573bd0cdb148949cb',
  'dust/10/spend.bzkir': 'd211cacb22391b9db60f945787d98c16d344cbb4790246132117084c080399c1'
});
/* The ledger circuits the bucket serves other bytes for than the release declares: these come from the trusted-setup host. */
const FROM_THE_TRUSTED_SETUP = Object.freeze(['dust/10/spend']);

/** The two hosts the ledger's keys are fetched from: the bucket and the trusted-setup host. */
export { BUCKET, SRS as TRUSTED_SETUP };

/** The host a ledger circuit file is fetched from. */
export const ledgerSourceOf = (relPath) =>
  FROM_THE_TRUSTED_SETUP.some((c) => relPath.startsWith(`${c}.`)) ? SRS : BUCKET;

/** The lines refusing a ledger circuit file whose bytes are not the ones its release declares, or null when they are (or nothing is declared for it). */
export const declaredRefusal = (relPath, hash, from) => {
  const declared = LEDGER_DECLARED[relPath];
  if (declared === undefined || declared === hash) return null;
  return [
    `  !! REFUSED ${relPath}: ${from} serves ${hash}, but the ledger release declares`,
    `     ${declared}. A ledger key that is not the release's is refused by the node. Nothing`,
    '     was written for this file.'
  ];
};

/**
 * The lines refusing a file whose download dropped before its bytes arrived. Nothing is written or pinned for it, every
 * file the run accepts stays written and pinned, and running the door again fetches it afresh.
 */
export const droppedRefusal = (relPath, url, cause) => [
  `  !! REFUSED ${relPath}: the download from ${url} dropped (${cause?.cause?.code ?? cause?.message ?? cause}).`,
  '     Nothing was written for this file; every file this run accepted is written and pinned.',
  '     Run this door again (with the same options) to fetch it afresh.'
];

/** Every folder of ledger circuit files the keys folder or the pins hold, one generation deep (zswap/9, dust/10, ...). */
export const ledgerFoldersOf = ({ keysDir, artefacts, circuits }) => {
  const tops = new Set(circuits.map((c) => c.split('/')[0]));
  const folders = new Set(circuits.map((c) => c.split('/').slice(0, 2).join('/')));
  for (const served of Object.keys(artefacts)) {
    const parts = served.split('/');
    if (parts.length > 2 && tops.has(parts[0])) folders.add(parts.slice(0, 2).join('/'));
  }
  for (const top of tops) {
    const dir = path.join(keysDir, top);
    if (!existsSync(dir)) continue;
    for (const gen of readdirSync(dir, { withFileTypes: true }))
      if (gen.isDirectory()) folders.add(`${top}/${gen.name}`);
  }
  return [...folders].sort();
};

export const SUFFIXES = ['.prover', '.verifier', '.bzkir'];

/**
 * The circuits beside those the service lists (`listed`) whose sizes say which parameters the wallet needs: every circuit the
 * registry's compile wrote and every ledger circuit the wallet serves, each once.
 */
export const everyOtherCircuit = ({ listed, repoRoot, keysDir, circuits = LEDGER_CIRCUITS }) => {
  const have = new Set(listed.map((c) => c.ir));
  const zkir = path.join(repoRoot, CONTRACT_TABLE.registry.compiled, 'zkir');
  const registry = (existsSync(zkir) ? readdirSync(zkir) : [])
    .filter((f) => f.endsWith('.bzkir'))
    .sort()
    .map((f) => ({ label: `${f.slice(0, -'.bzkir'.length)} (registry)`, ir: path.join(zkir, f), kind: 'contract' }));
  const ledger = circuits.map((c) => ({
    label: `${c} (network)`,
    ir: path.join(keysDir, `${c}.bzkir`),
    kind: 'network'
  }));
  return [...listed, ...[...registry, ...ledger].filter((c) => !have.has(c.ir))];
};

/**
 * The parameter sizes a run vendors: every size the circuits need, or the ones `--k` asked for, each of which must be needed.
 * @returns the sizes, sorted, and a refusal naming any asked size no circuit needs (null when there is none)
 */
export const sizesToVendor = ({ needs, asked }) => {
  const sizes = [...new Set(asked ?? needs)].sort((a, b) => a - b);
  const extra = sizes.filter((k) => !needs.includes(k));
  return {
    sizes,
    refusal:
      extra.length === 0
        ? null
        : `--k names ${extra.join(', ')}, which no circuit of this build needs: ${needs.join(', ')}`
  };
};

/* Pins measured when both hosts once served byte-identical files, which every run must still agree with; the catalog's own
 * published digests were not compared, so the two hosts' agreement is the evidence. */
export const KNOWN_PINS = {
  bls_midnight_2p16: '09c877216d6589b370263e18af40a030a901b41a7a7c37ef58c9901db41f05c6'
};
