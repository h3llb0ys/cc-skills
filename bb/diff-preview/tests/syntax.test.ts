import assert from "node:assert/strict";
import test from "node:test";

import { highlightExcerpt } from "../syntax";

test("highlights the whole excerpt with the grammar for its extension", () => {
  const lines = ["func example() {", "  /* opening", "     comment */", "", "}"].map(text => ({ text }));
  const tokens = highlightExcerpt("/repo/Example.GO", lines);
  assert.ok(tokens);
  assert.equal(tokens[0]?.[0]?.type, "keyword");
  assert.ok(tokens[2]?.some(token => token.type === "comment"));
  assert.deepEqual(tokens.map(line => line?.map(token => token.value).join("")), lines.map(line => line.text));
});

test("uses a text fallback if there is no matching grammar", () => {
  const lines = [{ text: "<script>alert(1)</script>" }];
  assert.equal(highlightExcerpt("/repo/data.unknown", lines), undefined);
  assert.equal(highlightExcerpt("/repo/README.txt", lines), undefined);
  assert.ok(highlightExcerpt("/repo/config.yml", [{ text: "enabled: true" }])?.[0]?.length);
  assert.ok(highlightExcerpt("/repo/config.json", [{ text: '{"enabled": true}' }])?.[0]?.length);
});
