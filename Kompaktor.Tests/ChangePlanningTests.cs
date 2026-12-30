using Kompaktor.Behaviors;
using Kompaktor.Credentials;
using Kompaktor.Mapper;
using Kompaktor.Models;
using Kompaktor.Tests.E2E;
using Kompaktor.Utils;
using Microsoft.Extensions.Logging.Abstractions;
using NBitcoin;
using WabiSabi.Crypto;
using WabiSabi.Crypto.Randomness;
using Xunit;

namespace Kompaktor.Tests;

public class ChangePlanningTests
{
    [Fact]
    public async Task Equal_value_credit_arriving_during_registration_does_not_strand_change()
    {
        const long amount = 10_000_000;
        var random = SecureRandom.Instance;
        var secret = new CredentialIssuerSecretKey(random);
        var issuer = new CredentialIssuer(secret, random, amount * 2);
        var requester = new WabiSabiClient(secret.ComputeCredentialIssuerParameters(), random, amount * 2);
        var zero = requester.CreateRequestForZeroAmount();
        var zeros = requester.HandleResponse(issuer.HandleRequest(zero.CredentialsRequest), zero.CredentialsResponseValidation);
        var request = requester.CreateRequest([amount, amount], zeros, CancellationToken.None);
        var credits = requester.HandleResponse(issuer.HandleRequest(request.CredentialsRequest),
            request.CredentialsResponseValidation).Select(c => new BlindedCredential(c)).ToArray();

        var logger = NullLogger.Instance;
        var wallet = new Wallet(Network.RegTest, new Mnemonic(Wordlist.English, WordCount.Twelve), logger);
        using var coordinator = new KompaktorRoundOperator(Network.RegTest, new FakeBlockchainBackend(), random, logger);
        var factory = new LocalKompaktorRoundApiFactory(coordinator);
        using var round = new PlanningRound();
        await round.Open(issuer);
        var change = new SelfSendChangeBehaviorTrait(() => wallet.GetAddress().ScriptPubKey, TimeSpan.Zero);
        var gate = new HoldOutputRegistration();
        using var client = new KompaktorRoundClient(random, Network.RegTest, round, factory, [change, gate], wallet, logger);

        client.AllCredentials.TryAdd(credits[0].Mac.Serial(), credits[0]);
        await WaitForPlan();
        await client.OutputRegistrationLock.WaitAsync();
        try
        {
            // Registration can spend a later credit of the same value as the one seen by the planner.
            var first = Assert.Single(client.RemainingPlannedOutputs());
            client.AllCredentials.TryAdd(credits[1].Mac.Serial(), credits[1]);
            client.Identities.Add(new KompaktorIdentity(factory.Create(), [], [first], [credits[1].Mac], [], null, false));
            Assert.Empty(client.RemainingPlannedOutputs());
            Assert.Equal(credits[0].Mac, Assert.Single(client.AvailableCredentials).Mac);
        }
        finally
        {
            client.OutputRegistrationLock.Release();
        }
        await WaitForPlan();
        Assert.Equal(2, client.AllocatedPlannedOutputs.Count);

        async Task WaitForPlan()
        {
            using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(5));
            while (client.RemainingPlannedOutputs().Length == 0 && !timeout.IsCancellationRequested)
                await Task.Delay(20);
            var output = Assert.Single(client.RemainingPlannedOutputs());
            Assert.Equal(amount, output.EffectiveCost(round.RoundEventCreated.FeeRate).Satoshi);
        }
    }

    private sealed class HoldOutputRegistration : KompaktorClientBaseBehaviorTrait
    {
        private readonly TaskCompletionSource _release = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public override void Start(KompaktorRoundClient client) => client.FinishedOutputRegistration += _ => _release.Task;
        public override void Dispose() => _release.TrySetResult();
    }

    private sealed class PlanningRound : KompaktorRound
    {
        public async Task Open(CredentialIssuer issuer)
        {
            var amounts = new MoneyRange(Money.Satoshis(10_000), Money.Coins(1));
            var timeout = TimeSpan.FromMinutes(1);
            await AddEvent(new KompaktorRoundEventCreated("change", new FeeRate(2m), timeout, timeout, timeout,
                new(1, 5), amounts, new(1, 5), amounts,
                new() { [CredentialType.Amount] = CredentialType.Amount.CredentialConfiguration(issuer) }));
            await AddEvent(new KompaktorRoundEventStatusUpdate(KompaktorStatus.OutputRegistration));
        }
    }
}
