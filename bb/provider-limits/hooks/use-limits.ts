import { useEffect, useState } from "react";
import { useRpc, useRealtime, useRealtimeConnectionState } from "@get-bb/plugin-sdk/app";
import { type rpcContract } from "../server";
import { optionsSchema, saveSchema, type Draft, type Options, type Snapshot } from "../model";

const defaultOptions: Options = optionsSchema.parse({});

export function useLimits() {
  const rpc = useRpc<typeof rpcContract>();
  const [savedOptions, setOptions] = useState<Options>();
  const [snapshot, setSnapshot] = useState<Snapshot>({
    rows: [],
    updatedAt: null,
    error: null,
  });
  const [error, setError] = useState("");
  const [optionsError, setOptionsError] = useState("");
  const connection = useRealtimeConnectionState();
  const [revision, setRevision] = useState(0);
  const [updates, setUpdates] = useState(0);
  useRealtime("limits-changed", () => setUpdates(n => n + 1));
  useRealtime("options-changed", () => setRevision((n) => n + 1));
  useEffect(() => {
    let live = true;
    void rpc
      .call("options", null)
      .then((v) => {
        if (live) {
          setOptions(v);
          setOptionsError("");
        }
      })
      .catch(() => {
        if (live) setOptionsError("Не удалось загрузить настройки");
      });
    return () => {
      live = false;
    };
  }, [rpc, revision, connection]);
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      const started = Date.now();
      try {
        const value = await rpc.call("snapshot", null);
        if (live) {
          setSnapshot(value);
          setError("");
        }
      } catch {
        if (live) setError("Нет связи с плагином");
      } finally {
        if (live)
          timer = setTimeout(poll, Math.max(1000, 30_000 - (Date.now() - started)));
      }
    };
    void poll();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [rpc, connection, revision, updates]);
  async function save(value: Draft) {
    await rpc.call("save", saveSchema.parse(value));
    setOptions(await rpc.call("options", null));
  }
  return {
    options: savedOptions ?? defaultOptions,
    snapshot,
    error: optionsError || error,
    save,
    refresh: (id: string) => rpc.call("refresh", id),
    loaded: savedOptions !== undefined,
  };
}
