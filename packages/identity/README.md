# midnight-identity

A person's identity and wallet on Midnight: **passkey sign-in, a wallet from the first moment,
sharded recovery, and keys derived from one secret they hold.**

It is built to be two things at once — a standalone wallet, and the identity layer inside a larger
product — which is why the core performs no input or output. See [ARCHITECTURE.md](ARCHITECTURE.md).

Apache-2.0 licensed. Requires Node `>=24.22 <25`. Working in the repository also needs the Node version in `.nvmrc` and the npm version in the `devEngines` field of the root `package.json`.

## The short version

- **Sign up with a passkey.** Face ID, a fingerprint, whatever the device offers. That is the whole
  of it: no password, no seed phrase to write down, no wallet app to install.
- **A wallet exists from that moment.** An address people can pay.
- **The passkey authenticates and never carries keys.** Deliberate, and pinned by a test — see
  [SECURITY.md](SECURITY.md).
- **Recovery is pieces the person places**, with a threshold they choose, and it is proved to work
  before it is claimed to.
- **Everything is derived from one 32-byte secret.** Nothing is stored that cannot be rebuilt.

## Getting it running

This package is one workspace of the repository, which has one install and one lockfile, both at
the repository root. Run these from the repository root:

```sh
npm install                                  # or `npm ci`, to install exactly what the lockfile pins
npm run typecheck -w midnight-identity       # tsc --noEmit
npm run build -w midnight-identity           # emits the library to lib/
```

The tests run from the repository root too; what they need first is in [CONTRIBUTING.md](../../CONTRIBUTING.md).

One more, about the published package rather than the source:

```sh
npm run check:consumer -w midnight-identity  # builds a consumer outside the repository and imports
                                             # every entry point in the `exports` map by specifier
```

`npm install` at the repository root also builds the library, through the `prepare` script.

The standalone wallet application lives in `apps/wallet` and is started from the repository root
with `npm run wallet`. It serves on port 5180 with `strictPort` set; it is not a
preference. **A passkey is bound to an origin and an origin includes the port**, so an account
created on one port cannot sign in on another.

**What the standalone wallet gives you, and what it does not.** It reads balances on Midnight
preprod through Blockfrost, so set `BLOCKFROST_PREPROD_PROJECT_ID` in the environment or in the
repository's `.env` before you start it. With that you get a real passkey, a real address, real
recovery and real device pairing. **It cannot produce a proof until the key material is fetched.** Proving needs about 117 MB of key
material that is not in this repository. `npm run vendor-keys`, run from the repository root
(`apps/wallet/scripts/vendor-keys.mjs`), downloads it into `apps/wallet/public/keys`, each file checked by
Midnight's wallet library before it is written. Until then anything requiring a proof will tell you the key
material is missing. Balances, addresses,
recovery and pairing do not need it.

## What you can actually do in the wallet

1. **Create an account.** A real WebAuthn ceremony — the browser will ask.
2. **See your address.** Real, and payable. Paste it into an explorer if you want to check.
3. **Check the balance.** The wallet asks a named public indexer, whose operator learns the address it
   is asked about. It asks by itself in two cases: once a wallet is brought back it looks for money in
   every account, which ties those addresses together for that operator, and after you pay it looks for
   how the payment ended.
4. **Secure it.** Cut the account into pieces, watch the rules refuse a bad plan, and note that
   every combination of the threshold is genuinely rebuilt before you are shown anything.
5. **Recover it.** "Forget everything in this browser", then paste the pieces back. The same
   address comes back, and the wallet looks for money in every account, as above.
6. **Add a device.** Open a second browser — a different one, or a private window — and move the
   account across. Four messages you copy and paste, and two digits that must match.

**What it does not do.** There is no server of ours, so the passkey is a gate on this browser rather
than authentication to anybody.

## What is here

```
src/
  keys/        a secret → a seed → a wallet and a set of credentials. Pure.
  passkey/     checking a registration and a sign-in. Pure — no browser.
  wallet/      the address somebody is paid at. Pure.
  recovery/    cutting the secret into pieces, locking them, putting it back. Pure.
  devices/     adding a device by scanning a code. Pure.
  profile/     disclosing facts about a person, signed by the wallet that owns the address.
  browser/     the passkey ceremony and the Buffer polyfill. Where the platform lives.
  ports.ts     the interfaces a host supplies
  index.ts     the library's main entry point
```

The `exports` map in `package.json` is the full list of entry points. A consumer may import those with a
`default` file; an entry with `midnight-accounts-source` alone is an internal module that only this
repository's own packages load, and an installed copy refuses it. Nothing
under `apps/wallet/` is importable from the package: the library half has no edge into the application
half, which is what makes the library build possible.

## What it will not do

- **It holds no recovery piece and needs no server of ours.** A host may add a destination of its
  own; the library ships none that phones home.
- **The library does not send money.** The wallet application does, with Midnight's wallet SDK
  (`apps/wallet/src/chain/`).
- **It knows nothing about companies, payroll or invitations.** That is a different layer.

## Reading further

- [ARCHITECTURE.md](ARCHITECTURE.md) — why the core does no I/O, and what that buys
- [SECURITY.md](SECURITY.md) — what to know before auditing this, what is pinned by which test, and
  how to report a vulnerability privately
