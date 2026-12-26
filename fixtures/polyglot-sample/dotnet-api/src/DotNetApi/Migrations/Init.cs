namespace DotNetApi.Migrations;

/// <summary>
/// Seeded noise file (f): EF-style migration class that must be excluded by noise filters.
/// </summary>
public sealed class Init
{
    public IReadOnlyList<string> Up()
    {
        return
        [
            "CREATE TABLE orders (id TEXT PRIMARY KEY, customer_email TEXT NOT NULL, total_amount NUMERIC NOT NULL);",
            "CREATE INDEX idx_orders_customer_email ON orders (customer_email);"
        ];
    }

    public IReadOnlyList<string> Down()
    {
        return ["DROP TABLE orders;"];
    }
}
