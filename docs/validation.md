# Functional audit and regtest results

Kompaktor is experimental. This review covers integration, data handling, serialization and reproducible builds. It does not establish a privacy guarantee, independent cryptographic assurance or readiness for real funds.

## What was checked

| Area | Finding and resulting behavior | Evidence |
| --- | --- | --- |
| Proof adapters | The pinned NBullet revision supplies secp256k1 to Kompaktor through NWabiSabi. The P-521 adapter is available to library users separately. Kompaktor's proof encoding stays on secp256k1. | [NBullet group and compatibility tests](https://github.com/Kukks/NBullet/blob/e779b42d266719965a28d78c050e4b891079b5f3/NBullet.Tests/P521Tests.cs), [proof converter](../Kompaktor/JsonConverters/RangeProofJsonConverter.cs), [serialization tests](../Kompaktor.Tests/JsonTests.cs) |
| Coordinator and client | A local proof round-trip alone misses errors in the HTTP request, signature and event formats. Remote wallets now complete regtest rounds in both proof modes. | [Regtest integration tests](../Kompaktor.Tests/Test.cs) including `RemoteWalletsCompleteRoundOverHttp` |
| Payment links | The web sender previously lost the recipient key. Interactive sends now use the public key and amount from the link. Ordinary addresses queue standard CoinJoin payments. A rejected batch queues no partial payments. Existing queue entries keep their keys, mode and retries. | [PaymentLinkTests](../Kompaktor.Tests/E2E/PaymentLinkTests.cs) |
| Settlement | Completion writes must finish before the round shuts down. Standard payments are marked paid against the transaction's outputs, including merged destinations. The web mixer uses separate database contexts for independent operations. | [WalletPaymentManagerTests](../Kompaktor.Tests/WalletPaymentManagerTests.cs), [RoundEventTests](../Kompaktor.Tests/RoundEventTests.cs), [MixingManager](../Kompaktor.Web/MixingManager.cs) |
| Chain sync | The former Core adapter returned an empty wallet result. Regtest now checks the UTXO set and mempool. Other networks require Electrum for wallet sync. A coordinator can still use Core. | [WalletBackendTests](../Kompaktor.Tests/E2E/WalletBackendTests.cs), [wallet lifecycle tests](../Kompaktor.Tests/E2E/WalletLifecycleE2ETests.cs) |
| Native builds | The original nine native checks passed, but the first native Electrum request failed with reflection disabled. The native client now uses generated JSON metadata. A loopback check sends the version and fee requests and consumes both replies. The regular .NET client also accepts custom RPC parameters. | [Native test program](../Kompaktor.AotTest/Program.cs), [ElectrumClientTests](../Kompaktor.Tests/ElectrumClientTests.cs) |

When upgrading, check the status of any outstanding payment before arranging a replacement. Retire interactive request links and QR codes from older builds. See [payment compatibility](../README.md#queueing-payments).

## Three connected transactions

The [round explorer](https://kukks.github.io/Kompaktor/#transaction) replays three confirmed Bitcoin transactions from four disposable wallets and one local coordinator. Three wallets participated in each CoinJoin. We read the signed transactions and their previous outputs from Bitcoin Core to check the totals.

| Round | Inputs | Input sats | Outputs | Output sats | Mining fee in sats |
| --- | ---: | ---: | ---: | ---: | ---: |
| 1 | 3 | 4,850,000 | 3 | 4,849,350 | 650 |
| 2 | 4 | 6,049,574 | 4 | 6,048,682 | 892 |
| 3 | 6 | 6,912,884 | 3 | 6,911,908 | 976 |

Five outputs became later inputs. For each connection we matched the previous transaction ID and zero-based output index in the spending input. The public [replay data](../site/index.html) omits addresses, transaction IDs and wallet identifiers. The animated paths inside a transaction do not establish which participant received an output.

| Source output | Spending input | Sats |
| --- | --- | ---: |
| Round 1, #0 | Round 2, #0 | 2,099,776 |
| Round 1, #2 | Round 2, #2 | 1,199,798 |
| Round 1, #1 | Round 3, #2 | 1,549,776 |
| Round 2, #0 | Round 3, #0 | 2,023,396 |
| Round 2, #1 | Round 3, #1 | 2,019,712 |

The [wallet](../Kompaktor.Web/WalletFlow.cs) shows a narrower view. It links only its own recorded outputs to the same UTXO in a later completed round, checking the recorded spending transaction. The wallet in the screenshots shows just the 1,199,798 and 2,023,396 sat links. No transaction hashes or addresses are included in the flow response. The [tests](../Kompaktor.Tests/E2E/WalletFlowTests.cs) include equal-value outputs, a skipped round, unrelated spends and failed rounds.

In round 2 the pictured wallet received 125,000 sats and sent 70,000 sats interactively. The smaller total gives an estimated **70,000 sats of cut-through**. Both payments settled within the wallet outputs. Adding them again would double count value. A separate standard payment of 31,000 sats accounts for the fourth output.

The wallet consolidated two inputs into one output in each of rounds 2 and 3. That is a reduction of two coins across the entire replay. Its final coin was worth 2,373,078 sats. Its raw anonymity score of six is a wallet heuristic. There were three participating wallets in the final round.

## Business fee model

The [calculator](https://kukks.github.io/Kompaktor/#round) compares ordinary payout batching with a single shared CoinJoin. Both routes use the same customers, recipients and amounts. The examples describe possible block space and mining fees under the following assumptions.

- **Exchange.** Customers deposit 0.01 BTC on average. For every five deposits, four customers request withdrawals averaging 0.01125 BTC. With 500 deposits and 400 withdrawals, the exchange receives 5 BTC and pays out 4.5 BTC. The 0.5 BTC difference increases its balance before fees.
- **Payment processor.** Each participating merchant wallet receives 20 customer payments averaging 100,000 sats and pays a supplier and a contractor an average of 850,000 sats apiece. With 40 merchants, 800 sales fund 80 payouts. The wallets keep 0.12 BTC in total before fees. The processor coordinates the round and each merchant signs for its own funds.

Cut-through is the smaller of receipts and payouts for each business in that round. In these examples 90% and 85% of incoming value respectively could fund outgoing payments. Neither percentage measures fee savings. Coin consolidation is separate.

### What gets written to Bitcoin

Every customer spends one coin and takes change. Each payout goes to its own Bitcoin output. Ordinary deposits create one more coin per customer. Each business wallet spends those coins in one payout batch with a change output. In the CoinJoin each business wallet contributes one existing input, uses interactive payment credentials to fund payouts and registers one closing output. The intermediate coins disappear. The [paired Payjoin protocol](https://github.com/bitcoin/bips/blob/master/bip-0078.mediawiki) coordinates a sender and a receiver. The fee comparison uses ordinary batching as its baseline.

| Example | Method | Transactions | Inputs | Outputs | Total vB | Business share (vB) |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| 500 deposits, 400 withdrawals | Batching | 501 | 1,000 | 1,401 | 116,946 | 46,446 |
| | Kompaktor | 1 | 501 | 901 | 62,014 | 12,514 |
| 800 sales, 80 payouts | Batching | 840 | 1,600 | 1,720 | 171,360 | 58,560 |
| | Kompaktor | 1 | 840 | 920 | 85,655 | 6,455 |

The [size calculation](../site/settlement.js) uses native P2WPKH. Each input has 41 base bytes and 108 witness bytes, assuming a 72-byte signature including the sighash byte and a 33-byte compressed public key. An output takes 31 base bytes. Version and lock time use eight bytes together, and marker and flag add two witness bytes. Each [CompactSize count](https://developer.bitcoin.org/reference/transactions.html#compactsize-unsigned-integers) uses one byte through 252 and three bytes from 253 through 1,000.

For each transaction, round up `8.5 + bytes(input count) + bytes(output count) + 68 × inputs + 31 × outputs` before multiplying by transaction count. This follows [BIP 141](https://bips.dev/141/#transaction-size-calculations).

The business pays for its payout batches. Customers cover their separate transactions (141 vB each) or contribute 99 vB each for their input and change in the CoinJoin. The model assigns all remaining CoinJoin costs, including transaction overhead, to the business wallets. At 10 sat/vB the exchange saves (46,446 − 12,514) × 10 = 339,320 sats. Across customers and the exchange the saving is 549,320 sats. Fee splits can differ in practice.

These scenarios assume sufficient balances, simultaneous participation, one change output per wallet and successful interactive deposits. The [receiver](../Kompaktor/Behaviors/InteractivePayments/InteractivePaymentReceiverBehaviorTrait.cs) defaults to 50 simultaneous payments. The 500-deposit case would require more capacity. The processor example spreads the load across wallets with 20 receipts each. These figures describe transaction shapes and do not predict throughput.

## Merchant payments

The integration test fixture contains three separate Bitcoin Core regtest transactions. Each merchant brought one P2WPKH coin and paid every other merchant once using interactive requests. For example, each of 12 businesses received 11 payments and made 11 payments. The 132 invoices have 264 corresponding sender and receiver records.

| Merchants | Payments | Paid (sats) | Cut-through (sats) | Inputs → outputs | Weight (WU) | Size (vB) | Fee (sats) |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 4 | 12 | 766,000 | 682,000 | 4 → 4 | 1,622 | 406 | 800 |
| 6 | 30 | 1,621,000 | 1,409,000 | 6 → 6 | 2,412 | 603 | 1,200 |
| 12 | 132 | 8,070,000 | 7,510,000 | 12 → 22 | 6,022 | 1,506 | 3,020 |

The clients used `LocalKompaktorRoundApiFactory` with Bulletproofs enabled, using the same payment behaviors as the [merchant integration test](../Kompaktor.Tests/Test.cs). For each invoice we checked that the sender and recipient recorded the same confirmed transaction. We also checked that no payments remained pending, every wallet agreed on the transaction, and the balances summed to the outputs. Core supplied transaction weight, virtual size and block inclusion. The number of change outputs can vary across runs. Repeating the 132 invoices with a longer acknowledgment window produced 34 outputs at 1,878 vB with a 3,764-sat fee. At 10 sat/vB that transaction would save 35,340 sats against merchant batches.

Payment cut-through adds the smaller of receipts and payments for each business within one round. Merchant A received 744,000 sats and paid 675,000 in the largest run. Its 69,000-sat surplus minus a 200-sat fee raised its balance from 2,100,000 to 2,168,800 sats. This measures offsetting payments separately from coin consolidation. It does not identify which sats moved to any recipient.

### Fee comparison

For these recorded rounds, individual sends use one input and two outputs. Each of N merchant batches has one input and N outputs including change. A hypothetical paired batch uses two inputs, two balance outputs and one combined payment to each of the N − 2 other merchants. The last column uses the actual transaction weight.

| Merchants | Individual sends (vB) | Merchant batches (vB) | Paired batches (vB) | Measured CoinJoin (vB) |
| ---: | ---: | ---: | ---: | ---: |
| 4 | 1,692 | 812 | 542 | 406 |
| 6 | 4,230 | 1,590 | 999 | 603 |
| 12 | 18,612 | 5,412 | 3,114 | 1,506 |

At an illustrative 10 sat/vB the 12 merchant batches would cost 54,120 sats, compared with 15,060 sats for the measured CoinJoin at that rate. The difference is 39,060 sats, or 72.2%. The model assumes all merchants are online and can receive interactively. Standard Bitcoin payments still require destination outputs.

### What affects settlement

The sender normally waits ten seconds for a recipient to acknowledge an interactive request. With the optional standard-output fallback enabled, one slow wallet can generate several ordinary payouts. Before the inbox fix, two repeats with four logical processors and all 12 wallets in one process sent 11 and 10 invoices that way respectively. Only the remaining 121 and 122 invoices had matching pairs of interactive receipts. Neither run contributed to the recorded fixture.

The [inbox test](../Kompaktor.Tests/RoundEventTests.cs) reproduced a stalled acknowledgment when another payment handler was busy. The inbox now schedules waiting clients asynchronously so their work no longer holds the message lock. With the original ten-second limit the 12-merchant test passed both alone and alongside the other sizes. Both runs confirmed all 264 receipts and used 1,506 vB. With two logical processors, all 264 receipts also matched. That transaction used 23 outputs, 1,537 vB and 3,082 sats in fees. In a later full-suite run, six replies missed that deadline under load. The 126 interactive invoices had 252 signed receipts. We matched the six remaining amounts (517,000 sats in total) to standard outputs in the confirmed transaction. This round had 38 outputs, weighed 8,005 WU and used 2,002 vB at a cost of 4,012 test sats. At 10 sat/vB it would save 34,100 sats (63.0%) against merchant batches. The recorded fixture uses the 22-output run.

In a separate check, two test wallets joined a round and a third stayed offline. The sender allowed a standard payout for only one of its two requests to the offline wallet. The confirmed transaction paid exactly 52,000 sats to that address. The other 69,000-sat invoice stayed queued and unreserved, with no output to its address. Neither request produced an interactive receipt.

A separate run with six web wallets sharing one IP address hit the coordinator’s HTTP request limit. No transaction settled and Core still showed all six inputs unspent. The local runs demonstrate settlement and block space use. They do not measure throughput over HTTP.

## Recorded local results

The [first Linux CI run](https://github.com/Kukks/Kompaktor/actions/runs/52739047644) passed all 848 tests, including the 828 cases in the unit-test job. The Windows Release run passed all 848 tests plus a new round-connection test (849 total, zero skipped) with .NET SDK 10.0.405 and Bitcoin Core 27.1 in regtest mode. [Linux CI](https://github.com/Kukks/Kompaktor/actions/runs/52753665481) also passed the 849 tests and ten native checks.

The subsequent Windows Release run passed all 853 tests, with no skips. It retained every baseline case and added the three merchant workloads and the inbox regression test. The workloads recorded 24, 60 and 264 signed receipts respectively. Those transactions used 406, 665 and 1,537 vB. As in the fixture, every interactive invoice had both a sender and a recipient receipt.

An upgrade check created two pending payments and one scheduled payment with the previous build at `5f4c129`. All 18 stored fields per payment matched after opening a copy of the database, rejecting an incomplete interactive request and batch, queueing a new standard payment, and restarting. The time shown in the schedule and reschedule prompt matched the Unix timestamp returned by the API.

A Windows build of the web dashboard was also exercised with a disposable wallet. A 2,275,000-sat deposit funded a 245,500-sat standard transfer. The 286-sat fee matched the preview. The wallet had 2,029,214 sats in change, then 2,028,874 sats after a two-input consolidation. The balance persisted across restart. This was a separate run from the four-wallet replay.

## Reproduce the checks

Use a fresh checkout with both submodules and the [regtest node](../README.md#2-start-regtest-bitcoin-node) running. The tests mine blocks and send disposable regtest coins. Confirm the node reports `regtest`.

```sh
git submodule status
dotnet build Kompaktor.sln --configuration Release
dotnet test Kompaktor.Tests/Kompaktor.Tests.csproj --configuration Release
dotnet publish Kompaktor.AotTest/Kompaktor.AotTest.csproj --configuration Release
```

The full test run includes `CanSettleMerchantInvoices` for all three workloads. It reads the invoice matrix embedded in the site for this test, creates and funds fresh wallets, and checks both signed receipts per invoice against the newly mined transaction. The fixture records transactions with the default ten-second acknowledgment window. The integration test disables standard fallback and allows two minutes for acknowledgments because all the wallets share a process. It requires both receipts for every invoice, even if a slower run creates more change outputs and a different fee. Wallet defaults are unchanged.

Run the published executable under `Kompaktor.AotTest/bin/Release/net10.0/<rid>/publish/`. Publishing alone does not run the checks. The NBullet test project also needs the .NET 8 runtime.

```sh
dotnet test lib/NBullet/NBullet.Tests/NBullet.Tests.csproj --configuration Release
```

To check the five spending links, the recorded merchant balances, the fee model and the static figures in [site/index.html](../site/index.html), run `node --test Kompaktor.Tests/SiteFlow.test.mjs` from the repository root.

The NBullet pin is [`e779b42`](https://github.com/Kukks/NBullet/commit/e779b42d266719965a28d78c050e4b891079b5f3). Its .NET 8 suite retained all 75 baseline test cases and added 84 for P-521 and four for compatibility. All 163 passed locally and [on Linux](https://github.com/Kukks/NBullet/actions/runs/52727815706). That CI run used a follow-up commit with only workflow and README changes.

The Windows x64 native executable passed all ten serialization and transport checks. Publishing reported IL2104 warnings from NBitcoin and Newtonsoft.Json and IL4000 on the Electrum reflection feature guard. A fully trimmed loopback client also reported IL4000. It handled the standard requests and a custom parameter supplied as a `JsonElement`. For custom objects, pass `JsonElement` when JSON reflection is disabled. The smoke tests exercise selected paths. They cannot establish that every dependency supports trimming. Electrum was exercised with a local protocol simulator. The payment and mixing runs used regtest only.
