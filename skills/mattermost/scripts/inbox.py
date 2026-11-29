"""Platform-isolated summary history. Callers own the SQLite transaction."""
import json


REQUIRED_OBJECTS = {
    "summaries",
    "summary_delivery",
    "summary_sources",
    "summary_threads",
    "summary_sources_watch",
    "summaries_chat",
    "summaries_unread",
}


def is_initialized(db):
    rows = dict(db.execute(
        "SELECT name, sql FROM sqlite_master WHERE type IN ('table', 'index') AND name IN "
        "('summaries', 'summary_delivery', 'summary_sources', 'summary_threads', 'summary_sources_watch', 'summaries_chat', 'summaries_unread')"
    ).fetchall())
    return REQUIRED_OBJECTS.issubset(rows) and "platform" in (rows.get("summaries") or "")


def initialize(db):
    if is_initialized(db):
        return
    owns_tx = not db.in_transaction
    if owns_tx:
        db.execute("BEGIN IMMEDIATE")
    try:
        if is_initialized(db):
            if owns_tx:
                db.commit()
            return
        db.execute("""CREATE TABLE IF NOT EXISTS summaries (
            id INTEGER PRIMARY KEY, chat TEXT NOT NULL, source TEXT NOT NULL,
            headline TEXT NOT NULL, body TEXT NOT NULL, draft TEXT NOT NULL, url TEXT NOT NULL,
            status TEXT NOT NULL, created INTEGER NOT NULL, opened INTEGER NOT NULL DEFAULT 0)""")
        if "platform" not in {row[1] for row in db.execute("PRAGMA table_info(summaries)")}:
            db.execute("ALTER TABLE summaries ADD COLUMN platform TEXT NOT NULL DEFAULT 'bb'")
        db.execute("""CREATE TABLE IF NOT EXISTS summary_delivery (
            summary INTEGER PRIMARY KEY, thread TEXT, seq INTEGER, marker TEXT NOT NULL)""")
        db.execute("CREATE TABLE IF NOT EXISTS summary_sources (summary INTEGER PRIMARY KEY, watch TEXT NOT NULL)")
        db.execute("CREATE INDEX IF NOT EXISTS summary_sources_watch ON summary_sources(watch,summary)")
        db.execute("CREATE INDEX IF NOT EXISTS summaries_chat ON summaries(chat, id)")
        db.execute("CREATE INDEX IF NOT EXISTS summaries_unread ON summaries(chat, opened, id)")
        db.execute("CREATE TABLE IF NOT EXISTS summary_threads (chat TEXT PRIMARY KEY, child TEXT NOT NULL)")
        if owns_tx:
            db.commit()
    except BaseException:
        if owns_tx and db.in_transaction:
            db.rollback()
        raise


def record(db, state, headline, message, draft, url, status, now):
    entry = db.execute("""INSERT INTO summaries(chat, source, headline, body, draft, url, status, created, platform)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)""",
        (state["chat"], state.get("title") or state["url"], headline, message, draft, url, status, now, state["platform"]))
    db.execute("INSERT INTO summary_sources VALUES (?, ?)", (entry.lastrowid, state["id"]))
    return entry.lastrowid


def listing(db, chat, before=None, watch=None):
    fields = "id, source, headline, url, status, created, opened, (SELECT watch FROM summary_sources WHERE summary=id) AS watch_id"
    scope = "AND draft!='' AND id IN (SELECT summary FROM summary_sources WHERE watch=?)" if watch else ""
    binding = (watch,) if watch else ()
    def fetch(where, params, limit):
        cursor = db.execute(f"SELECT {fields} FROM summaries WHERE platform='bb' AND chat=? {scope} {where} ORDER BY id DESC LIMIT ?",
                            (chat, *binding, *params, limit))
        return [dict(zip((col[0] for col in cursor.description), row)) for row in cursor]

    rows = fetch("AND id < ?" if before else "", (before,) if before else (), 21)
    latest = fetch("AND opened=0", (), 1)
    unread = db.execute(f"SELECT COUNT(*) FROM summaries WHERE platform='bb' AND chat=? {scope} AND opened=0", (chat, *binding)).fetchone()[0]
    child = db.execute("SELECT child FROM summary_threads WHERE chat=?", (chat,)).fetchone()
    return dict(rows=rows[:20], more=len(rows) > 20, unread=unread,
                latest=latest[0] if latest else None, child=child[0] if child else None)


def open_summary(db, chat, key):
    cursor = db.execute("SELECT *, (SELECT watch FROM summary_sources WHERE summary=id) AS watch_id FROM summaries WHERE platform='bb' AND chat=? AND id=?", (chat, key))
    row = cursor.fetchone()
    if not row:
        raise ValueError("Сводка не найдена в этом треде")
    db.execute("UPDATE summaries SET opened=1 WHERE chat=? AND id=?", (chat, key))
    return dict(zip((col[0] for col in cursor.description), row), opened=1)


def delivery_receipt(db, chat, key):
    row = db.execute("""SELECT d.thread,d.seq,d.marker,h.created FROM summary_delivery d
        JOIN summaries h ON h.id=d.summary WHERE h.platform='bb' AND h.chat=? AND h.id=?""", (chat, key)).fetchone()
    return dict(zip(("thread", "seq", "marker", "created"), row)) if row else {}


def send_summary(db, key, thread, marker, body, run):
    if marker:
        with db:
            db.execute("INSERT INTO summary_delivery VALUES (?,?,NULL,?)", (key, thread, marker))
    sent = run(["bb", "thread", "tell", thread, "--mode", "queue", "--message-file", "-", "--json"], body)
    if not marker:
        return
    try:
        sequence = json.loads(sent.stdout).get("messageSequence")
    except (ValueError, AttributeError):
        return
    if type(sequence) is int and sequence > 0:
        with db:
            db.execute("UPDATE summary_delivery SET seq=? WHERE summary=?", (sequence, key))


def deliver_to_child(db, state, body, run, key, marker):
    chat = state["chat"]
    saved = db.execute("SELECT child FROM summary_threads WHERE chat=?", (chat,)).fetchone()
    if saved:
        # Recreate an archived/deleted child on the next notification.
        active = json.loads(run(["bb", "thread", "list", "--project", state["owner"], "--parent-thread", chat,
                                 "--thread", saved[0], "--json"]).stdout)
        if any(row["id"] == saved[0] for row in active):
            send_summary(db, key, saved[0], marker, body, run)
            return saved[0]
    if marker:
        with db:
            db.execute("INSERT INTO summary_delivery VALUES (?,NULL,NULL,?)", (key, marker))
    result = run(["bb", "thread", "spawn", "--project", state["owner"], "--environment", state["environment"],
                  "--parent-thread", chat, "--visibility", "visible", "--parent-notifications", "off",
                  "--title", "Сводки Mattermost", "--prompt-file", "-", "--json"], body)
    child = json.loads(result.stdout)["id"]
    with db:
        db.execute("INSERT OR REPLACE INTO summary_threads VALUES (?, ?)", (chat, child))
        if marker:
            db.execute("UPDATE summary_delivery SET thread=? WHERE summary=?", (child, key))
    return child
