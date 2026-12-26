namespace DotNetApi.Models;

/// <summary>
/// Seeded noise file (f): simple auto-property DTO record.
/// </summary>
public sealed record OrderDto(
    Guid Id,
    string CustomerEmail,
    decimal TotalAmount,
    string Status);
