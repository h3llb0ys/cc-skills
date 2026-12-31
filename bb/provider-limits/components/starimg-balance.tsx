import React from "react";
import { remaining, statusText, type KeyEdit, type Row } from "../model";
import { formatPercent, QuotaGauge, quotaColor } from "./quota-gauge";

export function StarimgBalance({
  account,
  row,
  hidden,
}: {
  account: KeyEdit;
  row?: Row;
  hidden?: boolean;
}) {
  const window = row?.windows[0];
  const tokens = window?.tokens;
  const value = tokens ? remaining(window) : null;
  return (
    <div className="pl-balance">
      <QuotaGauge windows={[{ value }]} star={account.color} stale={row?.status === "error"} />
      <div>
        <div className="pl-line">
          <strong>{account.name || "Новый ключ"}</strong>
          <small>Starimg</small>
        </div>
        {tokens && value != null && (
          <>
            <div className="pl-meter">
              <div style={{ width: value + "%", background: quotaColor(value) }} />
            </div>
            <b>Осталось {formatPercent(value)}</b>
            <small>
              {Math.max(0, tokens.total - tokens.used).toLocaleString("ru-RU")} из{" "}
              {tokens.total.toLocaleString("ru-RU")} токенов
            </small>
          </>
        )}
        {hidden ? (
          <small>Кружочек скрыт</small>
        ) : !row ? (
          <small>Баланс появится после сохранения</small>
        ) : (
          row.status !== "ok" && <small>{statusText[row.status]}</small>
        )}
      </div>
    </div>
  );
}
