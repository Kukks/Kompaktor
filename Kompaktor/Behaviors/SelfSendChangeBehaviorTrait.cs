using Kompaktor.Models;
using Kompaktor.Utils;
using Microsoft.Extensions.Logging;
using NBitcoin;

namespace Kompaktor.Behaviors;

public class SelfSendChangeBehaviorTrait : KompaktorClientBaseBehaviorTrait
{
    private ILogger Logger => Client.Logger;
    private readonly Func<Script> _changeAddressFetcher;
    private readonly TimeSpan? _timeBeforeOutputTimeout;

    public SelfSendChangeBehaviorTrait(Func<Script> changeAddressFetcher, TimeSpan timeBeforeOutputTimeout)
    {
        _changeAddressFetcher = changeAddressFetcher;
        //  _timeBeforeOutputTimeout = timeBeforeOutputTimeout;
    }

    public override void Start(KompaktorRoundClient client)
    {
        base.Start(client);
        Client.FinishedOutputRegistration += sender =>
        {
            _ = TaskUtils.Loop(OnOutputTimeout, () => Client.Round.Status != KompaktorStatus.OutputRegistration, Logger,
                "SelfSendChangeBehaviorTrait", _cts.Token);
            return Task.CompletedTask;
        };
        _cts = new CancellationTokenSource();
        Client.DoNotSignKillSwitches.AddOrReplace(this, true);
    }

    private CancellationTokenSource _cts;

    public override void Dispose()
    {
        _cts?.Cancel();
        base.Dispose();
    }

    private async Task OnOutputTimeout()
    {
        if (_timeBeforeOutputTimeout is not null && !(Client.Round.OutputPhaseEnd - DateTimeOffset.UtcNow >
                                                      _timeBeforeOutputTimeout))
        {
            return;
        }

        await Client.OutputRegistrationLock.WaitAsync(_cts.Token);
        try
        {
            // Registration selects credits by value, so a planned output cannot reserve a specific serial.
            var available = Client.AvailableCredentials.Sum(c => c.Value);
            var fee = Client.Round.RoundEventCreated.FeeRate;
            var planned = Client.RemainingPlannedOutputs().Sum(o => o.EffectiveCost(fee));
            var change = Money.Satoshis(available) - planned;

            if (!Client.Round.RoundEventCreated.OutputAmount.Contains(change))
            {
                Client.DoNotSignKillSwitches.AddOrReplace(this, false);
                return;
            }

            var txout = new TxOut(change, _changeAddressFetcher());
            txout.Value = txout.EffectiveValue(fee);
            if (Client.Round.RoundEventCreated.OutputAmount.Contains(txout.Value))
            {
                Logger.LogInformation($"Adding change output {txout.Value} to the transaction");
                Client.AllocatedPlannedOutputs.TryAdd(txout, this);
            }

            Client.DoNotSignKillSwitches.AddOrReplace(this, false);
        }
        finally
        {
            Client.OutputRegistrationLock.Release();
        }
    }
}
