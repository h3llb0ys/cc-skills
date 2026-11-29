"""Actionable posts, kept separately from the immutable per-chat summary history."""
import json
from pathlib import Path

SIGNALS = ("answer", "attention", "resolved")
PRIORITY = {"answer": 3, "attention": 2, "resolved": 1}
PAGE = 30
SOURCE_COLUMNS = {"watch", "card", "status", "headline", "body", "draft", "updated", "opened", "revision"}


def is_initialized(db):
    tables = {row[0] for row in db.execute(
        "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('board_cards', 'board_sources', 'board_handled')"
    )}
    if tables != {"board_cards", "board_sources", "board_handled"}:
        return False
    columns = {row[1] for row in db.execute("PRAGMA table_info(board_sources)")}
    return SOURCE_COLUMNS.issubset(columns)


def _migrate_source_columns(db):
    columns = {row[1] for row in db.execute("PRAGMA table_info(board_sources)")}
    if SOURCE_COLUMNS.issubset(columns):
        return
    if "status" not in columns:
        db.execute("ALTER TABLE board_sources ADD COLUMN status TEXT NOT NULL DEFAULT ''")
    if "headline" not in columns:
        db.execute("ALTER TABLE board_sources ADD COLUMN headline TEXT NOT NULL DEFAULT ''")
    if "body" not in columns:
        db.execute("ALTER TABLE board_sources ADD COLUMN body TEXT NOT NULL DEFAULT ''")
    if "draft" not in columns:
        db.execute("ALTER TABLE board_sources ADD COLUMN draft TEXT NOT NULL DEFAULT ''")
    if "updated" not in columns:
        db.execute("ALTER TABLE board_sources ADD COLUMN updated INTEGER NOT NULL DEFAULT 0")
    added_read_state = False
    if "opened" not in columns:
        db.execute("ALTER TABLE board_sources ADD COLUMN opened INTEGER NOT NULL DEFAULT 0")
        added_read_state = True
    if "revision" not in columns:
        db.execute("ALTER TABLE board_sources ADD COLUMN revision INTEGER NOT NULL DEFAULT 1")
        added_read_state = True
    if added_read_state:
        db.execute("""UPDATE board_sources SET
            opened=(SELECT b.opened FROM board_cards b WHERE b.id=board_sources.card),
            revision=(SELECT b.revision FROM board_cards b WHERE b.id=board_sources.card)""")
    has_summaries = bool(db.execute(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='summary_sources'"
    ).fetchone())
    cards = db.execute("SELECT id, url, status, updated FROM board_cards").fetchall()
    for card_id, url, status, updated in cards:
        sources = db.execute("""SELECT s.watch, COALESCE(json_extract(w.data,'$.draft'),0)
            FROM board_sources s LEFT JOIN watches w ON w.id=s.watch
            WHERE s.card=? AND s.status=''""", (card_id,)).fetchall()
        if not sources:
            continue
        for watch_id, allow_draft in sources:
            summary = None
            if has_summaries:
                summary = db.execute("""SELECT sm.status, sm.headline, sm.body, sm.draft, sm.created
                    FROM summary_sources ss JOIN summaries sm ON sm.id=ss.summary
                    WHERE ss.watch=? AND sm.url=? ORDER BY sm.id DESC LIMIT 1""",
                    (watch_id, url)).fetchone()
            if summary:
                s_status = summary[0] if summary[0] in SIGNALS else status
                s_head, s_body = summary[1], summary[2]
                s_draft = summary[3] if s_status == "answer" and allow_draft else ""
                s_updated = summary[4]
            else:
                s_status = status
                # Require a confirmed summary even for a single remaining source so deleted watches' drafts cannot leak.
                s_head, s_body, s_draft = "", "", ""
                s_updated = updated
            db.execute("""UPDATE board_sources SET status=?, headline=?, body=?, draft=?, updated=?
                WHERE watch=? AND card=?""", (s_status, s_head, s_body, s_draft, s_updated, watch_id, card_id))


def initialize(db):
    if is_initialized(db):
        return
    # Schema and initial projection become visible together, including on concurrent startup.
    db.execute("BEGIN IMMEDIATE")
    if is_initialized(db):
        db.commit()
        return
    db.execute("CREATE TABLE IF NOT EXISTS board_handled (card INTEGER NOT NULL, revision INTEGER NOT NULL, PRIMARY KEY(card, revision))")
    if db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='board_cards'").fetchone():
        _migrate_source_columns(db)
        db.commit()
        return
    db.execute("""CREATE TABLE board_cards (
        id INTEGER PRIMARY KEY AUTOINCREMENT, url TEXT NOT NULL UNIQUE, post TEXT NOT NULL,
        status TEXT NOT NULL, headline TEXT NOT NULL, body TEXT NOT NULL,
        draft TEXT NOT NULL, author TEXT NOT NULL, updated INTEGER NOT NULL,
        opened INTEGER NOT NULL DEFAULT 0, revision INTEGER NOT NULL DEFAULT 1)""")
    db.execute("""CREATE TABLE board_sources (
        watch TEXT NOT NULL, card INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT '', headline TEXT NOT NULL DEFAULT '',
        body TEXT NOT NULL DEFAULT '', draft TEXT NOT NULL DEFAULT '',
        updated INTEGER NOT NULL DEFAULT 0,
        opened INTEGER NOT NULL DEFAULT 0, revision INTEGER NOT NULL DEFAULT 1,
        PRIMARY KEY(watch,card))""")
    db.execute("CREATE INDEX board_sources_card ON board_sources(card)")
    db.execute("CREATE INDEX IF NOT EXISTS board_status ON board_cards(status, updated DESC, id DESC)")

    for (data,) in db.execute("SELECT data FROM watches"):
        state = json.loads(data)
        if state.get("platform") != "bb":
            continue
        source = state.get("title") or state["url"]
        prefix = state["url"].rsplit("/", 2)[0] + "/pl/"
        posts = list(state.get("awaiting", []))
        status = state.get("status", "normal")
        if not posts and state.get("kind") != "channel" and status in SIGNALS:
            posts.append(state["url"].rsplit("/", 1)[-1])
        for post in posts:
            row = db.execute("""SELECT headline,body,draft,created,opened FROM summaries
                WHERE chat=? AND source=? AND url=? ORDER BY id DESC LIMIT 1""",
                (state["chat"], source, prefix + post)).fetchone()
            head, body, draft, updated, opened = row or (
                "Открыть вопрос в Mattermost", "", "", state.get("last_checked_at", 0), 0)
            write(db, state, post, "answer" if state.get("awaiting") else status,
                  head, body, draft if state.get("draft") else "", "", updated)
            if opened:
                db.execute("UPDATE board_cards SET opened=1 WHERE url=?", (prefix + post,))
                db.execute("""UPDATE board_sources SET opened=1
                    WHERE watch=? AND card=(SELECT id FROM board_cards WHERE url=?)""", (state["id"], prefix + post))
    db.commit()


def permalink(state, post):
    return state["url"].rsplit("/", 2)[0] + "/pl/" + post


def _sync_card_summary(db, card_id, author, now, reset_opened):
    best = db.execute("""SELECT status, headline, body, draft, updated
        FROM board_sources WHERE card=?
        ORDER BY CASE status WHEN 'answer' THEN 3 WHEN 'attention' THEN 2 WHEN 'resolved' THEN 1 ELSE 0 END DESC,
                 CASE WHEN draft!='' THEN 1 ELSE 0 END DESC,
                 updated DESC, watch ASC
        LIMIT 1""", (card_id,)).fetchone()
    if not best:
        return
    status, headline, body, draft, updated = best
    if reset_opened:
        db.execute("""UPDATE board_cards
            SET status=?, headline=?, body=?, draft=?,
                author=CASE WHEN ?!='' THEN ? ELSE author END,
                updated=MAX(updated, ?), opened=0, revision=revision+1
            WHERE id=?""", (status, headline, body, draft, author, author, max(updated, now), card_id))
    else:
        db.execute("""UPDATE board_cards
            SET status=?, headline=?, body=?, draft=?,
                author=CASE WHEN ?!='' THEN ? ELSE author END,
                updated=MAX(updated, ?)
            WHERE id=?""", (status, headline, body, draft, author, author, max(updated, now), card_id))


def write(db, state, post, status, headline, body, draft, author, now):
    url = permalink(state, post)
    headline = headline[:160]
    body = body[:1000]
    draft = draft[:8000] if state.get("draft") and status == "answer" else ""
    author = author[:160]
    current = db.execute("SELECT id, author, opened, revision FROM board_cards WHERE url=?", (url,)).fetchone()
    if not current:
        cursor = db.execute("""INSERT INTO board_cards(url,post,status,headline,body,draft,author,updated)
            VALUES(?,?,?,?,?,?,?,?)""", (url, post, status, headline, body, draft, author, now))
        card_id = cursor.lastrowid
        db.execute("""INSERT INTO board_sources(watch,card,status,headline,body,draft,updated,opened,revision)
            VALUES(?,?,?,?,?,?,?,0,1)""", (state["id"], card_id, status, headline, body, draft, now))
        return
    card_id, cur_author, card_opened, card_revision = current
    existing = db.execute(
        "SELECT status, headline, body, draft, opened, revision FROM board_sources WHERE watch=? AND card=?",
        (state["id"], card_id),
    ).fetchone()
    if existing is None:
        # Inherit shared read state/revision only when another watch already holds the exact same visible content
        # or a higher-priority card is already read; otherwise assign a unique monotonic revision for this card.
        other_higher = db.execute(
            """SELECT MAX(CASE s.status WHEN 'answer' THEN 3 WHEN 'attention' THEN 2 WHEN 'resolved' THEN 1 ELSE 0 END)
               FROM board_sources s JOIN watches d ON d.id=s.watch
               WHERE s.card=? AND s.watch!=?
                 AND COALESCE(json_extract(d.data,'$.suspended'),0)=0
                 AND COALESCE(json_extract(d.data,'$.paused'),0)=0
                 AND (json_extract(d.data,'$.until') IS NULL OR json_extract(d.data,'$.until')>?)""",
            (card_id, state["id"], now),
        ).fetchone()[0] or 0
        same_content = db.execute(
            """SELECT revision, opened FROM board_sources
               WHERE card=? AND status=? AND headline=? AND body=? AND draft=?
               ORDER BY revision DESC LIMIT 1""",
            (card_id, status, headline, body, draft),
        ).fetchone()
        if same_content:
            next_revision, inherit_opened = same_content[0], same_content[1]
        else:
            inherit_opened = 1 if (card_opened and PRIORITY.get(status, 0) < other_higher) else 0
            next_revision = card_revision + 1
            db.execute("UPDATE board_cards SET revision=? WHERE id=?", (next_revision, card_id))
        db.execute("""INSERT INTO board_sources(watch,card,status,headline,body,draft,updated,opened,revision)
            VALUES(?,?,?,?,?,?,?,?,?)""",
            (state["id"], card_id, status, headline, body, draft, now, inherit_opened, next_revision))
        _sync_card_summary(db, card_id, author, now, reset_opened=PRIORITY.get(status, 0) > other_higher)
        return
    changed = existing[:4] != (status, headline, body, draft) or (bool(author) and author != cur_author)
    if changed:
        next_revision = max(existing[5], card_revision) + 1
        db.execute("""UPDATE board_sources
            SET status=?, headline=?, body=?, draft=?, updated=?, opened=0, revision=?
            WHERE watch=? AND card=?""",
            (status, headline, body, draft, now, next_revision, state["id"], card_id))
        db.execute("UPDATE board_cards SET revision=? WHERE id=?", (next_revision, card_id))
    else:
        db.execute("UPDATE board_sources SET updated=? WHERE watch=? AND card=?", (now, state["id"], card_id))
    # Keep per-source opened/revision isolated on board_sources; only bump board_cards metadata without resetting other sources.
    _sync_card_summary(db, card_id, author, now, reset_opened=False)


def close(db, state, post, now):
    row = db.execute(
        """SELECT s.card, s.status, s.revision, b.revision FROM board_sources s
           JOIN board_cards b ON b.id=s.card
           WHERE s.watch=? AND b.url=?""",
        (state["id"], permalink(state, post)),
    ).fetchone()
    if not row or row[1] == "resolved":
        return
    card_id, _, src_rev, card_rev = row
    next_rev = max(src_rev, card_rev) + 1
    db.execute(
        "UPDATE board_sources SET status='resolved', draft='', updated=?, opened=0, revision=? WHERE watch=? AND card=?",
        (now, next_rev, state["id"], card_id),
    )
    db.execute("UPDATE board_cards SET revision=? WHERE id=?", (next_rev, card_id))
    _sync_card_summary(db, card_id, "", now, reset_opened=True)


def mark_read(db, card_id, revision):
    sources = db.execute(
        "UPDATE board_sources SET opened=1 WHERE card=? AND revision=?",
        (card_id, revision),
    ).rowcount
    cards = db.execute("UPDATE board_cards SET opened=1 WHERE id=? AND revision=?", (card_id, revision)).rowcount
    return bool(sources or cards)


def details(path, allowed):
    if not path:
        return {}
    data = json.loads(Path(path).read_text())
    result = {}
    if not isinstance(data, list):
        raise ValueError("Expected an array in --cards-file")
    for item in data:
        if not isinstance(item, dict):
            raise ValueError("Invalid board card")
        key = item.get("post_id")
        if not isinstance(key, str) or key not in allowed or key in result:
            raise ValueError("Each card needs a unique reviewed or tracked post ID")
        if item.get("status") not in SIGNALS or any(not isinstance(item.get(k), str) or not item[k].strip()
                                                     for k in ("headline", "body")):
            raise ValueError("Each card needs a status, headline and body")
        if not isinstance(item.get("draft", ""), str):
            raise ValueError("Invalid card draft")
        result[key] = item
    return result


def reconcile(db, state, args, message, draft, headline, now, closed, previous):
    tracked = dict(db.execute("""SELECT b.post,b.author FROM board_cards b
                               JOIN board_sources s ON s.card=b.id WHERE s.watch=?""", (state["id"],)))
    items = details(args.cards_file, state["reviewed"].keys() | tracked.keys())
    personal = set(state.get("awaiting", []))
    primary = args.post_id
    thread = state.get("kind") != "channel"
    if not primary and thread:
        primary = state["url"].rsplit("/", 1)[-1]
    if primary and message and args.status in SIGNALS and not items and not (closed and args.status == "resolved"):
        if args.status != "answer" or primary in personal or (thread and not personal):
            items[primary] = dict(status=args.status, headline=headline, body=message, draft=draft)
    for key in personal:
        if key not in items and (key not in previous or key not in tracked):
            hint = state.get("board_context", {}).get(key, {})
            text = hint.get("message") or "Открыть вопрос в Mattermost"
            items[key] = dict(status="answer", headline=text.splitlines()[0], body=text)
    for key, item in items.items():
        status = item["status"]
        if status == "answer" and key not in personal and not (thread and key == primary and args.status == "answer"):
            raise ValueError("Use --awaiting for a personal question")
        if key in personal:
            status = "answer"
        hint = state.get("board_context", {}).get(key, {})
        write(db, state, key, status, item["headline"], item["body"],
              item.get("draft", "") if state.get("draft") and status == "answer" else "", hint.get("author") or tracked.get(key, ""), now)
    for key in closed:
        close(db, state, key, now)
    if primary in tracked and args.status == "resolved" and not (items or closed or personal):
        close(db, state, primary, now)
    if primary and args.status == "normal" and primary not in personal and primary not in items:
        discard(db, state["id"], primary)


def active_items(db, watch):
    return dict(db.execute("""SELECT b.post, s.headline FROM board_cards b
                              JOIN board_sources s ON s.card=b.id
                              WHERE s.watch=? AND s.status!='resolved'""", (watch,)))


def discard(db, watch, post=None):
    if post is None:
        affected = [row[0] for row in db.execute("SELECT card FROM board_sources WHERE watch=?", (watch,))]
        db.execute("DELETE FROM board_sources WHERE watch=?", (watch,))
    else:
        affected = [row[0] for row in db.execute(
            """SELECT s.card FROM board_sources s JOIN board_cards b ON b.id=s.card
               WHERE s.watch=? AND b.post=? AND s.status!='resolved'""",
            (watch, post),
        )]
        db.execute("""DELETE FROM board_sources WHERE watch=? AND status!='resolved' AND card IN
                      (SELECT id FROM board_cards WHERE post=?)""", (watch, post))
    db.execute("DELETE FROM board_cards WHERE NOT EXISTS (SELECT 1 FROM board_sources s WHERE s.card=board_cards.id)")
    db.execute("DELETE FROM board_handled WHERE NOT EXISTS (SELECT 1 FROM board_cards b WHERE b.id=board_handled.card)")
    for card_id in affected:
        _sync_card_summary(db, card_id, "", 0, reset_opened=False)


def listing(db, status, offset, now, chat=None, handled=False):
    # Aggregate status, text, draft and per-source read state strictly from active sources in the requested scope.
    handled_filter = "EXISTS" if handled else "NOT EXISTS"
    scoped = f"""WITH ranked AS (
        SELECT s.card, s.watch, s.status, s.headline, s.body,
               CASE WHEN s.status='answer' AND COALESCE(json_extract(d.data,'$.draft'),0)!=0 THEN s.draft ELSE '' END AS draft,
               s.updated, s.opened, s.revision,
               json_extract(d.data,'$.channel') AS channel,
               json_extract(d.data,'$.title') AS title, wa.alias,
               json_extract(d.data,'$.chat') AS chat,
               ROW_NUMBER() OVER (
                   PARTITION BY s.card
                   ORDER BY CASE s.status WHEN 'answer' THEN 3 WHEN 'attention' THEN 2 WHEN 'resolved' THEN 1 ELSE 0 END DESC,
                            CASE WHEN s.status='answer' AND COALESCE(json_extract(d.data,'$.draft'),0)!=0 AND s.draft!='' THEN 1 ELSE 0 END DESC,
                            s.updated DESC, s.watch ASC
               ) AS rn
        FROM board_sources s JOIN watches d ON d.id=s.watch LEFT JOIN watch_aliases wa ON wa.watch=s.watch
        WHERE COALESCE(json_extract(d.data,'$.suspended'),0)=0 AND COALESCE(json_extract(d.data,'$.paused'),0)=0
          AND (json_extract(d.data,'$.until') IS NULL OR json_extract(d.data,'$.until')>?)
          AND (? IS NULL OR json_extract(d.data,'$.chat')=?)
          AND {handled_filter} (SELECT 1 FROM board_handled h WHERE h.card=s.card AND h.revision=s.revision)
    ), active_cards AS (
        SELECT * FROM ranked WHERE rn=1
    )"""
    sources = "FROM board_cards b JOIN active_cards a ON a.card=b.id WHERE a.status=?"
    count = db.execute(f"{scoped} SELECT COUNT(*) {sources}", (now, chat, chat, status)).fetchone()[0]
    rows = db.execute(f"""{scoped} SELECT b.id, a.revision, a.headline, a.body, a.draft,
            b.author, a.updated, a.opened, b.url, a.channel, a.title, a.alias, a.chat
            {sources} ORDER BY a.updated DESC, b.id DESC LIMIT ? OFFSET ?""", (now, chat, chat, status, PAGE, offset))
    return dict(total=count, rows=[dict(id=key, revision=revision, headline=head, body=body, draft=draft, author=author,
                updated=updated, opened=bool(opened), url=url,
                source=(alias or ("#" + channel if channel else title or "Mattermost")), chat=chat)
                for key, revision, head, body, draft, author, updated, opened, url, channel, title, alias, chat in rows])
