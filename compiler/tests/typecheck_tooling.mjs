// The published sidecar pairs .mjs with .d.ts. TypeScript normally looks
// for .d.mts. Resolve that spelling in memory without changing the sidecar.
import ts from "typescript";
import { fileURLToPath } from "node:url";

const configPath = fileURLToPath(new URL("../../tsconfig.tooling.json", import.meta.url));
const format = {
  getCurrentDirectory: ts.sys.getCurrentDirectory,
  getCanonicalFileName: name => name,
  getNewLine: () => ts.sys.newLine,
};
function fail(diagnostics) {
  console.error(ts.formatDiagnostics(diagnostics, format));
  process.exit(1);
}
const config = ts.getParsedCommandLineOfConfigFile(configPath, {}, {
  ...ts.sys,
  onUnRecoverableConfigFileDiagnostic: error => fail([error]),
});
if (config.errors.length) fail(config.errors);
const host = ts.createCompilerHost(config.options);
function declaration(path) {
  if (!path.endsWith(".d.mts") || ts.sys.fileExists(path)) return path;
  const base = path.slice(0, -6);
  return ts.sys.fileExists(base + ".mjs") ? base + ".d.ts" : path;
}
host.fileExists = path => ts.sys.fileExists(declaration(path));
host.readFile = path => ts.sys.readFile(declaration(path));
const program = ts.createProgram(config.fileNames, config.options, host);
const diagnostics = ts.getPreEmitDiagnostics(program);
if (diagnostics.length) fail(diagnostics);
console.log(`Strict tooling typecheck passed for ${config.fileNames.length} files`);
