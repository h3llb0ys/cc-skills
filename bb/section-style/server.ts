import { defineRpcContract, type BbPluginApi } from '@get-bb/plugin-sdk';
import { z } from 'zod';
import { appearanceSchema, emptyAppearance, targetSchema, type Appearance } from './lib/appearance';

export const appearancesTag = 'appearances';

const appearancesSchema = z.record(targetSchema, appearanceSchema).refine(
  rows => Object.keys(rows).length <= 1000,
  'Слишком много оформленных заголовков',
);

export const rpcContract = defineRpcContract({
  list: { input: z.null(), output: appearancesSchema, tags: () => [appearancesTag] },
  renameSection: {
    input: z.object({
      target: targetSchema.refine(key => key.startsWith('section:'), 'Выберите секцию'),
      name: z.string().trim().min(1, 'Введите название секции'),
      expectedName: z.string(),
    }),
    output: z.object({ name: z.string() }),
  },
  save: {
    input: z.object({
      target: targetSchema,
      appearance: appearanceSchema.nullable(),
      base: appearanceSchema.nullable().optional(),
    }),
    output: z.null(),
  },
});

function mergeAppearance(current: Appearance, base: Appearance, next: Appearance): Appearance {
  const merged: Appearance = { ...current };
  if (next.color !== base.color) {
    if (current.color !== base.color && current.color !== next.color) {
      throw new Error('Оформление изменилось в другом окне. Откройте редактор заново.');
    }
    merged.color = next.color;
  }
  const badgeChangedByUser = next.icon !== base.icon || next.emoji !== base.emoji;
  if (badgeChangedByUser) {
    const badgeChangedRemotely =
      (current.icon !== base.icon || current.emoji !== base.emoji) &&
      (current.icon !== next.icon || current.emoji !== next.emoji);
    if (badgeChangedRemotely) {
      throw new Error('Оформление изменилось в другом окне. Откройте редактор заново.');
    }
    merged.icon = next.icon;
    merged.emoji = next.emoji;
  }
  const baseFont = base.fontSize ?? null;
  const nextFont = next.fontSize ?? null;
  const currentFont = current.fontSize ?? null;
  if (nextFont !== baseFont) {
    if (currentFont !== baseFont && currentFont !== nextFont) {
      throw new Error('Оформление изменилось в другом окне. Откройте редактор заново.');
    }
    if (nextFont === null) delete merged.fontSize;
    else merged.fontSize = nextFont;
  }
  return appearanceSchema.parse(merged);
}

function decodeAppearances(raw: unknown): Record<string, Appearance> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return {};
  const rows: Record<string, Appearance> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (Object.keys(rows).length >= 1000) break;
    const parsedKey = targetSchema.safeParse(key);
    const parsedValue = appearanceSchema.safeParse(value);
    if (parsedKey.success && parsedValue.success) rows[parsedKey.data] = parsedValue.data;
  }
  return rows;
}

export default function plugin(bb: BbPluginApi) {
  bb.settings.define({
    compactRows: {
      type: 'boolean',
      label: 'Компактные строки',
      default: false,
      description: 'Один бейдж рядом с названием, несколько — группами под ним. Worktree и ветка в меню строки.',
    },
    badgeOrder: {
      type: 'select',
      label: 'Порядок бейджей',
      options: ['jira', 'mr'],
      default: 'jira',
      experimental_optionLabels: { jira: 'Сначала Jira, затем GitLab MR', mr: 'Сначала GitLab MR, затем Jira' },
      description: 'Группа с более высоким приоритетом показывается первой в компактных строках.',
    },
  });

  let queue: Promise<unknown> = Promise.resolve();

  function serialize<T>(work: () => Promise<T>): Promise<T> {
    const job = queue.then(work);
    queue = job.catch(() => {});
    return job;
  }

  async function read(): Promise<Record<string, Appearance>> {
    const stored = await bb.storage.kv.get('appearances');
    if (stored !== undefined && stored !== null) return decodeAppearances(stored);
    // Read the original storage format until the first successful atomic save.
    const rawKeys = await bb.storage.kv.get('appearance-index');
    const keys = Array.isArray(rawKeys) ? rawKeys : [];
    const rows: Record<string, Appearance> = {};
    for (const rawKey of keys) {
      if (Object.keys(rows).length >= 1000) break;
      const parsedKey = targetSchema.safeParse(rawKey);
      if (!parsedKey.success) continue;
      const value = await bb.storage.kv.get(`appearance:${parsedKey.data}`);
      const parsedValue = appearanceSchema.safeParse(value);
      if (parsedValue.success) rows[parsedKey.data] = parsedValue.data;
    }
    return rows;
  }

  bb.rpc.register(rpcContract, {
    list: async () => {
      await queue;
      return read();
    },
    renameSection: input => serialize(async () => {
      const { target, name, expectedName } = input;
      const id = target.slice('section:'.length);
      const section = (await bb.sdk.threadSections.list()).find(section => section.id === id);
      if (!section) throw new Error('Секция больше не существует.');
      if (section.name === name) return { name: section.name };
      if (section.name !== expectedName) {
        throw new Error('Название изменилось в другом окне. Откройте редактор заново.');
      }
      const renamed = await bb.sdk.threadSections.update({ id, name });
      return { name: renamed.name };
    }),
    save: input => serialize(async () => {
      const rows = await read();
      if (input.appearance) {
        rows[input.target] = input.base !== undefined
          ? mergeAppearance(rows[input.target] ?? emptyAppearance, input.base ?? emptyAppearance, input.appearance)
          : input.appearance;
      } else {
        delete rows[input.target];
      }
      const next = appearancesSchema.parse(rows);
      // A single KV write keeps additions, resets and their index atomic.
      await bb.storage.kv.set('appearances', next);
      bb.rpc.experimental_invalidate([appearancesTag]);
      bb.realtime.publish('appearance-changed', {});
      return null;
    }),
  });
}
