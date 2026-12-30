using System.Text.Json;
using System.Text.Json.Serialization;
using NBullet;
using NBullet.Secp256k1;

namespace Kompaktor.JsonConverters;

internal sealed class RangeProofJsonConverter : JsonConverter<ReciprocalProof>
{
    // NWabiSabi uses 16 hex digits on secp256k1. Its 32 and 16 generators fold four times.
    private const int Folds = 4;
    private const int PointSize = 33;
    private const int ScalarSize = 32;
    private const int Size = (5 + 2 * Folds) * PointSize + 3 * ScalarSize;

    public override ReciprocalProof Read(ref Utf8JsonReader reader, Type typeToConvert, JsonSerializerOptions options)
    {
        if (reader.TokenType != JsonTokenType.String ||
            (reader.HasValueSequence ? reader.ValueSequence.Length : reader.ValueSpan.Length) > Size / 3 * 4 ||
            !reader.TryGetBytesFromBase64(out var bytes) || bytes.Length != Size)
            throw new JsonException("Invalid range proof encoding.");

        var offset = 0;
        var group = Secp256k1Group.Instance;
        IPoint Point()
        {
            var encoded = bytes.AsSpan(offset, PointSize).ToArray();
            offset += PointSize;
            return group.TryParsePoint(encoded) ?? throw new JsonException("Invalid range proof point.");
        }

        IScalar Scalar()
        {
            var encoded = bytes.AsSpan(offset, ScalarSize).ToArray();
            offset += ScalarSize;
            var scalar = group.ScalarFromBytes(encoded);
            if (!encoded.AsSpan().SequenceEqual(scalar.ToBytes()))
                throw new JsonException("Non-canonical range proof scalar.");
            return scalar;
        }

        return new ReciprocalProof
        {
            V = Point(),
            CircuitProof = new ArithmeticCircuitProof
            {
                CL = Point(), CR = Point(), CO = Point(), CS = Point(),
                WNLA = new WeightNormLinearArgumentProof
                {
                    R = [Point(), Point(), Point(), Point()],
                    X = [Point(), Point(), Point(), Point()],
                    L = [Scalar(), Scalar()], N = [Scalar()]
                }
            }
        };
    }

    public override void Write(Utf8JsonWriter writer, ReciprocalProof value, JsonSerializerOptions options)
    {
        var circuit = value.CircuitProof;
        if (circuit.CS is null || circuit.WNLA is not { R.Length: Folds, X.Length: Folds, L.Length: 2, N.Length: 1 } proof)
            throw new JsonException("Expected a complete 64-bit range proof.");

        IPoint[] points = [value.V, circuit.CL, circuit.CR, circuit.CO, circuit.CS, .. proof.R, .. proof.X];
        var encoded = new byte[Size];
        var offset = 0;
        foreach (var point in points)
        {
            if (point is not Secp256k1Point || point.IsInfinity)
                throw new JsonException("Expected a finite secp256k1 point.");
            point.Serialize().CopyTo(encoded, offset);
            offset += PointSize;
        }
        foreach (var scalar in proof.L.Concat(proof.N))
        {
            if (scalar is not Secp256k1Scalar)
                throw new JsonException("Expected a secp256k1 scalar.");
            scalar.ToBytes().CopyTo(encoded, offset);
            offset += ScalarSize;
        }
        writer.WriteBase64StringValue(encoded);
    }
}
