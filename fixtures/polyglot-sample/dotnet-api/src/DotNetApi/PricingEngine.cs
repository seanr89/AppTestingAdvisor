namespace DotNetApi;

public sealed record LineItem(decimal UnitPrice, int Quantity, bool Taxable, string Category);

/// <summary>
/// Seeded control case (e):
/// 100%-covered complex method. With zero uncovered lines/branches,
/// its SymbolRisk must evaluate to 0 so it never pollutes the triage queue.
/// </summary>
public sealed class PricingEngine
{
    public decimal ComputeOrderTotal(IReadOnlyList<LineItem> items, string region, bool expressShipping)
    {
        var subtotal = 0m;
        var taxableTotal = 0m;

        foreach (var item in items)
        {
            var lineAmount = item.UnitPrice * item.Quantity;
            var adjusted = item.Category switch
            {
                "food" => lineAmount * 0.95m,
                "luxury" => lineAmount * 1.10m,
                _ => lineAmount
            };

            subtotal += adjusted;
            if (item.Taxable)
            {
                taxableTotal += adjusted;
            }
        }

        decimal taxRate = 0m;
        if (region == "US")
        {
            taxRate = 0.08m;
        }
        else if (region == "EU")
        {
            taxRate = 0.20m;
        }

        var shipping = expressShipping ? 25m : (subtotal >= 100m ? 0m : 10m);
        return decimal.Round(subtotal + (taxableTotal * taxRate) + shipping, 2);
    }
}
