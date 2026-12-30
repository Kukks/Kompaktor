using Kompaktor.Contracts;
using System.Net.Http.Headers;
using System.Net.WebSockets;
using Kompaktor.Credentials;
using Kompaktor.Errors;
using Kompaktor.Models;

namespace Kompaktor.Server;

/// <summary>
/// Maps Kompaktor coordinator API endpoints to ASP.NET Core Minimal API routes.
/// </summary>
public static class KompaktorEndpoints
{
    public static void MapKompaktorEndpoints(this WebApplication app)
    {
        app.UseWebSockets();
        var group = app.MapGroup("/api/round/{roundId}")
            .WithTags("Kompaktor Round")
            .RequireRateLimiting("protocol");

        group.MapGet("/connect", async (string roundId, HttpContext ctx, KompaktorRoundManager manager) =>
        {
            if (!ctx.WebSockets.IsWebSocketRequest)
            {
                ctx.Response.StatusCode = StatusCodes.Status400BadRequest;
                return;
            }
            var op = manager.GetOperator(roundId);
            if (op is null || !AuthenticationHeaderValue.TryParse(ctx.Request.Headers.Authorization, out var auth) ||
                auth.Scheme != "Bearer" || auth.Parameter is not { } secret || !op.Connect(secret))
            {
                ctx.Response.StatusCode = StatusCodes.Status403Forbidden;
                return;
            }
            try
            {
                using var socket = await ctx.WebSockets.AcceptWebSocketAsync();
                using var lifetime = CancellationTokenSource.CreateLinkedTokenSource(ctx.RequestAborted);
                var round = op.RoundEventCreated;
                lifetime.CancelAfter(round.InputTimeout + round.OutputTimeout + round.SigningTimeout);
                await socket.ReceiveAsync(new Memory<byte>(new byte[1]), lifetime.Token);
            }
            catch (OperationCanceledException) { }
            catch (WebSocketException) { }
            finally
            {
                op.Disconnect(secret);
            }
        });

        group.MapPost("/pre-register-input", async (string roundId, RegisterInputQuoteRequest request, KompaktorRoundManager manager) =>
        {
            var op = manager.GetOperator(roundId);
            if (op is null) return Results.NotFound(new { error = "Round not found" });
            try
            {
                var result = await op.PreRegisterInput(request);
                return Results.Ok(result);
            }
            catch (KompaktorProtocolException ex)
            {
                return Results.BadRequest(new { error = ex.Message, code = ex.ErrorCode.ToString() });
            }
        });

        group.MapPost("/register-input", async (string roundId, RegisterInputRequest request, KompaktorRoundManager manager) =>
        {
            var op = manager.GetOperator(roundId);
            if (op is null) return Results.NotFound(new { error = "Round not found" });
            try
            {
                var result = await op.RegisterInput(request);
                return Results.Ok(result);
            }
            catch (KompaktorProtocolException ex)
            {
                return Results.BadRequest(new { error = ex.Message, code = ex.ErrorCode.ToString() });
            }
        });

        group.MapPost("/reissue-credentials", async (string roundId, CredentialReissuanceRequest request, KompaktorRoundManager manager) =>
        {
            var op = manager.GetOperator(roundId);
            if (op is null) return Results.NotFound(new { error = "Round not found" });
            try
            {
                var result = await op.ReissueCredentials(request);
                return Results.Ok(result);
            }
            catch (KompaktorProtocolException ex)
            {
                return Results.BadRequest(new { error = ex.Message, code = ex.ErrorCode.ToString() });
            }
        });

        group.MapPost("/register-output", async (string roundId, RegisterOutputRequest request, KompaktorRoundManager manager) =>
        {
            var op = manager.GetOperator(roundId);
            if (op is null) return Results.NotFound(new { error = "Round not found" });
            try
            {
                var result = await op.RegisterOutput(request);
                return Results.Ok(result);
            }
            catch (KompaktorProtocolException ex)
            {
                return Results.BadRequest(new { error = ex.Message, code = ex.ErrorCode.ToString() });
            }
        });

        group.MapPost("/sign", async (string roundId, SignRequest request, KompaktorRoundManager manager) =>
        {
            var op = manager.GetOperator(roundId);
            if (op is null) return Results.NotFound(new { error = "Round not found" });
            try
            {
                var result = await op.Sign(request);
                return Results.Ok(result);
            }
            catch (KompaktorProtocolException ex)
            {
                return Results.BadRequest(new { error = ex.Message, code = ex.ErrorCode.ToString() });
            }
        });

        group.MapPost("/ready-to-sign", async (string roundId, ReadyToSignRequest request, KompaktorRoundManager manager) =>
        {
            var op = manager.GetOperator(roundId);
            if (op is null) return Results.NotFound(new { error = "Round not found" });
            try
            {
                await op.ReadyToSign(request);
                return Results.Ok();
            }
            catch (KompaktorProtocolException ex)
            {
                return Results.BadRequest(new { error = ex.Message, code = ex.ErrorCode.ToString() });
            }
        });

        // Batch endpoints — reduce round-trips for clients with multiple inputs
        group.MapPost("/batch-pre-register-input", async (string roundId, BatchPreRegisterInputRequest request, KompaktorRoundManager manager) =>
        {
            var op = manager.GetOperator(roundId);
            if (op is null) return Results.NotFound(new { error = "Round not found" });
            var result = await op.BatchPreRegisterInput(request);
            return Results.Ok(result);
        });

        group.MapPost("/batch-register-input", async (string roundId, BatchRegisterInputRequest request, KompaktorRoundManager manager) =>
        {
            var op = manager.GetOperator(roundId);
            if (op is null) return Results.NotFound(new { error = "Round not found" });
            var result = await op.BatchRegisterInput(request);
            return Results.Ok(result);
        });

        group.MapPost("/batch-sign", async (string roundId, BatchSignRequest request, KompaktorRoundManager manager) =>
        {
            var op = manager.GetOperator(roundId);
            if (op is null) return Results.NotFound(new { error = "Round not found" });
            var result = await op.BatchSign(request);
            return Results.Ok(result);
        });

        group.MapPost("/batch-ready-to-sign", async (string roundId, BatchReadyToSignRequest request, KompaktorRoundManager manager) =>
        {
            var op = manager.GetOperator(roundId);
            if (op is null) return Results.NotFound(new { error = "Round not found" });
            try
            {
                await op.BatchReadyToSign(request);
                return Results.Ok();
            }
            catch (KompaktorProtocolException ex)
            {
                return Results.BadRequest(new { error = ex.Message, code = ex.ErrorCode.ToString() });
            }
        });

        group.MapPost("/send-message", async (string roundId, MessageRequest request, KompaktorRoundManager manager) =>
        {
            var op = manager.GetOperator(roundId);
            if (op is null) return Results.NotFound(new { error = "Round not found" });
            try
            {
                var result = await op.SendMessage(request);
                return Results.Ok(result);
            }
            catch (KompaktorProtocolException ex)
            {
                return Results.BadRequest(new { error = ex.Message, code = ex.ErrorCode.ToString() });
            }
        });

        group.MapGet("/events", (string roundId, string? since, KompaktorRoundManager manager) =>
        {
            var op = manager.GetOperator(roundId);
            if (op is null) return Results.NotFound(new { error = "Round not found" });
            var events = op.GetEventsSince(since);
            return Results.Ok(events);
        });

        // Round management / discovery endpoints — lower rate limit
        app.MapGet("/api/rounds", (KompaktorRoundManager manager) =>
        {
            return Results.Ok(manager.GetActiveRounds());
        }).WithTags("Round Management").RequireRateLimiting("discovery");

        app.MapGet("/api/round/{roundId}/info", (string roundId, KompaktorRoundManager manager) =>
        {
            var op = manager.GetOperator(roundId);
            if (op is null) return Results.NotFound(new { error = "Round not found" });

            return Results.Ok(RoundInfoResponse.FromCreatedEvent(op.RoundEventCreated));
        }).WithTags("Round Management").RequireRateLimiting("discovery");

        app.MapGet("/api/round/{roundId}/status", (string roundId, string? checkpoint, KompaktorRoundManager manager) =>
        {
            var op = manager.GetOperator(roundId);
            if (op is null) return Results.NotFound(new { error = "Round not found" });

            var events = op.GetEventsSince(checkpoint);
            return Results.Ok(new
            {
                roundId,
                status = op.Status.ToString(),
                inputCount = op.Inputs.Count,
                outputCount = op.Outputs.Count,
                signatureCount = op.SignatureCount,
                events = events.Select(e => new { type = e.GetType().Name, id = e.Id, timestamp = e.Timestamp }),
                isBlameRound = op.RoundEventCreated.IsBlameRound,
                blameOf = op.RoundEventCreated.BlameOf
            });
        }).WithTags("Round Management").RequireRateLimiting("discovery");
    }
}
