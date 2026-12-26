using DotNetApi;

namespace DotNetApi.Tests;

public sealed class OrderProcessorTests
{
    private sealed class FakeOrderGateway : IOrderGateway
    {
        public string? ChargedOrderId { get; private set; }

        public Task<string> ReserveInventoryAsync(string orderId, CancellationToken cancellationToken) =>
            Task.FromResult($"res-{orderId}");

        public Task ChargeAsync(string orderId, string reservationId, CancellationToken cancellationToken)
        {
            ChargedOrderId = orderId;
            return Task.CompletedTask;
        }
    }

    [Fact]
    public async Task ProcessAsync_RejectsEmptyOrderId()
    {
        var processor = new OrderProcessor();
        var gateway = new FakeOrderGateway();

        var result = await processor.ProcessAsync(" ", [], gateway);

        Assert.False(result.Ok);
        Assert.Equal("Order ID is required", result.Error);
    }

    [Fact]
    public async Task ProcessAsync_ReservesAndChargesPriorityOrder()
    {
        var processor = new OrderProcessor();
        var gateway = new FakeOrderGateway();

        var result = await processor.ProcessAsync("ord-42", ["priority:rush"], gateway);

        Assert.True(result.Ok);
        Assert.Equal("res-ord-42", result.ReservationId);
        Assert.Equal("ord-42", gateway.ChargedOrderId);
    }

    [Fact]
    public async Task ProcessAsync_ReservesStandardOrderWithoutImmediateCharge()
    {
        var processor = new OrderProcessor();
        var gateway = new FakeOrderGateway();

        var result = await processor.ProcessAsync("ord-43", ["standard"], gateway);

        Assert.True(result.Ok);
        Assert.Equal("res-ord-43", result.ReservationId);
        Assert.Null(gateway.ChargedOrderId);
    }
}
