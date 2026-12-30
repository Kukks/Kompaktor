using Kompaktor.Behaviors.InteractivePayments;
using Kompaktor.Models;

namespace Kompaktor.Contracts;

public interface IOutboundPaymentManager
{
    Task<PendingPayment[]> GetOutboundPendingPayments(bool includeReserved);
    Task<bool> Commit(string pendingPaymentId);
    Task BreakCommitment(string pendingPaymentId);
    Task CompleteOnChain(string[] paymentIds, NBitcoin.Transaction transaction) => Task.CompletedTask;
    Task AddProof(string pendingPaymentId, KompaktorOffchainPaymentProof proof);
}
