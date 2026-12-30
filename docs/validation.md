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

The [round explorer](https://kukks.github.io/Kompaktor/#round) replays three confirmed Bitcoin transactions from four disposable wallets and one local coordinator. Three wallets participated in each CoinJoin. We read the signed transactions and their previous outputs from Bitcoin Core to check the totals.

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

## Recorded local results

The [first Linux CI run](https://github.com/Kukks/Kompaktor/actions/runs/52739047644) passed all 848 tests, including the 828 cases in the unit-test job. The Windows Release run passed the same 848 tests and the new round-connection test (849 total, zero skipped) with .NET SDK 10.0.405 and Bitcoin Core 27.1 in regtest mode.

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

Run the published executable under `Kompaktor.AotTest/bin/Release/net10.0/<rid>/publish/`. Publishing alone does not run the checks. The NBullet test project also needs the .NET 8 runtime.

```sh
dotnet test lib/NBullet/NBullet.Tests/NBullet.Tests.csproj --configuration Release
```

To verify the published replay totals and all five spending links with Node.js, run `node --test Kompaktor.Tests/SiteFlow.test.mjs` from the repository root.

The NBullet pin is [`e779b42`](https://github.com/Kukks/NBullet/commit/e779b42d266719965a28d78c050e4b891079b5f3). Its .NET 8 suite retained all 75 baseline test cases and added 84 for P-521 and four for compatibility. All 163 passed locally and [on Linux](https://github.com/Kukks/NBullet/actions/runs/52727815706). That CI run used a follow-up commit with only workflow and README changes.

The Windows x64 native executable passed all ten serialization and transport checks. Publishing still reported IL2104 warnings from NBitcoin and Newtonsoft.Json. The smoke tests exercise selected paths. They cannot establish that every dependency supports trimming. Electrum was exercised with a local protocol simulator. The payment and mixing runs used regtest only.
