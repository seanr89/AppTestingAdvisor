using DotNetApi;

namespace DotNetApi.Tests;

public sealed class PricingEngineTests
{
    [Fact]
    public void ComputeOrderTotal_HandlesUsMixedCategoriesWithFreeShipping()
    {
        var engine = new PricingEngine();
        var total = engine.ComputeOrderTotal(
            [
                new LineItem(100m, 1, true, "standard"),
                new LineItem(20m, 1, false, "food")
            ],
            "US",
            expressShipping: false);

        Assert.Equal(127m, total);
    }

    [Fact]
    public void ComputeOrderTotal_HandlesEuLuxuryWithExpressShipping()
    {
        var engine = new PricingEngine();
        var total = engine.ComputeOrderTotal(
            [new LineItem(50m, 1, true, "luxury")],
            "EU",
            expressShipping: true);

        Assert.Equal(91m, total);
    }

    [Fact]
    public void ComputeOrderTotal_HandlesOtherRegionBelowFreeShippingThreshold()
    {
        var engine = new PricingEngine();
        var total = engine.ComputeOrderTotal(
            [new LineItem(30m, 1, false, "standard")],
            "OTHER",
            expressShipping: false);

        Assert.Equal(40m, total);
    }
}
