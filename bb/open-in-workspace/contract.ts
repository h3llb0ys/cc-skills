import { defineRpcContract } from '@get-bb/plugin-sdk';
import { z } from 'zod';

export const applications = {
  finder: { label: 'Finder', bundleId: 'com.apple.finder' },
  cursor: { label: 'Cursor', bundleId: 'com.todesktop.230313mzl4w4u92' },
  vscode: { label: 'Visual Studio Code', bundleId: 'com.microsoft.VSCode' },
  goland: { label: 'GoLand', bundleId: 'com.jetbrains.goland' },
  zed: { label: 'Zed', bundleId: 'dev.zed.Zed' },
  ghostty: { label: 'Ghostty', bundleId: 'com.mitchellh.ghostty' },
  iterm2: { label: 'iTerm2', bundleId: 'com.googlecode.iterm2' },
  terminal: { label: 'Terminal', bundleId: 'com.apple.Terminal' },
} as const;

const applicationIds = Object.keys(applications) as (keyof typeof applications)[];
export const application = z.enum(applicationIds);

export const openWorkspaceRpc = defineRpcContract({
  open: {
    input: z.strictObject({ threadId: z.string().min(1), application }),
    output: z.null(),
  },
});

export const openWorkspaceHost = defineRpcContract({
  open: {
    input: z.strictObject({ path: z.string().min(1), application }),
    output: z.null(),
  },
});
