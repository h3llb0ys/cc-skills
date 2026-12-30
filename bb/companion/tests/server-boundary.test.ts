import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { relative, resolve, sep } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";

// BB can discard dist after an SDK update. Its source loader confines the
// server (including transitive imports) to the plugin, unlike 'bb plugin build'.
test("the server source graph stays inside the installed plugin", () => {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const { bb } = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8"));
  const program = ts.createProgram([resolve(root, bb.server)], {
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    noLib: true,
    types: [],
    allowJs: true,
    jsx: ts.JsxEmit.Preserve,
  });
  const outside = program.getSourceFiles()
    .filter(file => !program.isSourceFileFromExternalLibrary(file))
    .map(file => relative(root, file.fileName))
    .filter(path => path.startsWith(".." + sep));
  assert.deepEqual(outside, []);
});
