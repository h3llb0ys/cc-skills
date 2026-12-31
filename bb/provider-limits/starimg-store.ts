import { randomUUID } from "node:crypto";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { BbPluginApi } from "@get-bb/plugin-sdk";

async function read(path: string) {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return undefined;
  }
}

export function starimgStore(bb: BbPluginApi, changed: () => void) {
  // BB 0.49 has secret settings but no plugin files directory.
  const storage = bb.storage as typeof bb.storage & { experimental_directory?(): string };
  if (!storage.experimental_directory) {
    const settings = bb.settings.define({
      starimgAccessKey: { type: "string", label: "Starimg — хранилище ключей", secret: true },
    });
    settings.onChange(changed);
    return {
      get: async () => (await settings.get()).starimgAccessKey,
      set: async (value: string | null) => {
        await settings.experimental_set({ starimgAccessKey: value });
      },
    };
  }

  const directory = storage.experimental_directory.bind(storage);
  return {
    async get() {
      const dir = directory();
      const value = await read(join(dir, "starimg.json"));
      if (value === undefined) return read(join(dir, "..", "secrets", "starimgAccessKey"));
      // Only the legacy setting can contain a bare access code.
      if (!value.trimStart().startsWith("[")) throw new Error("Повреждён список ключей Starimg");
      return value;
    },
    async set(value: string | null) {
      const path = join(directory(), "starimg.json");
      const temp = path + "." + randomUUID();
      try {
        // Persist the empty list too, so deleting the last key cannot restore the legacy one.
        await writeFile(temp, value ?? "[]", { flag: "wx", mode: 0o600 });
        await rename(temp, path);
      } finally {
        await rm(temp, { force: true });
      }
      changed();
    },
  };
}
