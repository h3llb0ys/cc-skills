import { execFile } from 'node:child_process';
import { stat } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { promisify } from 'node:util';
import { experimental_defineHostEntry } from '@get-bb/plugin-sdk/host';
import { applications, openWorkspaceHost } from './contract.ts';

const exec = promisify(execFile);

export default experimental_defineHostEntry({
  contract: openWorkspaceHost,
  handlers: {
    async open({ path, application }, { signal }) {
      if (process.platform !== 'darwin') {
        throw new Error('Открытие в приложении доступно на macOS, где находится рабочая папка.');
      }
      if (!isAbsolute(path) || !(await stat(path).catch(() => undefined))?.isDirectory()) {
        throw new Error('Рабочая папка треда недоступна.');
      }

      const { bundleId, label } = applications[application];
      try {
        await exec('/usr/bin/open', ['-b', bundleId, '--', path], { signal, timeout: 10_000 });
      } catch (cause) {
        throw new Error(`Не удалось открыть папку в ${label}.`, { cause });
      }
      return null;
    },
  },
});
