using System.Text.Json;
using NBitcoin;
using NBitcoin.BIP322;

namespace Kompaktor.JsonConverters;

public class SignatureJsonConverter : GenericStringJsonConverter<BIP322Signature.Full>
{
    public override BIP322Signature.Full Create(string str)
    {
        try
        {
            // NBitcoin's general parser accepts only one input. Full proofs include the funding inputs.
            var bytes = Convert.FromBase64String(str);
            var tx = Transaction.Load(bytes, Network.Main);
            if (!bytes.AsSpan().SequenceEqual(tx.ToBytes()))
                throw new JsonException("Invalid ownership proof encoding.");
            return new BIP322Signature.Full(tx, Network.Main);
        }
        catch (Exception ex) when (ex is FormatException or ArgumentException or IOException or OverflowException)
        {
            throw new JsonException("Invalid BIP-322 ownership proof.", ex);
        }
    }
    public override string ToString(BIP322Signature.Full value)
    {
        return value.ToBase64();
    }
    
}
