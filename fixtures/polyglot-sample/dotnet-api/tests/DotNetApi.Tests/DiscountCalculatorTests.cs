using DotNetApi;

namespace DotNetApi.Tests;

public sealed class DiscountCalculatorTests
{
    [Fact]
    public void CalculateDiscount_AppliesGoldTierRate()
    {
        var calculator = new DiscountCalculator();

        var discount = calculator.CalculateDiscount(100m, "gold");

        Assert.Equal(10m, discount);
    }
}
