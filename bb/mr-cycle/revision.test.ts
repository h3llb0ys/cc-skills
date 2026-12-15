import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync, renameSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it, onTestFinished } from "vitest";
const scripts = resolve("skills/mr-cycle/scripts");

function repository() {
  const cwd = mkdtempSync(join(tmpdir(), "mr-cycle-"));
  onTestFinished(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" });
  const run = (name: string, ...args: string[]) =>
    execFileSync("bash", [join(scripts, name + ".sh"), ...args], { cwd, encoding: "utf8", stdio: "pipe" }).trim();
  const revision = (...args: string[]) => run("revision", ...args);
  git("init", "-q", "-b", "main");
  const file = join(cwd, "tracked");
  writeFileSync(file, "base");
  writeFileSync(join(cwd, ".gitignore"), "ignored\n");
  git("add", "tracked", ".gitignore");
  const commit = () =>
    git(
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "-c",
      "commit.gpgSign=false",
      "-c",
      "core.hooksPath=/dev/null",
      "commit",
      "-qm",
      "fixture",
    );
  commit();
  return { cwd, git, run, revision, file, commit };
}

it("tracks the index, dirty and new files, ignoring ignored files", { timeout: 15000 }, () => {
  const { cwd, git, file, revision } = repository();
  const base = revision();
  expect(base).toMatch(/^[a-f0-9]{64}$/);
  writeFileSync(join(cwd, "ignored"), "noise");
  expect(revision()).toBe(base);
  writeFileSync(file, "changed");
  const modified = revision();
  expect(modified).not.toBe(base);
  const added = join(cwd, "-new file\n2");
  writeFileSync(added, Buffer.from([0, 5, 20]));
  const binary = revision();
  expect(binary).not.toBe(modified);
  writeFileSync(added, Buffer.from([0, 5, 21]));
  expect(revision()).not.toBe(binary);
  writeFileSync(added, Buffer.from([0, 5, 20]));
  renameSync(added, join(cwd, "renamed"));
  const beforeStage = revision();
  expect(beforeStage).not.toBe(binary);
  expect(git("diff", "--cached", "--name-only")).toBe("");
  writeFileSync(file, "staged changes");
  git("add", "tracked");
  writeFileSync(file, "changed");
  expect(revision()).not.toBe(beforeStage);
  expect(git("show", ":tracked")).toBe("staged changes");
});

it("uses the same base across revision, inventory and pyramid for a non-main target", { timeout: 15000 }, () => {
  const { git, file, run, commit, revision } = repository();
  const develop = git("rev-parse", "HEAD").trim();
  git("branch", "-m", "master");
  expect(run("merge-base")).toBe(develop);
  git("branch", "-m", "develop");
  expect(run("merge-base", "develop")).toBe(develop);
  expect(() => revision("nonexistent")).toThrow();
  expect(() => run("merge-base")).toThrow(/No default base/);
  git("update-ref", "refs/remotes/origin/develop", "HEAD");
  git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/develop");
  writeFileSync(file, "changed");
  git("add", "tracked");
  commit();
  git("branch", "main", "HEAD");
  const auto = revision();
  expect(auto).toBe(revision(develop));
  expect(revision("main")).not.toBe(auto);
  for (const name of ["inventory", "pyramid"]) {
    expect(run(name)).toContain("against " + develop);
    expect(run(name, "main")).toContain("against main");
  }
});
