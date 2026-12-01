import { definePluginApp, experimental_THREAD_ACTION_GROUPS, useRpc, useSettings } from '@get-bb/plugin-sdk/app';
import { toast } from 'sonner';
import { application, openWorkspaceRpc } from './contract.ts';
import { menuChoices } from './settings.ts';

export default definePluginApp(app => {
  app.slots.experimental_threadAction({
    id: 'open-workspace',
    title: 'Открыть в',
    icon: 'FolderOpen',
    group: experimental_THREAD_ACTION_GROUPS.open,
    order: 90,
    useData: () => {
      const rpc = useRpc<typeof openWorkspaceRpc>();
      const { values } = useSettings();
      return { rpc, choices: menuChoices(values) };
    },
    item({ thread, data }) {
      if (!thread.environment?.path || data.choices.length === 0) return null;

      return {
        label: 'Открыть в',
        icon: 'FolderOpen',
        choices: { items: data.choices },
        async run({ value }) {
          try {
            await data.rpc.call('open', { threadId: thread.id, application: application.parse(value) });
          } catch (error) {
            toast.error(error instanceof Error ? error.message : String(error));
          }
        },
      };
    },
  });
});
