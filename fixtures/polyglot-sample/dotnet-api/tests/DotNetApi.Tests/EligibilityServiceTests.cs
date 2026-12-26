using DotNetApi;

namespace DotNetApi.Tests;

public sealed class EligibilityServiceTests
{
    [Fact]
    public void IsEligible_ReturnsTrueForAge25()
    {
        var service = new EligibilityService();

        Assert.True(service.IsEligible(25));
    }
}
