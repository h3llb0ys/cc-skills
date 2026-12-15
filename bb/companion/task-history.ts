import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { entries } from "./tasks";

const execute = promisify(execFile);
const registry = "Work/TASKS.md";

async function git(root: string, ...args: string[]) {
  const { stdout } = await execute("git", ["--no-optional-locks", ...args], { cwd: root, timeout: 5000 });
  return stdout;
}

// A configured directory inside a different checkout is not the Companion repository.
export async function mainHead(root: string) {
  const info = await git(root, "rev-parse", "--show-prefix", "HEAD", "--symbolic-full-name", "HEAD");
  const [prefix, sha, ref] = info.split("\n");
  return !prefix && ref === "refs/heads/main" ? sha : "";
}

// One registry commit per batch. A subsequent rules commit may already be HEAD.
export async function closureCommit(root: string, base?: string) {
  if (!base || !/^[a-f0-9]{40,64}$/.test(base)) return;
  const head = await mainHead(root);
  if (!head || head === base) return;
  await git(root, "merge-base", "--is-ancestor", base, head);
  const sha = (await git(root, "log", "-1", "--first-parent", "--no-merges", "--format=%H", base + ".." + head, "--", registry)).trim();
  if (!sha) return;
  const [before, changed, pending] = await Promise.all([
    git(root, "show", sha + "^:" + registry),
    git(root, "diff-tree", "-r", "--no-commit-id", "--name-only", "--no-renames", "--diff-filter=AM", "-z", sha, "--", "Work"),
    git(root, "diff", "--no-ext-diff", "--no-textconv", "--no-renames", "--name-only", "-z", sha, "--", "Work"),
  ]);
  const saved = new Set(changed.split("\0"));
  for (const path of pending.split("\0")) saved.delete(path);
  if (!saved.has(registry)) return;
  const prior = new Set(entries(before).map(row => row.project + "/" + row.key));
  return (id: string, file: string) => prior.has(id) && saved.has("Work/" + id + "/" + file) ? sha.slice(0, 10) : "";
}
