export function ordered<T extends { id: string }>(items: T[], order: string[] = []) {
  if (!order.length) return items;
  const rank = new Map(order.map((id, index) => [id, index]));
  return [...items].sort((a, b) => (rank.get(a.id) ?? order.length) - (rank.get(b.id) ?? order.length));
}

// Keep temporarily unavailable providers in their slots when reordering the visible list.
export function move(ids: string[], from: string, target: string, after: boolean, saved: string[] = []) {
  if (from === target || !ids.includes(from) || !ids.includes(target)) return;
  const next = ids.filter((id) => id !== from);
  next.splice(next.indexOf(target) + Number(after), 0, from);
  if (next.every((id, i) => ids[i] === id)) return;
  const visible = new Set(ids);
  let index = 0;
  return [...new Set([...saved, ...ids])].map((id) => (visible.has(id) ? next[index++] : id));
}
