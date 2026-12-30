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

## One recorded round

The [interactive replay](https://kukks.github.io/Kompaktor/#round) uses three disposable wallets connected to one local coordinator. Each contributed two confirmed coins totaling 2,000,000 sats. The test read the broadcast transaction back from Bitcoin Core and checked the payment records across all three wallets.

| Transaction accounting | Sats |
| --- | ---: |
| Six inputs | 6,000,000 |
| First wallet output | 1,874,660 |
| Middle wallet output | 2,023,598 |
| Third wallet output | 2,069,574 |
| Standard payment output | 31,000 |
| Total of four outputs | 5,998,832 |
| Mining fee | 1,168 |

The middle wallet received 125,000 sats and sent 70,000 sats interactively. Both payments completed in this transaction. Taking the smaller total gives an estimated **70,000 sats of cut-through**. They settle within the wallet outputs, so adding them again to the output volume would double count value. The separate standard payment does not enter this estimate.

The same wallet went from two coins to one, so **one coin was consolidated**. Its displayed raw anonymity score of six is a wallet heuristic. There were three participating wallets. The animated paths are illustrative. See [the aggregation logic](../Kompaktor.Web/WalletFlow.cs) and [fixture](../Kompaktor.Tests/E2E/WalletFlowTests.cs).

## Recorded local results

The final Release run used the .NET 10.0.405 SDK and Bitcoin Core 27.1 in regtest mode. All 848 Kompaktor tests passed. The previous 847 cases remained in the run and the new case covered custom Electrum parameters. The separate unit-test job passed 828 cases, all included in the full total.

A Windows build of the web dashboard was also exercised with a disposable wallet. A 2,275,000-sat deposit funded a 245,500-sat standard transfer. The 286-sat fee matched the preview. The wallet had 2,029,214 sats in change, then 2,028,874 sats after a two-input consolidation. The balance persisted across restart. This is separate from the three-wallet replay above.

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

The NBullet pin is [`e779b42`](https://github.com/Kukks/NBullet/commit/e779b42d266719965a28d78c050e4b891079b5f3). Its .NET 8 suite retained all 75 baseline test cases and added 84 for P-521 and four for compatibility. All 163 passed locally and [on Linux](https://github.com/Kukks/NBullet/actions/runs/52727815706). That CI run used a follow-up commit with only workflow and README changes.

The Windows x64 native executable passed all ten serialization and transport checks. Publishing still reported IL2104 warnings from NBitcoin and Newtonsoft.Json. The smoke tests exercise selected paths. They cannot establish that every dependency supports trimming. Electrum was exercised with a local protocol simulator. The payment and mixing runs used regtest only.
