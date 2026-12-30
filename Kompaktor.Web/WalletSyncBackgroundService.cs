using Kompaktor.Blockchain;
using Kompaktor.Wallet;
using Kompaktor.Wallet.Data;
using Microsoft.EntityFrameworkCore;
using NBitcoin;

namespace Kompaktor.Web;

/// <summary>
/// Background service that runs wallet UTXO sync on startup and monitors
/// for new transactions in real time. Publishes SSE events when UTXOs change.
/// </summary>
public class WalletSyncBackgroundService : BackgroundService
{
    private readonly IServiceProvider _services;
    private readonly IBlockchainBackend _blockchain;
    private readonly Network _network;
    private readonly DashboardEventBus _eventBus;
    private readonly ILogger<WalletSyncBackgroundService> _logger;

    private WalletSyncService? _syncService;
    private IServiceScope? _scope;

    public bool IsSyncing { get; private set; }
    private bool _monitoring;
    private string? _syncError;
    public bool IsMonitoring => _monitoring && _blockchain.IsConnected;
    public bool RequiresElectrum => _blockchain is BitcoinCoreBackend && _network != Network.RegTest;
    public bool UsesPolling => _blockchain is BitcoinCoreBackend && !RequiresElectrum;
    private bool ElectrumDisconnected => _blockchain is ElectrumBackend or MultiServerBackend && !_blockchain.IsConnected;
    public string? SyncError => ElectrumDisconnected
        ? "Electrum disconnected. Check the server settings and resync to reconnect."
        : _syncError;
    public DateTimeOffset? LastSyncTime { get; private set; }
    public int LastSyncUtxoCount { get; private set; }

    private readonly SemaphoreSlim _resyncSignal = new(0, 1);

    /// <summary>
    /// Signals the background service to perform an immediate resync.
    /// </summary>
    public void TriggerResync()
    {
        try { _resyncSignal.Release(); }
        catch (SemaphoreFullException) { }
    }

    public WalletSyncBackgroundService(
        IServiceProvider services,
        IBlockchainBackend blockchain,
        Network network,
        DashboardEventBus eventBus,
        ILogger<WalletSyncBackgroundService> logger)
    {
        _services = services;
        _blockchain = blockchain;
        _network = network;
        _eventBus = eventBus;
        _logger = logger;
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        if (RequiresElectrum) return;

        // Wait briefly for app startup to complete
        await Task.Delay(1000, stoppingToken);

        _scope = _services.CreateScope();
        var db = _scope.ServiceProvider.GetRequiredService<WalletDbContext>();

        var wallet = await db.Wallets.FirstOrDefaultAsync(stoppingToken);
        if (wallet is null)
        {
            _logger.LogInformation("No wallet found — sync service will wait for wallet creation");
            // Poll quickly so a just-created wallet picks up monitoring within
            // a second rather than waiting a full 5s polling interval. The DB
            // round-trip is cheap (SQLite, local file) so polling at 500ms is
            // inexpensive even when the wallet is never created.
            while (!stoppingToken.IsCancellationRequested)
            {
                await Task.Delay(500, stoppingToken);
                wallet = await db.Wallets.FirstOrDefaultAsync(stoppingToken);
                if (wallet is not null) break;
            }
            if (wallet is null) return;
        }

        _syncService = new WalletSyncService(db, _blockchain, _network);
        _syncService.ConfirmationsChanged += () => _eventBus.Publish("utxos");
        _syncService.NotificationFailed += error =>
        {
            _logger.LogWarning(error, "Wallet notification failed, requesting a full sync");
            TriggerResync();
        };

        _syncService.UtxosReceived += utxos =>
        {
            _logger.LogInformation("Sync discovered {Count} new UTXOs", utxos.Length);
            _eventBus.Publish("utxos");
        };

        _syncService.UtxosSpent += utxos =>
        {
            _logger.LogInformation("Sync detected {Count} spent UTXOs", utxos.Length);
            _eventBus.Publish("utxos");
        };

        while (!stoppingToken.IsCancellationRequested)
        {
            IsSyncing = true;
            try
            {
                if (ElectrumDisconnected)
                {
                    _monitoring = false;
                    await _syncService.StopMonitoringAsync();
                    await _blockchain.ConnectAsync(stoppingToken);
                }

                if (UsesPolling) db.ChangeTracker.Clear();
                await _syncService.FullSyncAsync(wallet.Id, stoppingToken);
                LastSyncTime = DateTimeOffset.UtcNow;
                LastSyncUtxoCount = _syncService.LastSyncUtxoCount;
                if (!UsesPolling && !_monitoring)
                {
                    await _syncService.StartMonitoringAsync(wallet.Id, stoppingToken);
                    _monitoring = true;
                }
                _syncError = null;
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
            {
                break;
            }
            catch (Exception ex)
            {
                if (!_monitoring) await _syncService.StopMonitoringAsync();
                _syncError = "Wallet sync failed. Balances may be out of date.";
                _logger.LogWarning(ex, "Wallet sync failed. Will retry on the next refresh");
            }
            finally
            {
                IsSyncing = false;
                _eventBus.Publish("sync");
            }

            await _resyncSignal.WaitAsync(TimeSpan.FromMinutes(1), stoppingToken);
        }
    }

    public override async Task StopAsync(CancellationToken cancellationToken)
    {
        // base.StopAsync signals stoppingToken and awaits ExecuteAsync — we
        // must do that FIRST so any in-flight FullSyncAsync on the shared
        // scope/DbContext has a chance to observe cancellation and unwind.
        // Previously we disposed the scope before awaiting ExecuteAsync,
        // which let SQLite see active statements at close time and surface
        // the "unable to delete/modify user-function due to active
        // statements" error on CI runs with slow schedulers.
        await base.StopAsync(cancellationToken);

        if (_syncService is not null)
        {
            await _syncService.DisposeAsync();
            _syncService = null;
        }
        _monitoring = false;

        _scope?.Dispose();
        _scope = null;
    }
}
