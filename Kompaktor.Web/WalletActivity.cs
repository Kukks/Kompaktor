using Kompaktor.Wallet.Data;

namespace Kompaktor.Web;

internal sealed class WalletActivity
{
    public required string TxId { get; init; }
    public long ReceivedSats { get; init; }
    public long SpentSats { get; init; }
    public long NetSats => ReceivedSats - SpentSats;
    public int? Height { get; init; }
    public int OutputCount { get; init; }
    public int InputCount { get; init; }
    public bool AnySpent { get; init; }
    public bool IsCoinJoin { get; init; }

    public static IQueryable<WalletActivity> Query(WalletDbContext db, string walletId)
    {
        var coins = db.Utxos.Where(u => u.Address.Account.WalletId == walletId);
        var credits = coins.Select(u => new
        {
            u.TxId, Received = u.AmountSat, Spent = 0L, u.ConfirmedHeight,
            Output = 1, Consumed = u.SpentByTxId != null, Mixed = u.IsCoinJoinOutput
        });

        // A missing UTXO may have a marker instead of a known spending transaction.
        var debits = coins.Where(u => u.SpentByTxId != null && u.SpentByTxId.Length == 64)
            .Select(u => new
            {
                TxId = u.SpentByTxId!, Received = 0L, Spent = u.AmountSat, ConfirmedHeight = (int?)null,
                Output = 0, Consumed = false, Mixed = false
            });

        return credits.Concat(debits).GroupBy(entry => entry.TxId).Select(g => new WalletActivity
        {
            TxId = g.Key,
            ReceivedSats = g.Sum(e => e.Received),
            SpentSats = g.Sum(e => e.Spent),
            Height = g.Max(e => e.ConfirmedHeight),
            OutputCount = g.Sum(e => e.Output),
            InputCount = g.Count() - g.Sum(e => e.Output),
            AnySpent = g.Any(e => e.Consumed),
            IsCoinJoin = g.Any(e => e.Mixed) || db.CoinJoinRecords.Any(c => c.TransactionId == g.Key)
        });
    }
}
