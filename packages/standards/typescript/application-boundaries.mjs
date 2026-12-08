import { dirname, isAbsolute, join, relative, sep } from "node:path";

export function checkApplicationBoundaryTypes(typescript, configPath) {
  if (!isAbsolute(configPath)) {
    throw new TypeError("configPath must be an absolute path");
  }

  const diagnostics = [];
  const config = typescript.getParsedCommandLineOfConfigFile(configPath, { noEmit: true }, {
    ...typescript.sys,
    onUnRecoverableConfigFileDiagnostic(diagnostic) {
      diagnostics.push(diagnostic);
    },
  });
  if (!config) return diagnostics;
  if (config.errors.length > 0) return config.errors;

  const program = typescript.createProgram({
    rootNames: config.fileNames,
    options: config.options,
    projectReferences: config.projectReferences,
  });
  diagnostics.push(...program.getOptionsDiagnostics(), ...program.getGlobalDiagnostics());
  if (diagnostics.length > 0) return diagnostics;

  const webRoot = dirname(configPath);
  const generatedEnvironment = program.getSourceFile(join(webRoot, "cloudflare-env.d.ts"));
  const checker = program.getTypeChecker();
  const projectPath = (file) => relative(webRoot, file.fileName);
  function isProjectFile(file) {
    const filePath = projectPath(file);
    const segments = filePath.split(sep);
    return segments[0] !== ".." && !isAbsolute(filePath) && !segments.includes("node_modules") &&
      !program.isSourceFileDefaultLibrary(file) && !program.isSourceFileFromExternalLibrary(file);
  }

  function forbiddenOrigin(symbol) {
    const name = symbol.getName();
    if (!(symbol.flags & typescript.SymbolFlags.Type) || (name !== "CloudflareEnv" && name !== "SQL")) {
      return undefined;
    }
    for (const declaration of symbol.declarations ?? []) {
      const file = declaration.getSourceFile();
      if (name === "CloudflareEnv" && file === generatedEnvironment &&
          declaration.parent === file && !typescript.isExternalModule(file)) {
        return name;
      }
      if (!file.isDeclarationFile || !program.isSourceFileFromExternalLibrary(file)) continue;
      const segments = file.fileName.replaceAll("\\", "/").split("/");
      const dependency = segments.slice(segments.lastIndexOf("node_modules") + 1).join("/");
      if (name === "SQL" && dependency.startsWith("drizzle-orm/")) return name;
      if (name === "CloudflareEnv" &&
          dependency === "@opennextjs/cloudflare/dist/api/cloudflare-context.d.ts") return name;
    }
  }

  function resolveAlias(symbol) {
    return symbol?.flags & typescript.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  }

  function reportExport(file, declaration, name, exported) {
    const origins = providerOrigins(typescript, checker, resolveAlias, isProjectFile, forbiddenOrigin, exported);
    if (origins.size === 0) return;
    const span = declaration.name ?? declaration;
    const start = span.getStart(file);
    for (const origin of origins) {
      diagnostics.push({
        category: typescript.DiagnosticCategory.Error,
        code: 98001,
        file,
        start,
        length: span.getEnd() - start,
        messageText: `Export '${name}' exposes provider type '${origin}'.`,
      });
    }
  }

  for (const file of program.getSourceFiles()) {
    const [source, layer] = projectPath(file).split(sep);
    if (source !== "src" || (layer !== "domain" && layer !== "application") ||
        !/\.(?:ts|tsx|mts|cts)$/.test(file.fileName) || !isProjectFile(file)) continue;

    const assignment = file.statements.find((statement) =>
      typescript.isExportAssignment(statement) && statement.isExportEquals);
    if (assignment) {
      const { expression } = assignment;
      const name = typescript.isIdentifier(expression) ? expression.text : "export =";
      reportExport(file, assignment, name, {
        symbol: checker.getSymbolAtLocation(expression),
        valueType: checker.getTypeAtLocation(expression),
      });
      continue;
    }

    const module = checker.getSymbolAtLocation(file);
    if (!module) continue;
    for (const exported of checker.getExportsOfModule(module)) {
      const declaration = exported.declarations?.find((entry) => entry.getSourceFile() === file) ??
        file.statements.find((statement) => starExports(typescript, checker, statement, exported));
      if (declaration) reportExport(file, declaration, exported.getName(), { symbol: exported });
    }
  }
  return diagnostics;
}

function starExports(typescript, checker, statement, exported) {
  if (!typescript.isExportDeclaration(statement) || statement.exportClause || !statement.moduleSpecifier) {
    return false;
  }
  const source = checker.getSymbolAtLocation(statement.moduleSpecifier);
  return !!source && checker.getExportsOfModule(source).includes(exported);
}

function providerOrigins(typescript, checker, resolveAlias, isProjectFile, forbiddenOrigin, exported) {
  const origins = new Set();
  const visitedSymbols = new Set();
  const visitedDeclarations = new Set();
  const visitedSignatures = new Set();
  const visitedTypes = new Set();
  // Recursive generics can produce a new Type for each instantiation of the same shape.
  const activeTypeSymbols = new Set();

  function isVisibleDeclaration(declaration) {
    return declaration && isProjectFile(declaration.getSourceFile()) &&
      !(typescript.getCombinedModifierFlags(declaration) & typescript.ModifierFlags.Private) &&
      !(declaration.name && typescript.isPrivateIdentifier(declaration.name));
  }

  function visitSymbol(symbol) {
    symbol = resolveAlias(symbol);
    if (!symbol || visitedSymbols.has(symbol)) return;
    visitedSymbols.add(symbol);
    const origin = forbiddenOrigin(symbol);
    if (origin) {
      origins.add(origin);
      return;
    }
    const declarations = symbol.declarations?.filter(isVisibleDeclaration);
    if (!declarations?.length) {
      if (symbol.flags & typescript.SymbolFlags.Module) {
        // A namespace exposes its named exports without exposing their declaration internals.
        for (const member of checker.getExportsOfModule(symbol)) {
          const origin = forbiddenOrigin(resolveAlias(member));
          if (origin) origins.add(origin);
        }
      }
      return;
    }
    for (const declaration of declarations) visitDeclaration(declaration);
    if (symbol.flags & typescript.SymbolFlags.Type) visitType(checker.getDeclaredTypeOfSymbol(symbol));
    if (symbol.flags & typescript.SymbolFlags.Value) visitType(checker.getTypeOfSymbol(symbol));
    if (symbol.flags & typescript.SymbolFlags.Module) {
      for (const member of checker.getExportsOfModule(symbol)) visitSymbol(member);
    }
  }

  function visitDeclaration(declaration) {
    if (visitedDeclarations.has(declaration) ||
        (typescript.isFunctionLike(declaration) && checker.isImplementationOfOverload(declaration))) return;
    visitedDeclarations.add(declaration);
    typescript.forEachChild(declaration, visitSignaturePart);
  }

  function visitSignaturePart(node) {
    if (typescript.isTypeNode(node)) {
      visitType(checker.getTypeFromTypeNode(node));
      visitTypeReferences(node);
    } else if (typescript.isTypeParameterDeclaration(node) || typescript.isParameter(node)) {
      typescript.forEachChild(node, visitSignaturePart);
    } else if (typescript.isHeritageClause(node)) {
      for (const base of node.types) {
        visitType(checker.getTypeAtLocation(base));
        for (const argument of base.typeArguments ?? []) visitTypeReferences(argument);
      }
    }
  }

  function visitTypeReferences(node) {
    // An indexed, mapped or conditional annotation can erase the types it names.
    if (typescript.isTypeReferenceNode(node)) visitSymbol(checker.getSymbolAtLocation(node.typeName));
    if (typescript.isTypeQueryNode(node)) visitSymbol(checker.getSymbolAtLocation(node.exprName));
    if (typescript.isImportTypeNode(node) && node.qualifier) {
      visitSymbol(checker.getSymbolAtLocation(node.qualifier));
    }
    typescript.forEachChild(node, visitTypeReferences);
  }

  function visitSignature(signature) {
    if (visitedSignatures.has(signature)) return;
    visitedSignatures.add(signature);
    const declaration = signature.getDeclaration();
    // TypeScript exposes private constructor signatures even though callers cannot use them.
    if (declaration && typescript.isConstructorDeclaration(declaration) &&
        (typescript.getCombinedModifierFlags(declaration) & typescript.ModifierFlags.Private)) return;
    if (isVisibleDeclaration(declaration)) visitDeclaration(declaration);
    for (const parameter of signature.getParameters()) visitType(checker.getTypeOfSymbol(parameter));
    visitType(signature.getReturnType());
    visitType(checker.getTypePredicateOfSignature(signature)?.type);
  }

  function visitType(type) {
    if (!type || visitedTypes.has(type)) return;
    visitedTypes.add(type);
    visitSymbol(type.getSymbol());
    visitSymbol(type.aliasSymbol);
    if (type.isUnionOrIntersection()) {
      for (const member of type.types) visitType(member);
    }
    for (const argument of type.aliasTypeArguments ?? []) visitType(argument);
    if (type.objectFlags & typescript.ObjectFlags.Reference) {
      for (const argument of checker.getTypeArguments(type)) visitType(argument);
    }
    if (type.isTypeParameter()) visitType(checker.getBaseConstraintOfType(type));

    const owner = type.getSymbol() ?? type.aliasSymbol;
    if (owner && activeTypeSymbols.has(owner)) return;
    if (owner) activeTypeSymbols.add(owner);
    // A library can own a callable's declaration while the public type exposes its instantiated signature.
    for (const signature of [...type.getCallSignatures(), ...type.getConstructSignatures()]) {
      visitSignature(signature);
    }
    if (owner?.declarations?.some(isVisibleDeclaration)) {
      for (const property of type.getProperties()) visitSymbol(property);
      for (const info of checker.getIndexInfosOfType(type)) {
        if (info.declaration && !isVisibleDeclaration(info.declaration)) continue;
        if (info.declaration) visitDeclaration(info.declaration);
        visitType(info.type);
      }
    }
    if (owner) activeTypeSymbols.delete(owner);
  }

  visitSymbol(exported.symbol);
  visitType(exported.valueType);
  return origins;
}
