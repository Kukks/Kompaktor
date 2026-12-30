using Kompaktor.Behaviors;
using Kompaktor.Mapper;
using Kompaktor.Models;
using Kompaktor.Tests.E2E;
using Microsoft.Extensions.Logging.Abstractions;
using NBitcoin;
using WabiSabi.Crypto.Randomness;
using Xunit;

namespace Kompaktor.Tests;

public class RoundEventTests
{
    [Fact]
    public async Task BusyPaymentHandlerDoesNotDelayOtherMessageWaiters()
    {
        using var round = new TestRound();
        var logger = NullLogger.Instance;
        using var coordinator = new KompaktorRoundOperator(Network.RegTest, new FakeBlockchainBackend(),
            SecureRandom.Instance, logger);
        using var inbox = new KompaktorMessagingApi(logger, round, coordinator);
        var started = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        using var resume = new ManualResetEventSlim();
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(15));

        async Task ProcessPayment()
        {
            await inbox.WaitForMessage([1], timeout.Token, "payment").ConfigureAwait(false);
            started.TrySetResult();
            resume.Wait(timeout.Token);
        }

        // The xUnit synchronization context would dispatch the continuation off the inbox thread.
        var processing = await Task.Factory.StartNew(ProcessPayment, CancellationToken.None,
            TaskCreationOptions.None, TaskScheduler.Default);
        var next = inbox.WaitForMessage([2], timeout.Token, "acknowledgment");
        var delivery = Task.Run(() => round.Receive([1, 23]));
        try
        {
            await started.Task.WaitAsync(timeout.Token);
            await round.Receive([2, 34]).WaitAsync(TimeSpan.FromSeconds(5));
            Assert.Equal(new byte[] { 2, 34 }, await next.WaitAsync(timeout.Token));
        }
        finally
        {
            resume.Set();
            await Task.WhenAll(delivery, processing);
        }
    }

    [Fact]
    public async Task ConcurrentReadersSeeAllPublishedOutputs()
    {
        using var round = new TestRound();
        var start = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        const int writers = 16;
        const int perWriter = 32;
        var tasks = Enumerable.Range(0, writers).Select(async _ =>
        {
            await start.Task;
            for (var i = 0; i < perWriter; i++)
            {
                await round.AddOutput();
                var events = round.GetEventsSince(null).Count;
                var total = Assert.Single(round.Outputs).Value.Satoshi;
                Assert.True(total >= events, $"Cached {total} sats after {events} one-sat outputs");
            }
        }).ToArray();

        start.SetResult();
        await Task.WhenAll(tasks).WaitAsync(TimeSpan.FromSeconds(30));
        Assert.Equal(writers * perWriter, round.GetEventsSince(null).Count);
        Assert.Equal(writers * perWriter, Assert.Single(round.Outputs).Value.Satoshi);
    }

    [Theory]
    [InlineData(KompaktorStatus.Completed)]
    [InlineData(KompaktorStatus.Failed)]
    public async Task Round_finishes_after_async_payment_handlers(KompaktorStatus status)
    {
        var logger = NullLogger.Instance;
        var random = SecureRandom.Instance;
        var wallet = new Wallet(Network.RegTest, new Mnemonic(Wordlist.English, WordCount.Twelve), logger);
        using var coordinator = new KompaktorRoundOperator(Network.RegTest, new FakeBlockchainBackend(), random, logger);
        using var round = new TestRound();
        await round.Publish(KompaktorStatus.Broadcasting);
        var payment = new PendingWrite();
        using var client = new KompaktorRoundClient(random, Network.RegTest, round,
            new LocalKompaktorRoundApiFactory(coordinator), [payment], wallet, logger);

        var publication = round.Publish(status);
        try
        {
            await payment.Started.Task.WaitAsync(TimeSpan.FromSeconds(5));
            Assert.False(publication.IsCompleted);
            Assert.False(client.PhasesTask.IsCompleted);
        }
        finally
        {
            payment.Saved.TrySetResult();
        }
        await Task.WhenAll(publication, client.PhasesTask).WaitAsync(TimeSpan.FromSeconds(5));
    }

    private sealed class PendingWrite : KompaktorClientBaseBehaviorTrait
    {
        public TaskCompletionSource Started { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public TaskCompletionSource Saved { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

        protected override Task OnStatusChanged(object sender, KompaktorStatus phase)
        {
            Started.TrySetResult();
            return Saved.Task;
        }
    }

    private sealed class TestRound : KompaktorRound
    {
        public Task Receive(byte[] message) => AddEvent(new KompaktorRoundEventMessage(new MessageRequest(message)));

        public Task Publish(KompaktorStatus phase) => AddEvent(new KompaktorRoundEventStatusUpdate(phase));

        public Task AddOutput() => AddEvent(new KompaktorRoundEventOutputRegistered(
            new RegisterOutputRequest([], new TxOut(Money.Satoshis(1), Script.Empty)), []));
    }
}
