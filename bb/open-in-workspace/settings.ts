import { applications } from './contract.ts';

type ApplicationId = keyof typeof applications;

function select(label: string, defaultApp: ApplicationId, ...alternatives: ApplicationId[]) {
  const options: (ApplicationId | 'hidden')[] = [defaultApp, ...alternatives, 'hidden'];
  return {
    type: 'select' as const,
    label,
    options,
    default: defaultApp,
    experimental_optionLabels: Object.fromEntries(
      options.map(id => [id, id === 'hidden' ? 'Скрыть пункт' : applications[id].label]),
    ),
  };
}

export const settings = {
  editor: select('Редактор по умолчанию', 'cursor', 'vscode', 'goland', 'zed'),
  finder: select('Finder', 'finder'),
  terminal: select('Терминал', 'ghostty', 'terminal', 'iterm2'),
};

export function menuChoices(values: Record<string, unknown> | undefined) {
  if (!values) return [];

  return Object.entries(settings).flatMap(([slot, setting]) => {
    const id = setting.options.find(option => option === values[slot]) ?? setting.default;
    if (id === 'hidden') return [];

    return [{ id, label: slot === 'editor' ? setting.label : applications[id].label }];
  });
}
