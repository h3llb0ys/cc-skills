import type { ReactNode } from "react";
import type { Feed } from "./board-feed";
import type { Row } from "./task-hooks";
import type { BoardData } from "../../companion/board/task-contract";

// The previous standalone Pipeline used the same route with a different title.
export const boardPanel = { id: "pipeline", title: "Задачи" } as const;

export type EditorProps = {
  mode?: "task" | "cycle";
  threadId?: string;
  row?: Row;
  work?: BoardData;
  cancel(): void;
  done(id: string, kind?: "thread" | "run"): void;
  register(): void;
};

export type BoardTools = Feed & {
  editor(props: EditorProps): ReactNode;
  decision?(id: string, open: () => void): ReactNode;
  card(id: string): ReactNode;
  history(query: string): ReactNode;
  historyCount: number;
  queue: Map<string, string>;
  change(id: string, action: "pause" | "resume"): Promise<unknown>;
  remove(id: string): Promise<unknown>;
  error?: string;
};
