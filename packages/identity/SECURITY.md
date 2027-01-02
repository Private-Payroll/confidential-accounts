# Security

This library derives and holds the keys to people's money.

**EVERY CLAIM BELOW IS PINNED BY A TEST THAT GOES RED WHEN IT STOPS BEING TRUE, OR IT IS MARKED AS A
DESCRIPTION YOU CAN CHECK BY READING THE FILE NAMED BESIDE IT.** Sentences that could be neither were
removed rather than softened. Every file this document names is a place
you can go and look, and the words beside it are the test or the code to look for; if one is not
there, that is a defect and worth reporting.

## Reporting a vulnerability

**Please do not open a public issue.** Use GitHub's private vulnerability reporting on this
repository — the _Security_ tab, _Report a vulnerability_ — which opens an advisory private to you
and the maintainers. (How GitHub handles it is GitHub's behaviour, not this library's.)

**There is no security email address for this project**, and the advisory flow above is the only
channel that is monitored. This is process rather than a property of the code, so nothing pins it.

If your report concerns key derivation, recovery, or anything that could cause a person to lose
access to their funds, say so in the title.

## What is pinned, and where

### Key derivation

- **The seed and the account-0 keys are byte-identical to the Midnight Foundation's own testkit.**
  Not "compatible with": the same bytes. A 64-byte `mnemonicToSeedSync` master seed, no passphrase.
  **PINNED:** `packages/identity/src/keys/derivation.portability.test.ts` (the seed with
  its 64-byte length, and the three account-0 keys, each compared against `@midnightntwrk/testkit-js`). Divergence here would produce a wallet no other Midnight tool can
  open, and it would happen silently, which is why the comparison is against somebody else's
  implementation rather than a recorded vector of our own.

- **Every account is an ordinary wallet, and none is kept back.** Account 1 here is account 1 in any
  other Midnight wallet given the same twenty-four words. **PINNED:**
  `packages/identity/src/keys/derivation.portability.test.ts` (the three keys of accounts 0, 1, 2, 10 and 49) and
  `apps/wallet/src/accounts/subwallets.test.ts` (the private, public and DUST addresses of accounts 0, 1, 2
  and 10). The expected values were worked out once from a public test phrase by the Lace wallet's own
  code, and again by the reference code of Midnight's wallet specification.

- **The reference wallet offers accounts 0 to 10.** Another wallet may offer more, and money received there
  at an account above 10 is real and is the person's, and is not shown by this one. **PINNED:** the offered set at
  `apps/wallet/src/accounts/subwallets.test.ts` and `apps/wallet/src/shell/shell.test.tsx`; the refusal of any other at
  `apps/wallet/src/accounts/subwallets.test.ts` and `apps/wallet/src/chain/balance.test.tsx`.

- **The path of a money key is the SDK's, not ours.** `m/44'/2400'/{account}'/{role}/{index}`; purpose, coin type
  and account hardened, role and index not. **DESCRIPTION — CHECK BY READING**
  the installed `@midnightntwrk/wallet-sdk-hd`, `dist/HDWallet.js` (the `PURPOSE` and `COIN_TYPE`
  constants, the path construction and the hardening pattern). This
  library never writes a path string; it calls `selectAccount().selectRoles().deriveKeysAt()`
  (`packages/identity/src/keys/derivation.ts`).

- **An authority key, which is every key that is not money, comes from a tree of its own over the same seed.**
  It is the SLIP-0021 key at `m / "midnight-identity" / purpose / index` (`packages/identity/src/keys/derivation.ts`).
  That tree starts from HMAC-SHA512 under the words "Symmetric key seed", where the wallet's starts under
  "Bitcoin seed", so the two part at the first step, and a key in one is a key in the other only by a chance match of
  32 bytes. **PINNED:** `packages/identity/src/keys/derivation.portability.test.ts` (SLIP-0021's four published examples;
  every purpose at two indexes, against values worked out with Python's `hmac` and `hashlib`; and no authority key
  among the 765 keys of accounts 0 to 49 and the last one, at five roles and three indexes, nor among
  the expansions of any of them) and `apps/wallet/src/accounts/unlock.test.ts` (the key released for a company is at no such path).

- **One key both pays and signs in.** A sign-in, a disclosure and an address claim are signed by the subwallet's own
  public-money key, because only that key ties what was said to the address it is said about. Each signs bytes
  that begin with a heading of its own, and no exported function signs bytes a caller supplies. **DESCRIPTION — CHECK BY
  READING** `packages/identity/src/profile/disclosure.ts` and `packages/identity/src/profile/address-claim-signed.ts`.

- **No extended public key above the leaf leaves this library, and that is a rule rather than an
  omission.** Because role and index are not hardened, an extended _public_ key at the account or
  role node combined with any single child _private_ key beneath it yields the parent private key —
  and therefore every sibling. **PINNED:** `packages/identity/src/security-claims.test.ts`, a source scan
  that fails if any file outside the tests that deliberately walk `@scure/bip32` names an HD
  node or an extended key. A watch-only balance view, a server-side verifier and an address export
  are all ordinary features that would reach for one; the scan is there so that whoever writes one
  is told, rather than having to already know.

### Where key material lives

- **No DERIVED key — money or authority — is ever written down. Every one is rebuilt from the one
  secret on demand.** **PINNED:** `packages/identity/src/store/landing.test.ts` (what is on the disk for a
  wallet is its sealed secret and the key that opens it, and the key gives its bytes to nobody).

- **THE SECRET ITSELF IS AT REST IN THIS BROWSER, AND SO IS THE KEY THAT OPENS IT.** Both are one row
  of one IndexedDB database (`packages/identity/src/store/wallet-row.ts`): the secret sealed with
  AES-GCM, and the key, generated non-extractable. **DESCRIPTION — CHECK BY READING** that file.
  **Non-extractable means the ciphertext cannot be carried off and opened somewhere else. It does not
  mean there is no key at rest**, and the passkey does not gate these bytes: the sealed copy is opened
  without any ceremony, and the same limitation is stated again below. **THAT ROW CAN ALSO BE LOST**,
  with the site's data, and a damaged one opens no more — after which recovery is only from pieces.

- **What this browser keeps of a wallet is sealed under a key made from its secret, or is there
  UNENCRYPTED because a locked screen shows it or needs it.** **DESCRIPTION — CHECK BY READING**
  `packages/identity/src/store/kinds.ts`, which says `sealed` or `clear` of every kind: the person's own
  details are sealed; the names given to a wallet and its accounts, where its pieces are, and which
  wallet answers which page are not. **An 8-byte fingerprint of the secret names each wallet**
  (`fingerprintOf` in `packages/identity/src/recovery/pieces.ts`). It is not a spending key and is not
  invertible; it is a **stable correlator** that links records in this browser to one another.

- **This library ships no destination that phones home.** **DESCRIPTION — CHECK BY READING**
  `apps/wallet/src/config.ts`: `INBOX_HOST` is `null`, not an unreachable address — there is no server
  of ours anywhere in this repository. A host may add a destination of its own.

  **AND THE LIMITATION THAT BELONGS BESIDE THAT, SAID PLAINLY:** the secret is held in this
  browser, so **script running on this origin can read it without any ceremony** — a cross-site
  scripting hole here is a total compromise of the wallet, and the passkey does not stand in its
  way.

### Recovery

- **One piece is never enough to rebuild anything.** **PINNED:** `packages/identity/src/recovery/pieces.test.ts`,
  which asserts `combinePieces` refuses a single piece by name (`not-enough-pieces`).

- **A threshold of one is refused**, and **no two pieces may sit behind the same holder**.
  **PINNED:** `packages/identity/src/recovery/pieces.test.ts` (`holders-collide`, including the
  case-folded duplicate), `packages/identity/src/recovery/session.test.ts`, and the stored-record read path at
  `apps/wallet/src/accounts/pieces.test.ts`.

- **A recovery piece carries the threshold and a fingerprint of the account it belongs to**, and
  **the rebuilt answer is checked.** Shamir itself has no integrity check and no knowledge of its own
  threshold, so without this a wrong number of pieces — or pieces from an older set of the same
  person's — would rebuild _something_, and the person would be handed a valid wallet at a place
  nobody has ever paid into. **PINNED:** `packages/identity/src/recovery/session.test.ts` (a piece from a foreign
  set is refused, and the threshold is read off the piece, not trusted from the caller),
  `packages/identity/src/recovery/pieces.test.ts` (a damaged share is caught by the fingerprint of what was
  rebuilt — `wrong-secret` — and two cuts of the _same_ secret are refused as
  `pieces-from-different-sets`).

- **A recovery session that has ended — finished or cancelled — carries none of its pieces.**
  Cancellation is the veto, so that is the case that matters most. **PINNED separately for each
  branch:** `packages/identity/src/recovery/session.test.ts` (completed, and cancelled, which also asserts
  that what remains can no longer be combined).

- **Recovery is proved before it is claimed.** The secret is rebuilt from real subsets of the pieces
  at set-up, and every minimum-sized subset is tried rather than the first one that works.
  **PINNED:** `packages/identity/src/recovery/split-proves.test.ts`, which substitutes a splitter whose shares do
  not rebuild and asserts `splitSecret` itself rejects — so removing the proof from the split door
  turns it red — and `packages/identity/src/recovery/pieces.test.ts`, which corrupts one piece of five at
  threshold three and asserts the proof still fails after a good triple has already succeeded.

- **A recovery session that is still gathering holds FEWER pieces than its threshold — for a 2-of-N
  set, exactly one.** **DESCRIPTION — CHECK BY READING** `packages/identity/src/recovery/session.ts`, which is
  the sole definition of what `gathering` means: at threshold or above the session is no longer
  gathering. **SO THE SESSION THAT HOLDS THE WHOLE SECRET IS A `waiting` OR `ready` ONE**
  (`packages/identity/src/recovery/session.ts`), because threshold-many pieces ARE the secret — **and
  `waiting` is precisely the state designed to be serialised and carried between devices.**
  **THIS IS AN INSTRUCTION TO A HOST AND NOTHING IN THIS LIBRARY ENFORCES IT: a session that has
  reached its threshold must not be written anywhere a host can read without being sealed first.**
  The reference wallet keeps it in memory only (`apps/wallet/src/session/recovering.ts`), and no test would notice if
  that changed. The terminal states are safe by construction — `completeRecovery`
  (`packages/identity/src/recovery/session.ts`) and `cancelRecovery` beside it both return a session with
  `gathered` emptied.

### Device pairing

- **Pairing commits before it reveals, and the sealing side answers exactly once.** The two digits
  both screens show are computed from both public keys **and a nonce the receiving device chooses
  after the sending one has committed**. Committing to the key alone is not enough — the nonce is the
  other free variable, and a device that will answer a second time can be made to display any number
  you like. **PINNED:** `packages/identity/src/devices/pairing.test.ts` (a reveal that does not match the
  commitment is refused; the digits cannot be ground, because the commitment comes first; the nonce
  cannot be ground either, because the old device answers once; the digits depend on both keys _and_
  the nonce; 300 nonces are distinct and unpredictable; nothing is sealed until a number has been
  shown; and a code is one use on the receiving side too).

### Passkeys and sign-in

- **A passkey authenticates and never carries key material.** Otherwise a remotely compromised
  platform account would be a total compromise. **PINNED:** `packages/identity/src/security-claims.test.ts`, a
  source scan asserting there is no PRF call and no WebAuthn extension requested or read anywhere in
  the library.

- **A registration proves nothing about who holds the key** — `attestation: 'none'` means there is no
  signature over one, so this library accepts a registration carrying somebody else's public key and
  records it as unproven. **PINNED:** the literal at `packages/identity/src/security-claims.test.ts`; the flag at
  `packages/identity/src/passkey/verify.test.ts` (unproven at registration; a registration with a foreign
  key succeeds, and that person's own sign-in is then refused for ever; proven after one real
  sign-in). **A host must not count an unproven credential toward any rule about what an account
  may do** — that is an instruction to a host, and nothing here can enforce it.

- **A sign-in names a person and that name is checked, not reported.** The authenticator's
  `userHandle` must match the handle recorded at registration, so a host cannot take the person from
  the request. **The signature is checked first, so a mismatch cannot be used to discover which
  accounts exist.** **PINNED, and the ordering specifically:** `packages/identity/src/passkey/verify.test.ts` (a
  sign-in claimed for the wrong person is refused), and a second test there, which supplies an input that is wrong
  in _both_ ways at once and requires the answer to be `bad-signature` — so moving the handle check
  above the signature check turns it red.

- **Replay is refused by a one-use challenge, and the challenge STORE is the thing that refuses
  it.** **PINNED at two levels:** `packages/identity/src/passkey/challenges.test.ts` (the store spends a challenge
  exactly once) and `apps/wallet/src/session.test.tsx`, which injects a store that spends everything and
  asserts the verifier is never even reached. **THE VERIFIER IS NOT A THIRD LEVEL AND MUST NOT BE
  READ AS ONE.** `verifyAssertion` checks that the challenge presented is the one expected, which is
  a stateless comparison (`packages/identity/src/passkey/verify.ts`), **so a replayed assertion carrying the
  same expected challenge passes it.** Only something with memory can refuse a second use, and that
  is this interface's job rather than the verifier's — the library says so at `packages/identity/src/ports.ts`.
  The test in `packages/identity/src/passkey/verify.test.ts` that asserts `challenge-mismatch` pins
  BINDING and not one use.

- **THE ONE-USE CHALLENGE IS THE WHOLE OF THE REPLAY DEFENCE FOR MOST PEOPLE, AND THE CLONE
  DETECTOR IS NOT A SECOND LAYER FOR THEM.** A synced passkey — iCloud Keychain, Google Password
  Manager, which is how most people's passkeys are stored — reports a sign counter of zero for
  ever, and **a zero is treated as the counter being switched off rather than as a clone**, because
  it must not fire on every ordinary sign-in. So for those credentials the detector sees nothing.
  **PINNED:** `packages/identity/src/passkey/verify.test.ts`, which asserts `signCountLooksCloned(7, 0)` is
  `false` while `(5, 2)` is `true`. The detector is real for authenticators that do count —
  the same file refuses a genuine, correctly signed sign-in replayed after a later one — but **do not
  count on it being reached.** That a synced passkey reports zero for ever is a fact about those
  platforms, not about this library, and nothing here can pin it.

- **A host supplying its own challenge store MUST run the conformance suite against it.**
  **DESCRIPTION — CHECK BY READING** `packages/identity/src/passkey/challenges.test.ts`, which is the suite. The
  one-use property above is the whole replay defence, and a store that does not hold it silently
  removes that defence. **THIS IS AN INSTRUCTION TO A HOST AND NOTHING HERE ENFORCES IT** — the
  suite's own contents are pinned, and `packages/identity/src/passkey/challenges.test.ts` is where it is run
  against `MemoryChallengeStore` — but whether YOUR store was put through it is not observable from
  here. It is `everyChallengeStoreMustPass` in `packages/identity/src/passkey/challenges.test.ts`. **IT IS NOT A PACKAGE
  EXPORT:** the build excludes test files (`tsconfig.build.json`) and `package.json`'s
  `exports` map has no entry for it, so a host installing this package cannot import it and **must
  copy it out of this repository.** The duty stands; only the convenience is missing.

### The wallet page

- **Nothing is fetched from a third party when the wallet opens.** No font CDN, no analytics, no
  anything: the request itself would tell that party when a wallet was opened and from where, before
  the person has done a thing. Fonts ship in the bundle from exactly pinned packages
  (`packages/ui/package.json` and `apps/wallet/package.json`, no version range). **PINNED:**
  `packages/identity/src/security-claims.test.ts` (every URL in the page shell is relative or inline, and the stylesheet pulls in no remote font or
  sheet).

- **The wallet does reach the network later, and here is every party it reaches.** **PINNED:**
  `packages/identity/src/security-claims.test.ts`, which derives this list from the source rather than trusting
  the prose below, and fails if any file of the application but the rehearsal's writes an address of its own.
  - **The indexer**, for balances — `apps/wallet/src/config.ts`. Its operator learns each
    address it is asked about. It is asked when the person checks a balance, pays or acts for a
    company, and **by itself** in two cases: after a wallet is brought back, about every account,
    which ties those addresses together; and after a payment, until it is
    known how it ended, or up to an hour past its deadline where a node refused it. The screen says so.
  - **The network's own node**, through the SDK facade — `apps/wallet/src/chain/facade.ts`.
  - **A proof server the company chose**, for that company's payments only —
    `apps/wallet/src/chain/proof-server.ts`. It is given each payment to prove, so it sees who is paid and how much.
    Its address is the company's record and is written in no file here.
  - **The company's own service**, for that company's actions only —
    `apps/wallet/src/chain/sent-to-the-companys-service.ts`. It is handed the finished transaction so that its fee can
    be paid. Its address is written in no file here.
  - **`rehearsal.invalid`** — `apps/wallet/src/chain/rehearsal.ts`, deliberately unresolvable, so a rehearsal
    reaches nothing.
    **AND SEPARATELY, FROM THIS WALLET'S OWN ORIGIN:** the proving-key manifest and the key artefacts
    themselves, `apps/wallet/src/chain/key-material.ts`, reached from the send path via
    `apps/wallet/src/chain/proving.ts`. Same-origin and hash-pinned against a committed manifest, so it is not a
    third party — but it **is** a network request, and an earlier draft of this file said there was
    only one and named only the manifest. That is why the list above is derived and not written.

## Handling of secrets in this repository

**DESCRIPTION — CHECK BY READING `.gitignore`.** It excludes `.env` and `.env.*`, wallet and chain
state (`.data/`, `.wallet-state/`, `.midnight/`), and seed material by pattern (`test-wallet.seed`,
`seed*.txt`, `*.mnemonic`, `*.pem`, `*.key`).

**AND THE PART YOU CANNOT CHECK FROM THIS REPOSITORY, SAID RATHER THAN IMPLIED:** what goes INTO
this repository is decided by an allowlist held outside it, not by `.gitignore` — a file not named
on that list is not published. **That list is not in this repository, so you cannot audit that
claim from here.** It is stated because the alternative is letting you infer that `.gitignore` is
the control, which it is not.

**The commit history of this repository has not been scanned end to end.** That is stated because the
absence of a scan is the kind of thing a security document usually implies it has done. If you
believe something sensitive is present, report it through the advisory flow above; treat it as
compromised and rotate, rather than assuming a rewrite of history has removed it.
