using Kompaktor.Scoring;
using Kompaktor.Wallet.Data;
using Microsoft.EntityFrameworkCore;

namespace Kompaktor.Web;

internal sealed record RoundFlow(int InputCount, int OutputCount, int SignatureCount,
    long InputVolumeSats, long OutputVolumeSats, int MaxAnonSet)
{
    public static RoundFlow Read(KompaktorRound round)
    {
        var inputs = round.Inputs;
        var outputs = round.Outputs;
        return new(inputs.Count, outputs.Count, round.SignatureCount,
            inputs.Sum(c => c.Amount.Satoshi), outputs.Sum(c => c.Value.Satoshi),
            outputs.GroupBy(c => c.Value.Satoshi).Select(g => g.Count()).DefaultIfEmpty().Max());
    }
}

internal static class WalletFlow
{
    private sealed record CoinReading(int Id, long AmountSat, bool IsFrozen, bool IsCoinJoinOutput,
        bool Pending, int? RawAnonSet, int CoinJoinCount);

    private sealed class Hour
    {
        public int Rounds { get; set; }
        public long VolumeSats { get; set; }
    }

    // Older records counted registrations, including outputs merged into one script.
    public static IQueryable<CoinJoinRecordEntity> WithWalletCounts(this IQueryable<CoinJoinRecordEntity> rounds) =>
        rounds.Select(r => new CoinJoinRecordEntity
        {
            Id = r.Id, TransactionId = r.TransactionId, RoundId = r.RoundId, CreatedAt = r.CreatedAt,
            Status = r.Status, ParticipantCount = r.ParticipantCount, OutputValuesSat = r.OutputValuesSat,
            OurInputCount = r.OurInputCount, TotalInputCount = r.TotalInputCount, TotalOutputCount = r.TotalOutputCount,
            OurOutputCount = r.Participations.Any() ? r.Participations.Count(p => p.Role == "Output") : r.OurOutputCount
        });

    public static async Task<IResult> GetAsync(WalletDbContext db, CancellationToken ct)
    {
        var walletId = await db.Wallets.Select(w => w.Id).FirstOrDefaultAsync(ct);
        var now = DateTimeOffset.UtcNow;
        var hours = Enumerable.Range(0, 24).Select(_ => new Hour()).ToArray();
        var completed = db.PendingPayments
            .Where(p => p.WalletId == walletId && p.IsInteractive && p.Status == "Completed" &&
                        p.CompletedTxId != null && p.CompletedTxId != "" && p.AmountSat > 0);
        var payments = await completed
            .Select(p => new { p.CompletedTxId, p.Direction, p.AmountSat })
            .ToListAsync(ct);
        var byTransaction = payments.ToLookup(p => p.CompletedTxId!);
        var records = await db.CoinJoinRecords
            .Where(r => r.Status == "Completed" && r.TransactionId != null && r.TransactionId != "" &&
                        (r.Participations.Any(p => p.Utxo.Address.Account.WalletId == walletId) ||
                         completed.Any(p => p.CompletedTxId == r.TransactionId)))
            .WithWalletCounts()
            .ToListAsync(ct);
        long inboundSats = 0, outboundSats = 0, matchedSats = 0;
        int completedRounds = 0, matchedRounds = 0, consolidationRounds = 0, consolidatedCoins = 0;
        object? latest = null;
        foreach (var round in records.OrderByDescending(r => r.CreatedAt).DistinctBy(r => r.TransactionId))
        {
            var transfers = byTransaction[round.TransactionId!];
            var received = transfers.Where(p => p.Direction == "Inbound").Sum(p => p.AmountSat);
            var sent = transfers.Where(p => p.Direction == "Outbound").Sum(p => p.AmountSat);
            inboundSats += received;
            outboundSats += sent;
            if (received > 0 && sent > 0)
            {
                matchedRounds++;
                matchedSats += Math.Min(received, sent);
            }
            if (round.OurInputCount > round.OurOutputCount)
            {
                consolidationRounds++;
                consolidatedCoins += round.OurInputCount - round.OurOutputCount;
            }
            completedRounds++;
            var volumeSats = round.OutputValuesSat.Sum();
            var age = (now - round.CreatedAt).TotalHours;
            if (age is >= 0 and < 24)
            {
                var hour = hours[23 - (int)age];
                hour.Rounds++;
                hour.VolumeSats += volumeSats;
            }
            latest ??= new
            {
                round.CreatedAt, round.OurInputCount, round.OurOutputCount,
                round.TotalInputCount, round.TotalOutputCount, volumeSats,
                maxAnonSet = round.OutputValuesSat.GroupBy(v => v).Select(g => g.Count()).DefaultIfEmpty().Max()
            };
        }

        var coins = new List<CoinReading>();
        if (walletId != null)
        {
            var scored = await new WalletCoinSelector(db).GetScoredUtxosAsync(walletId,
                includeFrozen: true, includeUnconfirmedCoinjoinOutputs: true, ct: ct);
            coins.AddRange(scored.Select(c => new CoinReading(c.Utxo.Id, c.Utxo.AmountSat, c.Utxo.IsFrozen,
                c.Utxo.IsCoinJoinOutput, c.Utxo.ConfirmedHeight == null, c.Score.RawAnonSet, c.Score.CoinJoinCount)));
            coins.AddRange(await db.Utxos
                .Where(u => u.Address.Account.WalletId == walletId && u.SpentByTxId == null &&
                            u.ConfirmedHeight == null && !u.IsCoinJoinOutput)
                .Select(u => new CoinReading(u.Id, u.AmountSat, u.IsFrozen, false, true, null, 0))
                .ToListAsync(ct));
        }

        return Results.Ok(new
        {
            coins = coins.OrderByDescending(c => c.AmountSat).ThenBy(c => c.Id),
            hours, latest, completedRounds, matchedRounds, matchedSats,
            inboundSats, outboundSats, consolidationRounds, consolidatedCoins
        });
    }
}
