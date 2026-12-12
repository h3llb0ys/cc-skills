import { createHash, randomUUID } from "node:crypto";
import { constants, mkdir, open, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { ruleRefresh } from "./contract";

const TTL = 75_000;
const sessionPath = (sessionId: string, directory: string) =>
  join(directory, createHash("sha256").update(sessionId).digest("hex") + ".json");

export async function readRuleRefresh(root: string, sessionId: string) {
  const path = sessionPath(sessionId, join(root, "tmp", "agent-hooks"));
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(() => null);
  if (!file) return null;

  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > 64 * 1024) return null;
    const state = JSON.parse(await file.readFile("utf8"));
    return ruleRefresh.parse(state.rule_refresh);
  } catch {
    return null;
  } finally {
    await file.close();
  }
}

export function leases() {
  const held = new Map<string, string>();
  async function release(threadId: string) {
    const path = held.get(threadId);
    if (!path) return;
    held.delete(threadId);
    await unlink(path).catch(() => {});
  }

  async function acquire(threadId: string, sessionId: string, directory: string) {
    if (!isAbsolute(directory)) return;
    const path = sessionPath(sessionId, directory);
    if (held.get(threadId) !== path) await release(threadId);
    const temporary = path + "." + randomUUID();
    await mkdir(directory, { recursive: true, mode: 0o700 });
    try {
      await writeFile(temporary, JSON.stringify({ pid: process.pid, expiresAt: Date.now() + TTL }), { flag: "wx", mode: 0o600 });
      await rename(temporary, path);
      held.set(threadId, path);
    } catch (error) {
      await unlink(temporary).catch(() => {});
      throw error;
    }
  }

  async function accepted(sessionId: string, directory: string, turnId: string) {
    if (!isAbsolute(directory) || !turnId) return false;
    return (await readFile(sessionPath(sessionId, directory) + ".ack", "utf8").catch(() => "")) === turnId;
  }
  async function forgetReceipt(sessionId: string, directory: string) {
    if (isAbsolute(directory)) await unlink(sessionPath(sessionId, directory) + ".ack").catch(() => {});
  }

  return { held, acquire, release, accepted, forgetReceipt };
}
