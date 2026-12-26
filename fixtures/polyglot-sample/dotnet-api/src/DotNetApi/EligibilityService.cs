namespace DotNetApi;

/// <summary>
/// Seeded blind spot (d):
/// Off-by-one boundary method (`age >= 18`). Tested only with `25`,
/// giving 100% line/branch coverage while letting `&gt;=` -&gt; `&gt;` mutants survive.
/// </summary>
public sealed class EligibilityService
{
    public bool IsEligible(int age)
    {
        return age >= 18;
    }
}
