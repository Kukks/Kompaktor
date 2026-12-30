using Kompaktor.Contracts;
using Kompaktor.Models;
using Kompaktor.Utils;
using Microsoft.Extensions.Logging;
using NBitcoin;

namespace Kompaktor.Behaviors.InteractivePayments;

public class InteractivePaymentSenderBehaviorTrait : KompaktorClientBaseBehaviorTrait
{
    private  ILogger Logger => Client.Logger;
    private readonly IOutboundPaymentManager _outboundPaymentManager;
    private readonly IKompaktorPeerCommunicationApi _communicationApi;

    /// <summary>
    /// Timeout for waiting for the receiver's intent-pay acknowledgement.
    /// Higher values improve reliability over Tor but delay round progress.
    /// </summary>
    public TimeSpan IntentPayTimeout { get; init; } = TimeSpan.FromSeconds(10);

    public InteractivePaymentSenderBehaviorTrait( IOutboundPaymentManager outboundPaymentManager,
        IKompaktorPeerCommunicationApi communicationApi)
    {
        _outboundPaymentManager = outboundPaymentManager;
        _communicationApi = communicationApi;
    }

    private readonly CancellationTokenSource _cts = new();

    public override void Start(KompaktorRoundClient client)
    {
        base.Start(client);
        Client.StartCoinSelection += OnStartCoinSelection;
        Client.FinishedCoinRegistration += OnFinishedCoinRegistration;
        Client.StartSigning += OnStartSigning;
    }

    private async Task OnStartSigning(object sender)
    {
        if (_preparingPayments)
            throw new InvalidOperationException("Payment preparation did not finish.");

        Client.DoNotSignKillSwitches.AddOrReplace(this, Committed.Any(flow => !flow.CanSign));
        foreach (var interactivePendingPaymentSenderFlow in Committed)
        {
            interactivePendingPaymentSenderFlow.TxId = Client.GetTransaction().GetHash();
        }
        Logger.LogInformation("interactive payment sender can sign: {0}",
            Committed.All(flow => flow.CanSign));
        await Task.WhenAll(Committed.Select(flow => flow.WaitUntilOkToSign(_cts.Token)));

        Client.DoNotSignKillSwitches.AddOrReplace(this, Committed.Any(flow => !flow.CanSign));
        
        Logger.LogInformation("interactive payment sender can sign: {0}",
            Committed.All(flow => flow.CanSign));
    }

    public InteractivePendingPaymentSenderFlow[] Committed { get; private set; } = [];
    private List<PendingPayment> _toFulfill = [];
    private bool _preparingPayments;

    /// <summary>
    ///  Check that the previously selected coins and payments were selected and that the payments can be cmmitted to, else use whatever coins were registered and try to fulfill as many othe rpayments as possible
    /// </summary>
    /// <param name="sender"></param>
    private async Task OnFinishedCoinRegistration(object sender)
    {
        if (_toFulfill.Count == 0) return;
        _preparingPayments = true;
        var credentials =
            Client!.AvailableCredentialsForTrait(this);
        // Mark all credentials as allocated immediately to prevent receiver trait from consuming them
        foreach (var cred in credentials)
        {
            Client.AllocatedCredentials.TryAdd(cred.Mac.Serial(), this);
        }
        var credentialsAmounts = credentials.Select(credential => Money.Satoshis(credential.Value)).ToArray();

        var computed = await ComputePendingPayments(credentialsAmounts, _toFulfill.ToArray(), true);
        var tasks = new List<Task>();
        var flows = new List<InteractivePendingPaymentSenderFlow>();
        foreach (var flow in computed.SelectedPayments.Select(payment =>
                     new InteractivePendingPaymentSenderFlow(Logger, payment, _communicationApi)))
        {
            flows.Add(flow);
            tasks.Add(flow.SignalIntentPay(new CancellationTokenSource(IntentPayTimeout).Token));
        }

        await Task.WhenAll(tasks);
        foreach (var failed in flows.Where(flow => !flow.Continue).ToArray())
        {
            await _outboundPaymentManager.BreakCommitment(failed.Payment.Id);
        }


        flows = flows.Where(flow => flow.Continue).ToList();
        Client.DoNotSignKillSwitches.AddOrReplace(this, flows.Any(flow => !flow.SignalReady));
        var workingCredentials = credentials.ToList();
        tasks = new List<Task>();
        foreach (var flow in flows)
        {
            if (flow.P3 is null)
            {
                Logger.LogInformation("Payment {0} will run but non-interactively", flow.Payment.Id);
                Client.AllocatedPlannedOutputs.TryAdd(flow.Payment.TxOut(), this);
                flow.RegisteredOutput = true;
                continue;
            }

            while (workingCredentials.All(credential => credential.Value != flow.Payment.Amount.Satoshi))
            {
                var c1 = workingCredentials.First();
                var c2 = workingCredentials.LastOrDefault(blindedCredential =>
                    blindedCredential.Value != 0 && blindedCredential != c1) ?? workingCredentials.Last();

                // If only one credential remains, generate a zero to pair with it
                if (ReferenceEquals(c1, c2))
                {
                    var zeroCreds = await Client.Generate0Credentials();
                    foreach (var zeroCred in zeroCreds)
                    {
                        Client.AllocatedCredentials.TryAdd(zeroCred.Mac.Serial(), this);
                    }
                    workingCredentials.AddRange(zeroCreds);
                    c2 = zeroCreds.First();
                }
                var sum = c1.Value + c2.Value;
                var o1 = flow.Payment.Amount.Satoshi >= (c1.Value + c2.Value)
                    ? (c1.Value + c2.Value)
                    : flow.Payment.Amount.Satoshi;
                var o2 = sum - o1;

                Client.AllocatedCredentials.TryAdd(c1.Mac.Serial(), this);
                Client.AllocatedCredentials.TryAdd(c2.Mac.Serial(), this);
                var newCreds = await Client.Reissue([c1, c2], [o1, o2]);

                // Mark new credentials as allocated to prevent receiver trait from consuming them
                foreach (var newCred in newCreds)
                {
                    Client.AllocatedCredentials.TryAdd(newCred.Mac.Serial(), this);
                }

                workingCredentials.AddRange(newCreds);
                workingCredentials.Remove(c1);
                workingCredentials.Remove(c2);
                
            }

            // workingCredentials.AddRange(await Client.Generate0Credentials());
            var credential = workingCredentials.First(credential => credential.Value == flow.Payment.Amount.Satoshi);
            // var zeroCredential = workingCredentials.First(credential => credential.Value == 0);


            workingCredentials.Remove(credential);
            // workingCredentials.Remove(zeroCredential);
            Client.AllocatedCredentials.TryAdd(credential.Mac.Serial(), this);
            // Client.AllocatedCredentials.TryAdd(zeroCredential.Mac.Serial(), this);
            flow.AssignedCredentials = new[] {credential};
            // flow.AssignedCredentials = new[] {credential, zeroCredential};
            
            tasks.Add(flow.SendPayment(_cts.Token).ContinueWith(task =>
            {
                if (flow.P5 is null)
                {
                    foreach (var flowAssignedCredential in flow.AssignedCredentials)
                    {
                        Client.AllocatedCredentials.TryRemove(flowAssignedCredential.Mac.Serial(), out _);
                    }
                }
            }));
        }

        await Task.WhenAll(tasks);
        //
        // var processManuallyIfPossible = flows.Where(flow => flow.P5 is null).ToDictionary(flow => flow.Payment, flow => flow);
        // credentials =
        //     Client!.AvailableCredentialsForTrait(this);
        // credentialsAmounts = credentials.Select(credential => Money.Satoshis(credential.Value)).ToArray();
        //
        // computed = await ComputePendingPayments(credentialsAmounts, processManuallyIfPossible.Keys.ToArray(), false);
        // foreach (var payment in processManuallyIfPossible)
        // {
        //     if(computed.SelectedPayments.Contains(payment.Key))
        //     {
        //         Client.AllocatedPlannedOutputs.TryAdd(payment.Key.TxOut(), this);
        //         payment.Value.RegisteredOutput = true;
        //     }
        //     else
        //     {
        //         await _outboundPaymentManager.BreakCommitment(payment.Key.Id);
        //         
        //     }
        //     
        // }
        // flows = flows.Where(flow => flow.P3 is not null || flow.RegisteredOutput).ToList();
        //
        while (Client.AllocatedSelectedCoins.FirstOrDefault(pair => pair.Value == this) is
               {Key: not null, Value: not null} pair)
        {
            Client.AllocatedSelectedCoins.AddOrReplace(pair.Key, null);
        }

        // Release leftover credentials (change from reissues) so other traits can use them
        foreach (var leftover in workingCredentials)
        {
            Client.AllocatedCredentials.TryRemove(leftover.Mac.Serial(), out _);
        }

        Committed = flows.ToArray();
        _preparingPayments = false;
        _ = Task.WhenAll(flows.Select(flow => flow.WaitForReadyToSignal(_cts.Token))).ContinueWith(task =>
        {
            Logger.LogInformation("All send flows completed, ready to sign: {0}",
                flows.All(flow => flow.SignalReady));
            Client.DoNotSignKillSwitches.AddOrReplace(this, flows.Any(flow => !flow.SignalReady));
        });
        Logger.LogInformation("Committed to handling {0} payments", Committed.Length);
    }


    /// <summary>
// select the optimal number of payments to pay with the available coins
    /// </summary>
    /// <param name="coins">the available coins</param>
    /// <param name="list">the list of pending payments</param>
    /// <param name="commit">COmmit to paying, and if false, skip that payment </param>
    /// <returns></returns>
    private async Task<(List<PendingPayment> SelectedPayments, Money[] RequiredCoins)> ComputePendingPayments(
        Money[] inputCoins,
        PendingPayment[] list, bool commit)
    {
        var toFulfill = new List<PendingPayment>();
        var toFulfillAmount = Money.Zero;
        var payments = list.OrderByDescending(p => p.Amount).ToList();
        var availableCoins = inputCoins.OrderDescending().ToList();
        var selectedCoins = new List<Money>();

        var feerate = Client.Round.RoundEventCreated.FeeRate;
        foreach (var payment in payments)
        {
            var balance = selectedCoins.Sum() - toFulfillAmount;
            Money remainingPayment = payment.TxOut().EffectiveCost(feerate) - balance;
            var currentSelectedCoins = new List<Money>();

            foreach (var coin in availableCoins.ToList()) // Clone list to modify during iteration
            {
                if (coin >= remainingPayment)
                {
                    currentSelectedCoins.Add(coin);
                    remainingPayment -= coin;
                    availableCoins.Remove(coin); // Remove coin from available pool
                }

                // If we have fulfilled the payment
                if (remainingPayment <= Money.Zero)
                {
                    break;
                }
            }

            // If we can fully fulfill the payment, add to the selected coins and fulfill the payment
            if (remainingPayment.Satoshi <= 0 && (!commit || await _outboundPaymentManager.Commit(payment.Id)))
            {
                selectedCoins.AddRange(currentSelectedCoins);
                toFulfill.Add(payment);
                toFulfillAmount += payment.TxOut().EffectiveCost(feerate);
            }
        }
        return (toFulfill, selectedCoins.ToArray());
    }

    private async Task OnStartCoinSelection(object sender)
    {
        var cc = Client.RemainingCoinCandidates;
        if (cc?.Any() is not true)
        {
            return;
        }

        var ccc = cc.Value.ToDictionary(coin => coin,
            coin => coin.EstimateEffectiveValue(Client.Round.RoundEventCreated.FeeRate));
        var payments = (await _outboundPaymentManager.GetOutboundPendingPayments(false))
            .OrderByDescending(payment => payment is InteractivePendingPayment).ToArray();
        var computed = await ComputePendingPayments(ccc.Values.ToArray(),
            payments, false);
        if (!computed.Item1.Any())
        {
            return;
        }
        //
        // var selectedPayments = new Dictionary<PendingPayment, InteractivePendingPaymentSenderFlow>();
        // foreach (var selectedPayment in computed.SelectedPayments)
        // {
        //     
        //     var flow = new InteractivePendingPaymentSenderFlow(selectedPayment, _communicationApi);
        //     
        //     await flow.SignalIntentPay(cts.Token);
        //     if (flow.Continue)
        //     {
        //         selectedPayments.Add(selectedPayment, flow);
        //     }
        // }
        // if(selectedPayments.Keys.Count != computed.SelectedPayments.Count)
        // {
        //     computed = await ComputePendingPayments(ccc.Values.ToArray(),
        //         payments, false);
        //   
        // }


        // make use of InteractivePendingPaymentSenderFlow to signal intent to pay if the payment is interactive
        // otherwise just use it as normal
        // if it is interactive but urgent, do it as normal payment
        // we can check if signalling failed (because it is not interactive or because the eceiver is offfline by checking if the P3 is null)

        // clean up the computed payments  list, and see 
        // if we can add more payments to the list due to reduction of payments and excess coins


        // Allocate selected coins to the client
        foreach (var effectiveValue in computed.Item2)
        {
            var coin = ccc.First(pair => pair.Value == effectiveValue).Key;
            ccc.Remove(coin);
            Client.AllocatedSelectedCoins.TryAdd(coin, this);
        }

        _toFulfill = computed.Item1;
    }


    protected override async Task OnStatusChanged(object sender, KompaktorStatus phase)
    {
        switch (phase)
        {
            case KompaktorStatus.Failed:
            {
                
                foreach (var payment in Committed)
                {
                    await _outboundPaymentManager.BreakCommitment(payment.Payment.Id);
                }

                break;
            }
            case KompaktorStatus.Completed:
            {
                var manual = Committed.Where(flow => flow.RegisteredOutput).Select(flow => flow.Payment.Id).ToArray();
                if (manual.Length > 0 && Client.GetTransaction() is { } tx)
                    await _outboundPaymentManager.CompleteOnChain(manual, tx);

                foreach (var flow in Committed.Where(flow => flow.Proof is not null))
                    await _outboundPaymentManager.AddProof(flow.Payment.Id, flow.Proof!);

                foreach (var flow in Committed.Where(flow => !flow.CanSign))
                {
                    await _outboundPaymentManager.BreakCommitment(flow.Payment.Id);
                }
                break;
            }
        }
    }


    public override void Dispose()
    {
        Client.StartCoinSelection -= OnStartCoinSelection;
        Client.FinishedCoinRegistration -= OnFinishedCoinRegistration;
        Client.StartSigning -= OnStartSigning;
        _cts.Cancel();
    }
}
