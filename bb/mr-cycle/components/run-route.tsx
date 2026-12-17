import { useEffect, useState } from "react";
import { useRpc, experimental_useRpcQuery } from "@get-bb/plugin-sdk/app";
import { rpcContract } from "../contract";
import { type Card, type Command, isActive, jsonData, lockedCount, runEnd } from "../pipeline";
import { type Recipe, recipeSchema, validateRoute } from "../routes";
import { copyRecipe, RouteEditor } from "./route-editor";

type Props = { run: Card; act: (request: Omit<Command, "id">) => Promise<void>; disabled: boolean };
export function RunRoute(props: Props) {
  const { data, error } = experimental_useRpcQuery({
    contract: rpcContract,
    method: "route",
    input: { id: props.run.id },
  });
  const [snapshot, setSnapshot] = useState<{ run: Card; recipe: Recipe }>();
  useEffect(() => {
    if (!snapshot && data && data.updated === props.run.updated)
      setSnapshot({ run: props.run, recipe: data.recipe });
  }, [snapshot, data, props.run]);
  if (!snapshot) return <p>{error ? String(error) : "Загрузка этапов…"}</p>;
  return <RunDraft {...props} initial={snapshot.run} recipe={snapshot.recipe} />;
}
function RunDraft({ run, act, disabled, initial, recipe }: Props & { initial: Card; recipe: Recipe }) {
  const [route, change] = useState(recipe);
  const [points, setPoints] = useState(initial.breakpoints ?? []);
  const [notes, note] = useState(initial.notes ?? "");
  const [copy, setCopy] = useState<Recipe>();
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const rpc = useRpc<typeof rpcContract>();
  const stale = initial.updated !== run.updated;
  async function save() {
    setBusy(true);
    setMessage("");
    try {
      const value = recipeSchema.parse(copy ?? route);
      validateRoute(value);
      if (copy) {
        const profile = await rpc.call("profile", null);
        await rpc.call(
          "save_profile",
          jsonData({ ...profile, presets: [...(profile.presets ?? []), value] }),
        );
        setMessage("Режим сохранён в настройках.");
        setCopy(undefined);
      } else {
        await act(
          jsonData({ action: "edit", route: value, expected: initial.updated, breakpoints: points, notes }),
        );
      }
    } catch (e) {
      setMessage(String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="pc-stack tp-run">
      {copy ? (
        <>
          <b>Новый режим из запуска</b>
          <p className="pc-sub">
            В копию попадут только этапы. Проверьте промпты и уберите из них данные конкретной задачи. Цель,
            вводные, разовые паузы и отчёты не копируются.
          </p>
          <RouteEditor key={copy.id} value={copy} rename change={setCopy} />
        </>
      ) : (
        <>
          {isActive(initial) && (
            <label>
              Закреплённые вводные
              <textarea
                maxLength={4000}
                value={notes}
                placeholder="Уточнения для всех следующих сообщений, включая ревью"
                onChange={(e) => note(e.target.value)}
              />
            </label>
          )}
          <RouteEditor
            value={route}
            change={change}
            locked={lockedCount(initial, route)}
            current={initial.step}
            endAt={runEnd(initial)}
            readonly={!isActive(initial)}
            stops={points}
            setStops={isActive(initial) ? setPoints : undefined}
          />
          {stale && <span role="alert">Запуск изменился. Откройте этапы заново перед применением.</span>}
        </>
      )}
      <div className="pc-flex">
        {(copy || isActive(initial)) && (
          <button
            type="button"
            className="pc-primary"
            disabled={busy || disabled || (!copy && stale)}
            onClick={save}
          >
            {copy ? "Сохранить режим" : "Применить к запуску"}
          </button>
        )}
        {copy ? (
          <button type="button" onClick={() => setCopy(undefined)}>
            Назад
          </button>
        ) : (
          <button
            type="button"
            onClick={() => {
              setMessage("");
              setCopy(copyRecipe(route));
            }}
          >
            Сохранить как режим…
          </button>
        )}
      </div>
      {message && <span role="status">{message}</span>}
    </div>
  );
}
