using System.Text.Json;
using System.Text.Json.Serialization;
using NBitcoin;

namespace Kompaktor.JsonConverters;

internal sealed class FeeRateJsonConverter : JsonConverter<FeeRate>
{
    public override FeeRate Read(ref Utf8JsonReader reader, Type typeToConvert, JsonSerializerOptions options)
    {
        using var doc = JsonDocument.ParseValue(ref reader);
        if (doc.RootElement.ValueKind != JsonValueKind.Object ||
            !doc.RootElement.TryGetProperty("feePerK", out var fee) ||
            fee.ValueKind != JsonValueKind.String || !long.TryParse(fee.GetString(), out var sats) || sats < 0)
            throw new JsonException("Invalid fee per kilobyte.");
        return new FeeRate(Money.Satoshis(sats));
    }

    public override void Write(Utf8JsonWriter writer, FeeRate value, JsonSerializerOptions options)
    {
        writer.WriteStartObject();
        writer.WriteProperty("feePerK", value.FeePerK, options);
        writer.WriteNumber("satoshiPerByte", value.SatoshiPerByte);
        writer.WriteEndObject();
    }
}
