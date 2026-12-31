import { test } from "node:test";
import assert from "node:assert/strict";
import { experimental_scanPublicSdkOnly } from "@get-bb/plugin-sdk/testing";
import { fileURLToPath } from "node:url";
test("uses public SDK and only the shared palette outside the package", async () => {
  const result = await experimental_scanPublicSdkOnly(
    fileURLToPath(new URL("..", import.meta.url)),
    { allow: [/^react$/, /^react-dom$/, /^@get-bb\/plugin-sdk\/process$/] },
  );
  assert.deepEqual(result.violations.filter(v => !(
    v.reason === "outside-package" && v.file === "components/starimg-keys.tsx" &&
    v.specifier === "../../shared-ui/color-palette"
  )), []);
  assert.deepEqual(result.privateDependencies, []);
});
