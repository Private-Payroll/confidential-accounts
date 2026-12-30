# Run your own proof server

Before a payment can be sent, a computer has to work out a proof that it follows the company's rules. By default that is
the device of the signer who presses Pay. A company can use a server of its own instead: Midnight's proof server, which
anybody can run. An admin chooses it in Settings, Service, and any admin can turn it off again.

This page says what such a server is told, what it needs, and how to set one up.

## What the server is told

For every payment it proves:

- the address of the person paid, but not their name, the amount and the currency;
- the amounts beside theirs in the run, and the run's total, how many people it pays, its payment window and the approvals
  it needs;
- the addresses of the vault and of the company's account, the coins the vault spends and what is left of them;
- the network address of the device that pays.

For a **private** payment it is also given **the vault's secret**. The secret reads the vault's private payments and
deposits, the earlier ones and the later ones until the vault is given a new secret, and so how much private money the
vault holds.

Whoever runs the server, or the machine it is on, can see all of this. Choose a machine you would trust with the payroll.

## What the server cannot do

It is given no signer's own keys. It cannot pay anybody the signers did not approve, change an approved payment, or pay
anybody twice for the same proposal: the company's account on the network refuses all three.

It can send an approved payment itself, without anybody pressing Pay. It can join the vault's coins together. It can fail,
be slow, or refuse. When it does not prove a payment, the wallet asks the signer whether to prove on their device; nothing
moves to the device unasked.

## What it needs

- **Version 9.** The wallet refuses a server of another version. The image this app is tested with is named in
  `.github/checks/toolchain.mjs`, `midnightntwrk/proof-server:9.0.2`.
- **Memory.** Proving one private payment took a server with one worker up to 2.2 GB, and 33 seconds from the first
  request to the last answer, on a small ARM machine with four processors. It goes on holding part of that: it keeps the
  last five keys it used, in memory, until it stops. Give it 4 GB of its own with one worker, more with two.
- **Upload.** Each private payment sends about 180 MB from the signer's device, and each public one about 113 MB, because
  the server cannot keep a company's proving keys. 180 MB take about 15 seconds at 100 Mbit a second and 72 at 20. On a
  slow line the device is as quick.
- **A way out to `srs.midnight.network`,** for the public parameters. It fetches a first set before it answers anything,
  so it is silent for a while at its first start, and it fetches the larger ones when a payment first needs them.
- **An https address of its own,** a name with nothing after it, such as `https://prover.example.com`. The proof server
  speaks plain http, so an https front stands before it.

## Set it up

Start the server so that only its own machine can reach it, and keep the parameters it fetches:

```sh
docker run -d --name proof-server --restart unless-stopped \
  -p 127.0.0.1:6300:6300 \
  -v proof-server-parameters:/var/cache/midnight/zk-params \
  midnightntwrk/proof-server:9.0.2 --num-workers 1
```

One worker proves one thing at a time and needs the least memory; the default is two.

Do not start it with `--verbose`, or with `MIDNIGHT_PROOF_SERVER_VERBOSE` set: it then writes every request to its log,
the vault's secret included.

Put an https front before it that lets only your signers in. The proof server has no sign-in, and the wallet sends none:
whoever reaches it can make it work for them, fill its memory, and see when it is busy, though not what it proves. With
[Caddy](https://caddyserver.com), this is the whole file, with your own signers' network addresses in it:

```
prover.example.com {
	@signers {
		remote_ip 203.0.113.0/24 198.51.100.7
		path /version /prove
	}
	handle @signers {
		reverse_proxy 127.0.0.1:6300
	}
	handle {
		respond 403
	}
}
```

If your signers have no fixed addresses, put the server on a private network they all join instead.

Any front will do if it:

- lets a request of 100 MB through (nginx stops at 1 MB unless `client_max_body_size` says otherwise);
- waits at least **eight minutes** for an answer, which is how long the wallet gives one payment;
- passes the browser's `OPTIONS` question on, and leaves the `access-control` headers the server adds as they are;
- writes no request body to a log or a disk that others can read.

## Check it, then choose it

```sh
curl https://prover.example.com/version
```

It answers with its version alone, such as `9.0.2`. Then an admin opens Settings, Service, picks the company's own server
and gives its address. The wallet asks the server the same question before the choice is signed. An address on a signer's
own computer does not work: the choice is one for every signer.

## When something goes wrong

- **It did not answer when it was first asked:** nothing was sent to it. Check the address, the front and that the server
  is running.
- **It answered without a proof, gave none in eight minutes, or the connection broke:** it may hold that one payment,
  and could still send it until the payment window closes. The wallet says so. Paying the person in another way meanwhile
  could pay them twice; paying the same proposal again cannot.
- **It is always busy or slow:** the wallet asks again when the server says it is busy or failing, and when the network
  fails, and sends the whole request each time. A proof already running goes on to its end on the server though the wallet
  gave it up. Restart the server to stop it.
- **A payment fails after the server proved it:** pay again with "Prove on this device this time" ticked.

## Turn it off

An admin picks "On this device" in Settings. The server keeps whatever it has already read, and can go on reading a
vault's new private payments and deposits until that vault has a new secret. Settings offers to give a vault one, whenever
the signers want it.

**To replace a server you no longer trust with another,** turn the old one off first, give each vault a new secret, and
only then choose the new one. Done in the other order, a new secret given while the old server was still chosen would
have been handed to it with the next private payment.
