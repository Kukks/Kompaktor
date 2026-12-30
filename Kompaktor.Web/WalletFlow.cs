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

    private sealed record Connection(int From, int To, int Coins, long Sats);

    private static async Task<Connection[]> ConnectionsAsync(WalletDbContext db, string? walletId,
        Dictionary<string, int> numbers, CancellationToken ct)
    {
        if (walletId is null || numbers.Count < 2) return [];
        var ids = numbers.Keys.ToList();
        var links = await (
            from input in db.CoinJoinParticipations
            join output in db.CoinJoinParticipations on input.UtxoId equals output.UtxoId
            where input.Role == "Input" && output.Role == "Output" &&
                  input.CoinJoinRecord.Status == "Completed" && output.CoinJoinRecord.Status == "Completed" &&
                  input.Utxo.Address.Account.WalletId == walletId &&
                  input.Utxo.TxId == output.CoinJoinRecord.TransactionId &&
                  input.Utxo.SpentByTxId == input.CoinJoinRecord.TransactionId &&
                  ids.Contains(input.Utxo.TxId) && ids.Contains(input.Utxo.SpentByTxId!) &&
                  input.Utxo.TxId != input.Utxo.SpentByTxId
            select new { input.UtxoId, input.Utxo.TxId, input.Utxo.SpentByTxId, input.Utxo.AmountSat })
            .Distinct().ToListAsync(ct);
        return links.GroupBy(l => (From: numbers[l.TxId], To: numbers[l.SpentByTxId!]))
            .Select(g => new Connection(g.Key.From, g.Key.To, g.Count(), g.Sum(c => c.AmountSat)))
            .OrderBy(link => link.From).ThenBy(link => link.To).ToArray();
    }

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
        int matchedRounds = 0, consolidationRounds = 0, consolidatedCoins = 0;
        var ordered = records.OrderByDescending(r => r.CreatedAt).ThenByDescending(r => r.Id)
            .DistinctBy(r => r.TransactionId).ToArray();
        var recent = ordered.Take(50).ToArray();
        var history = recent.Select((r, i) => new
        {
            number = ordered.Length - i, r.CreatedAt, r.OurInputCount, r.OurOutputCount,
            r.TotalInputCount, r.TotalOutputCount, volumeSats = r.OutputValuesSat.Sum(),
            maxAnonSet = r.OutputValuesSat.GroupBy(v => v).Select(g => g.Count()).DefaultIfEmpty().Max()
        }).ToArray();
        var numbers = recent.Select((r, i) => (r.TransactionId, history[i].number))
            .ToDictionary(r => r.TransactionId!, r => r.number);
        var connections = await ConnectionsAsync(db, walletId, numbers, ct);

        foreach (var round in ordered)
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
            var age = (now - round.CreatedAt).TotalHours;
            if (age is >= 0 and < 24)
            {
                var hour = hours[23 - (int)age];
                hour.Rounds++;
                hour.VolumeSats += round.OutputValuesSat.Sum();
            }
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
            hours, latest = history.FirstOrDefault(), history, connections,
            completedRounds = ordered.Length, matchedRounds, matchedSats,
            inboundSats, outboundSats, consolidationRounds, consolidatedCoins
        });
    }
}
