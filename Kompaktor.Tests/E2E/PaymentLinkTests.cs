using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Kompaktor.Wallet.Data;
using Microsoft.AspNetCore.WebUtilities;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using NBitcoin.Secp256k1;
using Xunit;

namespace Kompaktor.Tests.E2E;

public class PaymentLinkTests
{
    [Fact]
    public async Task Interactive_invoice_and_sender_use_the_receivers_public_key()
    {
        await using var receiver = new KompaktorWebFactory();
        await using var sender = new KompaktorWebFactory();
        using var to = receiver.CreateClient();
        using var from = sender.CreateClient();
        foreach (var client in new[] { to, from })
            (await client.PostAsJsonAsync("/api/wallet/create", new { Passphrase = "pw" })).EnsureSuccessStatusCode();

        var response = await to.PostAsJsonAsync("/api/payments/receive", new { AmountSat = 126700 });
        var invoice = await response.EnsureSuccessStatusCode().Content.ReadFromJsonAsync<JsonElement>();
        var id = invoice.GetProperty("id").GetString();
        var uri = new Uri(invoice.GetProperty("bip21Uri").GetString()!);
        var key = QueryHelpers.ParseQuery(uri.Query)["kompaktor"].ToString();
        using (var scope = receiver.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<WalletDbContext>();
            var inbound = await db.PendingPayments.SingleAsync();
            using var receiverKey = ECPrivKey.Create(Convert.FromHexString(inbound.KompaktorKeyHex!));
            var expected = receiverKey.CreateXOnlyPubKey().ToBytes();
            Assert.True(expected.SequenceEqual(Convert.FromHexString(key)));
            Assert.True(expected.SequenceEqual(Convert.FromHexString(invoice.GetProperty("kompaktorKey").GetString()!)));
            Assert.False(invoice.GetRawText().Contains(inbound.KompaktorKeyHex!, StringComparison.OrdinalIgnoreCase));
            Assert.False((await to.GetStringAsync("/api/payments")).Contains(inbound.KompaktorKeyHex!, StringComparison.OrdinalIgnoreCase));
        }
        var qr = await to.GetAsync($"/api/payments/{id}/qr");
        Assert.Equal("image/svg+xml", qr.Content.Headers.ContentType?.MediaType);
        var dest = invoice.GetProperty("destination").GetString();
        var sent = await from.PostAsJsonAsync("/api/payments/send",
            new { Destination = dest, AmountSat = 126700, Interactive = true, KompaktorPubKey = key });
        var result = await sent.EnsureSuccessStatusCode().Content.ReadFromJsonAsync<JsonElement>();
        Assert.True(result.GetProperty("isInteractive").GetBoolean());
        Assert.Equal(key, result.GetProperty("kompaktorPubKey").GetString(), ignoreCase: true);
        using var senderScope = sender.Services.CreateScope();
        var senderDb = senderScope.ServiceProvider.GetRequiredService<WalletDbContext>();
        var outbound = await senderDb.PendingPayments.SingleAsync();
        Assert.Equal(key, outbound.KompaktorKeyHex, ignoreCase: true);
    }

    [Fact]
    public async Task Invalid_interactive_keys_do_not_queue_a_payment_or_partial_batch()
    {
        await using var factory = new KompaktorWebFactory();
        using var client = factory.CreateClient();
        (await client.PostAsJsonAsync("/api/wallet/create", new { Passphrase = "pw" })).EnsureSuccessStatusCode();
        var invoice = await client.PostAsJsonAsync("/api/payments/receive", new { AmountSat = 29000 });
        var request = await invoice.Content.ReadFromJsonAsync<JsonElement>();
        var destination = request.GetProperty("destination").GetString();
        object Item(string key) => new { Destination = destination, AmountSat = 29000, Interactive = true, KompaktorPubKey = key };
        foreach (var key in new[] { "ab", new string('x', 64), new string('f', 64) })
        {
            var result = await client.PostAsJsonAsync("/api/payments/send", Item(key));
            Assert.Equal(HttpStatusCode.BadRequest, result.StatusCode);
        }
        var batch = await client.PostAsJsonAsync("/api/payments/batch-send",
            new[] { Item(request.GetProperty("kompaktorKey").GetString()!), Item("abc") });
        Assert.Equal(HttpStatusCode.BadRequest, batch.StatusCode);
        var rows = await client.GetFromJsonAsync<JsonElement[]>("/api/payments");
        Assert.Equal("Inbound", Assert.Single(rows!).GetProperty("direction").GetString());
    }

    [Theory]
    [InlineData(545, 3)]
    [InlineData(29000, -1)]
    public async Task Rejected_batch_leaves_no_earlier_recipients_in_the_queue(long amount, int retries)
    {
        await using var factory = new KompaktorWebFactory();
        using var client = factory.CreateClient();
        (await client.PostAsJsonAsync("/api/wallet/create", new { Passphrase = "pw" })).EnsureSuccessStatusCode();
        var address = await client.GetFromJsonAsync<JsonElement>("/api/wallet/receive-uri?type=p2tr");
        var destination = address.GetProperty("address").GetString();
        object Payment(long sats, int maxRetries) => new { destination, amountSat = sats, interactive = false, maxRetries };

        var response = await client.PostAsJsonAsync("/api/payments/batch-send",
            new[] { Payment(57000, 1), Payment(amount, retries) });
        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        Assert.Empty((await client.GetFromJsonAsync<JsonElement[]>("/api/payments"))!);
    }

    [Fact]
    public async Task Plain_address_is_standard_and_existing_requests_keep_their_keys()
    {
        await using var factory = new KompaktorWebFactory();
        using var client = factory.CreateClient();
        (await client.PostAsJsonAsync("/api/wallet/create", new { Passphrase = "pw" })).EnsureSuccessStatusCode();
        var address = await client.GetFromJsonAsync<JsonElement>("/api/wallet/receive-uri?type=p2tr");
        var destination = address.GetProperty("address").GetString();
        using var scope = factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<WalletDbContext>();
        var legacy = new PendingPaymentEntity
        {
            WalletId = (await db.Wallets.SingleAsync()).Id, Direction = "Outbound",
            IsInteractive = true, Destination = destination!, AmountSat = 34_000, Status = "Pending",
            KompaktorKeyHex = Convert.ToHexString(new NBitcoin.Key().PubKey.ToBytes()[1..]), RetryCount = 3
        };
        db.PendingPayments.Add(legacy);
        await db.SaveChangesAsync();

        var plain = new { destination, amountSat = 47_000 };
        var single = await client.PostAsJsonAsync("/api/payments/send", plain);
        var item = await single.EnsureSuccessStatusCode().Content.ReadFromJsonAsync<JsonElement>();
        Assert.False(item.GetProperty("isInteractive").GetBoolean());
        var batch = await client.PostAsJsonAsync("/api/payments/batch-send", new[] { plain });
        batch.EnsureSuccessStatusCode();

        db.ChangeTracker.Clear();
        var rows = await db.PendingPayments.ToListAsync();
        Assert.Equal(3, rows.Count);
        var old = Assert.Single(rows, p => p.Id == legacy.Id);
        Assert.True(old.IsInteractive);
        Assert.Equal(legacy.KompaktorKeyHex, old.KompaktorKeyHex);
        Assert.Equal("Pending", old.Status);
        Assert.Equal(3, old.RetryCount);
        Assert.All(rows.Where(p => p.Id != legacy.Id), p =>
        {
            Assert.False(p.IsInteractive);
            Assert.Null(p.KompaktorKeyHex);
        });
    }

    [Fact]
    public async Task Explicit_interactive_requires_a_recipient_key_for_single_and_batch()
    {
        await using var factory = new KompaktorWebFactory();
        using var client = factory.CreateClient();
        (await client.PostAsJsonAsync("/api/wallet/create", new { Passphrase = "pw" })).EnsureSuccessStatusCode();
        var address = await client.GetFromJsonAsync<JsonElement>("/api/wallet/receive-uri?type=p2tr");
        var destination = address.GetProperty("address").GetString();
        var keyless = new { destination, amountSat = 47_000, interactive = true };
        var single = await client.PostAsJsonAsync("/api/payments/send", keyless);
        Assert.Equal(HttpStatusCode.BadRequest, single.StatusCode);
        var batch = await client.PostAsJsonAsync("/api/payments/batch-send", new[] { keyless });
        Assert.Equal(HttpStatusCode.BadRequest, batch.StatusCode);
        Assert.Empty((await client.GetFromJsonAsync<JsonElement[]>("/api/payments"))!);
    }
}
