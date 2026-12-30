using System.Collections.Concurrent;
using NBitcoin;
using NBitcoin.RPC;
using NBitcoin.Scripting;

namespace Kompaktor.Blockchain;

/// <summary>
/// IBlockchainBackend adapter wrapping NBitcoin's RPCClient.
/// Address subscriptions are tracked but not polled — Bitcoin Core has no push notifications.
/// </summary>
public class BitcoinCoreBackend : IBlockchainBackend
{
    private readonly RPCClient _rpc;
    private readonly ConcurrentDictionary<Script, CancellationTokenSource> _subscriptions = new();
    private bool _connected;

    public BitcoinCoreBackend(RPCClient rpc)
    {
        _rpc = rpc;
    }

    public bool IsConnected => _connected;

    public async Task ConnectAsync(CancellationToken ct = default)
    {
        await _rpc.GetBlockCountAsync();
        _connected = true;
    }

    public async Task<UtxoInfo?> GetUtxoAsync(OutPoint outpoint, CancellationToken ct = default)
    {
        var result = await _rpc.GetTxOutAsync(outpoint.Hash, (int)outpoint.N, cancellationToken: ct);
        if (result is null) return null;
        return new UtxoInfo(
            outpoint,
            new TxOut(result.TxOut.Value, result.TxOut.ScriptPubKey),
            result.Confirmations,
            result.IsCoinBase);
    }

    public async Task<IList<UtxoInfo>> GetUtxosForScriptAsync(Script scriptPubKey, CancellationToken ct = default)
        => (await GetUtxosForScriptsAsync([scriptPubKey], ct))[scriptPubKey].ToList();

    public async Task<ILookup<Script, UtxoInfo>> GetUtxosForScriptsAsync(IEnumerable<Script> scripts, CancellationToken ct = default)
    {
        if (_rpc.Network != Network.RegTest)
            throw new NotSupportedException("Configure an Electrum backend for wallet sync outside regtest.");

        var watched = scripts.ToHashSet();
        if (watched.Count == 0) return Enumerable.Empty<UtxoInfo>().ToLookup(u => u.TxOut.ScriptPubKey);
        for (var attempt = 0; attempt < 3; attempt++)
        {
            ct.ThrowIfCancellationRequested();
            if (await ScanRegtestAsync(watched, ct) is { } snapshot) return snapshot;
        }
        throw new InvalidOperationException("The chain tip kept changing during wallet sync. Retry the scan.");
    }

    private async Task<ILookup<Script, UtxoInfo>?> ScanRegtestAsync(HashSet<Script> watched, CancellationToken ct)
    {
        var tip = await _rpc.GetBestBlockHashAsync(ct);
        var descriptors = watched.Select(s => OutputDescriptor.NewRaw(s, _rpc.Network));
        var scan = await _rpc.StartScanTxoutSetAsync(new ScanTxoutSetParameters(descriptors), ct);
        if (!scan.Success) throw new InvalidOperationException("The UTXO scan did not complete.");
        var candidates = scan.Outputs.Select(o => o.Coin.Outpoint).ToHashSet();

        // The chainstate scan excludes the mempool. gettxout also filters pending spends.
        foreach (var id in await _rpc.GetRawMempoolAsync(ct))
        {
            var tx = await _rpc.GetRawTransactionAsync(id, throwIfNotFound: false, cancellationToken: ct);
            if (tx is null) continue;
            for (var i = 0; i < tx.Outputs.Count; i++)
                if (watched.Contains(tx.Outputs[i].ScriptPubKey))
                    candidates.Add(new OutPoint(id, (uint)i));
        }

        var utxos = new List<UtxoInfo>();
        foreach (var candidate in candidates)
            if (await GetUtxoAsync(candidate, ct) is { } utxo) utxos.Add(utxo);
        if (tip != await _rpc.GetBestBlockHashAsync(ct)) return null;
        return utxos.ToLookup(u => u.TxOut.ScriptPubKey);
    }

    public async Task<Transaction?> GetTransactionAsync(uint256 txId, CancellationToken ct = default)
    {
        try
        {
            return await _rpc.GetRawTransactionAsync(txId);
        }
        catch (RPCException ex) when (ex.RPCCode == RPCErrorCode.RPC_INVALID_ADDRESS_OR_KEY)
        {
            return null;
        }
    }

    public async Task<uint256> BroadcastAsync(Transaction tx, CancellationToken ct = default)
    {
        // Pass maxfeerate=0 to skip the per-kVB fee rate check;
        // the node's -maxtxfee still caps the absolute fee.
        var resp = await _rpc.SendCommandAsync("sendrawtransaction", tx.ToHex(), 0);
        resp.ThrowIfError();
        return uint256.Parse(resp.Result.ToString()!);
    }

    public Task SubscribeAddressAsync(Script scriptPubKey, CancellationToken ct = default)
    {
        _subscriptions.TryAdd(scriptPubKey, new CancellationTokenSource());
        return Task.CompletedTask;
    }

    public Task UnsubscribeAddressAsync(Script scriptPubKey, CancellationToken ct = default)
    {
        if (_subscriptions.TryRemove(scriptPubKey, out var cts))
            cts.Cancel();
        return Task.CompletedTask;
    }

    public event EventHandler<AddressNotification>? AddressNotified;

    public async Task<FeeRate> EstimateFeeAsync(int confirmationTarget = 6, CancellationToken ct = default)
    {
        var result = await _rpc.EstimateSmartFeeAsync(confirmationTarget);
        return result.FeeRate;
    }

    public async Task<int> GetBlockHeightAsync(CancellationToken ct = default)
    {
        return await _rpc.GetBlockCountAsync(ct);
    }

    public ValueTask DisposeAsync()
    {
        foreach (var kvp in _subscriptions)
        {
            kvp.Value.Cancel();
            kvp.Value.Dispose();
        }
        _subscriptions.Clear();
        return ValueTask.CompletedTask;
    }
}
