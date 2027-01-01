using System.Net.Http.Json;
using System.Text.Json;
using Kompaktor.Wallet.Data;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Xunit;

namespace Kompaktor.Tests.E2E;

public class WalletFlowTests
{
    [Fact]
    public async Task Dashboard_matches_interactive_payments_per_round_and_counts_consolidation_separately()
    {
        await using var factory = new KompaktorWebFactory();
        using var client = factory.CreateClient();
        var empty = await client.GetFromJsonAsync<JsonElement>("/api/dashboard/flow");
        Assert.Empty(empty.GetProperty("coins").EnumerateArray());
        Assert.Equal(0, empty.GetProperty("matchedSats").GetInt64());

        (await client.PostAsJsonAsync("/api/wallet/create", new { Passphrase = "pw" })).EnsureSuccessStatusCode();
        var frozenId = await WalletLifecycleE2ETests.SeedUtxoAsync(factory, client, 17_000, 0xEE, confirmations: 0);
        var mixedId = await WalletLifecycleE2ETests.SeedUtxoAsync(factory, client, 15_000, 0xAA, confirmations: 0);
        string a;
        var b = new string('b', 64);
        var c = new string('c', 64);
        var d = new string('d', 64);
        using (var scope = factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<WalletDbContext>();
            var wallet = await db.Wallets.SingleAsync();
            var frozen = await db.Utxos.SingleAsync(u => u.Id == frozenId);
            frozen.IsFrozen = true;
            var mixed = await db.Utxos.Include(u => u.Address).SingleAsync(u => u.Id == mixedId);
            mixed.IsCoinJoinOutput = true;
            a = mixed.TxId;
            var now = DateTimeOffset.UtcNow;
            void Round(string tx, int inputs, int outputs, int hoursAgo, string status = "Completed")
            {
                var record = new CoinJoinRecordEntity
                {
                    RoundId = tx, Transaction = new TransactionEntity { Id = tx },
                    Status = status, CreatedAt = now.AddHours(-hoursAgo),
                    OurInputCount = inputs, OurOutputCount = outputs,
                    TotalInputCount = inputs + 2, TotalOutputCount = 3,
                    OutputValuesSat = [15000, 15000, 20000]
                };
                record.Participations.Add(new CoinJoinParticipationEntity
                {
                    Role = "Output",
                    Utxo = tx == a ? mixed : new UtxoEntity
                    {
                        TxId = tx, Address = mixed.Address, AmountSat = 15000,
                        IsCoinJoinOutput = true, SpentByTxId = "spent"
                    }
                });
                db.CoinJoinRecords.Add(record);
            }
            void Payment(string? tx, string direction, long amount, string status = "Completed",
                bool interactive = true, string? walletId = null) =>
                db.PendingPayments.Add(new PendingPaymentEntity
                {
                    WalletId = walletId ?? wallet.Id, CompletedTxId = tx, Direction = direction,
                    Status = status, IsInteractive = interactive, AmountSat = amount, Destination = "private"
                });

            Round(a, 2, 2, 0);
            Round(b, 1, 2, 2);
            Round(c, 4, 1, 28);
            Round(d, 3, 1, 0, "Failed");
            Payment(a, "Inbound", 10000);
            Payment(a, "Outbound", 1000);
            Payment(a, "Outbound", 2000);
            Payment(b, "Inbound", 4000);
            Payment(b, "Outbound", 9000);
            Payment(a, "Outbound", 20000, "Pending");
            Payment(a, "Outbound", 20000, "Failed");
            Payment(b, "Inbound", 20000, interactive: false);
            Payment(b, "Inbound", 20000, walletId: "another");
            Payment(d, "Inbound", 10000);
            Payment(d, "Outbound", 10000);
            Payment(null, "Inbound", 10000);
            Payment(null, "Outbound", 10000);
            Payment("unrelated", "Inbound", 10000);
            Payment("unrelated", "Outbound", 10000);
            await db.SaveChangesAsync();
            await using var sync = new Kompaktor.Wallet.WalletSyncService(db, factory.Blockchain, NBitcoin.Network.RegTest);
            await sync.FullSyncAsync(wallet.Id);
        }

        var flow = await client.GetFromJsonAsync<JsonElement>("/api/dashboard/flow");
        Assert.Equal(7000, flow.GetProperty("matchedSats").GetInt64());
        Assert.Equal(14000, flow.GetProperty("inboundSats").GetInt64());
        Assert.Equal(12000, flow.GetProperty("outboundSats").GetInt64());
        Assert.Equal(2, flow.GetProperty("matchedRounds").GetInt32());
        Assert.Equal(4, flow.GetProperty("consolidatedCoins").GetInt32());
        Assert.Equal(2, flow.GetProperty("consolidationRounds").GetInt32());
        Assert.Equal(3, flow.GetProperty("completedRounds").GetInt32());
        var hours = flow.GetProperty("hours").EnumerateArray().ToArray();
        Assert.Equal(24, hours.Length);
        Assert.Equal(2, hours.Sum(h => h.GetProperty("rounds").GetInt32()));
        Assert.Equal(50000, hours[^1].GetProperty("volumeSats").GetInt64());
        Assert.Equal(100000, hours.Sum(h => h.GetProperty("volumeSats").GetInt64()));
        Assert.Equal(2, flow.GetProperty("latest").GetProperty("maxAnonSet").GetInt32());
        var coins = flow.GetProperty("coins").EnumerateArray().ToArray();
        Assert.Equal(2, coins.Length);
        Assert.True(coins[0].GetProperty("isFrozen").GetBoolean());
        Assert.True(coins[0].GetProperty("pending").GetBoolean());
        Assert.True(!coins[0].TryGetProperty("rawAnonSet", out var score) || score.ValueKind == JsonValueKind.Null);
        Assert.True(coins[1].GetProperty("isCoinJoinOutput").GetBoolean());
        Assert.Equal(4, coins[1].GetProperty("rawAnonSet").GetInt32());
        var history = await client.GetFromJsonAsync<JsonElement[]>("/api/dashboard/coinjoins");
        Assert.Equal(1, history!.First(r => r.GetProperty("roundId").GetString() == a).GetProperty("ourOutputCount").GetInt32());
        var stats = await client.GetFromJsonAsync<JsonElement>("/api/mixing/statistics");
        Assert.Equal(3, stats.GetProperty("totalOurOutputs").GetInt32());
        Assert.DoesNotContain("private", flow.GetRawText());
        Assert.DoesNotContain(a, flow.GetRawText());
    }

    [Fact]
    public async Task Round_connections_require_the_same_wallet_output_and_a_recorded_spend()
    {
        await using var factory = new KompaktorWebFactory();
        using var client = factory.CreateClient();
        var empty = await client.GetFromJsonAsync<JsonElement>("/api/dashboard/flow");
        Assert.Empty(empty.GetProperty("history").EnumerateArray());
        Assert.Empty(empty.GetProperty("connections").EnumerateArray());
        (await client.PostAsJsonAsync("/api/wallet/create", new { Passphrase = "pw" })).EnsureSuccessStatusCode();

        var hashes = "abcd".Select(c => new string(c, 64)).ToArray();
        using (var scope = factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<WalletDbContext>();
            var address = await db.Addresses.FirstAsync();
            var rounds = hashes.Select((hash, i) => new CoinJoinRecordEntity
            {
                RoundId = hash, Transaction = new TransactionEntity { Id = hash },
                CreatedAt = DateTimeOffset.UtcNow.AddMinutes(i - 10),
                Status = i == 3 ? "Failed" : "Completed",
                TotalInputCount = 6, TotalOutputCount = 6, OutputValuesSat = [15000, 15000, 20000, 30000, 35000, 40000]
            }).ToArray();
            void Spend(int from, int index, int to, string? spentBy, bool recorded = true)
            {
                var coin = new UtxoEntity
                {
                    TxId = hashes[from], OutputIndex = index, Address = address,
                    AmountSat = rounds[from].OutputValuesSat[index],
                    IsCoinJoinOutput = true, SpentByTxId = spentBy
                };
                rounds[from].Participations.Add(new CoinJoinParticipationEntity { Role = "Output", Utxo = coin });
                if (recorded)
                    rounds[to].Participations.Add(new CoinJoinParticipationEntity { Role = "Input", Utxo = coin });
            }
            Spend(0, 0, 1, hashes[1]);
            Spend(0, 1, 1, hashes[1]);
            Spend(0, 2, 2, hashes[2]);
            Spend(0, 3, 2, hashes[2], recorded: false);
            Spend(0, 4, 2, "unrelated");
            Spend(1, 0, 2, hashes[2]);
            Spend(1, 1, 3, hashes[3]);
            db.CoinJoinRecords.AddRange(rounds);
            await db.SaveChangesAsync();
        }

        var flow = await client.GetFromJsonAsync<JsonElement>("/api/dashboard/flow");
        var history = flow.GetProperty("history").EnumerateArray().ToArray();
        Assert.Equal(new[] { 3, 2, 1 }, history.Select(r => r.GetProperty("number").GetInt32()));
        Assert.Equal(flow.GetProperty("latest").GetRawText(), history[0].GetRawText());
        var links = flow.GetProperty("connections").EnumerateArray()
            .Select(c => (From: c.GetProperty("from").GetInt32(), To: c.GetProperty("to").GetInt32(),
                Coins: c.GetProperty("coins").GetInt32(), Sats: c.GetProperty("sats").GetInt64())).ToArray();
        Assert.Equal(3, links.Length);
        Assert.Contains((1, 2, 2, 30000L), links);
        Assert.Contains((1, 3, 1, 20000L), links);
        Assert.Contains((2, 3, 1, 15000L), links);
        Assert.All(hashes, hash => Assert.DoesNotContain(hash, flow.GetRawText()));
    }
}
