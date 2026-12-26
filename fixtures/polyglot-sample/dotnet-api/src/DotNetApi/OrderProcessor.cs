namespace DotNetApi;

public interface IOrderGateway
{
    Task<string> ReserveInventoryAsync(string orderId, CancellationToken cancellationToken);
    Task ChargeAsync(string orderId, string reservationId, CancellationToken cancellationToken);
}

public sealed record OrderProcessingResult(bool Ok, string? ReservationId, string? Error);

/// <summary>
/// Seeded blind spot (a):
/// Async method with an untested `catch (InvalidOperationException)` block.
/// Also includes a local-variable-capturing lambda so Coverlet emits both
/// async state-machine (&lt;ProcessAsync&gt;d__N) and closure (&lt;&gt;c__DisplayClass*) classes.
/// </summary>
public sealed class OrderProcessor
{
    public async Task<OrderProcessingResult> ProcessAsync(
        string orderId,
        IReadOnlyList<string> tags,
        IOrderGateway gateway,
        CancellationToken cancellationToken = default)
    {
        if (string.IsNullOrWhiteSpace(orderId))
        {
            return new OrderProcessingResult(false, null, "Order ID is required");
        }

        var requiredPrefix = "priority:";
        var hasPriorityTag = tags.Any(tag => tag.StartsWith(requiredPrefix, StringComparison.OrdinalIgnoreCase));

        try
        {
            var reservationId = await gateway.ReserveInventoryAsync(orderId, cancellationToken);
            if (hasPriorityTag)
            {
                await gateway.ChargeAsync(orderId, reservationId, cancellationToken);
            }

            return new OrderProcessingResult(true, reservationId, null);
        }
        catch (InvalidOperationException ex)
        {
            return new OrderProcessingResult(false, null, ex.Message);
        }
    }
}
