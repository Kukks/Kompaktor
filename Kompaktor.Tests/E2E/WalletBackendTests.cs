using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Kompaktor.Blockchain;
using Kompaktor.Wallet;
using Kompaktor.Wallet.Data;
using Microsoft.AspNetCore.Hosting;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using NBitcoin;
using NBitcoin.RPC;
using Xunit;

namespace Kompaktor.Tests.E2E;

public class WalletBackendTests
{
    [Theory]
    [InlineData("mainnet")]
    [InlineData("testnet")]
    public async Task CoreServesCoordinatorWithoutPretendingToSyncWallet(string networkName)
    {
        var network = networkName == "mainnet" ? Network.Main : Network.TestNet;
        using var transport = new HttpClient(new CoreRpc());
        var rpc = new RPCClient("test:test", "http://127.0.0.1:1", network) { HttpClient = transport };
        var core = new BitcoinCoreBackend(rpc);
        using var app = new KompaktorWebFactory();
        using var factory = app.WithWebHostBuilder(builder =>
        {
            builder.UseSetting("Bitcoin:Network", networkName);
            builder.ConfigureServices(services =>
            {
                services.AddSingleton(network);
                services.AddSingleton<IBlockchainBackend>(core);
            });
        });
        using var client = factory.CreateClient();
        var info = await client.GetFromJsonAsync<JsonElement>("/api/blockchain/info");
        Assert.True(info.GetProperty("connected").GetBoolean());
        Assert.Equal(321, info.GetProperty("blockHeight").GetInt32());
        var status = await client.GetFromJsonAsync<JsonElement>("/api/wallet/sync-status");
        Assert.True(status.GetProperty("requiresElectrum").GetBoolean());
        Assert.False(status.GetProperty("monitoring").GetBoolean());
        Assert.False(status.GetProperty("polling").GetBoolean());
        Assert.Equal(JsonValueKind.Null, status.GetProperty("lastSyncTime").ValueKind);
        var resync = await client.PostAsync("/api/wallet/resync", null);
        Assert.Equal(HttpStatusCode.Conflict, resync.StatusCode);
        Assert.Contains("Electrum", await resync.Content.ReadAsStringAsync());
        await Assert.ThrowsAsync<NotSupportedException>(() => core.GetUtxosForScriptAsync(Script.Empty));
        var mix = await client.PostAsJsonAsync("/api/mixing/start", new { passphrase = "test" });
        Assert.Equal(HttpStatusCode.Conflict, mix.StatusCode);
        Assert.Contains("Electrum", await mix.Content.ReadAsStringAsync());
    }

    [Theory]
    [InlineData(false, 2)]
    [InlineData(true, 3)]
    public async Task RegtestRetriesInconsistentSnapshotsWithABound(bool alwaysMoving, int scans)
    {
        var handler = new CoreRpc(alwaysMoving);
        using var transport = new HttpClient(handler);
        var rpc = new RPCClient("test:test", "http://127.0.0.1:1", Network.RegTest) { HttpClient = transport };
        await using var core = new BitcoinCoreBackend(rpc);
        Task<ILookup<Script, UtxoInfo>> Scan() => core.GetUtxosForScriptsAsync(
            [new Script(OpcodeType.OP_1), new Script(OpcodeType.OP_2), new Script(OpcodeType.OP_1)]);
        if (alwaysMoving)
            await Assert.ThrowsAsync<InvalidOperationException>(Scan);
        else
            Assert.Empty(await Scan());
        Assert.Equal(scans, handler.Scans);
    }

    [Fact]
    public async Task AddressNotificationConfirmsPendingOutputWithoutFullRescan()
    {
        await using var db = new WalletDbContext(new DbContextOptionsBuilder<WalletDbContext>()
            .UseSqlite("DataSource=:memory:").Options);
        await db.Database.OpenConnectionAsync();
        await db.Database.EnsureCreatedAsync();
        var wallet = await KompaktorHdWallet.CreateAsync(db, Network.TestNet, "Test", "passphrase");
        var address = await wallet.GetFreshAddressAsync();
        wallet.Close();
        var chain = new FakeBlockchainBackend();
        var coin = new UtxoInfo(new OutPoint(uint256.One, 0), new TxOut(Money.Satoshis(42_100), address), 0, false);
        chain.StageUtxo(coin);
        await using var sync = new WalletSyncService(db, chain, Network.TestNet);
        await sync.FullSyncAsync(wallet.WalletId);
        Assert.Null((await db.Utxos.SingleAsync()).ConfirmedHeight);

        var confirmed = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        sync.ConfirmationsChanged += () => confirmed.TrySetResult();
        await sync.StartMonitoringAsync(wallet.WalletId);
        chain.StageUtxo(coin with { Confirmations = 2 });
        chain.RaiseAddressNotification(address, coin.OutPoint.Hash, null);
        await confirmed.Task.WaitAsync(TimeSpan.FromSeconds(15));
        Assert.Equal(chain.BlockHeight - 1, (await db.Utxos.AsNoTracking().SingleAsync()).ConfirmedHeight);
    }

    [Fact]
    public async Task RescanRestoresACoinAfterAPendingSpendIsDropped()
    {
        await using var db = new WalletDbContext(new DbContextOptionsBuilder<WalletDbContext>()
            .UseSqlite("DataSource=:memory:").Options);
        await db.Database.OpenConnectionAsync();
        await db.Database.EnsureCreatedAsync();
        var wallet = await KompaktorHdWallet.CreateAsync(db, Network.TestNet, "Test", "passphrase");
        var address = await wallet.GetFreshAddressAsync();
        wallet.Close();
        var chain = new FakeBlockchainBackend();
        var coin = new UtxoInfo(new OutPoint(uint256.One, 0), new TxOut(Money.Satoshis(42_100), address), 1, false);
        await using var sync = new WalletSyncService(db, chain, Network.TestNet);
        chain.StageUtxo(coin);
        await sync.FullSyncAsync(wallet.WalletId);
        chain.RemoveUtxo(coin.OutPoint);
        await sync.FullSyncAsync(wallet.WalletId);
        Assert.Equal(0, (await sync.GetBalanceAsync(wallet.WalletId)).Confirmed);

        chain.StageUtxo(coin);
        await sync.FullSyncAsync(wallet.WalletId);
        Assert.Equal(42_100, (await sync.GetBalanceAsync(wallet.WalletId)).Confirmed);
        Assert.Null((await db.Utxos.AsNoTracking().SingleAsync()).SpentByTxId);
    }

    private sealed class CoreRpc(bool? alwaysMoving = null) : HttpMessageHandler
    {
        private int _tip;
        public int Scans { get; private set; }

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            using var json = JsonDocument.Parse(await request.Content!.ReadAsStringAsync(ct));
            var method = json.RootElement.GetProperty("method").GetString();
            if (alwaysMoving is null) Assert.Equal("getblockcount", method);
            object result = method switch
            {
                "getblockcount" => 321,
                "getbestblockhash" => (alwaysMoving == true ? ++_tip : Math.Min(++_tip, 2)).ToString("x64"),
                "scantxoutset" => Scan(json.RootElement.GetProperty("params")),
                "getrawmempool" => Array.Empty<string>(),
                _ => throw new InvalidOperationException(method)
            };
            return new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = JsonContent.Create(new { result, error = (object?)null, id = 1 })
            };
        }

        private object Scan(JsonElement parameters)
        {
            Assert.Equal("start", parameters[0].GetString());
            Assert.Equal(2, parameters[1].GetArrayLength());
            Scans++;
            return new { success = true, txouts = 0, total_amount = 0, unspents = Array.Empty<object>() };
        }
    }
}
