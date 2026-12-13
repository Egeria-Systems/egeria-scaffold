import { fileURLToPath } from "node:url";
import typescript from "typescript";
import { checkApplicationBoundaryTypes } from "@egeria-systems/standards/typescript/application-boundaries";

const configPath = fileURLToPath(new URL("../tsconfig.json", import.meta.url));
const diagnostics = checkApplicationBoundaryTypes(typescript, configPath);
if (diagnostics.length > 0) {
  process.stderr.write(typescript.formatDiagnostics(diagnostics, {
    getCanonicalFileName: file => file,
    getCurrentDirectory: typescript.sys.getCurrentDirectory,
    getNewLine: () => typescript.sys.newLine,
  }));
  if (diagnostics.some(({ category }) => category === typescript.DiagnosticCategory.Error)) {
    process.exitCode = 1;
  }
}
