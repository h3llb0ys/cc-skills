import { lstat, realpath } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { experimental_defineHostEntry } from '@get-bb/plugin-sdk/host';
import { hostCleanup } from './cleanup/contract';
import { identifyWorktree, inspectPendingBranch, inspectWorktree, removeCheckout, removeLocalBranch, resolveCheckout, worktreeState } from './cleanup/git';

export default experimental_defineHostEntry({
  contract: hostCleanup,
  handlers: {
    resolveCheckout: (input, { signal }) => resolveCheckout(input, signal),
    identify: (input, { signal }) => identifyWorktree(input, signal),
    async worktreePathMissing({ path }) {
      if (!isAbsolute(path)) throw new Error('Для проверки нужен абсолютный путь worktree.');
      try {
        await lstat(path);
        return false;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true;
        throw error;
      }
    },
    async worktreeStates({ paths }, { signal }) {
      return Object.fromEntries(await Promise.all(paths.map(async ({ key, path, expected }) => [
        key, await worktreeState(path, expected, signal),
      ])));
    },
    async worktreePathsInUse({ path, candidates, excludeRoot }) {
      const root = await realpath(path);
      const matches = await Promise.all(candidates.map(async candidate => {
        try {
          const isInside = (directory: string, file: string) => {
            const difference = relative(directory, file);
            if (difference === '') return !excludeRoot;
            return difference !== '..' && !difference.startsWith('..' + sep) && !isAbsolute(difference);
          };
          if (isInside(resolve(path), candidate) || isInside(root, candidate)) return candidate;
          return isInside(root, await realpath(candidate)) ? candidate : null;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
          throw error;
        }
      }));
      return matches.filter(candidate => candidate !== null);
    },
    inspect: (target, { signal }) => inspectWorktree(target, signal),
    inspectBranch: (pending, { signal }) => inspectPendingBranch(pending, signal),
    removeCheckout: ({ target, inspection, force }, { signal }) => removeCheckout(target, inspection, force, signal),
    removeBranch: ({ inspection, force }, { signal }) => removeLocalBranch(inspection, force, signal),
  },
});
