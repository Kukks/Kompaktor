using System.Collections.Concurrent;
using System.Diagnostics.CodeAnalysis;
using System.Runtime.CompilerServices;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Text.Json.Serialization.Metadata;

namespace Kompaktor.Blockchain;

/// <summary>
/// Low-level Electrum Stratum JSON-RPC client over TCP/SSL.
/// Handles request/response correlation via message IDs and subscription notification dispatch.
/// </summary>
public class ElectrumClient : IDisposable
{
    // Only the untrimmed client accepts arbitrary caller-defined objects as RPC parameters.
    [FeatureGuard(typeof(RequiresUnreferencedCodeAttribute))]
    [FeatureGuard(typeof(RequiresDynamicCodeAttribute))]
    private static bool CanReflect => RuntimeFeature.IsDynamicCodeSupported && JsonSerializer.IsReflectionEnabledByDefault;

    private static readonly JsonTypeInfo RequestType = CanReflect
        ? JsonSerializerOptions.Default.GetTypeInfo(typeof(ElectrumRequest))
        : ElectrumJsonContext.Default.ElectrumRequest;

    private readonly StreamReader _reader;
    private readonly StreamWriter _writer;
    private readonly ConcurrentDictionary<int, TaskCompletionSource<JsonElement>> _pending = new();
    private readonly SemaphoreSlim _writeLock = new(1, 1);
    private int _nextId;
    private readonly CancellationTokenSource _readCts = new();
    private volatile bool _closed;
    private int _disposed;
    public bool IsConnected => !_closed;

    public event Action<string, JsonElement>? OnNotification;

    public ElectrumClient(Stream stream)
    {
        _reader = new StreamReader(stream, Encoding.UTF8);
        _writer = new StreamWriter(stream) { AutoFlush = true, NewLine = "\n" };
        StartReadLoop();
    }

    public async Task<JsonElement> RequestAsync(string method, object[] parameters, CancellationToken ct = default)
    {
        var id = Interlocked.Increment(ref _nextId);
        var request = JsonSerializer.Serialize(new ElectrumRequest("2.0", id, method, parameters), RequestType);

        var tcs = new TaskCompletionSource<JsonElement>(TaskCreationOptions.RunContinuationsAsynchronously);
        _pending[id] = tcs;
        try
        {
            if (_closed) throw new IOException("Electrum connection closed.");
            await _writeLock.WaitAsync(ct);
            try
            {
                await _writer.WriteLineAsync(request.AsMemory(), ct);
            }
            finally
            {
                _writeLock.Release();
            }

            return await tcs.Task.WaitAsync(ct);
        }
        finally
        {
            _pending.TryRemove(id, out _);
        }
    }

    private void StartReadLoop()
    {
        var token = _readCts.Token;
        _ = Task.Run(async () =>
        {
            try
            {
                while (!token.IsCancellationRequested)
                {
                    var line = await _reader.ReadLineAsync(token);
                    if (line is null) break;

                    try
                    {
                        using var doc = JsonDocument.Parse(line);
                        var root = doc.RootElement;

                        if (root.TryGetProperty("id", out var idProp) && idProp.ValueKind == JsonValueKind.Number)
                        {
                            var id = idProp.GetInt32();
                            if (_pending.TryRemove(id, out var tcs))
                            {
                                if (root.TryGetProperty("error", out var error) && error.ValueKind != JsonValueKind.Null)
                                    tcs.TrySetException(new ElectrumException(error.ToString()));
                                else if (root.TryGetProperty("result", out var result))
                                    tcs.TrySetResult(result.Clone());
                                else
                                    tcs.TrySetResult(default);
                            }
                        }
                        else if (root.TryGetProperty("method", out var methodProp))
                        {
                            var method = methodProp.GetString()!;
                            var parameters = root.TryGetProperty("params", out var p)
                                ? p.Clone()
                                : default;
                            OnNotification?.Invoke(method, parameters);
                        }
                    }
                    catch (JsonException)
                    {
                        // Skip malformed messages
                    }
                }
            }
            catch (OperationCanceledException) { }
            catch (IOException) { }
            finally
            {
                _closed = true;
                foreach (var request in _pending.Values)
                    request.TrySetException(new IOException("Electrum connection closed."));
            }
        });
    }

    public void Dispose()
    {
        if (Interlocked.Exchange(ref _disposed, 1) != 0) return;
        _closed = true;
        foreach (var request in _pending.Values)
            request.TrySetCanceled();
        _readCts.Cancel();
        _readCts.Dispose();
    }
}

internal sealed record ElectrumRequest(string jsonrpc, int id, string method, object[] @params);

[JsonSerializable(typeof(ElectrumRequest))]
[JsonSerializable(typeof(string))]
[JsonSerializable(typeof(int))]
[JsonSerializable(typeof(bool))]
[JsonSerializable(typeof(long))]
[JsonSerializable(typeof(JsonElement))]
internal partial class ElectrumJsonContext : JsonSerializerContext { }

public class ElectrumException : Exception
{
    public ElectrumException(string message) : base(message) { }
}
