using Microsoft.AspNetCore.Mvc;

namespace DotNetApi;

/// <summary>
/// Seeded blind spot (c):
/// Untested public ASP.NET Core Controller endpoint. Zero coverage.
/// </summary>
[ApiController]
[Route("api/orders")]
public sealed class OrdersController : ControllerBase
{
    [HttpDelete("{orderId}")]
    public IActionResult ArchiveOrder(
        string orderId,
        [FromHeader(Name = "X-Admin-Key")] string? adminKey)
    {
        if (string.IsNullOrWhiteSpace(adminKey))
        {
            return Unauthorized(new { error = "Missing X-Admin-Key header" });
        }

        if (string.IsNullOrWhiteSpace(orderId))
        {
            return BadRequest(new { error = "Invalid orderId" });
        }

        return Ok(new { archived = true, orderId });
    }
}
