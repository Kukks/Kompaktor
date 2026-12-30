using System.Text.Json;
using Kompaktor.Behaviors.InteractivePayments;
using Kompaktor.Contracts;
using Kompaktor.Mapper;
using Kompaktor.Models;
using Kompaktor.Wallet.Data;
using Microsoft.EntityFrameworkCore;
using NBitcoin;
using NBitcoin.Secp256k1;

using XPubKey = NBitcoin.Secp256k1.ECXOnlyPubKey;
using PrivKey = NBitcoin.Secp256k1.ECPrivKey;

namespace Kompaktor.Wallet;

/// <summary>
/// Wallet-backed implementation of both outbound and inbound payment managers.
/// Persists pending payments to the wallet database and maps them to/from
/// the protocol's PendingPayment records used by behavior traits.
/// </summary>
public class WalletPaymentManager : IOutboundPaymentManager, IInboundPaymentManager
{
    private readonly WalletDbContext _db;
    private readonly string _walletId;
    private readonly Network _network;
    private readonly SemaphoreSlim _lock = new(1, 1);

    public WalletPaymentManager(WalletDbContext db, string walletId, Network network)
    {
        _db = db;
        _walletId = walletId;
        _network = network;
    }

    public async Task<PendingPayment[]> GetOutboundPendingPayments(bool includeReserved)
    {
        await _lock.WaitAsync();
        try
        {
            await ExpireStalePaymentsAsync();

            await ActivateScheduledPaymentsAsync();

            var query = _db.PendingPayments
                .Where(p => p.WalletId == _walletId && p.Direction == "Outbound");

            if (!includeReserved)
                query = query.Where(p => p.Status == "Pending");
            else
                query = query.Where(p => p.Status == "Pending" || p.Status == "Reserved");

            var entities = await query.ToListAsync();
            // Exclude payments scheduled for the future
            var now = DateTimeOffset.UtcNow;
            entities = entities.Where(e => e.ScheduledAt is null || e.ScheduledAt <= now).ToList();
            return entities.Select(ToProtocolPayment).ToArray();
        }
        finally
        {
            _lock.Release();
        }
    }

    public async Task<PendingPayment[]> GetInboundPendingPayments(bool includeReserved)
    {
        await _lock.WaitAsync();
        try
        {
            await ExpireStalePaymentsAsync();
            await ActivateScheduledPaymentsAsync();

            var query = _db.PendingPayments
                .Where(p => p.WalletId == _walletId && p.Direction == "Inbound");

            if (!includeReserved)
                query = query.Where(p => p.Status == "Pending");
            else
                query = query.Where(p => p.Status == "Pending" || p.Status == "Reserved");

            var entities = await query.ToListAsync();
            var now = DateTimeOffset.UtcNow;
            entities = entities.Where(e => e.ScheduledAt is null || e.ScheduledAt <= now).ToList();
            return entities.Select(ToProtocolPayment).ToArray();
        }
        finally
        {
            _lock.Release();
        }
    }

    public async Task<bool> Commit(string pendingPaymentId)
    {
        await _lock.WaitAsync();
        try
        {
            var entity = await _db.PendingPayments.FindAsync(pendingPaymentId);
            if (entity is null || entity.WalletId != _walletId)
                return false;

            if (entity.Status != "Pending" && entity.Status != "Reserved")
                return false;

            entity.Status = "Committed";
            await _db.SaveChangesAsync();
            return true;
        }
        finally
        {
            _lock.Release();
        }
    }

    public async Task BreakCommitment(string pendingPaymentId)
    {
        await _lock.WaitAsync();
        PendingPaymentEntity? entity;
        bool exhausted = false;
        try
        {
            entity = await _db.PendingPayments.FindAsync(pendingPaymentId);
            if (entity is null || entity.WalletId != _walletId || entity.Status == "Completed") return;

            entity.RetryCount++;

            // Check retry limit (0 = unlimited)
            if (entity.MaxRetries > 0 && entity.RetryCount >= entity.MaxRetries)
            {
                entity.Status = "Failed";
                exhausted = true;
            }
            else
            {
                entity.Status = "Pending";
            }

            await _db.SaveChangesAsync();
        }
        finally
        {
            _lock.Release();
        }

        // Fire webhook if retries exhausted (outside lock)
        if (exhausted)
        {
            try
            {
                var webhookSvc = new PaymentWebhookService(_db, _walletId);
                await webhookSvc.DeliverAsync(entity!, "RetriesExhausted");
            }
            catch { }
        }
    }

    public async Task CompleteOnChain(string[] paymentIds, Transaction transaction)
    {
        var completed = new List<PendingPaymentEntity>();
        var txId = transaction.GetHash().ToString();
        await _lock.WaitAsync();
        try
        {
            var pending = await _db.PendingPayments.Where(p => p.WalletId == _walletId &&
                Enumerable.Contains(paymentIds, p.Id) && p.Direction == "Outbound" && p.Status == "Committed" &&
                (!p.IsInteractive || p.IsUrgent)).ToListAsync();
            var outputs = transaction.Outputs.ToLookup(o => o.ScriptPubKey, o => o.Value.Satoshi);
            foreach (var group in pending.GroupBy(p => BitcoinAddress.Create(p.Destination, _network).ScriptPubKey))
            {
                // A round can merge multiple payments to the same script into one output.
                if (outputs[group.Key].Sum() < group.Sum(p => p.AmountSat)) continue;
                foreach (var payment in group)
                {
                    payment.IsInteractive = false;
                    payment.Status = "Completed";
                    payment.CompletedAt = DateTimeOffset.UtcNow;
                    payment.CompletedTxId = txId;
                    completed.Add(payment);
                }
            }
            await _db.SaveChangesAsync();
        }
        finally
        {
            _lock.Release();
        }

        foreach (var payment in completed)
            await NotifyCompletedAsync(payment);
    }

    public async Task AddProof(string pendingPaymentId, KompaktorOffchainPaymentProof proof)
    {
        await _lock.WaitAsync();
        PendingPaymentEntity? entity;
        try
        {
            entity = await _db.PendingPayments.FindAsync(pendingPaymentId);
            if (entity is null || entity.WalletId != _walletId) return;

            entity.Status = "Completed";
            entity.CompletedAt = DateTimeOffset.UtcNow;
            entity.CompletedTxId = proof.TxId.ToString();
            entity.ProofJson = JsonSerializer.Serialize(new
            {
                txId = proof.TxId.ToString(),
                paymentAmount = proof.PaymentAmount,
                kompaktorKey = Convert.ToHexString(proof.KompaktorKey.Key.ToBytes()),
                verified = proof.Verify()
            });
            await _db.SaveChangesAsync();
        }
        finally
        {
            _lock.Release();
        }

        await NotifyCompletedAsync(entity);
    }

    private async Task NotifyCompletedAsync(PendingPaymentEntity entity)
    {
        try
        {
            var webhookSvc = new PaymentWebhookService(_db, _walletId);
            await webhookSvc.DeliverAsync(entity, "Completed");
        }
        catch
        {
            // Webhook delivery failure should never block payment completion
        }
    }

    public static void ValidateRecipient(bool interactive, string? key)
    {
        if (!interactive && key == null) return;
        if (!interactive || key == null || key.Length != 64 || !key.All(Uri.IsHexDigit) ||
            !ECXOnlyPubKey.TryCreate(Convert.FromHexString(key), out _))
            throw new ArgumentException("Use a valid Kompaktor payment link for an interactive payment.");
    }

    /// <summary>
    /// Creates a new outbound payment (send to someone via CoinJoin).
    /// </summary>
    public async Task<PendingPaymentEntity> CreateOutboundPaymentAsync(
        string destination, long amountSat, bool interactive = false, bool urgent = false,
        string? label = null, TimeSpan? expiry = null, DateTimeOffset? scheduledAt = null,
        int? maxRetries = null, string? kompaktorPubKey = null)
    {
        ValidateRecipient(interactive, kompaktorPubKey);
        if (amountSat < 546)
            throw new ArgumentException("Amount below dust limit (546 sats)");

        if (maxRetries is < 0 or > 1000)
            throw new ArgumentException("maxRetries must be between 0 and 1000 (0 = unlimited)");

        var address = BitcoinAddress.Create(destination, _network);

        var isScheduled = scheduledAt.HasValue && scheduledAt.Value > DateTimeOffset.UtcNow;
        var entity = new PendingPaymentEntity
        {
            WalletId = _walletId,
            Direction = "Outbound",
            AmountSat = amountSat,
            Destination = address.ToString(),
            IsInteractive = interactive,
            KompaktorKeyHex = kompaktorPubKey?.ToUpperInvariant(),
            IsUrgent = interactive && urgent,
            Label = label,
            Status = isScheduled ? "Scheduled" : "Pending",
            ExpiresAt = expiry.HasValue ? DateTimeOffset.UtcNow + expiry.Value : null,
            ScheduledAt = scheduledAt,
            MaxRetries = maxRetries ?? 10
        };

        _db.PendingPayments.Add(entity);
        await _db.SaveChangesAsync();
        return entity;
    }

    /// <summary>
    /// Creates a new inbound payment request (receive from someone via CoinJoin).
    /// </summary>
    public async Task<PendingPaymentEntity> CreateInboundPaymentAsync(
        long amountSat, string? label = null, TimeSpan? expiry = null)
    {
        if (amountSat < 546)
            throw new ArgumentException("Amount below dust limit (546 sats)");

        // Generate a protocol key pair for the receiver
        var privKeyBytes = System.Security.Cryptography.RandomNumberGenerator.GetBytes(32);
        using var ecPrivKey = ECPrivKey.Create(privKeyBytes);

        // Get a fresh receive address, auto-extending gap if needed
        var address = await GetOrExtendFreshAddressAsync(isChange: false);
        if (address is null)
            throw new InvalidOperationException("No fresh addresses available");

        var script = new Script(address.ScriptPubKey);
        var btcAddress = script.GetDestinationAddress(_network);

        var entity = new PendingPaymentEntity
        {
            WalletId = _walletId,
            Direction = "Inbound",
            AmountSat = amountSat,
            Destination = btcAddress!.ToString(),
            IsInteractive = true,
            KompaktorKeyHex = Convert.ToHexString(privKeyBytes),
            Label = label,
            Status = "Pending",
            ExpiresAt = expiry.HasValue ? DateTimeOffset.UtcNow + expiry.Value : null
        };

        _db.PendingPayments.Add(entity);
        await _db.SaveChangesAsync();
        return entity;
    }

    /// <summary>
    /// Flips any "Scheduled" payments whose ScheduledAt has elapsed to "Pending".
    /// Safe to call from list endpoints — it's idempotent and only writes when
    /// there are due payments.
    /// </summary>
    public async Task ActivateScheduledPaymentsAsync()
    {
        var now = DateTimeOffset.UtcNow;
        var scheduled = await _db.PendingPayments
            .Where(p => p.WalletId == _walletId)
            .Where(p => p.Status == "Scheduled")
            .Where(p => p.ScheduledAt != null)
            .ToListAsync();

        var activated = scheduled.Where(p => p.ScheduledAt <= now).ToList();
        if (activated.Count > 0)
        {
            foreach (var p in activated)
                p.Status = "Pending";
            await _db.SaveChangesAsync();

            try
            {
                var webhookSvc = new PaymentWebhookService(_db, _walletId);
                foreach (var p in activated)
                    await webhookSvc.DeliverAsync(p, "Activated");
            }
            catch { }
        }
    }

    private async Task ExpireStalePaymentsAsync()
    {
        var now = DateTimeOffset.UtcNow;
        // Fetch all active payments with expiry and check client-side
        // (nullable DateTimeOffset comparisons vary across EF providers)
        var candidates = await _db.PendingPayments
            .Where(p => p.WalletId == _walletId)
            .Where(p => p.Status == "Pending" || p.Status == "Reserved")
            .Where(p => p.ExpiresAt != null)
            .ToListAsync();

        var expired = candidates.Where(p => p.ExpiresAt <= now).ToList();

        if (expired.Count > 0)
        {
            foreach (var p in expired)
                p.Status = "Failed";
            await _db.SaveChangesAsync();

            // Fire webhooks for expired payments (outside main flow, best-effort)
            try
            {
                var webhookSvc = new PaymentWebhookService(_db, _walletId);
                foreach (var p in expired)
                    await webhookSvc.DeliverAsync(p, "Expired");
            }
            catch
            {
                // Webhook delivery failure should never block payment processing
            }
        }
    }

    /// <summary>Cancels a pending payment.</summary>
    public async Task<bool> CancelPaymentAsync(string paymentId)
    {
        var entity = await _db.PendingPayments.FindAsync(paymentId);
        if (entity is null || entity.WalletId != _walletId) return false;
        if (entity.Status is "Completed" or "Committed") return false;

        entity.Status = "Failed";
        await _db.SaveChangesAsync();
        return true;
    }

    private async Task<AddressEntity?> GetOrExtendFreshAddressAsync(bool isChange)
    {
        var chain = isChange ? 1 : 0;
        var address = await _db.Addresses
            .Include(a => a.Account)
            .Where(a => a.Account.WalletId == _walletId)
            .Where(a => !a.IsUsed && !a.IsExposed && a.IsChange == isChange)
            .OrderByDescending(a => a.Account.Purpose)
            .ThenBy(a => a.Id)
            .FirstOrDefaultAsync();

        if (address is not null) return address;

        // Auto-extend from stored xpub
        var accounts = await _db.Accounts
            .Include(a => a.Addresses)
            .Where(a => a.WalletId == _walletId && a.AccountXPub != null)
            .ToListAsync();

        foreach (var acct in accounts)
        {
            var chainAddrs = acct.Addresses.Where(a => a.KeyPath.StartsWith($"{chain}/")).ToList();
            var maxIdx = chainAddrs.Count > 0
                ? chainAddrs.Max(a => int.Parse(a.KeyPath.Split('/')[1]))
                : -1;
            var newAddrs = KompaktorHdWallet.DeriveAddressesFromXPub(
                acct.AccountXPub!, _network, acct.Purpose, chain, maxIdx + 1, 20);
            foreach (var a in newAddrs)
            {
                a.AccountId = acct.Id;
                _db.Addresses.Add(a);
            }
        }

        if (accounts.Count > 0) await _db.SaveChangesAsync();

        return await _db.Addresses
            .Include(a => a.Account)
            .Where(a => a.Account.WalletId == _walletId)
            .Where(a => !a.IsUsed && !a.IsExposed && a.IsChange == isChange)
            .OrderByDescending(a => a.Account.Purpose)
            .ThenBy(a => a.Id)
            .FirstOrDefaultAsync();
    }

    private PendingPayment ToProtocolPayment(PendingPaymentEntity entity)
    {
        var address = BitcoinAddress.Create(entity.Destination, _network);
        var amount = Money.Satoshis(entity.AmountSat);
        var reserved = entity.Status is "Reserved" or "Committed";

        if (entity.IsInteractive && entity.Direction == "Outbound")
        {
            XPubKey? pubKey = null;
            if (entity.KompaktorKeyHex is not null)
            {
                var bytes = Convert.FromHexString(entity.KompaktorKeyHex);
                if (ECXOnlyPubKey.TryCreate(bytes, out var ecPubKey))
                    pubKey = ecPubKey;
            }

            return new InteractivePendingPayment(
                entity.Id, amount, address, reserved, pubKey, entity.IsUrgent);
        }

        if (entity.IsInteractive && entity.Direction == "Inbound")
        {
            PrivKey? privKey = null;
            if (entity.KompaktorKeyHex is not null)
            {
                var bytes = Convert.FromHexString(entity.KompaktorKeyHex);
                var ecPrivKey = ECPrivKey.Create(bytes);
                privKey = ecPrivKey;
            }

            return new InteractiveReceiverPendingPayment(
                entity.Id, amount, address, reserved, privKey);
        }

        return new PendingPayment(entity.Id, amount, address, reserved);
    }
}
