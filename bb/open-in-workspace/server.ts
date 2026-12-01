import type { BbPluginApi } from '@get-bb/plugin-sdk';
import { openWorkspaceHost, openWorkspaceRpc } from './contract.ts';
import { settings } from './settings.ts';

export default function plugin(bb: BbPluginApi) {
  bb.settings.define(settings);

  const host = bb.hosts.experimental_client({ contract: openWorkspaceHost });

  bb.rpc.register(openWorkspaceRpc, {
    async open({ threadId, application }) {
      const thread = await bb.sdk.threads.get({ threadId });
      if (!thread.environmentId) throw new Error('У треда нет рабочей папки.');

      const environment = await bb.sdk.environments.get({ environmentId: thread.environmentId });
      if (environment.status !== 'ready' || !environment.path) {
        throw new Error('Рабочая папка треда недоступна.');
      }

      return host.call('open', { path: environment.path, application }, { hostId: environment.hostId });
    },
  });
}
