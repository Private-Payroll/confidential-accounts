import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import * as L from '@midnightntwrk/ledger-v9';
import { committeeUpdateOf, LARGEST_COUNTER } from 'midnight-identity/profile/committee-sign';
import { describe, expect, it } from 'vitest';

import { CommitteeChain } from '../../contracts/test/a-chain-holding-contracts-under-a-committee.js';
import { type ContractAnswer, refusalToPutMoneyIn } from '../wiring/vault-funding-gate.js';
import { authorityView, buildCommitteeChange } from './company-authority.js';
import { type AuthorityRead, authorityValueRefusals, type OnChainAuthority, readContractAuthority } from './ledger.js';
import { type Committee, committeeReplacement } from './vault-committee.js';

/* The one gate every door asks, asked about the company's account: the vault half is handed a read that passes. */
const moneyIn = (
  accountRead: ContractAnswer,
  _to: Committee,
  circuits: string | null,
  accountBornHeld = true
): string | null =>
  refusalToPutMoneyIn({
    label: 'v',
    what: 'no money goes in',
    vault: { state: 'answered' },
    vaultCircuits: null,
    pinnedAccount: 'acc',
    started: true,
    companyAccount: 'acc',
    account: accountRead,
    accountCircuits: circuits,
    bornHeld: { vault: true, account: accountBornHeld }
  })?.why ?? null;

/* One refusal for every replacement of a company's authority, and the account handed from a temporary key to its committee,
 * watched against the ledger's own state machine: no circuit is proved and no chain contacted. */
const REPO = fileURLToPath(new URL('../..', import.meta.url));
const NET = 'undeployed';
const be = (n: number) => {
  const b = new Uint8Array(32);
  b[31] = n;
  return b;
};
const sk = (n: number) => L.signingKeyFromBip340(be(n));
const vk = (n: number) => L.signatureVerifyingKey(sk(n));
const sorted = <K extends { value: string }>(ks: K[]) => [...ks].sort((a, b) => (a.value < b.value ? -1 : 1));

const ttl = () => new Date(Date.now() + 30 * 60_000);
const neverAsked: L.ProvingProvider = {
  check: async () => {
    throw new Error('asked to check a circuit');
  },
  prove: async () => {
    throw new Error('asked to prove a circuit');
  },
  lookupKey: async () => undefined
};
const transactionOf = (built: unknown) => {
  if (!(built instanceof L.Transaction)) throw new Error('a committee change builds a transaction');
  return built;
};

const readFrom = (chain: CommitteeChain, address: string): Promise<AuthorityRead> =>
  readContractAuthority(async (a) => chain.state.index(a) ?? null, address);

describe("ONE REFUSAL FOR EVERY REPLACEMENT OF A CONTRACT'S RULES", () => {
  const three = [vk(1), vk(2), vk(3)];
  const vault = 'ab'.repeat(32);
  const refused = (committee: { tag: string; value: string }[], threshold: number, deliberate = false) =>
    authorityValueRefusals(committee, threshold, { emptyCommitteeIsDeliberate: deliberate }).map((r) => r.code);
  const handover = (committee: { tag: string; value: string }[], threshold: number) => () =>
    committeeReplacement(L, { vault, counter: 0n, to: { committee: sorted(committee), threshold } });
  const update = (counter: bigint) =>
    committeeUpdateOf(L, { address: vault, counter, to: { committee: three, threshold: 1 } });

  it('REFUSES EVERY THRESHOLD ANYBODY COULD MEET WITH NO SIGNATURE, AND EVERY ONE NOBODY COULD EVER MEET', () => {
    /* RED WHEN: a threshold branch of `committeeInstallRefusals` is removed, or the handover stops asking for it. */
    for (const t of [0, -1, 1.5, Number.NaN]) {
      expect(refused(three, t)).toContain('threshold-below-one');
      expect(handover(three, t)).toThrow(new RegExp(`threshold is ${t} over 3 signers`, 'u'));
    }
    expect(refused(three, 4)).toContain('threshold-above-committee');
    expect(handover(three, 4)).toThrow(/threshold is 4 over 3 signers/);
  });

  it('REFUSES THE REMOVAL ROUTE: A MEMBER TAKEN OFF BELOW THE THRESHOLD, AND THE LAST ONE TAKEN OFF', () => {
    /* A removal arrives as a smaller committee at the old threshold; removing every member equals the deliberate no-owner choice.
     * RED WHEN: `committee-emptied` or `threshold-above-committee` is removed. */
    expect(refused(three.slice(0, 2), 3)).toContain('threshold-above-committee');
    expect(handover(three.slice(0, 2), 3)).toThrow(/threshold is 3 over 2 signers/);
    expect(refused([], 1)).toContain('committee-emptied');
    expect(refused([], 0)).toContain('threshold-below-one');
    expect(refused([], 0, true)).toContain('threshold-below-one');
    expect(refused([], 1, true)).toEqual([]);
  });

  it('REFUSES A KEY LISTED TWICE, A MALFORMED KEY, AND A COUNTER THE CHAIN CANNOT HOLD', () => {
    /* RED WHEN: the repeated or malformed key check, or the counter check in `committeeUpdateOf`, is removed. */
    expect(refused([vk(1), vk(1)], 2)).toContain('repeated-committee-member');
    expect(handover([vk(1), vk(1)], 2)).toThrow(/gave the same committee key/);
    expect(refused([vk(1), { tag: 'schnorr', value: '' }], 1)).toContain('malformed-committee-key');
    expect(() => update(-1n)).toThrow(/never below zero/);
    const [replacement] = update(4n).updates;
    if (!(replacement instanceof L.ReplaceAuthority)) throw new Error('a replacement is a ReplaceAuthority');
    expect(replacement.authority.threshold).toBe(1);
    expect(replacement.authority.counter).toBe(5n);
  });

  it('IS NOT BUILT AT THE LARGEST COUNTER THE CHAIN HOLDS, WHICH HAS NO NEXT ONE', () => {
    expect(update(LARGEST_COUNTER - 1n).updates).toHaveLength(1);
    /* RED WHEN: a replacement is built for a contract at the chain's largest counter, failing inside the ledger instead of saying why. */
    expect(() => update(LARGEST_COUNTER)).toThrow(
      /is 4294967295, the largest the chain holds, and a contract at it never moves past it, so a signature on any of its updates would stay good for ever\. Nothing was built\./u
    );
  });

  it("A VAULT'S HANDOVER IS REFUSED BY THE SAME RULE, BEFORE ANY SIGNATURE IS POSSIBLE", () => {
    /* RED WHEN: `committeeReplacement` builds its update without asking `whyNoCommittee`, so a threshold of zero reaches the
     * ledger. */
    expect(() =>
      committeeReplacement(L, { vault, counter: 0n, to: { committee: sorted(three), threshold: 0 } })
    ).toThrow(/threshold is 0/);
    expect(() =>
      committeeReplacement(L, { vault, counter: 0n, to: { committee: sorted(three).slice(0, 2), threshold: 3 } })
    ).toThrow(/threshold is 3/);
  });

  it("NO SHIPPING FILE MAKES A REPLACEMENT OF A CONTRACT'S RULES ANYWHERE BUT THE ONE PLACE", () => {
    /* RED WHEN: a shipping file constructs `ReplaceAuthority` outside the wallet's `committeeUpdateOf`.
     * It reads source text, so a name assembled at run time, or a construction in a later private helper, is not seen. */
    const roots = ['src', 'scripts', 'packages/identity/src', 'packages/web-shared/src', 'apps/wallet/src'];
    const hits: string[] = [];
    const named: string[] = [];
    const sdk: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        if (name === 'node_modules' || name === 'lib' || name === 'dist') continue;
        const path = join(dir, name);
        if (statSync(path).isDirectory()) {
          walk(path);
          continue;
        }
        if (!/\.(ts|tsx|mjs|js)$/u.test(name) || /\.test\.(ts|tsx)$/u.test(name)) continue;
        const text = readFileSync(path, 'utf8');
        for (const m of text.matchAll(/new\s+[\w.]*\bReplaceAuthority\s*\(/gu)) {
          hits.push(`${path.slice(REPO.length)}:${text.slice(0, m.index).split('\n').length}`);
        }
        /* Comments and string literals removed: a sentence naming the class is not code that reaches it. */
        const code = text
          .replace(/\/\*[\s\S]*?\*\//gu, '')
          .replace(/(^|[^:])\/\/.*$/gmu, '$1')
          .replace(/'(?:[^'\\\n]|\\.)*'/gu, "''")
          .replace(/"(?:[^"\\\n]|\\.)*"/gu, '""');
        if (/\bReplaceAuthority\b/u.test(code)) named.push(path.slice(REPO.length));
        /* The SDK's own replacement helpers install one key at threshold one and never pass the refusal. */
        if (
          /\b(submitReplaceAuthorityTx|replaceContractMaintenanceAuthority|createMaintenanceAuthority)\b/u.test(code)
        ) {
          sdk.push(path.slice(REPO.length));
        }
      }
    };
    for (const r of roots) walk(join(REPO, r));
    expect(named).toEqual(['packages/identity/src/profile/committee-sign.ts']);
    expect(sdk).toEqual([]);
    expect(hits).toHaveLength(1);
    const [file, line] = hits[0]!.split(':');
    expect(file).toBe('packages/identity/src/profile/committee-sign.ts');
    const before = readFileSync(join(REPO, file!), 'utf8').split('\n').slice(0, Number(line)).join('\n');
    expect(before.lastIndexOf('export function committeeUpdateOf')).toBeGreaterThan(
      before.lastIndexOf('\nexport function ')
    );
  });
});

describe('A COMMITTEE UPDATE HAS ONE BUILDER', () => {
  const three = [vk(1), vk(2), vk(3)];
  it('the update a vault is handed over with is the one a wallet signs: built by the same function, never a second', () => {
    /* RED WHEN: `committeeReplacement` builds its own update instead of `committeeUpdateOf`, so the bytes a device counts and
     * a wallet signs could drift apart. */
    const code = readFileSync(join(REPO, 'src/midnight/vault-committee.ts'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//gu, '')
      .replace(/(^|[^:])\/\/.*$/gmu, '$1');
    expect(code).toMatch(/committeeUpdateOf\(/u);
    expect(code).not.toMatch(/new\s+[\w.]*\b(MaintenanceUpdate|ReplaceAuthority|ContractMaintenanceAuthority)\s*\(/u);
    const vault = 'ab'.repeat(32);
    const to = { committee: sorted(three), threshold: 2 };
    const device = committeeReplacement(L, { vault, counter: 7n, to }).dataToSign;
    const wallet = committeeUpdateOf(L, { address: vault, counter: 7n, to }).dataToSign;
    expect(Buffer.from(device).equals(Buffer.from(wallet))).toBe(true);
  });
});

describe("THE SERVICE PUTS A CONTRACT'S UPDATE TOGETHER FROM THE SIGNATURES THAT VERIFY, ON THE WALLET'S OWN BYTES", () => {
  const walletBytes = (address: string, counter: bigint, to: Committee): Uint8Array =>
    committeeUpdateOf(L, { address, counter, to }).dataToSign;
  const applied = async (chain: CommitteeChain, unproven: unknown) => {
    const proven = await transactionOf(unproven).prove(neverAsked, L.CostModel.initialCostModel());
    expect(chain.apply(proven.bind())).toEqual({ ok: true, error: '' });
  };

  it("no shipping file outside the wallet's own package builds a maintenance update", () => {
    /* RED WHEN: a builder of a committee update other than `committeeUpdateOf` appears in the service, the page or a script,
     * so it could sign or count other bytes than a wallet signs. */
    const roots = ['src', 'scripts', 'packages/web-shared/src', 'apps/web/src'];
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        if (name === 'node_modules' || name === 'lib' || name === 'dist') continue;
        const path = join(dir, name);
        if (statSync(path).isDirectory()) {
          walk(path);
          continue;
        }
        if (!/\.(ts|tsx|mjs|js)$/u.test(name) || /\.test\.(ts|tsx)$/u.test(name)) continue;
        const code = readFileSync(path, 'utf8')
          .replace(/\/\*[\s\S]*?\*\//gu, '')
          .replace(/(^|[^:])\/\/.*$/gmu, '$1');
        if (/new\s+[\w.]*\bMaintenanceUpdate\s*\(/u.test(code)) hits.push(path.slice(REPO.length));
      }
    };
    for (const r of roots) walk(join(REPO, r));
    expect(hits).toEqual([]);
  });

  it("counts each place once, only where its signature verifies under that place's key, and sends what the ledger accepts", async () => {
    /* RED WHEN: a signature that does not verify under the key at its place counts, so `have` is 3 and a fee is paid for an
     * update the chain refuses; or one place counts twice. */
    const chain = new CommitteeChain();
    const address = chain.deploy([vk(1), vk(2), vk(3)], 2);
    const read = await readFrom(chain, address);
    const to = { committee: sorted([vk(4), vk(5)]), threshold: 2 };
    const bytes = walletBytes(address, 0n, to);
    const good0 = L.signData(sk(1), bytes);
    const built = buildCommitteeChange(L, {
      read,
      to,
      label: 'vault',
      network: NET,
      ttl: ttl(),
      signatures: [
        { index: 1, signature: L.signData(sk(3), bytes) },
        { index: 0, signature: good0 },
        { index: 0, signature: good0 },
        { index: 7, signature: good0 },
        { index: 2, signature: L.signData(sk(3), walletBytes(address, 1n, to)) },
        { index: 2, signature: L.signData(sk(3), bytes) }
      ]
    });
    expect(built).toMatchObject({ have: 2, required: 2, indexesSigned: [0, 2] });
    expect(built.unproven).not.toBeNull();
    await applied(chain, built.unproven);
    const after = await readFrom(chain, address);
    expect(after).toMatchObject({ state: 'read', authority: { threshold: 2, counter: 1n } });
    expect(after.state === 'read' && sorted(after.authority.committee.map((k) => ({ ...k })))).toEqual(to.committee);
  });

  it('puts nothing together below the threshold of the committee holding the contract now', async () => {
    /* RED WHEN: the threshold counted is the one being installed rather than the one on the chain now. */
    const chain = new CommitteeChain();
    const address = chain.deploy([vk(1), vk(2), vk(3)], 2);
    const read = await readFrom(chain, address);
    const to = { committee: sorted([vk(4)]), threshold: 1 };
    const built = buildCommitteeChange(L, {
      read,
      to,
      label: 'vault',
      network: NET,
      ttl: ttl(),
      signatures: [{ index: 1, signature: L.signData(sk(2), walletBytes(address, 0n, to)) }]
    });
    expect(built).toMatchObject({ have: 1, required: 2, indexesSigned: [1], unproven: null });
  });

  it('builds the update of a contract that already holds the committee it installs, so its counter moves too', async () => {
    /* RED WHEN: a contract already at the committee asked for is refused, so an older signed update can still land on it. */
    const committee = sorted([vk(1), vk(2)]);
    const chain = new CommitteeChain();
    const address = chain.deploy(committee, 1);
    const read = await readFrom(chain, address);
    const to = { committee, threshold: 1 };
    const built = buildCommitteeChange(L, {
      read,
      to,
      label: 'vault',
      network: NET,
      ttl: ttl(),
      signatures: [
        {
          index: 0,
          signature: L.signData(committee[0]!.value === vk(1).value ? sk(1) : sk(2), walletBytes(address, 0n, to))
        }
      ]
    });
    expect(built.unproven).not.toBeNull();
    await applied(chain, built.unproven);
    expect(await readFrom(chain, address)).toMatchObject({ state: 'read', authority: { counter: 1n } });
  });
});

describe("A COMPANY ACCOUNT'S ADDRESS, ON THE LEDGER'S OWN STATE MACHINE", () => {
  it('THE ACCOUNT CANNOT BE DEPLOYED HOLDING KEYS WORKED OUT FROM ITS OWN ADDRESS: THE ADDRESS DEPENDS ON THE AUTHORITY', () => {
    /* A committee key derives from the company's address, which hashes the deploy, authority included.
     * RED WHEN: the ledger stops hashing the authority into the address, so `moved` is false. */
    const cs = new L.ContractState();
    cs.maintenanceAuthority = new L.ContractMaintenanceAuthority([vk(1)], 1, 0n);
    const dep = new L.ContractDeploy(cs);
    const tx = L.Transaction.fromParts(NET, undefined, undefined, L.Intent.new(ttl()).addDeploy(dep));
    const hex = Buffer.from(tx.serialize()).toString('hex');
    const at = hex.indexOf(vk(1).value);
    expect(at).toBeGreaterThan(0);
    const swapped = Buffer.from(hex.slice(0, at) + vk(2).value + hex.slice(at + vk(2).value.length), 'hex');
    const again = L.Transaction.deserialize('signature', 'pre-proof', 'pre-binding', swapped);
    const deploy = [...again.intents!.values()][0]!.actions[0];
    if (!(deploy instanceof L.ContractDeploy)) throw new Error('the serialized deploy reads back as a deploy');
    expect(deploy.initialState.maintenanceAuthority.committee).toEqual([vk(2)]);
    const moved = deploy.address !== dep.address;
    expect(moved).toBe(true);
    const control = L.Transaction.deserialize('signature', 'pre-proof', 'pre-binding', tx.serialize());
    const controlDeploy = [...control.intents!.values()][0]!.actions[0];
    if (!(controlDeploy instanceof L.ContractDeploy)) throw new Error('the serialized deploy reads back as a deploy');
    expect(controlDeploy.address).toBe(dep.address);
  });
});

describe('A SIGNER WHO LOST THEIR DEVICES AND KEPT THEIR RECOVERY PIECES', () => {
  it("GETS THE SAME COMMITTEE KEY BACK, THROUGH THE WALLET'S OWN RECOVERY", async () => {
    /* RED WHEN: the committee key stops being a function of the recovered secret alone, or recovery returns another secret. */
    const id = await import('midnight-identity');
    const { committeeKeyFor } = await import('midnight-identity/profile/committee-key');
    const { readCompanyLabel } = await import('midnight-identity/profile/company-label');
    const company = readCompanyLabel('co_' + 'c0'.repeat(32))!;
    const secret = id.newSecret();
    const before = committeeKeyFor(id.identityFromSecret(secret), company);
    const set = await id.splitSecret(
      secret,
      [
        { label: 'Google', holder: 'google:a' },
        { label: 'Paper', holder: 'paper' },
        { label: 'Laptop', holder: 'device:l' }
      ],
      2
    );
    let session = id.startRecovery({ id: 'r', threshold: set.threshold, now: 0 });
    session = id.offerPiece(session, { holder: 'paper', bytes: set.pieces[1]!.bytes }, 1);
    session = id.offerPiece(session, { holder: 'device:l', bytes: set.pieces[2]!.bytes }, 2);
    const done = await id.completeRecovery(session, 3);
    const after = committeeKeyFor(id.identityFromSecret(done.secret), company);
    expect(after).toEqual(before);
    expect(committeeKeyFor(id.identityFromSecret(id.newSecret()), company)).not.toEqual(before);
  });
});

describe('WHAT A COMPANY IS TOLD', () => {
  it('A CONTRACT ANYBODY CAN CHANGE IS SAID IN THOSE WORDS, AND AN UNREADABLE ONE IS NEVER SHOWN AS HELD', () => {
    /* RED WHEN: `authorityView` drops its `anyone` sentence, or reports an unreachable read as held. */
    const anyoneAuthority: OnChainAuthority = {
      committee: [vk(1)],
      threshold: 0,
      counter: 3n,
      shape: 'anyone',
      hasDuplicateMembers: false
    };
    const anyone: AuthorityRead = { state: 'read', address: 'a', authority: anyoneAuthority };
    expect(authorityView('vault', anyone, { committee: [vk(1)], threshold: 1 }, new Map()).why).toMatch(
      /ANYBODY can change this vault's rules/
    );
    const down = authorityView(
      'account',
      { state: 'unreachable', address: 'a', why: 'down' },
      { committee: [vk(1)], threshold: 1 },
      new Map()
    );
    /* RED WHEN: the seat this service's own key holds is not named as this service's. */
    const heldByOneKey: AuthorityRead = {
      ...anyone,
      authority: { ...anyoneAuthority, threshold: 1, shape: 'one-key' }
    };
    const ours = authorityView('account', heldByOneKey, { committee: [vk(2)], threshold: 1 }, new Map(), vk(1));
    expect(ours.seats[0]).toMatchObject({ thisService: true, holder: null, onTheCompanysCommittee: false });
    expect(ours.why).toMatch(/THIS SERVICE'S temporary key holds this account's rules/);
    expect(down).toMatchObject({ heldByTheCompany: false, seats: [], read: 'unreachable' });
    expect(moneyIn({ state: 'unreachable', why: 'down' }, { committee: [vk(1)], threshold: 1 }, null)).toMatch(
      /could not be asked/
    );
  });
});
