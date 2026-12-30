using System.Text.Json;
using System.Text.Json.Serialization;
using NBullet;
using WabiSabi;
using WabiSabi.CredentialRequesting;
using WabiSabi.Crypto;
using WabiSabi.Crypto.ZeroKnowledge;

namespace Kompaktor.JsonConverters;

public class CredentialsRequestJsonConverter : JsonConverter<ICredentialsRequest>
{
    public override ICredentialsRequest? Read(ref Utf8JsonReader reader, Type typeToConvert,
        JsonSerializerOptions options)
    {
        if (reader.TokenType == JsonTokenType.Null)
        {
            return null;
        }

        if (reader.TokenType != JsonTokenType.StartObject)
        {
            throw new JsonException("Expected StartObject");
        }

        long? delta = null;
        CredentialPresentation[]? presentations = null;
        IssuanceRequest[]? requests = null;
        Proof[]? proofs = null;
        ReciprocalProof[]? ranges = null;

        while (reader.Read())
        {
            if (reader.TokenType == JsonTokenType.EndObject)
            {
                if (requests is null || proofs is null)
                    throw new JsonException("Missing credential requests or proofs.");

                if (ranges is not null)
                {
                    if (delta is null || presentations is null || ranges.Length != requests.Length ||
                        ranges.Any(p => p is null))
                        throw new JsonException("Incomplete Bulletproof credential request.");
                    return new BulletproofRealCredentialsRequest(delta.Value, presentations, requests, proofs, ranges);
                }

                if (delta.GetValueOrDefault() == 0 && presentations is null)
                {
                    return new ZeroCredentialsRequest(requests, proofs);
                }

                return new RealCredentialsRequest(delta.GetValueOrDefault(),
                    presentations ?? throw new JsonException("Missing credential presentations."), requests, proofs);
            }

            if (reader.TokenType != JsonTokenType.PropertyName)
            {
                throw new JsonException("Expected PropertyName");
            }

            var propertyName = reader.GetString();
            reader.Read();
            switch (propertyName)
            {
                case nameof(ZeroCredentialsRequest.Delta):
                    delta = reader.GetInt64();
                    break;
                case nameof(ZeroCredentialsRequest.Presented):
                    presentations = reader.Deserialize<CredentialPresentation[]>(options);
                    break;
                case nameof(ZeroCredentialsRequest.Requested):
                    requests = reader.Deserialize<IssuanceRequest[]>(options);
                    break;
                case nameof(ZeroCredentialsRequest.Proofs):
                    proofs = reader.Deserialize<Proof[]>(options);
                    break;
                case nameof(BulletproofRealCredentialsRequest.BulletproofRangeProofs):
                    if (ranges is not null)
                        throw new JsonException("Duplicate range proofs.");
                    ranges = reader.Deserialize<ReciprocalProof[]>(options) ?? throw new JsonException("Missing range proofs.");
                    break;
                default:
                    reader.Skip();
                    break;
            }
        }

        throw new JsonException("Could not read ICredentialsRequest.");
    }

    public override void Write(Utf8JsonWriter writer, ICredentialsRequest? value, JsonSerializerOptions options)
    {
        if (value is null)
        {
            writer.WriteNullValue();
        }
        else
        {
            writer.WriteStartObject();

            writer.WriteProperty(nameof(ICredentialsRequest.Requested), value.Requested, options);
            writer.WriteProperty(nameof(ICredentialsRequest.Proofs), value.Proofs, options);
            if (value is RealCredentialsRequest or BulletproofRealCredentialsRequest)
            {
                writer.WriteNumber(nameof(ICredentialsRequest.Delta), value.Delta);
                writer.WriteProperty(nameof(RealCredentialsRequest.Presented), value.Presented, options);
            }
            if (value is BulletproofRealCredentialsRequest bp)
                writer.WriteProperty(nameof(bp.BulletproofRangeProofs), bp.BulletproofRangeProofs, options);

            writer.WriteEndObject();
        }
    }
}
