import { execFile, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { constants as fsConstants } from 'node:fs';
import { link, lstat, mkdir, open, readdir, readFile, readlink, realpath, rename, rm, rmdir, symlink, unlink } from 'node:fs/promises';
import { dirname, isAbsolute, join, normalize, relative, resolve, sep } from 'node:path';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import { experimental_killProcessesWithCwdUnder } from '@get-bb/plugin-sdk/host';
import type { Inspection, PendingBranch, Target } from './contract';
import type { CheckoutProbe, VerifiedCheckout } from '../worktree-context-contract';

const run = promisify(execFile);
const limit = 50;

async function git(context: string[], args: string[], signal?: AbortSignal) {
  const command = run('git', ['--no-optional-locks', ...context, ...args], {
    encoding: 'buffer',
    maxBuffer: 16 * 1024 * 1024,
    signal,
  });
  const { stdout } = await command;
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(stdout);
  } catch {
    throw new Error('Git вернул имя или текст вне UTF-8. Очистка остановлена.');
  }
}

async function pathExists(path: string) {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === 'ENOENT' || code === 'ENOTDIR') return false;
    throw error;
  }
}

async function resolveBase(context: string[], base: string, signal?: AbortSignal) {
  const refs = base.startsWith('refs/')
    ? [base].filter(ref => /^refs\/(heads|remotes)\//.test(ref))
    : [`refs/remotes/${base}`, `refs/heads/${base}`, `refs/remotes/origin/${base}`];
  for (const ref of refs) {
    try {
      await git(context, ['rev-parse', '--verify', ref], signal);
      return ref;
    } catch (error) {
      if (signal?.aborted || (error as { code?: unknown }).code !== 128) throw error;
    }
  }
  throw new Error(`Локальная копия целевой ветки ${base} недоступна.`);
}

async function worktreeLocation(target: string, signal?: AbortSignal) {
  const result = await git(['-C', target], ['rev-parse', '--path-format=absolute', '--show-toplevel', '--git-dir', '--git-common-dir'], signal);
  const [root, gitDir, commonDir] = result.trimEnd().split('\n');
  if (!root || !gitDir || !commonDir || gitDir === commonDir) {
    throw new Error('Очистка доступна для отдельного Git worktree.');
  }
  const path = await realpath(root);
  if (await realpath(target) !== path) throw new Error('Путь Git worktree изменился.');
  return { root, path, gitDir, commonDir };
}

async function worktreeId(gitDir: string) {
  const directory = await lstat(gitDir, { bigint: true });
  return `${directory.dev}:${directory.ino}:${directory.birthtimeNs}`;
}

async function adminCheckoutPath(adminDir: string) {
  const gitfile = (await readFile(join(adminDir, 'gitdir'), 'utf8')).replace(/\r?\n$/, '');

  return dirname(resolve(adminDir, gitfile));
}

// Git preserves the admin directory through moves, even when the path
// and branch both change. The directory's name alone can be reused.
async function locateCheckout(probe: CheckoutProbe, signal?: AbortSignal) {
  if ('path' in probe) return isAbsolute(probe.path) ? probe.path : null;
  if (!isAbsolute(probe.gitDir) || await realpath(probe.gitDir) !== probe.gitDir) return null;
  const adminRoot = join(probe.gitDir, 'worktrees');
  const matches: string[] = [];
  for (const entry of await readdir(adminRoot, { withFileTypes: true })) {
    signal?.throwIfAborted();
    if (!entry.isDirectory()) continue;
    const adminDir = join(adminRoot, entry.name);
    if (await worktreeId(adminDir).catch(() => null) === probe.worktreeId) matches.push(adminDir);
  }

  return matches.length === 1 ? adminCheckoutPath(matches[0]) : null;
}

export async function resolveCheckout(probe: CheckoutProbe, signal?: AbortSignal): Promise<VerifiedCheckout | null> {
  try {
    const path = await locateCheckout(probe, signal);
    if (!path) return null;
    const location = await worktreeLocation(path, signal);
    const [gitDir, adminDir] = await Promise.all([realpath(location.commonDir), realpath(location.gitDir)]);
    if (dirname(adminDir) !== join(gitDir, 'worktrees') ||
        await realpath(await adminCheckoutPath(adminDir)) !== location.path) return null;
    const id = await worktreeId(adminDir);
    if (!('path' in probe) && (probe.gitDir !== gitDir || probe.worktreeId !== id)) return null;
    const listing = await git(['--git-dir', gitDir], ['worktree', 'list', '--porcelain', '-z'], signal);
    const entries = listing.split('\0\0').map(entry => entry.split('\0'));
    const matches = entries.filter(([header]) => header.startsWith('worktree ') &&
      normalize(header.slice('worktree '.length)) === location.path);
    if (matches.length !== 1 || await worktreeId(adminDir) !== id) return null;
    const [primary] = entries;
    const repository = primary[0].startsWith('worktree ') && !primary.includes('bare')
      ? await realpath(primary[0].slice('worktree '.length)).catch(() => null)
      : null;
    const branch = matches[0].find(field => field.startsWith('branch refs/heads/'))?.slice('branch refs/heads/'.length) ?? null;
    return { path: location.path, gitDir, worktreeId: id, branch, repository };
  } catch (error) {
    if (signal?.aborted) throw error;
    return null;
  }
}

async function verifyRefStorageFiles(context: string[], signal?: AbortSignal) {
  const format = await git(context, ['config', '--local', '--get', 'extensions.refStorage'], signal).catch(error => {
    if (!signal?.aborted && (error as { code?: unknown }).code === 1) return 'files';
    throw error;
  });
  if (format.trim() !== 'files') {
    throw new Error('Автоматическое удаление ветки требует файлового хранилища ссылок Git.');
  }
}

async function originDefaultBranch(context: string[], signal?: AbortSignal) {
  const head = await git(context, ['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD'], signal).catch(error => {
    if (!signal?.aborted && (error as { code?: unknown }).code === 1) return '';
    throw error;
  });
  return /^refs\/remotes\/origin\/(.+)$/.exec(head.trim())?.[1];
}

export async function identifyWorktree(input: { repo: string; path: string; baseBranch: string; expectedBranch?: string }, signal?: AbortSignal) {
  if (!isAbsolute(input.repo) || !isAbsolute(input.path)) throw new Error('Укажите абсолютные пути репозитория и worktree.');
  const source = ['-C', input.repo];
  const [location, sourceGitDir, ref] = await Promise.all([
    worktreeLocation(input.path, signal),
    git(source, ['rev-parse', '--path-format=absolute', '--git-common-dir'], signal),
    git(['-C', input.path], ['symbolic-ref', 'HEAD'], signal),
  ]);
  const commonDir = await realpath(location.commonDir);
  if (commonDir !== await realpath(sourceGitDir.trimEnd())) {
    throw new Error('Worktree принадлежит другому репозиторию.');
  }
  const branch = ref.trim().slice('refs/heads/'.length);
  if (input.expectedBranch !== undefined && input.expectedBranch !== branch) {
    throw new Error(`Ветка worktree изменилась: ожидалась ${input.expectedBranch}, сейчас ${branch}.`);
  }
  const remoteDefault = await originDefaultBranch(source, signal);
  const defaultBranch = remoteDefault ??
    (await resolveBase(source, 'main', signal).catch(error => {
      if (signal?.aborted) throw error;
      return resolveBase(source, 'master', signal);
    })).replace(/^refs\/(?:heads|remotes\/origin)\//, '');
  if (branch === 'main' || branch === defaultBranch || (!remoteDefault && branch === 'master')) {
    throw new Error(`Ветка ${branch} защищена.`);
  }
  let baseRef = (await git(source, [
    'rev-parse', '--symbolic-full-name', '--verify', '--end-of-options', input.baseBranch,
  ], signal)).trim();
  if (!/^refs\/(heads|remotes)\//.test(baseRef)) {
    await git(source, ['rev-parse', '--verify', '--end-of-options', `${input.baseBranch}^{commit}`], signal);
    baseRef = await resolveBase(source, defaultBranch, signal);
  }
  return {
    path: location.path,
    gitDir: commonDir,
    worktreeId: await worktreeId(location.gitDir),
    branch, defaultBranch, baseBranch: baseRef,
  };
}

export async function worktreeState(path: string, expected: Target['expected'], signal?: AbortSignal) {
  try {
    if (!await pathExists(path)) return 'removed' as const;
    const { gitDir, commonDir } = await worktreeLocation(path, signal);
    if (expected) {
      const ref = await git(['-C', path], ['symbolic-ref', 'HEAD'], signal);
      if (ref.trim() !== `refs/heads/${expected.branch}` || await realpath(commonDir) !== expected.gitDir ||
          await worktreeId(gitDir) !== expected.worktreeId) return 'unavailable' as const;
    }
    return 'available' as const;
  } catch {
    return 'unavailable' as const;
  }
}

export async function inspectWorktree(
  target: Target,
  signal?: AbortSignal,
  options?: { canonicalPath?: string; allowCleanupLock?: string },
): Promise<Inspection> {
  const context = ['-C', target.path];
  const [{ root, path, gitDir, commonDir }, branchName, head, status, ignored, staged, index] = await Promise.all([
    worktreeLocation(target.path, signal),
    git(context, ['branch', '--show-current'], signal),
    git(context, ['rev-parse', 'HEAD'], signal),
    git(context, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignore-submodules=none'], signal),
    git(context, ['ls-files', '-z', '--others', '--ignored', '--exclude-standard'], signal),
    git(context, ['diff', '--cached', '--raw', '--no-abbrev', '-z', '--no-renames'], signal),
    git(context, ['ls-files', '-v', '--stage', '-z'], signal),
  ]);
  const lockFile = join(gitDir, 'locked');
  if (await pathExists(lockFile)) {
    const content = options?.allowCleanupLock ? await readFile(lockFile, 'utf8').catch(() => '') : '';
    if (!options?.allowCleanupLock || content !== options.allowCleanupLock) {
      throw new Error('Git worktree заблокирован.');
    }
  }
  for (const marker of ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'BISECT_START', 'sequencer', 'rebase-apply', 'rebase-merge']) {
    if (await pathExists(join(gitDir, marker))) {
      throw new Error(`Операция Git ещё не завершена (${marker}). Очистка остановлена.`);
    }
  }
  if (target.managed && await pathExists(join(root, '.bb-env-teardown.sh'))) {
    throw new Error('У worktree есть .bb-env-teardown.sh. Для запуска этого скрипта используйте штатную архивацию BB.');
  }
  const branch = branchName.trim() || null;
  const [repository, checkoutId] = await Promise.all([realpath(commonDir), worktreeId(gitDir)]);
  const expected = target.expected;
  if (expected && (branch !== expected.branch || repository !== expected.gitDir || checkoutId !== expected.worktreeId)) {
    throw new Error('Привязанный worktree или его ветка изменились. Очистка остановлена.');
  }
  const remoteDefault = await originDefaultBranch(context, signal);
  if (branch === 'main' || branch === target.defaultBranch || branch === remoteDefault ||
      (expected && !remoteDefault && branch === 'master')) {
    throw new Error(`Ветка ${branch} защищена.`);
  }
  if (branch !== null) {
    await verifyRefStorageFiles(context, signal);
  }
  for (const entry of index.split('\0')) {
    const tag = entry[0] ?? '';
    const path = entry.slice(entry.indexOf('\t') + 1);
    if (entry.startsWith('160000 ', 2)) {
      const entries = await readdir(join(root, path)).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return [];
        throw error;
      });
      if (entries.length) throw new Error(`Git submodule ${path} содержит файлы. Очистка остановлена.`);
    }
    if (/[a-zS]/.test(tag) && await pathExists(join(root, path))) {
      const flag = tag.toUpperCase() === 'S' ? 'skip-worktree' : 'assume-unchanged';
      throw new Error(`Git исключает ${path} из проверки изменений (${flag}). Очистка остановлена.`);
    }
  }
  const isOwnRef = (ref: string) => branch !== null &&
    (ref === `refs/heads/${branch}` || (ref.startsWith('refs/remotes/') && ref.endsWith('/' + branch)));
  let baseRef = await resolveBase(context, target.baseBranch === branch ? target.defaultBranch : target.baseBranch, signal);
  if (isOwnRef(baseRef)) baseRef = await resolveBase(context, target.defaultBranch, signal);
  if (isOwnRef(baseRef)) throw new Error('Нужна целевая ветка, отличная от очищаемой ветки.');
  const commitRange = `${baseRef}..${head.trim()}`;
  const [unmerged, log] = await Promise.all([
    git(context, ['rev-list', '--topo-order', commitRange], signal),
    git(context, ['log', '--no-color', '-n', String(limit), '--format=%h %s', commitRange], signal),
  ]);
  const entries = status.split('\0');
  entries.pop();
  const files: string[] = [];
  const pathsToCheck: string[] = [];
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]!;
    pathsToCheck.push(entry.slice(3));
    if (/[RC]/.test(entry.slice(0, 2))) {
      const from = entries[++i]!;
      pathsToCheck.push(from);
      files.push(`${entry} ← ${from}`);
    } else {
      files.push(entry);
    }
  }
  for (const path of ignored.split('\0').filter(Boolean)) {
    pathsToCheck.push(path);
    files.push(`!! ${path}`);
  }
  for (const path of pathsToCheck) {
    if (path.endsWith('/') && await pathExists(join(root, path, '.git'))) {
      throw new Error(`В worktree есть вложенный Git репозиторий ${path}. Очистка остановлена.`);
    }
  }
  const fileVersions = [];
  for (let offset = 0; offset < pathsToCheck.length; offset += 100) {
    const versions = await Promise.all(pathsToCheck.slice(offset, offset + 100).map(async path => {
      try {
        const stat = await lstat(join(root, path), { bigint: true });
        return [stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        return null;
      }
    }));
    fileVersions.push(...versions);
  }
  const result = {
    path: options?.canonicalPath ?? path, gitDir: repository, worktreeId: checkoutId, branch, head: head.trim(), baseRef,
    files: files.slice(0, limit), fileCount: files.length,
    commits: log.trimEnd().split('\n').filter(Boolean),
    unmergedCount: unmerged.split('\n').filter(Boolean).length,
    unmergedFingerprint: createHash('sha256').update(unmerged).digest('hex'),
  };
  return {
    ...result,
    fingerprint: createHash('sha256').update(JSON.stringify([result, status, staged, fileVersions])).digest('hex'),
  };
}

export async function inspectPendingBranch(pending: PendingBranch, signal?: AbortSignal): Promise<Inspection | null> {
  const context = ['--git-dir', pending.gitDir];
  const ref = `refs/heads/${pending.branch}`;
  const actual = await git(context, ['for-each-ref', '--format=%(refname) %(objectname)', ref], signal);
  const tip = actual.split('\n').find(line => line.startsWith(`${ref} `))?.slice(ref.length + 1);
  if (!tip) return null;
  const remoteDefault = await originDefaultBranch(context, signal);
  if (pending.branch === 'main' || pending.branch === pending.defaultBranch || pending.branch === remoteDefault) {
    throw new Error(`Ветка ${pending.branch} защищена.`);
  }
  await verifyRefStorageFiles(context, signal);
  const worktrees = await git(context, ['worktree', 'list', '--porcelain', '-z'], signal);
  if (worktrees.split('\0').includes(`branch ${ref}`)) {
    throw new Error('Ветка открыта в другом worktree. Локальная ветка сохранена.');
  }
  if (tip !== pending.expectedHead) {
    throw new Error('Ветка изменилась после удаления worktree. Локальная ветка сохранена.');
  }
  const isOwnRef = (candidate: string) =>
    candidate === ref || (candidate.startsWith('refs/remotes/') && candidate.endsWith('/' + pending.branch));
  let baseRef = await resolveBase(
    context,
    pending.baseBranch === pending.branch ? pending.defaultBranch : pending.baseBranch,
    signal,
  );
  if (isOwnRef(baseRef)) baseRef = await resolveBase(context, pending.defaultBranch, signal);
  if (isOwnRef(baseRef)) throw new Error('Нужна целевая ветка, отличная от очищаемой ветки.');
  const commitRange = `${baseRef}..${tip}`;
  const [unmerged, log] = await Promise.all([
    git(context, ['rev-list', '--topo-order', commitRange], signal),
    git(context, ['log', '--no-color', '-n', String(limit), '--format=%h %s', commitRange], signal),
  ]);
  const result = {
    path: pending.path,
    gitDir: pending.gitDir,
    worktreeId: pending.worktreeId,
    branch: pending.branch,
    head: tip,
    baseRef,
    files: [] as string[],
    fileCount: 0,
    commits: log.trimEnd().split('\n').filter(Boolean),
    unmergedCount: unmerged.split('\n').filter(Boolean).length,
    unmergedFingerprint: createHash('sha256').update(unmerged).digest('hex'),
  };
  return {
    ...result,
    fingerprint: createHash('sha256').update(JSON.stringify([result, 'pending-branch'])).digest('hex'),
  };
}

async function resolveWorktreeAdminDir(worktreePath: string, expectedCommonDir: string, signal?: AbortSignal) {
  const location = await worktreeLocation(worktreePath, signal);
  const [resolvedGitDir, resolvedCommonDir] = await Promise.all([
    realpath(location.gitDir),
    realpath(location.commonDir),
  ]);
  if (resolvedCommonDir !== expectedCommonDir) {
    throw new Error('Репозиторий worktree изменился.');
  }
  const adminRoot = join(resolvedCommonDir, 'worktrees');
  const rel = relative(adminRoot, resolvedGitDir);
  if (!rel || rel === '..' || rel.startsWith('..' + sep) || rel.includes(sep) || isAbsolute(rel)) {
    throw new Error('Некорректная служебная директория Git worktree.');
  }
  return resolvedGitDir;
}

async function collectManifestPaths(worktreePath: string, includeDirty: boolean, signal?: AbortSignal) {
  const context = ['-C', worktreePath];
  const [tracked, status, ignored] = await Promise.all([
    git(context, ['ls-files', '-z'], signal),
    includeDirty ? git(context, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignore-submodules=none'], signal) : Promise.resolve(''),
    includeDirty ? git(context, ['ls-files', '-z', '--others', '--ignored', '--exclude-standard'], signal) : Promise.resolve(''),
  ]);
  const paths = new Set<string>();
  for (const item of tracked.split('\0')) {
    if (item && item !== '.git') paths.add(item);
  }
  if (includeDirty) {
    const entries = status.split('\0');
    entries.pop();
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i]!;
      const file = entry.slice(3);
      if (file && file !== '.git') paths.add(file);
      if (/[RC]/.test(entry.slice(0, 2))) {
        const from = entries[++i];
        if (from && from !== '.git') paths.add(from);
      }
    }
    for (const item of ignored.split('\0')) {
      if (item && item !== '.git') paths.add(item);
    }
  }
  return [...paths];
}

async function removeEmptyDirsExceptGit(rootDir: string) {
  const dirs: string[] = [];
  const walk = async (dir: string) => {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (dir === rootDir && entry.name === '.git') continue;
      if (entry.isDirectory()) {
        await walk(join(dir, entry.name));
      } else {
        throw new Error(`Во время удаления в worktree появился неподтверждённый файл: ${relative(rootDir, join(dir, entry.name))}`);
      }
    }
    if (dir !== rootDir) dirs.push(dir);
  };
  await walk(rootDir);
  for (const dir of dirs) {
    await rmdir(dir);
  }
}

type VerifiedFile = {
  relPath: string;
  fullPath: string;
  ino: bigint;
  size: bigint;
  mtimeNs: bigint;
  isSymbolicLink: boolean;
};

type MovedFile = VerifiedFile & {
  trashPath: string;
};

async function hasOpenDescriptorsUnder(directories: string[], signal?: AbortSignal): Promise<boolean> {
  const roots = (await Promise.all(directories.map(dir => realpath(dir).catch(() => dir)))).filter(Boolean);
  const matchesRoot = (target: string) => {
    const clean = target.endsWith(' (deleted)') ? target.slice(0, -' (deleted)'.length) : target;
    return roots.some(root => clean === root || clean.startsWith(root + sep));
  };
  if (process.platform === 'linux') {
    const entries = await readdir('/proc').catch(() => [] as string[]);
    const selfPid = String(process.pid);
    for (const pid of entries) {
      if (!/^\d+$/.test(pid) || pid === selfPid) continue;
      const fds = await readdir(`/proc/${pid}/fd`).catch(() => [] as string[]);
      for (const fd of fds) {
        const link = await readlink(`/proc/${pid}/fd/${fd}`).catch(() => '');
        if (link && matchesRoot(link)) return true;
      }
    }
    return false;
  }
  if (process.platform === 'darwin') {
    const selfPid = String(process.pid);
    const hasExternalDescriptor = (output: string) => {
      let pid: string | undefined;
      for (const field of output.split('\n')) {
        if (field.startsWith('p')) pid = field.slice(1);
        else if (pid && pid !== selfPid && field.startsWith('f') && field !== 'fcwd') return true;
      }
      return false;
    };
    for (const root of roots) {
      try {
        const { stdout } = await run('/usr/sbin/lsof', ['-F', 'pf', '+D', root], {
          encoding: 'utf8',
          maxBuffer: 4 * 1024 * 1024,
          signal,
        });
        if (hasExternalDescriptor(stdout)) return true;
      } catch (error) {
        const err = error as { code?: unknown; stdout?: string };
        if (signal?.aborted) throw error;
        if (typeof err.stdout === 'string' && hasExternalDescriptor(err.stdout)) return true;
        // lsof exits with code 1 when no open files match.
        if (err.code !== 1) throw error;
      }
    }
    return false;
  }
  return false;
}

async function restoreFileWithoutOverwrite(srcPath: string, dstPath: string, isSymbolicLink: boolean): Promise<boolean> {
  await mkdir(dirname(dstPath), { recursive: true });
  if (isSymbolicLink) {
    const linkTarget = await readlink(srcPath);
    try {
      await symlink(linkTarget, dstPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
      throw error;
    }
    await unlink(srcPath);
    return true;
  }
  try {
    await link(srcPath, dstPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw error;
  }
  await unlink(srcPath);
  return true;
}

async function moveVerifiedFileToTrash(file: VerifiedFile, trashPath: string): Promise<MovedFile | null> {
  await mkdir(dirname(trashPath), { recursive: true });
  try {
    await rename(file.fullPath, trashPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  if (file.isSymbolicLink) {
    const stat = await lstat(trashPath, { bigint: true });
    if (!stat.isSymbolicLink() || stat.ino !== file.ino || stat.mtimeNs !== file.mtimeNs) {
      await restoreFileWithoutOverwrite(trashPath, file.fullPath, true).catch(() => undefined);
      throw new Error('Файл изменился во время удаления.');
    }
    return { ...file, trashPath };
  }
  const flags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0) | (fsConstants.O_NONBLOCK ?? 0);
  let handle;
  try {
    handle = await open(trashPath, flags);
  } catch (error) {
    await restoreFileWithoutOverwrite(trashPath, file.fullPath, false).catch(() => undefined);
    throw error;
  }
  try {
    const stat = await handle.stat({ bigint: true });
    // rename updates ctimeNs in POSIX; verify identity and data timestamps via ino, size and mtimeNs.
    if (!stat.isFile() || stat.ino !== file.ino || stat.size !== file.size || stat.mtimeNs !== file.mtimeNs) {
      await restoreFileWithoutOverwrite(trashPath, file.fullPath, false).catch(() => undefined);
      throw new Error('Файл изменился во время удаления.');
    }
    return { ...file, trashPath };
  } finally {
    await handle.close();
  }
}

async function verifyTrashUnchanged(movedFiles: MovedFile[]) {
  for (const file of movedFiles) {
    const stat = await lstat(file.trashPath, { bigint: true });
    if (stat.ino !== file.ino || stat.mtimeNs !== file.mtimeNs ||
        (!file.isSymbolicLink && (!stat.isFile() || stat.size !== file.size))) {
      throw new Error('Файл изменился во время удаления.');
    }
  }
}

async function restoreMovedFiles(movedFiles: MovedFile[]): Promise<string[]> {
  const conflicts: string[] = [];
  for (let i = movedFiles.length - 1; i >= 0; i--) {
    const file = movedFiles[i]!;
    if (!await pathExists(file.trashPath)) continue;
    const restored = await restoreFileWithoutOverwrite(file.trashPath, file.fullPath, file.isSymbolicLink);
    if (!restored) conflicts.push(file.relPath);
  }
  return conflicts;
}

async function removeAdminDirSafely(adminDir: string, expectedId: string, lockPath: string) {
  if (await worktreeId(adminDir) !== expectedId) {
    throw new Error('Служебная директория Git worktree изменилась. Удаление метаданных остановлено.');
  }
  const entries = await readdir(adminDir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === 'locked') continue;
    await rm(join(adminDir, entry.name), { recursive: true, force: true });
  }
  await unlink(lockPath).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
  });
  await rmdir(adminDir);
}

export async function removeCheckout(target: Target, inspection: Inspection, force: boolean, signal?: AbortSignal) {
  const recheck = async (pathToCheck: string, options?: { canonicalPath?: string; allowCleanupLock?: string }) => {
    const current = await inspectWorktree(
      pathToCheck === target.path ? target : { ...target, path: pathToCheck },
      signal,
      options,
    );
    if (current.fingerprint !== inspection.fingerprint) throw new Error('Состояние изменилось. Проверьте worktree повторно.');
    if (current.fileCount && !force) throw new Error('Для удаления изменённых файлов нужно подтверждение.');
    return current;
  };
  const current = await recheck(target.path);
  if (target.managed) {
    await experimental_killProcessesWithCwdUnder({ directories: [current.path] });
    await recheck(target.path);
  }
  const adminDir = await resolveWorktreeAdminDir(current.path, current.gitDir, signal);
  const expectedAdminId = await worktreeId(adminDir);
  if (expectedAdminId !== current.worktreeId) {
    throw new Error('Служебная директория Git worktree изменилась.');
  }
  const lockPath = join(adminDir, 'locked');
  const lockToken = `bb-cleanup-${process.pid}-${randomBytes(12).toString('hex')}\n`;
  let lockOwned = false;
  try {
    const handle = await open(lockPath, 'wx');
    try {
      await handle.writeFile(lockToken, 'utf8');
    } finally {
      await handle.close();
    }
    lockOwned = true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      throw new Error('Git worktree заблокирован.');
    }
    throw error;
  }
  const parentDir = dirname(current.path);
  const suffix = `${process.pid}-${randomBytes(8).toString('hex')}`;
  const stagedPath = join(parentDir, `.bb-cleanup-${suffix}`);
  const trashDir = join(parentDir, `.bb-cleanup-trash-${suffix}`);
  let moved = false;
  let committed = false;
  const movedFiles: MovedFile[] = [];
  try {
    await rename(current.path, stagedPath);
    moved = true;
    if (target.managed) {
      await experimental_killProcessesWithCwdUnder({ directories: [stagedPath] });
    }
    await recheck(stagedPath, { canonicalPath: current.path, allowCleanupLock: lockToken });
    const manifest = await collectManifestPaths(stagedPath, Boolean(current.fileCount), signal);
    const stagedRoot = await realpath(stagedPath);
    const verifiedFiles: VerifiedFile[] = [];
    for (const relPath of manifest) {
      const fullPath = join(stagedRoot, relPath);
      const rel = relative(stagedRoot, fullPath);
      if (!rel || rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) {
        throw new Error(`Некорректный путь файла в worktree: ${relPath}`);
      }
      const stat = await lstat(fullPath, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return null;
        throw error;
      });
      if (!stat || stat.isDirectory()) continue;
      verifiedFiles.push({
        relPath,
        fullPath,
        ino: stat.ino,
        size: stat.size,
        mtimeNs: stat.mtimeNs,
        isSymbolicLink: stat.isSymbolicLink(),
      });
    }
    await recheck(stagedPath, { canonicalPath: current.path, allowCleanupLock: lockToken });
    await mkdir(trashDir, { recursive: true, mode: 0o700 });
    for (const file of verifiedFiles) {
      const movedFile = await moveVerifiedFileToTrash(file, join(trashDir, file.relPath));
      if (movedFile) movedFiles.push(movedFile);
    }
    await removeEmptyDirsExceptGit(stagedRoot);
    // Block on open descriptors. A process whose cwd is here can stay alive
    // after rmdir; any file it creates beforehand still stops removal.
    if (await hasOpenDescriptorsUnder([stagedRoot, trashDir], signal)) {
      throw new Error('Файлы worktree открыты другим процессом. Закройте процессы и повторите очистку.');
    }
    await verifyTrashUnchanged(movedFiles);
    // Keep .git reversible inside trash until rmdir(stagedRoot) confirms no late file appeared.
    const gitFilePath = join(stagedRoot, '.git');
    const gitStat = await lstat(gitFilePath, { bigint: true });
    const gitTrashPath = join(trashDir, '.git');
    await rename(gitFilePath, gitTrashPath);
    movedFiles.push({
      relPath: '.git',
      fullPath: gitFilePath,
      trashPath: gitTrashPath,
      ino: gitStat.ino,
      size: gitStat.size,
      mtimeNs: gitStat.mtimeNs,
      isSymbolicLink: gitStat.isSymbolicLink(),
    });
    await rmdir(stagedRoot);
    committed = true;
    await rm(trashDir, { recursive: true, force: true });
    await removeAdminDirSafely(adminDir, expectedAdminId, lockPath);
    lockOwned = false;
    return true;
  } catch (error) {
    if (!committed) {
      let restoreFailure: string | null = null;
      let conflicts: string[] = [];
      if (movedFiles.length > 0 && await pathExists(stagedPath)) {
        try {
          conflicts = await restoreMovedFiles(movedFiles);
        } catch (restoreError) {
          restoreFailure = restoreError instanceof Error ? restoreError.message : String(restoreError);
        }
      }
      if (!restoreFailure && conflicts.length === 0 && await pathExists(trashDir)) {
        await rm(trashDir, { recursive: true, force: true }).catch(() => undefined);
      }
      if (!restoreFailure && moved && await pathExists(stagedPath)) {
        try {
          await rename(stagedPath, current.path);
          moved = false;
        } catch (restoreError) {
          restoreFailure = restoreError instanceof Error ? restoreError.message : String(restoreError);
        }
      }
      if (conflicts.length > 0) {
        const message = error instanceof Error ? error.message : String(error);
        throw new Error(
          `${message} Новые файлы сохранены (${conflicts.join(', ')}); исходные копии оставлены в ${trashDir}.`,
          { cause: error },
        );
      }
      if (restoreFailure) {
        const message = error instanceof Error ? error.message : String(error);
        throw new Error(
          `${message} Не удалось полностью восстановить каталог (${stagedPath}, ${trashDir}): ${restoreFailure}`,
          { cause: error },
        );
      }
    }
    throw error;
  } finally {
    if (lockOwned && !moved) {
      await unlink(lockPath).catch(() => undefined);
    }
  }
}

async function deletePreparedRef(
  context: string[], commands: string[], verifyCheckout: () => Promise<void>, signal?: AbortSignal,
) {
  const child = spawn('git', ['--no-optional-locks', ...context, 'update-ref', '--stdin'], { signal });
  const stdout = createInterface({ input: child.stdout });
  const replies = stdout[Symbol.asyncIterator]();
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', data => { stderr = (stderr + data).slice(-8192); });
  child.stdin.on('error', () => { /* The exit status reports Git write failures. */ });
  const result = new Promise<string | null>(resolve => {
    child.once('error', error => resolve(error.message));
    child.once('close', code => resolve(code === 0 ? null : stderr.trim() || 'Не удалось завершить транзакцию Git.'));
  });

  try {
    child.stdin.write(['start', ...commands, 'prepare', ''].join('\n'));
    const started = await replies.next();
    const prepared = await replies.next();
    if (started.value !== 'start: ok' || prepared.value !== 'prepare: ok') {
      child.stdin.end();
      throw new Error(await result ?? 'Git не подготовил удаление ветки.');
    }
    await verifyCheckout();
    child.stdin.end('commit\n');
    const error = await result;
    if (error) throw new Error(error);
  } finally {
    if (!child.stdin.writableEnded) child.stdin.end('abort\n');
    stdout.close();
    await result;
  }
}

export async function removeLocalBranch(inspection: Inspection, force: boolean, signal?: AbortSignal) {
  const { gitDir, branch, baseRef, head } = inspection;
  if (branch === null) return true;
  const context = ['--git-dir', gitDir];
  const verifyBranchProtection = async () => {
    if (branch === 'main' || branch === await originDefaultBranch(context, signal)) {
      throw new Error(`Ветка ${branch} защищена.`);
    }
  };
  await verifyBranchProtection();
  const ref = `refs/heads/${branch}`;
  const actual = await git(context, ['for-each-ref', '--format=%(refname) %(objectname)', ref], signal);
  const tip = actual.split('\n').find(line => line.startsWith(`${ref} `))?.slice(ref.length + 1);
  if (!tip) return true;
  if (tip !== head) throw new Error('Ветка изменилась. Локальная ветка сохранена.');
  const base = (await git(context, ['rev-parse', '--verify', baseRef], signal)).trim();
  const unmerged = await git(context, ['rev-list', '--topo-order', `${base}..${head}`], signal);
  if (unmerged) {
    if (!force || inspection.unmergedCount === 0) throw new Error('Для удаления невлитых коммитов нужно подтверждение.');
    if (createHash('sha256').update(unmerged).digest('hex') !== inspection.unmergedFingerprint) {
      throw new Error('Набор невлитых коммитов изменился. Локальная ветка сохранена.');
    }
  }
  const mainHeadPath = join(gitDir, 'HEAD');
  const mainHead = await lstat(mainHeadPath, { bigint: true });
  const mainRef = await git(context, ['symbolic-ref', '--quiet', 'HEAD'], signal).catch(error => {
    if (!signal?.aborted && (error as { code?: unknown }).code === 1) return '';
    throw error;
  });
  const gitLocksMainHead = mainRef.trim() === baseRef;
  const verifyCheckout = async () => {
    const worktrees = await git(context, ['worktree', 'list', '--porcelain', '-z'], signal);
    if (worktrees.split('\0').includes(`branch ${ref}`)) {
      throw new Error('Ветка открыта в другом worktree. Локальная ветка сохранена.');
    }
  };
  const format = await git(context, ['config', '--local', '--get', 'extensions.refStorage'], signal).catch(error => {
    if (!signal?.aborted && (error as { code?: unknown }).code === 1) return 'files';
    throw error;
  });
  if (format.trim() !== 'files') throw new Error('Автоматическое удаление ветки требует файлового хранилища ссылок Git.');
  const adminRoot = join(gitDir, 'worktrees');
  const entries = await readdir(adminRoot, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const locks: string[] = [];
  let primaryError: unknown;
  let hasPrimaryError = false;
  try {
    // Git uses these locks to serialize checkout in the main and linked worktrees.
    const adminDirectories = entries.filter(entry => entry.isDirectory()).map(entry => join(adminRoot, entry.name));
    if (!gitLocksMainHead) adminDirectories.unshift(gitDir);
    for (const directory of adminDirectories) {
      const lock = join(directory, 'HEAD.lock');
      const handle = await open(lock, 'wx');
      locks.push(lock);
      await handle.close();
    }
    await verifyCheckout();
    await deletePreparedRef(context, [
      `verify ${baseRef} ${base}`,
      'option no-deref',
      `delete ${ref} ${head}`,
    ], async () => {
      await verifyBranchProtection();
      // The files backend locks main HEAD itself when its referent is verified.
      if (gitLocksMainHead) {
        const current = await lstat(mainHeadPath, { bigint: true });
        if (current.ino !== mainHead.ino || current.mtimeNs !== mainHead.mtimeNs ||
            !await pathExists(mainHeadPath + '.lock')) {
          throw new Error('Основной checkout изменился. Локальная ветка сохранена.');
        }
      }
      await verifyCheckout();
    }, signal);
    try {
      await verifyCheckout();
    } catch (error) {
      // A worktree registered during commit may have an entirely new HEAD.
      await git(
        context,
        ['update-ref', '--no-deref', ref, head, '0'.repeat(head.length)],
        AbortSignal.timeout(5_000),
      );
      throw error;
    }
  } catch (error) {
    primaryError = error;
    hasPrimaryError = true;
    throw error;
  } finally {
    const results = await Promise.allSettled(locks.map(lock => unlink(lock)));
    const failedLocks = locks.filter((_lock, index) => {
      const outcome = results[index];
      if (outcome?.status !== 'rejected') return false;
      return (outcome.reason as NodeJS.ErrnoException | undefined)?.code !== 'ENOENT';
    });
    if (failedLocks.length) {
      const lockSummary = `Не удалось удалить lock-файлы Git: ${failedLocks.join(', ')}.`;
      if (hasPrimaryError) {
        const baseMessage = primaryError instanceof Error ? primaryError.message : String(primaryError);
        throw new Error(`${baseMessage} ${lockSummary}`, { cause: primaryError });
      }
      throw new Error(lockSummary);
    }
  }
  return true;
}
