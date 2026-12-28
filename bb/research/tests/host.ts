import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { createFakePluginHost, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import plugin from "../server";

export function setup(t: TestContext) {
  const { bb, harness } = createFakePluginHost({
    pluginId: "research",
    sdk: {
      threads: { get: async ({ threadId }) => makeThreadResponse({
        id: threadId, title: threadId, projectId: threadId === "foreign" ? "other" : "p",
        environmentId: threadId === "hostless" ? null : "env",
      }) },
      projects: { list: async () => [] },
    },
  });
  plugin(bb);
  t.after(() => harness.lifecycle.dispose());
  async function tool(name: string, input: unknown, threadId = "a") {
    const result = await harness.behavior.callAgentTool("research_" + name, input,
      { threadId, projectId: threadId === "foreign" ? "other" : "p" });
    assert.equal(typeof result, "string");
    return JSON.parse(String(result));
  }
  return { harness, tool };
}
