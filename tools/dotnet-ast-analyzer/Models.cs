using System.Text.Json.Serialization;

namespace DotNetAstAnalyzer;

public sealed record AnalyzeRequest
{
    public List<string> Files { get; init; } = [];
}

public sealed record AnalyzeResponse
{
    public string Version { get; init; } = "1";
    public double ElapsedMs { get; init; }
    public List<FileAnalysisDto> Files { get; init; } = [];
    public List<FileErrorDto> Errors { get; init; } = [];
}

public sealed record FileErrorDto
{
    public required string File { get; init; }
    public required string Message { get; init; }
}

public sealed record FileAnalysisDto
{
    public required string File { get; init; }
    public bool IsAutoPropertyDto { get; init; }
    public List<SymbolDto> Symbols { get; init; } = [];
    public List<ErrorPathDto> ErrorPaths { get; init; } = [];
    public List<BranchNodeDto> Branches { get; init; } = [];
}

public sealed record SymbolDto
{
    public required string Name { get; init; }
    public required string FullName { get; init; }
    public required string DeclaringType { get; init; }
    public required string ShortTypeName { get; init; }
    public required string Kind { get; init; }
    public required string Visibility { get; init; }
    public bool IsExported { get; init; }
    public bool IsEndpoint { get; init; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public bool? IsAutoPropertyDto { get; init; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? Route { get; init; }
    public int StartLine { get; init; }
    public int EndLine { get; init; }
    public List<string> Parameters { get; init; } = [];
    public int CyclomaticComplexity { get; init; }
}

public sealed record ErrorPathDto
{
    public required string Kind { get; init; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? ExceptionType { get; init; }
    public int StartLine { get; init; }
    public int EndLine { get; init; }
    public int Column { get; init; }
    public int EndColumn { get; init; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? SymbolName { get; init; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? SymbolFullName { get; init; }
    public required string Description { get; init; }
}

public sealed record BranchNodeDto
{
    public required string Kind { get; init; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? Operator { get; init; }
    public required string Expression { get; init; }
    public int Line { get; init; }
    public int EndLine { get; init; }
    public int Column { get; init; }
    public int EndColumn { get; init; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? SymbolName { get; init; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? SymbolFullName { get; init; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public int? ArmCount { get; init; }
}
