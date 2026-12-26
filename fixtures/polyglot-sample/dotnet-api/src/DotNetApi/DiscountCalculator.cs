namespace DotNetApi;

/// <summary>
/// Seeded blind spot (b):
/// Partial C# switch expression and partial null-coalescing (`??`) path.
/// Tests only pass non-null tier `"gold"`, leaving the `??` fallback and
/// the `"platinum"`, `"silver"`, and discard (`_`) switch arms uncovered.
/// </summary>
public sealed class DiscountCalculator
{
    public decimal CalculateDiscount(decimal subtotal, string? tier)
    {
        var normalizedTier = tier ?? "standard";
        var rate = normalizedTier switch
        {
            "platinum" => 0.20m,
            "gold" => 0.10m,
            "silver" => 0.05m,
            _ => 0.0m
        };

        return subtotal * rate;
    }
}
