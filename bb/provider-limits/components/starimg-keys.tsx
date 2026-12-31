import { SortableList } from "./sortable-list";
import { ColorPalette } from "../../shared-ui/color-palette";
import { Balance, ProviderControls, type Controls } from "./provider-controls";
import { Switch } from "./shared";
import { remaining, statusText, type KeyEdit, type Row } from "../model";

const colors = ["#22c55e", "#8b5cf6", "#87aecb", "#f97316", "#ec4899", "#14b8a6"];
export type KeyEditor = { key: KeyEdit; remove?: boolean; revision?: string };

export function StarimgKeys({
  edit,
  setEdit,
  keys,
  order,
  reorder,
  rows,
  controls,
  change,
  revision,
}: {
  edit?: KeyEditor;
  setEdit: (v?: KeyEditor) => void;
  keys: KeyEdit[];
  order?: string[];
  reorder: (ids: string[]) => Promise<boolean>;
  rows: Row[];
  controls: Controls;
  revision?: string;
  change: (keys: KeyEdit[]) => Promise<boolean>;
}) {
  const suffix = new Intl.PluralRules("ru").select(keys.length);
  const existing = keys.some((k) => k.id === edit?.key.id);
  const cancel = () => setEdit(undefined);
  function add() {
    const color = colors.find((c) => !keys.some((k) => k.color === c)) ?? colors[0];
    setEdit({
      revision,
      key: {
        id: "starimg:" + crypto.randomUUID(),
        color,
        enabled: true,
        name: keys.length ? "Новый ключ" : "Neon",
      },
    });
  }
  async function commit() {
    if (!edit || revision !== edit.revision) return;
    const next = edit.remove
      ? keys.filter((k) => k.id !== edit.key.id)
      : existing
        ? keys.map((k) => (k.id === edit.key.id ? edit.key : k))
        : [...keys, edit.key];
    if (await change(next)) cancel();
  }
  const editor = edit && (
    <form
      className="pl-editor"
      onSubmit={(e) => {
        e.preventDefault();
        void commit();
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") cancel();
      }}
    >
      {edit.revision !== revision ? (
        <small role="alert">Настройки изменились. Откройте ключ заново.</small>
      ) : edit.remove ? (
        <strong>Удалить «{edit.key.name}» из плагина?</strong>
      ) : (
        <>
          <input
            aria-label="Название ключа"
            required
            autoFocus
            pattern=".*\S.*"
            maxLength={48}
            value={edit.key.name}
            onChange={(e) => setEdit({ ...edit, key: { ...edit.key, name: e.target.value } })}
          />
          <input
            type="password"
            autoComplete="new-password"
            aria-label="Ключ доступа Starimg"
            placeholder={existing ? "Новый ключ доступа (необязательно)" : "Ключ доступа Starimg"}
            required={!existing}
            pattern=".*\S.*"
            maxLength={512}
            value={edit.key.accessCode ?? ""}
            onChange={(e) => setEdit({ ...edit, key: { ...edit.key, accessCode: e.target.value } })}
          />
          <ColorPalette
            color={edit.key.color}
            onChange={(color) => setEdit({ ...edit, key: { ...edit.key, color: color ?? colors[0] } })}
          />
        </>
      )}
      <div className="pl-actions">
        <button type="button" onClick={cancel}>
          Отменить
        </button>
        {edit.revision === revision && (
          <button className="pl-save" type="submit">
            {edit.remove ? "Удалить" : "Сохранить ключ"}
          </button>
        )}
      </div>
    </form>
  );
  return (
    <>
      <h3 className="pl-caption">Другие провайдеры</h3>
      <section className="pl-card pl-keys" aria-label="Starimg">
        <div className="pl-title" inert={!!edit}>
          <span aria-hidden="true">✦</span>
          <div className="pl-grow">
            <strong>Starimg</strong>
            <small>
              {keys.length} {suffix === "one" ? "ключ" : suffix === "few" ? "ключа" : "ключей"}
            </small>
          </div>
          <ProviderControls name="Starimg" {...controls} />
        </div>
        <SortableList items={keys} order={order} disabled={!!edit} save={reorder}>
          {(key) => (
            <div className="pl-entry">
              {edit?.key.id === key.id ? (
                editor
              ) : (
                <StarimgKeyRow
                  account={key}
                  row={rows.find((r) => r.account?.id === key.id)}
                  disabled={!!edit}
                  enabled={controls.current.enabled}
                  open={(remove) => setEdit({ key, remove, revision })}
                  toggle={(enabled) => change(keys.map((k) => (k.id === key.id ? { ...k, enabled } : k)))}
                />
              )}
            </div>
          )}
        </SortableList>
        {!existing && editor}
        {!edit && (
          <button className="pl-add" type="button" onClick={add}>
            ＋　Добавить ключ
          </button>
        )}
      </section>
    </>
  );
}

function StarimgKeyRow({
  account,
  row,
  enabled,
  disabled,
  open,
  toggle,
}: {
  account: KeyEdit;
  row?: Row;
  enabled: boolean;
  disabled: boolean;
  open: (remove: boolean) => void;
  toggle: (enabled: boolean) => void;
}) {
  const left = row?.windows[0] && remaining(row.windows[0]);
  return (
    <>
      <div className="pl-key" data-off={!enabled || !account.enabled}>
        <button
          type="button"
          className="pl-name"
          disabled={disabled}
          onClick={() => open(false)}
          aria-label={"Изменить · " + account.name}
          title="Изменить название, цвет или ключ доступа"
        >
          <span className="pl-star" style={{ color: account.color }}>
            ✦
          </span>
          <span>
            <strong>{account.name}</strong>
            <small>••••••••</small>
          </span>
        </button>
        <Balance value={left} />
        <Switch
          disabled={!enabled || disabled}
          checked={account.enabled}
          label={"Показывать · " + account.name}
          change={toggle}
        />
        <button
          className="pl-remove"
          type="button"
          aria-label={"Удалить · " + account.name}
          disabled={disabled}
          onClick={() => open(true)}
        >
          ×
        </button>
      </div>
      {row && row.status !== "ok" && (
        <small className="pl-key-warning" title={statusText[row.status]}>
          ⚠ {left != null ? "Данные устарели" : statusText[row.status]}
        </small>
      )}
    </>
  );
}
