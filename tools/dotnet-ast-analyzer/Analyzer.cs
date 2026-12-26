using System.Collections.Concurrent;
using System.Text.RegularExpressions;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.CSharp.Syntax;
using Microsoft.CodeAnalysis.Text;

namespace DotNetAstAnalyzer;

public static partial class Analyzer
{
    private static readonly Dictionary<string, string> HttpMethodAttributes = new(StringComparer.Ordinal)
    {
        ["HttpGet"] = "GET",
        ["HttpGetAttribute"] = "GET",
        ["HttpPost"] = "POST",
        ["HttpPostAttribute"] = "POST",
        ["HttpPut"] = "PUT",
        ["HttpPutAttribute"] = "PUT",
        ["HttpDelete"] = "DELETE",
        ["HttpDeleteAttribute"] = "DELETE",
        ["HttpPatch"] = "PATCH",
        ["HttpPatchAttribute"] = "PATCH",
    };

    private static readonly Dictionary<string, string> MinimalApiMethods = new(StringComparer.Ordinal)
    {
        ["MapGet"] = "GET",
        ["MapPost"] = "POST",
        ["MapPut"] = "PUT",
        ["MapDelete"] = "DELETE",
        ["MapPatch"] = "PATCH",
    };

    [GeneratedRegex(@"\s+")]
    private static partial Regex WhitespaceRegex();

    public static (List<FileAnalysisDto> Files, List<FileErrorDto> Errors) AnalyzeFiles(
        IReadOnlyList<string> filePaths)
    {
        var results = new FileAnalysisDto?[filePaths.Count];
        var errors = new ConcurrentBag<FileErrorDto>();

        if (filePaths.Count <= 4)
        {
            for (var i = 0; i < filePaths.Count; i++)
            {
                ProcessFile(filePaths[i], i, results, errors);
            }
        }
        else
        {
            Parallel.For(0, filePaths.Count, i => ProcessFile(filePaths[i], i, results, errors));
        }

        var files = new List<FileAnalysisDto>(filePaths.Count);
        for (var i = 0; i < results.Length; i++)
        {
            if (results[i] is { } dto)
            {
                files.Add(dto);
            }
        }

        return (files, errors.OrderBy(e => e.File, StringComparer.Ordinal).ToList());
    }

    private static void ProcessFile(
        string path,
        int index,
        FileAnalysisDto?[] results,
        ConcurrentBag<FileErrorDto> errors)
    {
        try
        {
            if (string.IsNullOrWhiteSpace(path))
            {
                errors.Add(new FileErrorDto { File = path, Message = "File path is empty." });
                return;
            }

            if (!File.Exists(path))
            {
                errors.Add(new FileErrorDto { File = path, Message = $"File not found: {path}" });
                return;
            }

            var content = File.ReadAllText(path);
            results[index] = AnalyzeSource(path, content);
        }
        catch (Exception ex)
        {
            errors.Add(new FileErrorDto { File = path, Message = ex.Message });
        }
    }

    public static FileAnalysisDto AnalyzeSource(string filePath, string sourceText)
    {
        var tree = CSharpSyntaxTree.ParseText(sourceText, path: filePath);
        var root = tree.GetCompilationUnitRoot();
        var text = tree.GetText();

        var collector = new FileSyntaxCollector(text);
        collector.Visit(root);

        var isFileAutoPropertyDto =
            collector.TypeDtoFlags.Count > 0 && collector.TypeDtoFlags.All(flag => flag);

        return new FileAnalysisDto
        {
            File = filePath,
            IsAutoPropertyDto = isFileAutoPropertyDto,
            Symbols = collector.Symbols,
            ErrorPaths = collector.ErrorPaths,
            Branches = collector.Branches,
        };
    }

    private sealed class FileSyntaxCollector(SourceText text) : CSharpSyntaxWalker
    {
        private readonly Stack<string> _namespaceStack = new();
        private readonly Stack<TypeContext> _typeStack = new();
        private readonly Stack<SymbolContext> _symbolStack = new();

        public List<SymbolDto> Symbols { get; } = [];
        public List<ErrorPathDto> ErrorPaths { get; } = [];
        public List<BranchNodeDto> Branches { get; } = [];
        public List<bool> TypeDtoFlags { get; } = [];

        public override void VisitFileScopedNamespaceDeclaration(FileScopedNamespaceDeclarationSyntax node)
        {
            _namespaceStack.Push(node.Name.ToString());
            try
            {
                base.VisitFileScopedNamespaceDeclaration(node);
            }
            finally
            {
                _namespaceStack.Pop();
            }
        }

        public override void VisitNamespaceDeclaration(NamespaceDeclarationSyntax node)
        {
            _namespaceStack.Push(node.Name.ToString());
            try
            {
                base.VisitNamespaceDeclaration(node);
            }
            finally
            {
                _namespaceStack.Pop();
            }
        }

        public override void VisitClassDeclaration(ClassDeclarationSyntax node) =>
            VisitTypeNode(node, "class");

        public override void VisitRecordDeclaration(RecordDeclarationSyntax node) =>
            VisitTypeNode(node, "record");

        public override void VisitStructDeclaration(StructDeclarationSyntax node) =>
            VisitTypeNode(node, "class");

        private void VisitTypeNode(TypeDeclarationSyntax node, string kind)
        {
            var shortName = node.Identifier.ValueText;
            var declaringType = BuildDeclaringType(shortName);
            var visibility = ResolveVisibility(node.Modifiers, defaultVisibility: "internal");
            var routePrefix = ExtractRouteAttribute(node.AttributeLists, shortName);
            var isDto = EvaluateIsAutoPropertyDto(node);
            TypeDtoFlags.Add(isDto);

            var (startLine, endLine) = GetDeclarationLineRange(node, node.Keyword);
            Symbols.Add(new SymbolDto
            {
                Name = shortName,
                FullName = declaringType,
                DeclaringType = _typeStack.Count > 0 ? _typeStack.Peek().FullTypeName : GetCurrentNamespace(),
                ShortTypeName = shortName,
                Kind = kind,
                Visibility = visibility,
                IsExported = visibility == "public",
                IsEndpoint = false,
                IsAutoPropertyDto = isDto ? true : null,
                Route = null,
                StartLine = startLine,
                EndLine = endLine,
                Parameters = [],
                CyclomaticComplexity = 1,
            });

            _typeStack.Push(new TypeContext(shortName, declaringType, routePrefix));
            try
            {
                foreach (var member in node.Members)
                {
                    Visit(member);
                }
            }
            finally
            {
                _typeStack.Pop();
            }
        }

        public override void VisitMethodDeclaration(MethodDeclarationSyntax node)
        {
            var typeCtx = _typeStack.Count > 0 ? _typeStack.Peek() : null;
            var name = node.Identifier.ValueText;
            var declaringType = typeCtx?.FullTypeName ?? GetCurrentNamespace();
            var shortType = typeCtx?.ShortName ?? "";
            var fullName = string.IsNullOrEmpty(declaringType) ? name : $"{declaringType}.{name}";
            var displayName = string.IsNullOrEmpty(shortType) ? name : $"{shortType}.{name}";

            var endpoint = ExtractHttpEndpoint(node.AttributeLists, typeCtx?.RoutePrefix);
            var isEndpoint = endpoint is not null;
            var visibility = isEndpoint
                ? "public"
                : ResolveVisibility(node.Modifiers, defaultVisibility: "internal");

            var startAnchor = node.Modifiers.Count > 0
                ? node.Modifiers[0]
                : node.ReturnType.GetFirstToken();
            var (startLine, endLine) = GetLineRange(startAnchor.SpanStart, node.Span.End);
            var parameters = node.ParameterList.Parameters
                .Select(p => $"{p.Type} {p.Identifier.ValueText}".Trim())
                .ToList();
            var complexity = ComputeComplexity(node);

            Symbols.Add(new SymbolDto
            {
                Name = name,
                FullName = fullName,
                DeclaringType = declaringType,
                ShortTypeName = shortType,
                Kind = isEndpoint ? "endpoint" : "method",
                Visibility = visibility,
                IsExported = visibility == "public",
                IsEndpoint = isEndpoint,
                Route = endpoint,
                StartLine = startLine,
                EndLine = endLine,
                Parameters = parameters,
                CyclomaticComplexity = complexity,
            });

            _symbolStack.Push(new SymbolContext(displayName, fullName));
            try
            {
                if (node.Body is not null)
                {
                    Visit(node.Body);
                }
                if (node.ExpressionBody is not null)
                {
                    Visit(node.ExpressionBody);
                }
            }
            finally
            {
                _symbolStack.Pop();
            }
        }

        public override void VisitConstructorDeclaration(ConstructorDeclarationSyntax node)
        {
            var typeCtx = _typeStack.Count > 0 ? _typeStack.Peek() : null;
            var declaringType = typeCtx?.FullTypeName ?? GetCurrentNamespace();
            var shortType = typeCtx?.ShortName ?? node.Identifier.ValueText;
            var fullName = string.IsNullOrEmpty(declaringType) ? ".ctor" : $"{declaringType}..ctor";
            var displayName = string.IsNullOrEmpty(shortType) ? ".ctor" : $"{shortType}..ctor";

            var visibility = ResolveVisibility(node.Modifiers, defaultVisibility: "internal");
            var startAnchor = node.Modifiers.Count > 0
                ? node.Modifiers[0]
                : node.Identifier;
            var (startLine, endLine) = GetLineRange(startAnchor.SpanStart, node.Span.End);
            var parameters = node.ParameterList.Parameters
                .Select(p => $"{p.Type} {p.Identifier.ValueText}".Trim())
                .ToList();
            var complexity = ComputeComplexity(node);

            Symbols.Add(new SymbolDto
            {
                Name = ".ctor",
                FullName = fullName,
                DeclaringType = declaringType,
                ShortTypeName = shortType,
                Kind = "constructor",
                Visibility = visibility,
                IsExported = visibility == "public",
                IsEndpoint = false,
                StartLine = startLine,
                EndLine = endLine,
                Parameters = parameters,
                CyclomaticComplexity = complexity,
            });

            _symbolStack.Push(new SymbolContext(displayName, fullName));
            try
            {
                if (node.Body is not null)
                {
                    Visit(node.Body);
                }
                if (node.ExpressionBody is not null)
                {
                    Visit(node.ExpressionBody);
                }
            }
            finally
            {
                _symbolStack.Pop();
            }
        }

        public override void VisitInvocationExpression(InvocationExpressionSyntax node)
        {
            if (TryExtractMinimalApiEndpoint(node, out var httpMethod, out var routeTemplate))
            {
                var route = string.IsNullOrEmpty(routeTemplate)
                    ? httpMethod
                    : $"{httpMethod} {routeTemplate}";
                var (startLine, endLine) = GetLineRange(node.SpanStart, node.Span.End);
                var name = $"{httpMethod} {routeTemplate}".Trim();
                var handlerParams = ExtractHandlerParameters(node.ArgumentList.Arguments);
                var complexity = ComputeComplexity(node);

                var typeCtx = _typeStack.Count > 0 ? _typeStack.Peek() : null;
                var declaringType = typeCtx?.FullTypeName ?? "MinimalApi";
                var shortType = typeCtx?.ShortName ?? "MinimalApi";
                var fullName = $"{declaringType}.{name}";

                Symbols.Add(new SymbolDto
                {
                    Name = name,
                    FullName = fullName,
                    DeclaringType = declaringType,
                    ShortTypeName = shortType,
                    Kind = "endpoint",
                    Visibility = "public",
                    IsExported = true,
                    IsEndpoint = true,
                    Route = route,
                    StartLine = startLine,
                    EndLine = endLine,
                    Parameters = handlerParams,
                    CyclomaticComplexity = complexity,
                });

                _symbolStack.Push(new SymbolContext(name, fullName));
                try
                {
                    base.VisitInvocationExpression(node);
                }
                finally
                {
                    _symbolStack.Pop();
                }
                return;
            }

            base.VisitInvocationExpression(node);
        }

        public override void VisitIfStatement(IfStatementSyntax node)
        {
            var isGuard = IsGuardClause(node.Statement) && node.Else is null;
            var conditionText = CompactSnippet(node.Condition.ToString());
            var span = GetPositionSpan(node.IfKeyword.SpanStart, node.CloseParenToken.Span.End);
            var ctx = CurrentSymbol();

            Branches.Add(new BranchNodeDto
            {
                Kind = isGuard ? "guard" : "if",
                Operator = "if",
                Expression = conditionText,
                Line = span.StartLine,
                EndLine = span.EndLine,
                Column = span.StartColumn,
                EndColumn = span.EndColumn,
                SymbolName = ctx?.DisplayName,
                SymbolFullName = ctx?.FullName,
            });

            if (isGuard)
            {
                var guardSpan = GetPositionSpan(node.SpanStart, node.Span.End);
                var action = ContainsThrow(node.Statement) ? "throw" : "return";
                ErrorPaths.Add(new ErrorPathDto
                {
                    Kind = "guard",
                    ExceptionType = ExtractGuardExceptionType(node.Statement),
                    StartLine = guardSpan.StartLine,
                    EndLine = guardSpan.EndLine,
                    Column = guardSpan.StartColumn,
                    EndColumn = guardSpan.EndColumn,
                    SymbolName = ctx?.DisplayName,
                    SymbolFullName = ctx?.FullName,
                    Description = $"Guard clause 'if ({conditionText}) {action}'",
                });
            }

            base.VisitIfStatement(node);
        }

        public override void VisitConditionalExpression(ConditionalExpressionSyntax node)
        {
            var span = GetPositionSpan(node.SpanStart, node.Span.End);
            var ctx = CurrentSymbol();
            Branches.Add(new BranchNodeDto
            {
                Kind = "ternary",
                Operator = "?:",
                Expression = CompactSnippet(node.ToString()),
                Line = span.StartLine,
                EndLine = span.EndLine,
                Column = span.StartColumn,
                EndColumn = span.EndColumn,
                SymbolName = ctx?.DisplayName,
                SymbolFullName = ctx?.FullName,
            });

            base.VisitConditionalExpression(node);
        }

        public override void VisitBinaryExpression(BinaryExpressionSyntax node)
        {
            string? kind = null;
            string? op = null;

            switch (node.Kind())
            {
                case SyntaxKind.LogicalAndExpression:
                    kind = "logical";
                    op = "&&";
                    break;
                case SyntaxKind.LogicalOrExpression:
                    kind = "logical";
                    op = "||";
                    break;
                case SyntaxKind.CoalesceExpression:
                    kind = "nullish";
                    op = "??";
                    break;
            }

            if (kind is not null && op is not null)
            {
                var span = GetPositionSpan(node.SpanStart, node.Span.End);
                var ctx = CurrentSymbol();
                Branches.Add(new BranchNodeDto
                {
                    Kind = kind,
                    Operator = op,
                    Expression = CompactSnippet(node.ToString()),
                    Line = span.StartLine,
                    EndLine = span.EndLine,
                    Column = span.StartColumn,
                    EndColumn = span.EndColumn,
                    SymbolName = ctx?.DisplayName,
                    SymbolFullName = ctx?.FullName,
                });
            }

            base.VisitBinaryExpression(node);
        }

        public override void VisitAssignmentExpression(AssignmentExpressionSyntax node)
        {
            if (node.IsKind(SyntaxKind.CoalesceAssignmentExpression))
            {
                var span = GetPositionSpan(node.SpanStart, node.Span.End);
                var ctx = CurrentSymbol();
                Branches.Add(new BranchNodeDto
                {
                    Kind = "nullish",
                    Operator = "??=",
                    Expression = CompactSnippet(node.ToString()),
                    Line = span.StartLine,
                    EndLine = span.EndLine,
                    Column = span.StartColumn,
                    EndColumn = span.EndColumn,
                    SymbolName = ctx?.DisplayName,
                    SymbolFullName = ctx?.FullName,
                });
            }

            base.VisitAssignmentExpression(node);
        }

        public override void VisitConditionalAccessExpression(ConditionalAccessExpressionSyntax node)
        {
            var span = GetPositionSpan(node.SpanStart, node.Span.End);
            var ctx = CurrentSymbol();
            Branches.Add(new BranchNodeDto
            {
                Kind = "nullish",
                Operator = "?.",
                Expression = CompactSnippet(node.ToString()),
                Line = span.StartLine,
                EndLine = span.EndLine,
                Column = span.StartColumn,
                EndColumn = span.EndColumn,
                SymbolName = ctx?.DisplayName,
                SymbolFullName = ctx?.FullName,
            });

            base.VisitConditionalAccessExpression(node);
        }

        public override void VisitSwitchExpression(SwitchExpressionSyntax node)
        {
            var span = GetPositionSpan(node.SpanStart, node.Span.End);
            var ctx = CurrentSymbol();
            Branches.Add(new BranchNodeDto
            {
                Kind = "switch",
                Operator = "switch",
                Expression = CompactSnippet(node.GoverningExpression.ToString() + " switch { ... }"),
                Line = span.StartLine,
                EndLine = span.EndLine,
                Column = span.StartColumn,
                EndColumn = span.EndColumn,
                SymbolName = ctx?.DisplayName,
                SymbolFullName = ctx?.FullName,
                ArmCount = node.Arms.Count,
            });

            base.VisitSwitchExpression(node);
        }

        public override void VisitSwitchStatement(SwitchStatementSyntax node)
        {
            var span = GetPositionSpan(node.SpanStart, node.Span.End);
            var ctx = CurrentSymbol();
            Branches.Add(new BranchNodeDto
            {
                Kind = "switch",
                Operator = "switch",
                Expression = CompactSnippet($"switch ({node.Expression})"),
                Line = span.StartLine,
                EndLine = span.EndLine,
                Column = span.StartColumn,
                EndColumn = span.EndColumn,
                SymbolName = ctx?.DisplayName,
                SymbolFullName = ctx?.FullName,
                ArmCount = node.Sections.Count,
            });

            base.VisitSwitchStatement(node);
        }

        public override void VisitIsPatternExpression(IsPatternExpressionSyntax node)
        {
            var span = GetPositionSpan(node.SpanStart, node.Span.End);
            var ctx = CurrentSymbol();
            Branches.Add(new BranchNodeDto
            {
                Kind = "pattern",
                Operator = "is",
                Expression = CompactSnippet(node.ToString()),
                Line = span.StartLine,
                EndLine = span.EndLine,
                Column = span.StartColumn,
                EndColumn = span.EndColumn,
                SymbolName = ctx?.DisplayName,
                SymbolFullName = ctx?.FullName,
            });

            base.VisitIsPatternExpression(node);
        }

        public override void VisitCatchClause(CatchClauseSyntax node)
        {
            var exceptionType = node.Declaration?.Type.ToString();
            var span = GetPositionSpan(node.SpanStart, node.Span.End);
            var ctx = CurrentSymbol();

            ErrorPaths.Add(new ErrorPathDto
            {
                Kind = "catch",
                ExceptionType = exceptionType,
                StartLine = span.StartLine,
                EndLine = span.EndLine,
                Column = span.StartColumn,
                EndColumn = span.EndColumn,
                SymbolName = ctx?.DisplayName,
                SymbolFullName = ctx?.FullName,
                Description = exceptionType is not null
                    ? $"catch ({exceptionType})"
                    : "catch block",
            });

            Branches.Add(new BranchNodeDto
            {
                Kind = "catch",
                Operator = "catch",
                Expression = exceptionType is not null ? $"catch ({exceptionType})" : "catch",
                Line = span.StartLine,
                EndLine = span.EndLine,
                Column = span.StartColumn,
                EndColumn = span.EndColumn,
                SymbolName = ctx?.DisplayName,
                SymbolFullName = ctx?.FullName,
            });

            base.VisitCatchClause(node);
        }

        public override void VisitThrowStatement(ThrowStatementSyntax node)
        {
            var exceptionType = ExtractThrownExceptionType(node.Expression);
            var span = GetPositionSpan(node.SpanStart, node.Span.End);
            var ctx = CurrentSymbol();

            ErrorPaths.Add(new ErrorPathDto
            {
                Kind = "throw",
                ExceptionType = exceptionType,
                StartLine = span.StartLine,
                EndLine = span.EndLine,
                Column = span.StartColumn,
                EndColumn = span.EndColumn,
                SymbolName = ctx?.DisplayName,
                SymbolFullName = ctx?.FullName,
                Description = exceptionType is not null
                    ? $"throw {exceptionType}"
                    : "throw statement",
            });

            base.VisitThrowStatement(node);
        }

        public override void VisitThrowExpression(ThrowExpressionSyntax node)
        {
            var exceptionType = ExtractThrownExceptionType(node.Expression);
            var span = GetPositionSpan(node.SpanStart, node.Span.End);
            var ctx = CurrentSymbol();

            ErrorPaths.Add(new ErrorPathDto
            {
                Kind = "throw",
                ExceptionType = exceptionType,
                StartLine = span.StartLine,
                EndLine = span.EndLine,
                Column = span.StartColumn,
                EndColumn = span.EndColumn,
                SymbolName = ctx?.DisplayName,
                SymbolFullName = ctx?.FullName,
                Description = exceptionType is not null
                    ? $"throw {exceptionType}"
                    : "throw expression",
            });

            base.VisitThrowExpression(node);
        }

        private SymbolContext? CurrentSymbol() =>
            _symbolStack.Count > 0 ? _symbolStack.Peek() : null;

        private string GetCurrentNamespace() =>
            string.Join(".", _namespaceStack.Reverse());

        private string BuildDeclaringType(string shortName)
        {
            if (_typeStack.Count > 0)
            {
                return $"{_typeStack.Peek().FullTypeName}.{shortName}";
            }

            var ns = GetCurrentNamespace();
            return string.IsNullOrEmpty(ns) ? shortName : $"{ns}.{shortName}";
        }

        private (int StartLine, int EndLine) GetDeclarationLineRange(
            TypeDeclarationSyntax node,
            SyntaxToken fallbackToken)
        {
            var startAnchor = node.Modifiers.Count > 0 ? node.Modifiers[0] : fallbackToken;
            return GetLineRange(startAnchor.SpanStart, node.Span.End);
        }

        private (int StartLine, int EndLine) GetLineRange(int start, int end)
        {
            var lineSpan = text.Lines.GetLinePositionSpan(TextSpan.FromBounds(start, Math.Max(start, end)));
            return (lineSpan.Start.Line + 1, lineSpan.End.Line + 1);
        }

        private (int StartLine, int EndLine, int StartColumn, int EndColumn) GetPositionSpan(
            int start,
            int end)
        {
            var lineSpan = text.Lines.GetLinePositionSpan(TextSpan.FromBounds(start, Math.Max(start, end)));
            return (
                lineSpan.Start.Line + 1,
                lineSpan.End.Line + 1,
                lineSpan.Start.Character + 1,
                lineSpan.End.Character + 1);
        }
    }

    private sealed record TypeContext(string ShortName, string FullTypeName, string? RoutePrefix);
    private sealed record SymbolContext(string DisplayName, string FullName);

    private static string ResolveVisibility(SyntaxTokenList modifiers, string defaultVisibility)
    {
        if (modifiers.Any(SyntaxKind.PublicKeyword) || modifiers.Any(SyntaxKind.ProtectedKeyword))
        {
            return "public";
        }
        if (modifiers.Any(SyntaxKind.PrivateKeyword) || modifiers.Any(SyntaxKind.InternalKeyword))
        {
            return "internal";
        }
        return defaultVisibility;
    }

    private static bool EvaluateIsAutoPropertyDto(TypeDeclarationSyntax node)
    {
        var hasAutoPropertyOrPositionalParam = node is RecordDeclarationSyntax recordNode &&
            recordNode.ParameterList is { Parameters.Count: > 0 };

        foreach (var member in node.Members)
        {
            switch (member)
            {
                case PropertyDeclarationSyntax prop:
                    if (prop.ExpressionBody is not null)
                    {
                        return false;
                    }
                    if (prop.AccessorList is { Accessors.Count: > 0 } accessorList)
                    {
                        if (accessorList.Accessors.Any(a => a.Body is not null || a.ExpressionBody is not null))
                        {
                            return false;
                        }
                        hasAutoPropertyOrPositionalParam = true;
                    }
                    break;
                case FieldDeclarationSyntax:
                    break;
                case ConstructorDeclarationSyntax ctor:
                    if (ctor.Body is { Statements.Count: > 0 } || ctor.ExpressionBody is not null)
                    {
                        return false;
                    }
                    break;
                case MethodDeclarationSyntax:
                case OperatorDeclarationSyntax:
                case ConversionOperatorDeclarationSyntax:
                case IndexerDeclarationSyntax:
                case EventDeclarationSyntax:
                    return false;
            }
        }

        return hasAutoPropertyOrPositionalParam;
    }

    private static string? ExtractRouteAttribute(
        SyntaxList<AttributeListSyntax> attributeLists,
        string className)
    {
        foreach (var list in attributeLists)
        {
            foreach (var attr in list.Attributes)
            {
                var name = GetSimpleAttributeName(attr.Name);
                if (name is "Route" or "RouteAttribute")
                {
                    var raw = ExtractFirstStringArgument(attr.ArgumentList);
                    if (raw is null)
                    {
                        continue;
                    }
                    var controllerName = className.EndsWith("Controller", StringComparison.Ordinal)
                        ? className[..^"Controller".Length]
                        : className;
                    return raw.Replace("[controller]", controllerName, StringComparison.OrdinalIgnoreCase);
                }
            }
        }
        return null;
    }

    private static string? ExtractHttpEndpoint(
        SyntaxList<AttributeListSyntax> attributeLists,
        string? classRoutePrefix)
    {
        foreach (var list in attributeLists)
        {
            foreach (var attr in list.Attributes)
            {
                var name = GetSimpleAttributeName(attr.Name);
                if (!HttpMethodAttributes.TryGetValue(name, out var verb))
                {
                    continue;
                }
                var actionRoute = ExtractFirstStringArgument(attr.ArgumentList);
                var combined = CombineRoutes(classRoutePrefix, actionRoute);
                return string.IsNullOrEmpty(combined) ? verb : $"{verb} {combined}";
            }
        }
        return null;
    }

    private static string GetSimpleAttributeName(NameSyntax name) =>
        name switch
        {
            IdentifierNameSyntax id => id.Identifier.ValueText,
            QualifiedNameSyntax q => q.Right.Identifier.ValueText,
            AliasQualifiedNameSyntax a => a.Name.Identifier.ValueText,
            _ => name.ToString(),
        };

    private static string? ExtractFirstStringArgument(AttributeArgumentListSyntax? argList)
    {
        if (argList is null || argList.Arguments.Count == 0)
        {
            return null;
        }
        var first = argList.Arguments[0];
        return first.Expression is LiteralExpressionSyntax literal &&
               literal.IsKind(SyntaxKind.StringLiteralExpression)
            ? literal.Token.ValueText
            : null;
    }

    private static string CombineRoutes(string? prefix, string? suffix)
    {
        var p = (prefix ?? "").Trim().Trim('/');
        var s = (suffix ?? "").Trim().Trim('/');

        if (string.IsNullOrEmpty(p) && string.IsNullOrEmpty(s))
        {
            return "";
        }
        if (string.IsNullOrEmpty(p))
        {
            return $"/{s}";
        }
        if (string.IsNullOrEmpty(s))
        {
            return $"/{p}";
        }
        return $"/{p}/{s}";
    }

    private static bool TryExtractMinimalApiEndpoint(
        InvocationExpressionSyntax node,
        out string httpMethod,
        out string routeTemplate)
    {
        httpMethod = "";
        routeTemplate = "";

        string? methodName = node.Expression switch
        {
            MemberAccessExpressionSyntax ma => ma.Name.Identifier.ValueText,
            _ => null,
        };

        if (methodName is null || !MinimalApiMethods.TryGetValue(methodName, out var verb))
        {
            return false;
        }

        if (node.ArgumentList.Arguments.Count == 0)
        {
            return false;
        }

        var firstArg = node.ArgumentList.Arguments[0].Expression;
        if (firstArg is LiteralExpressionSyntax literal &&
            literal.IsKind(SyntaxKind.StringLiteralExpression))
        {
            httpMethod = verb;
            routeTemplate = literal.Token.ValueText;
            return true;
        }

        return false;
    }

    private static List<string> ExtractHandlerParameters(SeparatedSyntaxList<ArgumentSyntax> arguments)
    {
        if (arguments.Count < 2)
        {
            return [];
        }

        var handler = arguments[1].Expression;
        return handler switch
        {
            ParenthesizedLambdaExpressionSyntax pl =>
                pl.ParameterList.Parameters.Select(p => $"{p.Type} {p.Identifier.ValueText}".Trim()).ToList(),
            SimpleLambdaExpressionSyntax sl =>
                [sl.Parameter.Identifier.ValueText],
            _ => [],
        };
    }

    private static int ComputeComplexity(SyntaxNode node)
    {
        var complexity = 1;
        foreach (var descendant in node.DescendantNodes())
        {
            switch (descendant.Kind())
            {
                case SyntaxKind.IfStatement:
                case SyntaxKind.ConditionalExpression:
                case SyntaxKind.LogicalAndExpression:
                case SyntaxKind.LogicalOrExpression:
                case SyntaxKind.CoalesceExpression:
                case SyntaxKind.CoalesceAssignmentExpression:
                case SyntaxKind.SwitchExpressionArm:
                case SyntaxKind.CaseSwitchLabel:
                case SyntaxKind.CasePatternSwitchLabel:
                case SyntaxKind.ForStatement:
                case SyntaxKind.ForEachStatement:
                case SyntaxKind.ForEachVariableStatement:
                case SyntaxKind.WhileStatement:
                case SyntaxKind.DoStatement:
                case SyntaxKind.CatchClause:
                case SyntaxKind.CatchFilterClause:
                case SyntaxKind.WhenClause:
                case SyntaxKind.IsPatternExpression:
                case SyntaxKind.AndPattern:
                case SyntaxKind.OrPattern:
                    complexity += 1;
                    break;
            }
        }
        return complexity;
    }

    private static bool IsGuardClause(StatementSyntax statement) =>
        statement switch
        {
            ReturnStatementSyntax => true,
            ThrowStatementSyntax => true,
            BlockSyntax block when block.Statements.Count == 1 =>
                block.Statements[0] is ReturnStatementSyntax or ThrowStatementSyntax,
            _ => false,
        };

    private static bool ContainsThrow(StatementSyntax statement) =>
        statement switch
        {
            ThrowStatementSyntax => true,
            BlockSyntax block when block.Statements.Count == 1 =>
                block.Statements[0] is ThrowStatementSyntax,
            _ => false,
        };

    private static string? ExtractGuardExceptionType(StatementSyntax statement) =>
        statement switch
        {
            ThrowStatementSyntax ts => ExtractThrownExceptionType(ts.Expression),
            BlockSyntax { Statements: [ThrowStatementSyntax ts] } => ExtractThrownExceptionType(ts.Expression),
            _ => null,
        };

    private static string? ExtractThrownExceptionType(ExpressionSyntax? expression) =>
        expression switch
        {
            ObjectCreationExpressionSyntax obj => obj.Type.ToString(),
            _ => null,
        };

    private static string CompactSnippet(string raw)
    {
        var collapsed = WhitespaceRegex().Replace(raw.Trim(), " ");
        return collapsed.Length <= 120 ? collapsed : collapsed[..117] + "...";
    }
}
