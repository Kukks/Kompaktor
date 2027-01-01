# Kompaktor

[CoinJoin in motion](https://kukks.github.io/Kompaktor/) · [Compare business fees](https://kukks.github.io/Kompaktor/#round) · [Run locally](#getting-started) · [Validation notes](docs/validation.md)

Kompaktor is an experimental Bitcoin wallet and CoinJoin coordinator. Wallets use [WabiSabi](https://eprint.iacr.org/2021/206) credentials to register outputs, combine coins and make payments in a shared transaction. Try it with disposable coins on regtest.

This branch uses [NBullet at `e779b42`](https://github.com/Kukks/NBullet/tree/e779b42d266719965a28d78c050e4b891079b5f3) through NWabiSabi for Bulletproofs++ range proofs. Kompaktor uses secp256k1. NBullet also offers P-521 as a separate library adapter.

## How It Works

Kompaktor uses WabiSabi's keyed-verification anonymous credentials so wallets can register outputs separately from inputs. Transaction amounts, timing and wallet behavior still matter for privacy. The round proceeds through four phases.

```
InputRegistration → OutputRegistration → Signing → Broadcasting
```

1. **Input Registration** — Participants register their UTXOs with the coordinator, proving ownership via BIP-322 signatures. The coordinator issues anonymous credentials representing the input value.

2. **Output Registration** — Participants use their anonymous credentials to register outputs. Interactive payments can transfer credential value between participants before they register outputs.

3. **Signing** — Each participant signs the jointly constructed transaction. Before signing, clients verify fee transparency (detecting coordinator surplus extraction) and optionally verify other participants' UTXOs via full-node lookups. A "ready to sign" mechanism ensures all participants have completed output registration before signing begins.

4. **Broadcasting** — Once all signatures are collected, the coordinator broadcasts the final transaction to the Bitcoin network.

### Interactive Payments

With a Kompaktor payment link, sender and receiver participate in the same round. The sender transfers credential value to the receiver in a six-message exchange (P1–P6). The receiver can use it in the round. For a plain Bitcoin address, queue a standard CoinJoin payment. See [Queueing payments](#queueing-payments).

### Security & Privacy Hardening

Kompaktor includes multiple layers of defense against malicious coordinators and passive analysis:

| Feature | Protection |
|---------|-----------|
| **Deterministic round IDs** | Round parameters are hashed to produce IDs — any parameter change is detectable |
| **Input script type validation** | Enforces P2TR/P2WPKH inputs; warns when no Taproot inputs are present (BIP-341 scriptPubKey commitment) |
| **Equivocation detection** | Clients verify round parameters over a separate circuit, detecting coordinator parameter-serving attacks |
| **Coordinator transcript signatures** | BIP-340 Schnorr signatures over round event transcripts provide non-repudiable equivocation proof |
| **Fee transparency audit** | Clients verify fee breakdown before signing — detects coordinator fee extraction attacks |
| **Fresh addresses after failure** | Output scripts disclosed during failed rounds are marked as exposed and never reused |
| **Input cluster memory** | `RoundHistoryTracker` uses union-find connected components to prevent cross-round intersection attacks. `PersistentRoundHistoryTracker` persists this to the wallet DB so protection survives restarts. |
| **Trait failure isolation** | Behavior trait exceptions are caught and logged individually — one failing trait cannot crash an entire coinjoin round |
| **Cancellable wallet operations** | All `IKompaktorWalletInterface` methods accept `CancellationToken`, preventing slow blockchain queries from stalling rounds |
| **Coin selection shuffle** | Fisher-Yates shuffle of coin candidates prevents deterministic selection profiling |
| **UTXO verification** | Clients with full-node access verify other participants' inputs exist in the UTXO set |
| **Timing randomization** | Pre-registration delays and randomized task scheduling prevent client fingerprinting |
| **Tor stream isolation** | `TorCircuitFactory` routes each identity through a separate Tor circuit via SOCKS5 credential-based stream isolation |
| **NativeAOT compatibility** | Full ahead-of-time compilation support for deployment without .NET runtime |

### Credential System

The client and coordinator use the pinned NWabiSabi and NBullet sources under `lib/`. With `Kompaktor:UseBulletproofs` enabled, HTTP credential requests carry the serialized proofs in `BulletproofRangeProofs`. Upgrade both peers together. Older HTTP clients omit that field. Set `Kompaktor:UseBulletproofs` to `false` on the coordinator to create rounds using the legacy proof format.

Kompaktor uses NBullet's secp256k1 adapter. NBullet also offers P-521 in its Bouncy Castle adapter for independent applications. Bitcoin keys, commitments and Kompaktor credentials remain on secp256k1.

WabiSabi credentials use a 2-in-2-out issuance model: each reissuance takes exactly 2 credential inputs and produces exactly 2 credential outputs. The `DependencyGraph2` preprocessor builds a binary merge tree to efficiently combine credentials from multiple inputs down to the exact output denominations needed, achieving O(n log n) reissuance operations.

## Architecture

```
Kompaktor.sln
├── Kompaktor/              # Core library — protocol logic, models, behaviors
│   ├── Behaviors/          # Pluggable client behavior traits
│   │   ├── InteractivePayments/  # Interactive payment sender/receiver flows
│   │   ├── SelfSendChangeBehaviorTrait.cs
│   │   ├── ConsolidationBehaviorTrait.cs
│   │   ├── StaticPaymentBehaviorTrait.cs
│   │   └── PrivacyAwareCoinSelectionTrait.cs
│   ├── Contracts/          # Interfaces (IKompaktorRoundApi, ICircuit, IKompaktorWalletInterface)
│   ├── Credentials/        # Credential types and reissuance requests
│   ├── Errors/             # Structured error types (KompaktorProtocolException)
│   ├── JsonConverters/     # Custom serializers for GroupElement, Scalar, OutPoint, Money
│   ├── Mapper/             # BlindedCredential, key types
│   ├── Models/             # Round events, configuration, request/response types
│   ├── Prison/             # Abuse prevention — ban system for misbehaving participants
│   └── Utils/              # DependencyGraph2, RetryHelper, TaskScheduler, RoundHistoryTracker
├── Kompaktor.Server/       # ASP.NET Core coordinator server
│   ├── Program.cs          # Server entry point with DI configuration
│   ├── KompaktorEndpoints.cs    # Minimal API route mappings
│   └── KompaktorRoundManager.cs # Multi-round lifecycle management
├── Kompaktor.Blockchain/   # Blockchain abstraction layer
│   ├── IBlockchainBackend.cs           # Interface replacing direct RPCClient usage
│   ├── BitcoinCoreBackend.cs           # RPCClient adapter for Bitcoin Core
│   ├── ElectrumClient.cs              # Stratum JSON-RPC over TCP/SSL
│   ├── ElectrumBackend.cs             # IBlockchainBackend via Electrum protocol
│   └── MultiServerBackend.cs         # Split-server routing across multiple Electrum servers
├── Kompaktor.Wallet/       # HD wallet library with EF Core persistence
│   ├── KompaktorHdWallet.cs           # IKompaktorWalletInterface with BIP-39/84/86
│   ├── MnemonicEncryption.cs          # AES-256-GCM mnemonic encryption
│   ├── WalletSyncService.cs           # UTXO sync engine with blockchain monitoring
│   ├── WalletPaymentManager.cs        # IOutbound/InboundPaymentManager with DB persistence
│   ├── CoinJoinRecorder.cs            # Persists completed/failed rounds to wallet DB
│   ├── PersistentRoundHistoryTracker.cs # DB-backed intersection attack tracking
│   └── Data/                          # EF Core entities and WalletDbContext
├── Kompaktor.Wallet.Sample/ # Console app: coordinator + client in one process
├── Kompaktor.Scoring/      # Anonymity scoring, label clustering, coin selection
│   ├── AnonymityScorer.cs              # Per-UTXO anonymity score calculator
│   ├── LabelClusterAnalyzer.cs         # Label propagation and cluster detection
│   ├── CoinSelectionAdvisor.cs         # Privacy-aware coin selection
│   ├── WalletCoinSelector.cs          # Bridges wallet DB with scorer for UTXO queries
│   ├── ScoringWalletAdapter.cs        # IKompaktorWalletInterface decorator for auto-mixing
│   ├── WalletTransactionBuilder.cs    # Privacy-aware spending transaction planner
│   └── CredentialFlowTracker.cs       # Credential lifecycle flow analysis
├── Kompaktor.Client/       # HTTP client for remote coordinator communication
│   ├── KompaktorCoordinatorClient.cs   # High-level entry point: round discovery, status, factory creation
│   ├── HttpKompaktorRoundApi.cs        # IKompaktorRoundApi over HTTP with event polling
│   ├── HttpKompaktorRoundApiFactory.cs # Factory with per-identity circuit isolation
│   ├── RemoteKompaktorRound.cs        # Event-polling round state with exponential backoff
│   └── KompaktorService.cs           # High-level orchestrator for continuous coinjoin participation
├── Kompaktor.Web/          # Combined coordinator + wallet dashboard
│   ├── Program.cs                     # ASP.NET Core host with coordinator, dashboard, coin control, mixing, send, and address book APIs
│   ├── DashboardEventBus.cs           # SSE broadcast bus for real-time dashboard updates
│   ├── MixingManager.cs               # Auto-mixing lifecycle with Tor stream isolation, configurable coordinator URL, and active outpoint tracking
│   ├── WalletSyncBackgroundService.cs # Background UTXO sync + real-time blockchain monitoring
│   └── wwwroot/                       # Wallet dashboard, styles and artwork
└── Kompaktor.Tests/        # Integration tests against regtest bitcoind
```

## Key Components

### `KompaktorRoundOperator`

The coordinator. Manages the round state machine, validates inputs/outputs, issues and verifies WabiSabi credentials, constructs the final transaction, and handles phase timeouts. Extends `KompaktorRound` with full coordinator logic.

### `KompaktorRoundClient`

The participant. Manages credential lifecycle — acquiring credentials via input registration, reissuing through the DependencyGraph2 merge tree, registering outputs, draining leftover credentials, and signing. Orchestrates behavior traits for payments, change, and consolidation.

### `KompaktorRound`

Shared round state (events, inputs, outputs, status) with thread-safe caching. Events are enqueued under a semaphore to prevent TOCTOU races. Derived properties (`Status`, `Inputs`, `Outputs`, `SignatureCount`) are cached and invalidated per event type.

### Behavior Traits

Pluggable client behaviors that compose to define what a participant does in a round:

| Trait | Purpose |
|-------|---------|
| `SelfSendChangeBehaviorTrait` | Registers a change output after all planned outputs are placed. Uses a kill switch to prevent signing until change is registered. |
| `StaticPaymentBehaviorTrait` | Registers predetermined payment outputs. |
| `ConsolidationBehaviorTrait` | Consolidates multiple small UTXOs into fewer larger ones. |
| `InteractivePaymentSenderBehaviorTrait` | Sends payments within the coinjoin round via the P1-P6 interactive protocol. |
| `InteractivePaymentReceiverBehaviorTrait` | Receives interactive payments — waits until output registration is complete before signaling readiness. |
| `PrivacyAwareCoinSelectionTrait` | Prioritizes low-anonymity-score coins for coinjoin, ensuring coins that need mixing are selected first. Takes a `Func<OutPoint, double?>` score lookup to stay decoupled from the scoring library. |

### `IBlockchainBackend`

The coordinator can check individual outpoints with Bitcoin Core on any supported network. The wallet needs an address index on mainnet and testnet. Use `ElectrumBackend` or `MultiServerBackend` there. On regtest, `BitcoinCoreBackend` can also find wallet coins directly. See [wallet sync](#wallet-sync) for configuration.

### `KompaktorHdWallet`

HD wallet implementing `IKompaktorWalletInterface` with BIP-39 mnemonic generation, BIP-84 (P2WPKH) and BIP-86 (P2TR) key derivation, AES-256-GCM mnemonic encryption at rest, and EF Core/SQLite persistence for addresses, UTXOs, transactions, and coinjoin history. Gap limit of 20 addresses per chain with automatic exposed-address tracking for failed rounds. Stores account extended public keys (xpub) to enable **watch-only gap limit auto-extension** — when fresh addresses are exhausted, new addresses are derived from the xpub without requiring the master private key. This ensures the wallet never runs out of addresses during heavy usage (mixing, payments, or transactions).

### `CoinJoinRecorder`

Persists completed and failed coinjoin rounds to the wallet database. For completed rounds, creates `TransactionEntity`, `CoinJoinRecordEntity`, and `CoinJoinParticipationEntity` records linking our input and output UTXOs. Marks input UTXOs as spent and creates new output UTXOs. For failed rounds, records the attempt for intersection attack analysis. The `KompaktorRoundResult` from `KompaktorService` carries all required data (`Transaction`, `OurInputOutpoints`, `OurOutputScripts`) for direct feeding into the recorder.

### `AnonymityScorer`

Per-UTXO anonymity scoring engine. Computes raw anonymity set from coinjoin participant counts with multiplicative composition across rounds. Applies penalties for amount distinguishability (unique/rare output values), label clustering (known external sources like exchanges), and address reuse. Paired with `LabelClusterAnalyzer` (union-find label propagation), `CoinSelectionAdvisor` (privacy-first, fee-saver, and consolidation strategies with cluster mixing warnings), `WalletCoinSelector` (bridges wallet DB with scorer for scored UTXO queries and privacy health summaries), and `ScoringWalletAdapter` (decorator that wraps `IKompaktorWalletInterface` to return only coins needing more mixing — creates the auto-mixing feedback loop).

### `MultiServerBackend`

Split-server Electrum routing for wallet address privacy. Distributes address subscriptions across multiple independent Electrum servers so no single server sees all wallet addresses. Script-linked operations (subscribe, UTXO queries) are pinned to their assigned server via routing groups. Non-address operations (tx lookup, fee estimation) are load-balanced. Broadcasts go to all servers for redundancy and to prevent timing analysis.

### `CredentialFlowTracker`

Analyzes WabiSabi credential lifecycle events (Acquired → Reissued → Spent) to produce per-payment flow summaries. Walks the credential event DAG from root to leaf, calculating input/output amounts, change, fees, reissuance steps, and merge tree depth. Paired with `CredentialEventEntity` for EF Core persistence.

### `DependencyGraph2`

Binary merge tree for credential reissuance. Given N input credentials and M desired outputs, it builds a DAG of reissuance operations that efficiently combines and splits credential values. Nodes execute concurrently via `Task.Run` with `Interlocked` tracking of in-flight operations.

### `RoundHistoryTracker` / `PersistentRoundHistoryTracker`

Client-side defense against intersection attacks. Tracks which inputs were co-registered in failed rounds and builds connected components using union-find. When selecting coins for a new round, it ensures at most one coin per previously-observed cluster is registered, limiting the information a malicious coordinator can learn by deliberately failing rounds. The `PersistentRoundHistoryTracker` extends this to the wallet database so cluster memory survives service restarts — without persistence, an attacker can simply wait for a restart to reset the protection.

### `KompaktorPrison`

Abuse prevention system. Bans misbehaving coins (failed to sign, double-spend attempts, failed verification) with configurable durations and exponential penalty escalation for repeat offenders. Thread-safe via `ConcurrentDictionary`.

### `ICircuit` / `ICircuitFactory`

Network identity isolation abstraction. `TorCircuitFactory` routes each identity through a separate Tor circuit via SOCKS5 credential-based stream isolation, preventing the coordinator or network observers from linking a participant's input registration to their output registration. `DefaultCircuitFactory` provides a no-op implementation for development/testing.

### `Kompaktor.Web`

The web host runs the coordinator and wallet together. The dashboard has six views and switches between a top navigation bar and a bottom bar on narrow screens.

- **Wallet** shows pending and confirmed balances, auto-mix and transaction history. The signed net amount counts the wallet's outputs minus its inputs, including fees. Select **Details** for the full transaction ID and the inputs and outputs belonging to this wallet.
- **Transfer** creates receive addresses, QR codes and payment links. Review the recipient, amount, fee and selected coins before signing or exporting a PSBT.
- **Payments** queues standard CoinJoin outputs or interactive requests, previews batches and tracks payment status.
- **Coins** shows privacy scores and coin controls. You can label, freeze or select individual coins.
- **CoinJoins** shows active rounds, completed rounds and mixing progress.
- **Settings** groups wallet sync, recovery, mixing and other tools.

Server-sent events update the dashboard. If the event stream drops, polling keeps the views current while the browser reconnects.

#### Reading the flow

The animation uses the wallet’s own records and current round status. A connection requires the same wallet coin to appear as a recorded output and later as an input to its spending transaction. Equal amounts alone never create a link. Round numbers are local to the wallet. Step backward or forward through rounds, pause the animation, drag to stir it or expand it. Motion follows the device’s reduced-motion preference. The readings keep updating while the animation is paused.

| View | What it measures |
|---|---|
| Coins | Each coin’s value contributes to the current. Color indicates the estimated raw anonymity set. Use the arrows to inspect a coin. A score does not establish how many independent people participated. |
| Mixing | Violet streams represent Bitcoin inputs and mint streams represent outputs, grouped into at most 12 streams per side. Inspect a live transaction or step through the 50 most recent wallet rounds. Select a connected amount to go to the round that created or spent those coins. |
| Activity | All outputs of completed rounds you participated in, grouped into 24 rolling hourly intervals. Throughput covers the last 60 minutes. |
| Cut-through | For each completed transaction, take the smaller of this wallet’s incoming and outgoing interactive payment totals. Add those amounts across rounds. This estimates value passed through without tracing individual sats. |
| Consolidation | Count the reduction in wallet-owned coins in each round with fewer outputs than inputs. Multiple registrations combined into one output count as one coin. |

For example, receiving 125,000 sats and sending 70,000 sats in the same round contributes 70,000 sats to cut-through. If those payments complete in different rounds, they contribute zero.

#### Queueing payments

- A Bitcoin address or ordinary Bitcoin payment URI creates a **standard CoinJoin payment**. The recipient can be offline.
- **Request a payment** generates a one-time Kompaktor link and QR code. Paste the link into **Send in a round** for an interactive payment. The link supplies the amount and the recipient’s public key. Both wallets must join the same round. The sender can explicitly allow a standard output if the recipient does not acknowledge the request in time. This can happen even if that wallet is online.
- Queued payments are processed while auto-mix runs. **Consolidator** leaves them waiting. In **Settings → Mixing**, save the **Payments** profile and start or restart auto-mix. The legacy `selfSendDelaySeconds` setting has no effect on change timing.
- **Queue several payments** accepts one link or one `address,amount_sats,optional label` per line. Review the mode and amount of each row. A rejected batch leaves the queue unchanged.

For `POST /api/payments/send` and each item in `POST /api/payments/batch-send`, `interactive` defaults to `false`. Set it to `true` only with the recipient’s 64-character hexadecimal `kompaktorPubKey` from the link’s `kompaktor` parameter. Existing queue entries retain their original modes and keys.

**Upgrading an older wallet** — Older interactive links could include the private request key. Discard those links and create fresh requests. Check the original payment status before arranging a replacement to avoid paying twice.

### Error Handling

`KompaktorProtocolException` with `KompaktorProtocolErrorCode` enum provides structured error types across all protocol operations. `OperationResult<T>` offers a non-throwing alternative for operations where failure is expected.

## Configuration

### Coordinator Options (`KompaktorCoordinatorOptions`)

| Option | Default | Description |
|--------|---------|-------------|
| `FeeRate` | 2 sat/vB | Transaction fee rate |
| `InputTimeout` | 60s | Input registration phase duration |
| `OutputTimeout` | 60s | Output registration phase duration |
| `SigningTimeout` | 60s | Signing phase duration |
| `MinInputCount` / `MaxInputCount` | 1 / 1000 | Input count bounds |
| `MinInputAmount` / `MaxInputAmount` | 10,000 sats / 100 BTC | Input value bounds |
| `MinOutputAmount` / `MaxOutputAmount` | 10,000 sats / 100 BTC | Output value bounds |
| `MaxCredentialValue` | ~43 BTC | Maximum WabiSabi credential value |
| `CredentialCount` | 2 | Credentials per issuance step (k in WabiSabi paper) |
| `UseBulletproofs` | true | Use NWabiSabi’s Bulletproofs++ implementation with NBullet for range proofs |
| `AllowP2wpkh` / `AllowP2tr` | true | Allowed input/output script types |
| `InputRegistrationSoftTimeout` | null | Optional early transition when minimum inputs met |
| `CoordinatorSigningKeyHex` | null | Persistent BIP-340 signing key for transcript signatures |
| `MaxConcurrentRounds` | 10 | Concurrent round limit |

### Service Options (`KompaktorServiceOptions`)

| Option | Default | Description |
|--------|---------|-------------|
| `CoordinatorUri` | required | Coordinator server URI (supports Tor onion) |
| `Network` | required | Bitcoin network (Main, TestNet, RegTest) |
| `CircuitFactory` | null | Tor circuit factory for stream isolation |
| `RoundDiscoveryInterval` | 10s | Coordinator polling interval when idle |
| `EventPollInterval` | 1s | Round event polling during participation |
| `RoundCooldown` | 5s | Anti-fingerprinting delay between rounds |
| `MaxConsecutiveFailures` | 5 | Protocol failures before pause (network errors excluded) |
| `FailurePauseDuration` | 5m | Pause after max consecutive failures |

### Client Options (`KompaktorClientOptions`)

| Option | Default | Description |
|--------|---------|-------------|
| `MaxCoinsPerRound` | 10 | Maximum coins to register per round |
| `AutoConsolidate` | true | Automatically consolidate small UTXOs |
| `ConsolidationThreshold` | 3 | Minimum coins to trigger consolidation |
| `MaxConcurrentInteractiveFlows` | 50 | Concurrent interactive payment limit |
| `ApiCallTimeout` | 30s | Per-request timeout |
| `MaxRetries` | 3 | Retry attempts for transient failures |

### Prison Options (`PrisonOptions`)

| Offense | Default Ban | Description |
|---------|------------|-------------|
| `FailedToSign` | 1 hour | Disrupted round by not signing |
| `FailedToVerify` | 24 hours | Failed ownership proof |
| `DoubleSpend` | 7 days | Registered coin in multiple rounds |
| `RepeatedFailure` | 30 minutes | Repeated registration failures |
| Penalty factor | 2x | Multiplier per repeat offense |
| Max ban | 30 days | Ban duration cap |

## Coordinator Server API

The `Kompaktor.Server` project exposes the coordinator as an HTTP API using ASP.NET Core Minimal APIs:

```
POST /api/round/{roundId}/pre-register-input         # Get a fee quote for input registration
POST /api/round/{roundId}/register-input              # Register a UTXO with ownership proof
POST /api/round/{roundId}/reissue-credentials         # Reissue WabiSabi credentials
POST /api/round/{roundId}/register-output             # Register an output using credentials
POST /api/round/{roundId}/sign                        # Submit a signature
POST /api/round/{roundId}/ready-to-sign               # Signal ready to sign
POST /api/round/{roundId}/send-message                # Send peer-to-peer message
POST /api/round/{roundId}/batch-pre-register-input    # Batch: multiple input quotes in one call
POST /api/round/{roundId}/batch-register-input        # Batch: multiple input registrations
POST /api/round/{roundId}/batch-sign                  # Batch: multiple signatures in one call
POST /api/round/{roundId}/batch-ready-to-sign         # Batch: signal readiness for multiple inputs
GET  /api/rounds                                      # List active rounds
GET  /api/round/{roundId}/info                        # Get round parameters
GET  /api/round/{roundId}/status                      # Get round status with event stream
GET  /health                                          # Coordinator health check
GET  /openapi/v1.json                                 # OpenAPI specification
```

Batch endpoints return per-item results (success/failure) so partial failures don't reject the entire batch. The client uses batch signing and batch ready-to-sign internally — batch input registration is available for consolidation scenarios but the default client uses per-coin circuits for privacy.

### Server Configuration

The coordinator reads configuration from `appsettings.json`, environment variables, or CLI args:

```json
{
  "Bitcoin": {
    "Network": "regtest",
    "RpcUri": "http://localhost:53782",
    "RpcUser": "ceiwHEbqWI83",
    "RpcPassword": "DwubwWsoo3"
  },
  "Kompaktor": {
    "CoordinatorSigningKeyHex": "...",
    "MinInputCount": 2,
    "FeeRate": 2
  }
}
```

**Production checklist:**
- Set `Bitcoin:Network` to `main` or `testnet` (defaults to `regtest`)
- Configure a persistent `CoordinatorSigningKeyHex` for transcript signature continuity
- Place behind a reverse proxy with TLS termination
- HTTP rate limiting is enabled by default (200 req/min protocol, 60 req/min discovery per IP)

### Client Integration

**Recommended: KompaktorService** — manages continuous coinjoin participation automatically:

```csharp
// 1. Setup privacy-aware wallet adapter (only sends low-anon coins to coinjoin)
var coinSelector = new WalletCoinSelector(db);
var scoringWallet = new ScoringWalletAdapter(wallet, coinSelector, wallet.WalletId);

// 2. Configure service with Tor privacy
var service = new KompaktorService(
    new KompaktorServiceOptions
    {
        CoordinatorUri = new Uri("http://coordinator.onion"),
        Network = Network.Main,
        CircuitFactory = new TorCircuitFactory(new TorOptions { SocksPort = 9050 }),
        Random = SecureRandom.Instance
    },
    scoringWallet, logger);  // Uses scoring adapter instead of raw wallet

// 3. Configure behavior traits (created fresh per round)
service.BehaviorFactory = (round, factory) =>
[
    new ConsolidationBehaviorTrait(10),
    new PrivacyAwareCoinSelectionTrait(outpoint => scorer.GetScore(outpoint)),
    new SelfSendChangeBehaviorTrait(wallet.GetChangeScript, TimeSpan.FromSeconds(30))
];

// 4. Optionally filter rounds by parameters
service.RoundFilter = info => info.FeeRateSatPerK <= 50_000; // Max 50 sat/vB

// 5. Wire CoinJoinRecorder for the full feedback loop
var recorder = new CoinJoinRecorder(db, wallet.WalletId);
service.RoundCompleted += async result =>
{
    if (result.Success && result.Transaction is not null)
        await recorder.RecordRoundAsync(result.RoundId, result.Transaction,
            result.OurInputOutpoints!, result.OurOutputScripts!,
            result.TotalParticipantInputs);
    else if (!result.Success && result.OurInputOutpoints is not null)
        await recorder.RecordFailedRoundAsync(result.RoundId, result.OurInputOutpoints);
};

// 6. Start continuous participation (runs until cancelled)
await service.StartAsync(cts.Token);
// Service auto-discovers rounds, joins, handles failures, and rejoins
// Scoring adapter ensures only low-privacy coins are selected
// Recorder persists results → scorer reflects new anonymity → feedback loop
```

**Advanced: Manual round participation** for fine-grained control:

```csharp
var tor = new TorCircuitFactory(new TorOptions { SocksPort = 9050 });
var coordinator = new KompaktorCoordinatorClient(
    new Uri("http://coordinator.onion"), tor, logger);

var rounds = await coordinator.GetActiveRoundsAsync();
var info = await coordinator.GetRoundInfoAsync(rounds[0]);
var factory = coordinator.CreateRoundApiFactory(rounds[0]);
var api = (HttpKompaktorRoundApi)factory.Create();
var round = new RemoteKompaktorRound(api, logger: logger);
await round.StartPollingAsync(cts.Token);

var client = new KompaktorRoundClient(
    SecureRandom.Instance, network, round, factory,
    behaviorTraits, wallet, logger);
await client.PhasesTask;
```

## Prerequisites

- [.NET 10 SDK](https://dotnet.microsoft.com/download)
- [Docker](https://www.docker.com/) (for running regtest bitcoind in tests)

## Getting Started

### 1. Clone and Build

```bash
git clone --recurse-submodules https://github.com/Kukks/Kompaktor.git
cd Kompaktor
dotnet build Kompaktor.sln
```

For an existing checkout, run `git submodule update --init --recursive` before building. Use the recorded commits. Adding `--remote` follows the upstream branches and can select a different NBullet version.

### 2. Start Regtest Bitcoin Node

Run the test project’s Compose file from the repository root. It binds Bitcoin Core RPC to `127.0.0.1:53782`. If your local regtest node already uses that port and matches the project configuration, keep it running and skip this step.

```bash
docker compose -f Kompaktor.Tests/docker-compose.yml up -d bitcoind
docker compose -f Kompaktor.Tests/docker-compose.yml exec bitcoind bitcoin-cli -datadir=/data -regtest -rpcport=43782 -rpcwait getblockchaininfo
```

Check that `chain` is `regtest`. The tests use Core’s unnamed wallet for mining. For a fresh node with no wallet, create it once. Core can then reload it on startup.

```bash
docker compose -f Kompaktor.Tests/docker-compose.yml exec bitcoind bitcoin-cli -datadir=/data -regtest -rpcport=43782 -named createwallet wallet_name= load_on_startup=true
```

Keep these development RPC settings on an isolated machine. Use only disposable test wallets.

### 3. Run Tests

```bash
dotnet test Kompaktor.Tests/Kompaktor.Tests.csproj -c Release
```

The suite covers
- Round lifecycle (input registration, output registration, signing, broadcasting)
- Multi-participant coinjoins (up to 100 participants)
- Interactive payments between participants during rounds
- Interactive payments at scale, including batched receivers
- HTTP and WebSocket rounds in both proof modes, checked against regtest
- Wallet sync for pending receipts, confirmations and spends
- Credential reissuance via DependencyGraph2
- Edge cases (double registration, wrong phase, insufficient funds)
- Equivocation detection across round parameter fields and credential issuers
- BIP-340 transcript signature creation, verification, and tamper detection
- Fee transparency audit with surplus detection and dust thresholds
- Input cluster memory with union-find connected components
- Coin selection Fisher-Yates shuffle distribution and determinism
- P2TR/P2WPKH input script type validation
- Timing randomization delay formulas and bounds
- UTXO verification interface for fabricated input detection
- Fresh address tracking after failed rounds
- Deterministic round ID hashing with all parameter coverage
- EF Core wallet database model with unique UTXO constraints and coinjoin tracking
- AES-256-GCM mnemonic encryption round-trip and wrong-passphrase rejection
- HD wallet key derivation (BIP-84/86), address generation, coin queries
- Electrum Stratum JSON-RPC framing, request correlation, and notification dispatch
- Anonymity scoring with multiplicative composition, amount penalties, and label penalties
- Label cluster analysis with union-find grouping and external source detection
- Remote round poll resilience with exponential backoff and failure tracking
- Wallet sync service balance calculation with confirmed/unconfirmed separation
- Privacy-aware coin selection with cluster mixing warnings
- CoinJoinRecorder round persistence with UTXO creation and spend tracking
- WalletCoinSelector scored UTXO queries with privacy summary generation
- ScoringWalletAdapter auto-mixing threshold filtering
- WalletTransactionBuilder privacy-aware spending with strategy selection
- Coin control: frozen UTXO exclusion from selection, candidates, summaries, and spend
- Coin control: includeFrozen option for dashboard display queries
- Post-mix spending warnings: wide anonymity spread, same-coinjoin output linking, unmixed coin advisory
- Wallet restore from mnemonic with deterministic address verification
- Mnemonic export with passphrase validation
- Multi-server Electrum routing with round-robin assignment and script pinning
- Credential lifecycle flow analysis with merge tree depth and fee calculation
- WalletPaymentManager: outbound/inbound creation, interactive key generation, commitment lifecycle, cancellation, wallet isolation, protocol type mapping, expiry, auto-cancellation, retry count tracking, xpub-based address auto-extension
- KompaktorHdWallet: xpub storage and derivation, watch-only gap extension, address pool health monitoring

### 4. Run the Coordinator Server

```bash
cd Kompaktor.Server
dotnet run
```

The server starts on the default ASP.NET Core port and creates an initial round on startup. Configure via `appsettings.json`:

```json
{
  "Kompaktor": {
    "FeeRate": 2,
    "InputTimeout": "00:01:00",
    "OutputTimeout": "00:01:00",
    "SigningTimeout": "00:01:00"
  },
  "Bitcoin": {
    "RpcUri": "http://localhost:53782",
    "RpcUser": "ceiwHEbqWI83",
    "RpcPassword": "DwubwWsoo3"
  }
}
```

### 5. Run the dashboard locally

With the regtest node running, start the demo from the repository root. This profile runs the dashboard and a coordinator on loopback and uses `Kompaktor.Web/demo-wallet.db`.

```bash
dotnet run --project Kompaktor.Web --launch-profile LocalDemo
```

For explicit ports and a different database, the equivalent command is below. If you have been using `regtest.db`, keep its path to reopen that wallet.

```bash
dotnet run --project Kompaktor.Web --no-launch-profile -- --urls http://127.0.0.1:58794 --Bitcoin:Network regtest --Wallet:Path ./regtest.db --Kompaktor:MinInputCount 2 --Kompaktor:InputRegistrationSoftTimeout 00:00:08
```

Open [the local dashboard](http://127.0.0.1:58794) and check the **RegTest** network label before creating a disposable wallet. Use a separate database path for each network. Keep the dashboard on a trusted local machine.

1. Create a wallet and verify its recovery words. Never reuse a funded wallet or its backup for testing.
2. Select **Receive**, copy a regtest address and fund it from a regtest miner. Mine a block to confirm the deposit. **Settings → Resync Now** requests an immediate refresh.
3. For an ordinary payment, select **Send**, enter a regtest destination or paste a payment link, then review the amount and fee before signing.
4. For a local round, provide at least two eligible confirmed coins and select **Set up auto-mix**. Follow the round in **CoinJoins** and stop auto-mix when finished. Two coins from one wallet exercise the round without demonstrating privacy between independent users.
5. For interactive regtest payments, run separate wallets with distinct database paths and loopback ports. Use the same coordinator URL and the **Payments** profile on each wallet. See [Queueing payments](#queueing-payments).

#### Fund a new demo wallet

Check the chain and the unnamed mining wallet in [step 2](#2-start-regtest-bitcoin-node) first. On that local node, mine enough blocks for the first reward to mature. Replace `ADDRESS_A` and `ADDRESS_B` with two fresh addresses from **Receive** before running the send commands. These amounts are in BTC.

```bash
docker compose -f Kompaktor.Tests/docker-compose.yml exec bitcoind bitcoin-cli -datadir=/data -regtest -rpcport=43782 -rpcwallet= -generate 101
docker compose -f Kompaktor.Tests/docker-compose.yml exec bitcoind bitcoin-cli -datadir=/data -regtest -rpcport=43782 -rpcwallet= sendtoaddress ADDRESS_A 0.0125
docker compose -f Kompaktor.Tests/docker-compose.yml exec bitcoind bitcoin-cli -datadir=/data -regtest -rpcport=43782 -rpcwallet= sendtoaddress ADDRESS_B 0.01025
docker compose -f Kompaktor.Tests/docker-compose.yml exec bitcoind bitcoin-cli -datadir=/data -regtest -rpcport=43782 -rpcwallet= -generate 1
```

Choose **Settings → Resync Now**. A new wallet should show two confirmed coins totaling 2,275,000 sats before you spend or mix them.

### Wallet sync

| Configuration | Wallet | Coordinator |
|---|---|---|
| Regtest with Core | Scans the regtest UTXO set once per refresh and checks the mempool | Core |
| Mainnet or testnet with Core alone | Shows Electrum setup instructions. Wallet sync and auto-mix are unavailable. | Core |
| Electrum alone | Electrum subscriptions and periodic refresh | Electrum |
| Electrum and an explicit `Bitcoin:RpcUri` | Electrum subscriptions and periodic refresh | Core |

The dashboard refreshes wallet data on startup, at one-minute intervals and on request. Only regtest uses Core's full UTXO scan. `GET /api/wallet/sync-status` reports the last successful sync, current mode, any error and whether Electrum setup is required.

For example, set these environment variables for a testnet Electrum server. Replace the example hostname and port with your server's TLS endpoint. To keep the coordinator on Core, also supply `Bitcoin__RpcUri`, `Bitcoin__RpcUser` and `Bitcoin__RpcPassword` for the same network through your local configuration.

```text
Bitcoin__Network=testnet
Wallet__Path=./testnet.db
Electrum__Host=electrum.example.com
Electrum__Port=50002
Electrum__UseSsl=true
```

Restart the host after changing the configuration. For mainnet, set `Bitcoin__Network=mainnet` and use mainnet backends and a dedicated wallet database.

To distribute address lookups across multiple servers, configure the server list in `appsettings.json`.

```json
{
  "Electrum": {
    "Servers": [
      { "Name": "Server1", "Host": "electrum1.example.com", "Port": 50002, "UseSsl": true },
      { "Name": "Server2", "Host": "electrum2.example.com", "Port": 50002, "UseSsl": true }
    ],
    "RoutingStrategy": "RoundRobin"
  }
}
```

## Dependencies

| Package | Version | Purpose |
|---------|---------|---------|
| [NWabiSabi](https://github.com/Kukks/NWabiSabi) | Pinned submodule | Anonymous credentials |
| [NBullet](https://github.com/Kukks/NBullet) | Pinned submodule | Range proofs on secp256k1 |
| [NBitcoin](https://github.com/MetacoSA/NBitcoin) | 7.0.46 | Bitcoin primitives, transaction construction, RPC |
| [NBitcoin.Secp256k1](https://github.com/MetacoSA/NBitcoin) | 3.2.0 | Elliptic curve cryptography |

## CI

GitHub Actions runs on pushes to `master`, `main` and `feat/**` and pull requests targeting `master` or `main`.

- **Build** — `dotnet build --configuration Release`
- **NativeAOT** — Verifies ahead-of-time compilation (`dotnet publish -r linux-x64`)
- **Unit tests** — Tests filtered by `Category!=Integration`
- **Integration tests** — Full suite against a regtest bitcoind service container

## Project site

Use the [round explorer](https://kukks.github.io/Kompaktor/#transaction) to step between three recorded CoinJoins. Five outputs became inputs in later rounds. The [business calculator](https://kukks.github.io/Kompaktor/#round) models customer deposits and withdrawals at an exchange, or customer payments and payouts across merchant wallets.

Switch between usual batching and Kompaktor to see which intermediate coins disappear. Choose the business’s share of mining fees or total fees including customers. The largest exchange example models 500 deposits and 400 withdrawals. The processor example models 40 merchant wallets taking 800 payments and making 80 payouts.

Open [site/index.html](site/index.html) locally to use the same examples without connecting a wallet. The [validation notes](docs/validation.md#business-fee-model) explain the measured transactions, estimated alternatives and transport limits.
