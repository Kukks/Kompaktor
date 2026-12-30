using Microsoft.Extensions.Logging;

namespace Kompaktor.Utils;

public static class TaskUtils
{
    /// <summary>
    /// Loops a task until the stop condition is met, with randomized inter-iteration delays
    /// to prevent timing fingerprinting by a malicious coordinator.
    /// </summary>
    public static async Task Loop(Func<Task> task, Func<bool> stop, ILogger logger, string name,
        CancellationToken cancellationToken)
    {
        var backoff = 0;
        while (!stop() && !cancellationToken.IsCancellationRequested)
        {
            try
            {
                await task();
                backoff = 0;
            }
            catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
            {
                break;
            }
            catch (Exception e)
            {
                logger.LogException($"Error with loop task: {name}", e);
                backoff = Math.Min(5000, Math.Max(250, backoff * 2));
            }
            try
            {
                await Task.Delay(backoff + Random.Shared.Next(50, 200), cancellationToken);
            }
            catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
            {
                break;
            }
        }
    }
}
