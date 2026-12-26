using System.Diagnostics;
using System.Text;
using System.Text.Json;
using DotNetAstAnalyzer;

var jsonOptions = new JsonSerializerOptions
{
    PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
    PropertyNameCaseInsensitive = true,
};

if (args.Length > 0 && args[0] is "--help" or "-h")
{
    Console.Out.WriteLine("Usage: DotNetAstAnalyzer < request.json");
    Console.Out.WriteLine("Reads { \"files\": [\"/abs/path/File.cs\", ...] } from stdin and writes JSON AST analysis to stdout.");
    return 0;
}

if (args.Length > 0 && args[0] is "--version" or "-v")
{
    Console.Out.WriteLine("1");
    return 0;
}

Console.InputEncoding = Encoding.UTF8;
Console.OutputEncoding = Encoding.UTF8;

string input;
using (var reader = new StreamReader(Console.OpenStandardInput(), Encoding.UTF8))
{
    input = await reader.ReadToEndAsync();
}

if (string.IsNullOrWhiteSpace(input))
{
    Console.Error.WriteLine("Error: empty JSON request on stdin.");
    return 1;
}

AnalyzeRequest? request;
try
{
    request = JsonSerializer.Deserialize<AnalyzeRequest>(input, jsonOptions);
}
catch (JsonException ex)
{
    Console.Error.WriteLine($"Error: invalid JSON request: {ex.Message}");
    return 1;
}

if (request is null)
{
    Console.Error.WriteLine("Error: JSON request deserialized to null.");
    return 1;
}

var stopwatch = Stopwatch.StartNew();
var (files, errors) = Analyzer.AnalyzeFiles(request.Files);
stopwatch.Stop();

var response = new AnalyzeResponse
{
    Version = "1",
    ElapsedMs = Math.Round(stopwatch.Elapsed.TotalMilliseconds, 2),
    Files = files,
    Errors = errors,
};

var output = JsonSerializer.Serialize(response, jsonOptions);
await Console.Out.WriteLineAsync(output);
return 0;
