import { readFile, mkdir, writeFile } from "node:fs/promises";
import ts from "typescript";
import { contentValidationModules } from "./content-validation-modules.mjs";

// Compile only this fixed set of builder-owned templates. Generated clients
// keep their existing source bytes; no repository-supplied module is executed.
const root = new URL("../", import.meta.url);
for (const [source, destination, imports, omittedNames = []] of contentValidationModules) {
  let text = await readFile(new URL(`templates/${source}`, root), "utf8");
  for (const [before, after] of imports) {
    if (text.split(before).length !== 2) {
      throw new Error("CONTENT_VALIDATION_IMPORT_INVALID");
    }
    text = text.replace(before, after);
  }
  // These three reader modules also import raw YAML. Exclude only their
  // explicitly named I/O bindings; retain canonical parser declarations.
  if (omittedNames.length > 0) {
    const parsed = ts.createSourceFile(source, text, ts.ScriptTarget.Latest, true);
    const remaining = new Set(omittedNames);
    const statements = parsed.statements.filter(statement => {
      const name = ts.isImportDeclaration(statement) ? statement.importClause?.name?.text
        : ts.isFunctionDeclaration(statement) ? statement.name?.text
        : ts.isVariableStatement(statement) && statement.declarationList.declarations.length === 1
          && ts.isIdentifier(statement.declarationList.declarations[0].name)
          ? statement.declarationList.declarations[0].name.text : undefined;
      return name === undefined || !remaining.delete(name);
    });
    if (remaining.size !== 0) throw new Error("CONTENT_VALIDATION_READER_INVALID");
    text = ts.createPrinter().printFile(ts.factory.updateSourceFile(parsed, statements));
  }
  const result = ts.transpileModule(text, {
    fileName: source,
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 },
    reportDiagnostics: true,
  });
  if (result.diagnostics?.some(({ category }) => category === ts.DiagnosticCategory.Error)) {
    throw new Error("CONTENT_VALIDATION_COMPILE_FAILED");
  }
  const output = new URL(`dist/content-validation/${destination}`, root);
  await mkdir(new URL("./", output), { recursive: true });
  await writeFile(output, result.outputText);
}
