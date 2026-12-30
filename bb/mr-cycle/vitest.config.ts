import { defineConfig } from "vitest/config";

// Both app entry points and shared components use the host React and SDK singletons.
export default defineConfig({
  resolve: {
    dedupe: ["lucide-react", "react", "react-dom", "@get-bb/plugin-sdk", "@radix-ui/react-tooltip", "zod"],
  },
});
