from contextlib import closing
import io
import json
import os
import socket
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import board
import client
import mm
import watches


ROOT, REPLY, CHANNEL, TEAM, OTHER = (ch * 26 for ch in "abcde")
URL = "https://mm.example/team/pl/"


def post(key, at, root="", channel=CHANNEL):
    return dict(id=key, create_at=at, edit_at=0, user_id=OTHER, root_id=root, channel_id=channel,
                message="Question?", file_ids=[])


class ApiTests(unittest.TestCase):
    def setUp(self):
        self.env = patch.dict(os.environ, MM_URL="https://mm.example", MM_COOKIE="MMAUTHTOKEN=dummy; MMCSRF=test",
                              MM_CONFIG="/unused")
        self.env.start()
        self.addCleanup(self.env.stop)
        self.api = client.Client()

    def test_preview_channel_cursor_rejects_bad_shapes(self):
        for raw in ("1", "{}", '{"before":null,"page":-1,"last_ids":[]}',
                    '{"before":null,"page":0,"last_ids":[null]}'):
            with self.subTest(raw=raw), self.assertRaises(mm.argparse.ArgumentTypeError):
                mm.channel_cursor(raw)
        cursor = {"before": ROOT, "page": 1, "last_ids": [ROOT, REPLY]}
        self.assertEqual(mm.channel_cursor(json.dumps(cursor)), cursor)

    def test_preview_thread_paginates_older_replies_with_stable_tiebreak(self):
        replies = [post(f"{i:026d}", 2000, ROOT) for i in range(33)]
        initial = {p["id"]: p for p in [post(ROOT, 1000), *replies[2:]]}
        older = {p["id"]: p for p in [post(ROOT, 1000), *replies[:4]]}
        with patch.object(self.api, "api", side_effect=[{"posts": initial}, {"posts": older}]) as request:
            root, rows, more = self.api.thread_preview(ROOT, None)
            self.assertEqual((root["id"], len(rows), rows[0]["id"], more), (ROOT, 30, replies[3]["id"], True))
            cursor = {"id": rows[0]["id"], "at": rows[0]["create_at"]}
            _, rows, more = self.api.thread_preview(ROOT, cursor)
            self.assertEqual(rows, replies[:3])
            self.assertFalse(more)
            self.assertEqual(request.call_args.kwargs["params"],
                             {"perPage": 31, "direction": "up", "fromPost": cursor["id"], "fromCreateAt": 2000})

    def test_preview_metadata_preserves_regular_render_author(self):
        msg = post(ROOT, 1000)
        msg.update(edit_at=2000, metadata={"reactions": [{"emoji_name": "wave"}, {"emoji_name": "wave"}]})
        profile = {"id": OTHER, "username": "author", "first_name": "First", "last_name": "Last"}
        with patch.object(self.api, "api", return_value=[profile]) as request:
            data = self.api.render("team", [msg], preview=True)[0]
            self.assertEqual((data["author"], data["edited"], data["reactions"]), ("First Last", True, {"wave": 2}))
            self.assertEqual(self.api.render("team", [msg])[0]["author"], "author")
            self.assertEqual([call.args for call in request.call_args_list], [("users/ids",), ("users/ids",)])

    def test_cookie_origin_and_csrf(self):
        with patch.object(self.api.opener, "open", return_value=io.BytesIO(b"{}")) as send:
            with self.assertRaises(ValueError):
                self.api.thread("https://mm.example.evil/team/pl/" + ROOT)
            send.assert_not_called()
            self.api.api("users/ids", body=[OTHER])
            request = send.call_args.args[0]
            self.assertEqual(request.full_url, "https://mm.example/api/v4/users/ids")
            self.assertEqual(request.get_header("X-csrf-token"), "test")
            self.assertEqual(request.get_header("Cookie"), os.environ["MM_COOKIE"])
        self.assertIsNone(client.NoRedirect().redirect_request(None))

    def test_network_timeout_explains_how_to_retry(self):
        api = client.Client(timeout=10)
        for failure in (client.URLError(socket.timeout("timed out")), socket.timeout(), TimeoutError()):
            with self.subTest(failure=failure), patch.object(sys, "platform", "linux"), patch.object(api.opener, "open", side_effect=failure) as send:
                with self.assertRaisesRegex(TimeoutError, "Mattermost не ответил за 10 с"):
                    api.api("users/me")
                self.assertEqual(send.call_args.kwargs["timeout"], 10)

    def test_macos_timeout_uses_system_transport_and_preserves_auth_boundary(self):
        replies = [subprocess.CompletedProcess([], 28, b""), subprocess.CompletedProcess([], 0, b'{"id":"ok"}\n200'),
                   subprocess.CompletedProcess([], 0, b"\n302")]
        with patch.object(sys, "platform", "darwin"), patch.object(self.api.opener, "open", side_effect=socket.timeout()) as native, \
                patch.object(subprocess, "run", side_effect=replies) as curl:
            self.assertEqual(self.api.api("posts/" + ROOT), {"id": "ok"})
            with self.assertRaises(client.AuthError):
                self.api.api("users/me")
            native.assert_called_once()
            args = curl.call_args.args[0]
            self.assertEqual(args[:2], ["/usr/bin/curl", "-q"])
            self.assertNotIn("--location", args)
            self.assertNotIn(os.environ["MM_COOKIE"], " ".join(args))
            self.assertIn(os.environ["MM_COOKIE"].encode(), curl.call_args.kwargs["input"])

    def test_json_retries_share_the_native_request_deadline(self):
        api = client.Client(timeout=10)
        with patch.object(sys, "platform", "darwin"), patch.object(api.opener, "open", side_effect=socket.timeout()), \
                patch.object(client.time, "monotonic", side_effect=[100, 104, 110]), \
                patch.object(subprocess, "run", return_value=subprocess.CompletedProcess([], 28, b"")) as curl:
            with self.assertRaises(TimeoutError):
                api.api("users/me")
            curl.assert_called_once()
            args = curl.call_args.args[0]
            self.assertEqual(float(args[args.index("--max-time") + 1]), 6)

    def test_fallback_download_replaces_partial_data_and_never_publishes_errors(self):
        class Partial(io.BytesIO):
            def read(self, size=-1):
                if self.tell():
                    raise socket.timeout()
                return super().read(size)
        codes = iter([200, 404])
        def curl(args, **kwargs):
            Path(args[args.index("--output") + 1]).write_bytes(b"file")
            return subprocess.CompletedProcess(args, 0, f"\n{next(codes)}".encode())
        with tempfile.TemporaryDirectory() as folder, patch.object(sys, "platform", "darwin"), \
                patch.object(self.api.opener, "open", return_value=Partial(b"incomplete data")), \
                patch.object(subprocess, "run", side_effect=curl):
            target = Path(folder) / "attachment"
            self.api.download(ROOT, target)
            with self.assertRaises(client.ApiError):
                self.api.download(OTHER, target)
            self.assertEqual(target.read_bytes(), b"file")
            self.assertEqual(list(Path(folder).iterdir()), [target])

    def test_render_posts_offline_keeps_author_identity_links_and_attachments(self):
        row = post(ROOT, 1000)
        row.update(file_ids=[REPLY, TEAM], metadata={"files": [{"id": TEAM, "name": "screenshot.png"}]})
        with patch.object(self.api, "api", side_effect=AssertionError("unexpected network request")):
            rendered, = self.api.render_posts("team", [row], {OTHER: "owner"})
        self.assertEqual((rendered["author"], rendered["author_id"], rendered["url"]), ("owner", OTHER, URL + ROOT))
        self.assertEqual(rendered["files"], [{"id": REPLY, "name": None}, {"id": TEAM, "name": "screenshot.png"}])

    def test_thread_pages_including_reply_permalink_and_tied_times(self):
        root, a, b = post(ROOT, 1), post(REPLY, 2, ROOT), post(OTHER, 2, ROOT)
        pages = [a, {"posts": {ROOT: root, REPLY: a}, "has_next": True},
                 {"posts": {ROOT: root, OTHER: b}, "has_next": False}]
        with patch.object(self.api, "api", side_effect=pages) as fetch:
            team, root_id, posts = self.api.thread(URL + REPLY)
            self.assertEqual((team, root_id, posts), ("team", ROOT, [root, a, b]))
            self.assertEqual(fetch.call_args.kwargs["params"]["fromPost"], REPLY)
            self.assertEqual(fetch.call_args.kwargs["params"]["fromCreateAt"], 2)

    def test_repeated_full_legacy_thread_page_is_incomplete(self):
        root = post(ROOT, 1)
        posts = [root] + [post(str(i).zfill(26), i + 2, ROOT) for i in range(99)]
        page = {"posts": {p["id"]: p for p in posts}}
        with patch.object(self.api, "api", side_effect=[root, page, page]):
            with self.assertRaises(client.IncompletePage):
                self.api.thread(URL + ROOT)

    def test_channel_filters_creation_time_and_marks_truncation(self):
        old, new = post(ROOT, 1), post(REPLY, 200)
        old["edit_at"] = 300
        page = {"posts": {ROOT: old, REPLY: new}, "order": [REPLY, ROOT]}
        with patch.object(self.api, "channel", return_value=("team", {"id": CHANNEL})), \
                patch.object(self.api, "api", return_value=page):
            self.assertEqual(self.api.channel_posts("link", 100, 1), ("team", [new], False))
            self.assertEqual(self.api.channel_posts("link", 0, 1), ("team", [new], True))

    def test_channel_page_boundary_includes_all_posts_in_the_same_millisecond(self):
        times = [10] + [9] * 205 + [8]
        posts = [post(str(i).zfill(26), t) for i, t in enumerate(times)]
        by_id = {p["id"]: p for p in posts}

        def api(path, params):
            before = params.get("before")
            rows = [p for p in posts if not before or p["create_at"] < by_id[before]["create_at"]]
            offset = params.get("page", 0) * params["per_page"]
            rows = rows[offset:offset + params["per_page"]]
            return {"order": [p["id"] for p in rows], "posts": {p["id"]: p for p in rows}}

        with patch.object(self.api, "api", side_effect=api):
            rows, truncated = self.api.posts_by_channel_id(CHANNEL, 0, None)
        self.assertEqual(rows, client.ordered(posts))
        self.assertFalse(truncated)

    def test_bb_cli_uses_configured_application(self):
        with patch.dict(os.environ, BB_CLI="/test/app/bb"), patch.object(subprocess, "run") as call:
            watches.run(["bb", "automation", "list"])
            self.assertEqual(call.call_args.args[0], ["/test/app/bb", "automation", "list"])

    def test_thread_authors_without_csrf_are_fetched_once_per_user(self):
        self.api.headers.pop("X-CSRF-Token")
        sample = [post(ROOT, 1), post(REPLY, 2, ROOT)]
        with patch.object(self.api, "api", return_value={"username": "reader"}) as fetch:
            rows = self.api.render("team", sample)
        self.assertEqual([row["author"] for row in rows], ["reader", "reader"])
        fetch.assert_called_once_with("users/" + OTHER)

    def test_batch_denied_and_profile_hidden_preserves_posts(self):
        with patch.object(self.api, "api", side_effect=[client.AuthError("denied"), client.ApiError(403, "profile")]):
            self.assertEqual(self.api.render("team", [post(ROOT, 1)])[0]["author"], OTHER)
        with patch.object(self.api, "api", side_effect=client.AuthError("expired")):
            with self.assertRaises(client.AuthError):
                self.api.render("team", [post(ROOT, 1)])

    def test_search_denial_distinguishes_working_and_expired_sessions(self):
        with patch.object(self.api, "channel", return_value=("team", dict(id=CHANNEL, team_id=TEAM, name="qa"))):
            with patch.object(self.api, "api", side_effect=[client.AuthError("denied"), {"id": OTHER}]):
                with self.assertRaisesRegex(ValueError, "Сессия активна"):
                    self.api.search("url", "keyword", 1)
            with patch.object(self.api, "api", side_effect=client.AuthError("expired")):
                with self.assertRaises(client.AuthError):
                    self.api.search("url", "keyword", 1)

    def test_search_does_not_expose_other_channels(self):
        ok, other = post(ROOT, 1), post(REPLY, 2, channel=OTHER)
        page = {"order": [ROOT, REPLY], "posts": {ROOT: ok, REPLY: other}}
        with patch.object(self.api, "channel", return_value=("team", dict(id=CHANNEL, team_id=TEAM, name="qa"))), \
                patch.object(self.api, "api", return_value=page) as fetch:
            self.assertEqual(self.api.search("url", "issue from:ivan", 10)[1], [ok])
            self.assertEqual(fetch.call_args.kwargs["body"]["terms"], "in:qa issue from:ivan")

    def test_around_uses_requested_neighbors_and_file_never_overwrites(self):
        anchor, before, after = post(ROOT, 2), post(REPLY, 1), post(OTHER, 3)
        with patch.object(self.api, "api", side_effect=[
                anchor, {"posts": {REPLY: before}, "order": [REPLY]},
                {"posts": {OTHER: after}, "order": [OTHER]}]):
            self.assertEqual(self.api.around(URL + ROOT, 1, 1)[1], [before, anchor, after])
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "attachment"
            with patch.object(self.api.opener, "open", side_effect=lambda *a, **kw: io.BytesIO(b"test")):
                self.api.download(OTHER, path)
                self.assertEqual(path.read_bytes(), b"test")
                with self.assertRaises(FileExistsError):
                    self.api.download(OTHER, path)


class WatchTests(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.addCleanup(self.folder.cleanup)
        changes = patch.dict(os.environ, MM_STATE_DIR=self.folder.name)
        changes.start()
        self.addCleanup(changes.stop)
        self.now = 1800000000
        clock = patch.object(watches.time, "time", side_effect=lambda: self.now)
        clock.start()
        self.addCleanup(clock.stop)
        self.rows = [post(ROOT, 1)]
        stub = patch.object(watches, "Client", autospec=True)
        self.client = stub.start().return_value
        self.addCleanup(stub.stop)
        self.client.base = "https://mm.example"
        self.client.api.return_value = {"id": OTHER, "username": "owner"}
        self.client.thread.side_effect = lambda url: ("team", ROOT, self.rows)
        self.client.render_posts.side_effect = lambda team, rows, names: rows
        self.client.render.side_effect = lambda team, rows: rows
        calls = patch.object(watches, "run")
        self.calls = calls.start()
        self.calls.return_value = subprocess.CompletedProcess([], 0, "[]")
        self.addCleanup(calls.stop)
        self.parser = mm.parser()
        self.options = ["watch", URL + ROOT, "--platform", "bb", "--chat", "target", "--environment", "env",
                        "--owner", "project", "--interval", "5", "--timezone", "UTC", "--rule", "wait for QA",
                        "--push", "blocker"]
        self.key = self.invoke(*self.options)["id"]

        # The existing-watch scenarios start after the original question was reviewed.
        self.invoke("tick", self.key)
        self.invoke("resolve", self.key, self.invoke("review", self.key)["token"])
        self.now += 300
        self.calls.reset_mock()
        self.client.reset_mock()

    def invoke(self, *args):
        return watches.handle(self.parser.parse_args(args))

    def test_preview_checks_current_binding_before_network_and_does_not_touch_watch(self):
        def record():
            with closing(watches.connect(readonly=True)) as db:
                return db.execute("SELECT data FROM watches WHERE id=?", (self.key,)).fetchone()[0]

        before = record()
        with self.assertRaisesRegex(ValueError, "не найдена в этом треде"):
            self.invoke("preview", self.key, "--chat=other")
        self.client.link.assert_not_called()
        self.client.link.return_value = ("team", ROOT)
        self.client.api.return_value = post(ROOT, 1)
        self.client.thread_preview.return_value = (post(ROOT, 1), [post(REPLY, 2, ROOT)], True)
        self.client.render.side_effect = lambda team, rows, **kwargs: rows
        data = self.invoke("preview", self.key, "--chat=target")
        self.assertEqual((data["root"]["id"], data["posts"][0]["id"], data["before"]), (ROOT, REPLY, {"id": REPLY, "at": 2}))
        self.client.thread_preview.assert_called_once_with(ROOT, None)
        self.assertEqual(record(), before)

    def test_preview_channel_only_expands_roots_of_same_channel(self):
        state = {"kind": "channel", "channel_id": CHANNEL, "url": "https://mm.example/team/channels/promo"}
        self.client.link.return_value = ("team", "promo")
        self.client.render.side_effect = lambda team, rows, **kwargs: rows
        self.client.channel_page.return_value = ([post(ROOT, 1), post(REPLY, 2, ROOT)], {"before": ROOT})
        page = watches.preview(state, None, None, None)
        self.assertEqual(([p["id"] for p in page["posts"]], page["channel_cursor"]), ([ROOT], {"before": ROOT}))
        self.client.channel_page.assert_called_once_with(CHANNEL, {}, 30, collapsed=True)
        self.client.api.return_value = post(ROOT, 1, channel=OTHER)
        with self.assertRaisesRegex(ValueError, "не принадлежит"):
            watches.preview(state, ROOT, None, None)
        self.client.thread_preview.assert_not_called()

    def test_watch_accent_is_cosmetic_and_explicitly_resettable(self):
        def record():
            with closing(watches.connect(readonly=True)) as db:
                return db.execute("SELECT data FROM watches WHERE id=?", (self.key,)).fetchone()[0]

        before = record()
        self.invoke("set-watch-accent", self.key, "--accent=#A6A0D6")
        self.assertEqual(self.invoke("watch", "list")[0]["accent"], "#a6a0d6")
        self.assertEqual(record(), before)
        self.calls.assert_not_called()

        self.invoke("edit", self.key, "--interval=7", "--rule=wait for QA", "--push=blocker")
        self.assertEqual(self.invoke("watch", "list")[0]["accent"], "#a6a0d6")
        after = record()
        self.invoke("set-watch-accent", self.key, "--accent=")
        self.assertNotIn("accent", self.invoke("watch", "list")[0])
        self.assertEqual(record(), after)

    def test_watch_can_be_created_with_an_accent(self):
        result = self.invoke(*self.options, "--chat=another", "--new", "--accent=#7faa9d")
        row = next(row for row in self.invoke("watch", "list") if row["id"] == result["id"])
        self.assertEqual(row["accent"], "#7faa9d")
        self.assertNotIn("accent", next(row for row in self.invoke("watch", "list") if row["id"] == self.key))

    def test_find_thread_subscriptions_by_reply_and_rename(self):
        self.client.link.return_value = ("team", REPLY)
        self.client.api.return_value = {"id": REPLY, "root_id": ROOT}
        matches = self.invoke("find-watches", URL + REPLY)
        self.assertEqual([(m["id"], m["chat"]) for m in matches], [(self.key, "target")])
        self.assertEqual(self.invoke("rename-watch", self.key, "--alias=  Короткое имя  ")["alias"], "Короткое имя")
        self.assertEqual(self.invoke("watch", "list")[0]["alias"], "Короткое имя")
        self.assertNotIn("alias", self.invoke("rename-watch", self.key, "--alias="))

    def test_handled_is_bound_to_card_revision_and_can_be_undone(self):
        with closing(watches.connect()) as db, db:
            state = json.loads(db.execute("SELECT data FROM watches WHERE id=?", (self.key,)).fetchone()[0])
            board.write(db, state, ROOT, "answer", "Вопрос", "Первый текст", "", "", self.now)
        item = self.invoke("board")["answer"]["rows"][0]
        key, rev = str(item["id"]), str(item["revision"])
        self.invoke("set-handled", key, rev, "--handled")
        self.assertEqual(self.invoke("board")["answer"]["total"], 0)
        self.assertEqual(self.invoke("board", "--handled")["answer"]["rows"], [item])
        self.invoke("set-handled", key, rev)
        self.assertEqual(self.invoke("board")["answer"]["rows"], [item])
        self.invoke("set-handled", key, rev, "--handled")
        with closing(watches.connect()) as db, db:
            board.write(db, state, ROOT, "answer", "Вопрос", "Нужен повторный ответ", "", "", self.now + 1)
        self.assertEqual(self.invoke("board", "--handled")["answer"]["total"], 0)
        self.assertEqual(self.invoke("board")["answer"]["rows"][0]["body"], "Нужен повторный ответ")
        with self.assertRaisesRegex(ValueError, "Вопрос обновился"):
            self.invoke("set-handled", key, rev, "--handled")

    def test_handled_preserves_distinct_revisions_of_an_overlapping_card(self):
        with closing(watches.connect()) as db, db:
            state = json.loads(db.execute("SELECT data FROM watches WHERE id=?", (self.key,)).fetchone()[0])
            other = {**state, "id": "other-watch", "chat": "other"}
            watches.save(db, other["id"], other)
            board.write(db, state, ROOT, "answer", "Вопрос", "Первое обсуждение", "", "", self.now)
            board.write(db, other, ROOT, "answer", "Вопрос", "Второе обсуждение", "", "", self.now + 1)
        first = self.invoke("board", "--chat", "target")["answer"]["rows"][0]
        second = self.invoke("board", "--chat", "other")["answer"]["rows"][0]
        self.assertEqual(first["id"], second["id"])
        self.assertNotEqual(first["revision"], second["revision"])
        for item in (first, second):
            self.invoke("set-handled", str(item["id"]), str(item["revision"]), "--handled")
        self.invoke("set-handled", str(first["id"]), str(first["revision"]))
        self.assertEqual(self.invoke("board", "--chat", "target")["answer"]["rows"], [first])
        self.assertEqual(self.invoke("board", "--chat", "other", "--handled")["answer"]["rows"], [second])

    def test_handled_with_draft_does_not_hide_an_active_overlapping_revision(self):
        with closing(watches.connect()) as db, db:
            state = json.loads(db.execute("SELECT data FROM watches WHERE id=?", (self.key,)).fetchone()[0])
            state["draft"] = True
            other = {**state, "id": "other-watch", "chat": "other", "draft": False}
            watches.save(db, self.key, state)
            watches.save(db, other["id"], other)
            board.write(db, state, ROOT, "answer", "Вопрос", "Первое обсуждение", "Черновик", "", self.now)
            board.write(db, other, ROOT, "answer", "Вопрос", "Второе обсуждение", "", "", self.now + 1)
        first = self.invoke("board")["answer"]["rows"][0]
        self.assertEqual(first["draft"], "Черновик")
        self.invoke("set-handled", str(first["id"]), str(first["revision"]), "--handled")
        self.assertEqual(self.invoke("board")["answer"]["rows"][0]["chat"], "other")
        self.assertEqual(self.invoke("board", "--handled")["answer"]["rows"], [first])

    def test_draft_receipt_survives_a_timeout_spawning_the_first_shared_thread(self):
        self.invoke(*self.options, "--destination", "shared", "--draft")
        self.rows.append(post(REPLY, 3, ROOT))
        self.invoke("tick", self.key)
        token = self.invoke("review", self.key)["token"]
        draft = Path(self.folder.name) / "draft"
        draft.write_text("Уточню.")
        def timeout(args, stdin=None):
            raise subprocess.TimeoutExpired(args, 60)

        self.calls.side_effect = timeout
        self.invoke("resolve", self.key, token, "--message-file", str(draft), "--draft-file", str(draft),
                    "--status", "answer", "--post-id", REPLY)
        self.calls.side_effect = None
        watch = self.invoke("watch", "list")[0]
        receipt = self.invoke("summary-link", str(watch["latest_summary"]["id"]), "--chat", "target")
        self.assertTrue(watch["delivery_problem"])
        self.assertIsNone(receipt["thread"])
        self.assertTrue(receipt["marker"])

    def test_draft_receipt_survives_delivery_timeout_after_submission(self):
        self.invoke(*self.options, "--draft")
        self.rows.append(post(REPLY, 3, ROOT))
        self.invoke("tick", self.key)
        token = self.invoke("review", self.key)["token"]
        draft = Path(self.folder.name) / "draft"
        draft.write_text("Уточню.")
        sent = []

        def native(args, stdin=None):
            sent.append(stdin)
            raise subprocess.TimeoutExpired(args, 60)

        self.calls.side_effect = native
        self.invoke("resolve", self.key, token, "--message-file", str(draft), "--draft-file", str(draft),
                    "--status", "answer", "--post-id", REPLY)
        watch = self.invoke("watch", "list")[0]
        self.assertTrue(watch["delivery_problem"])
        summary = str(watch["latest_summary"]["id"])
        receipt = self.invoke("summary-link", summary, "--chat", "target")
        self.assertEqual(receipt["thread"], "target")
        self.assertIsNone(receipt["seq"])
        self.assertIn(f"<!-- mattermost-summary:{receipt['marker']} -->", sent[0])
        self.assertEqual(self.invoke("summary-link", summary, "--chat", "other"), {})

    def test_find_legacy_channel_after_rename(self):
        channel = "https://mm.example/team/channels/"
        old_name, new_name = channel + "old", channel + "new"
        self.client.channel.return_value = ("team", dict(id=CHANNEL, name="old", display_name="QA"))
        self.client.posts_by_channel_id.return_value = (self.rows, False)
        options = self.options[:1] + [old_name] + self.options[2:]
        key = self.invoke(*options)["id"]
        with closing(watches.connect()) as db, db:
            state = json.loads(db.execute("SELECT data FROM watches WHERE id=?", (key,)).fetchone()[0])
            state.pop("channel_id")
            watches.save(db, key, state)
        self.client.channel.return_value = ("team", dict(id=CHANNEL, name="new", display_name="QA"))
        self.assertEqual([w["id"] for w in self.invoke("find-watches", new_name)], [key])

    def test_rename_does_not_cancel_a_check_while_mattermost_is_reading(self):
        self.rows.append(post(REPLY, 3, ROOT))

        def fetch(url):
            self.invoke("rename-watch", self.key, "--alias=Имя во время проверки")
            return "team", ROOT, self.rows

        self.client.thread.side_effect = fetch
        self.assertEqual(self.invoke("check", self.key)["outcome"], "reviewing")
        self.assertEqual(self.invoke("watch", "list")[0]["alias"], "Имя во время проверки")
        self.assertEqual(self.invoke("review", self.key)["changed"], [REPLY])

    def test_draft_history_is_scoped_to_the_subscription_and_chat(self):
        with closing(watches.connect()) as db, db:
            state = json.loads(db.execute("SELECT data FROM watches WHERE id=?", (self.key,)).fetchone()[0])
            old = watches.inbox.record(db, state, "Старый черновик", "Вопрос", "Ответ", URL + ROOT, "answer", self.now)
            latest = watches.inbox.record(db, state, "Новое", "Сводка", "", URL + ROOT, "normal", self.now)
            watches.inbox.record(db, {**state, "id": "another"}, "Чужой черновик", "Вопрос", "Ответ",
                                 URL + ROOT, "answer", self.now)
        self.assertTrue(self.invoke("watch", "list")[0]["older_drafts"])
        draft_history = self.invoke("inbox", "--chat", "target", "--watch", self.key, "--before", str(latest))
        self.assertEqual([row["id"] for row in draft_history["rows"]], [old])
        self.assertEqual(self.invoke("inbox", "--chat", "other", "--watch", self.key)["rows"], [])

    def test_expired_cookie_on_another_server_is_not_attributed_to_the_old_server(self):
        with closing(watches.connect()) as db, db:
            state = json.loads(db.execute("SELECT data FROM watches WHERE id=?", (self.key,)).fetchone()[0])
            state["url"] = state["url"].replace("mm.example/team", "mm.example/company/team")
            watches.save(db, self.key, state)
        self.client.api.side_effect = client.AuthError("expired")
        self.invoke("tick", self.key)
        watch = self.invoke("watch", "list")[0]
        self.assertIn("другому серверу", watch["source_problem"])
        self.assertEqual(watch["connection_issue"], "server")
        self.client.api.assert_not_called()

    def test_manual_check_bootstraps_unprocessed_legacy_thread_and_only_once(self):
        self.rows.append(post(REPLY, 3, ROOT))
        opts = self.options.copy()
        opts[opts.index("target")] = "new-chat"
        key = self.invoke(*opts, "--new")["id"]
        with closing(watches.connect()) as db, db:
            state = json.loads(db.execute("SELECT data FROM watches WHERE id=?", (key,)).fetchone()[0])
            state.pop("initial_review_pending")
            state["seen"] = watches.versions(self.rows)
            watches.save(db, key, state)
        self.assertEqual(self.invoke("check", key)["outcome"], "reviewing")
        review = self.invoke("review", key)
        self.assertTrue(review["initial_review"])
        self.assertEqual([p["id"] for p in review["posts"]], [ROOT, REPLY])
        self.assertEqual(review["changed"], [ROOT, REPLY])
        self.assertEqual(self.invoke("check", key)["outcome"], "busy")
        self.invoke("resolve", key, review["token"])
        finished = next(w for w in self.invoke("watch", "list") if w["id"] == key)
        self.assertEqual(finished["first_review_result"], {"at": self.now, "count": 2, "question": False})
        self.assertEqual(self.invoke("check", key)["outcome"], "quiet")
        self.rows.append(post(OTHER, 4, ROOT))
        self.invoke("check", key)
        review = self.invoke("review", key)
        self.assertFalse(review["initial_review"])
        self.assertEqual(review["changed"], [OTHER])

    def test_create_timeout_leaves_no_watch_and_allows_other_writes(self):
        def offline(_):
            with closing(watches.connect()) as concurrent:
                concurrent.execute("PRAGMA busy_timeout=0")
                concurrent.execute("BEGIN IMMEDIATE")
            raise TimeoutError("Mattermost offline")
        self.client.thread.side_effect = offline
        options = self.options.copy()
        options[options.index("target")] = "new-chat"
        with self.assertRaises(TimeoutError):
            self.invoke(*options, "--new")
        self.assertEqual([row["id"] for row in self.invoke("watch", "list")], [self.key])
        self.calls.assert_not_called()

    def test_classification_survives_quiet_reviews_and_is_independent_of_push(self):
        for flag, expected in [("answer", "answer"), (None, "answer"), ("resolved", "resolved"), ("normal", "normal")]:
            self.rows[0]["edit_at"] = self.now
            self.invoke("tick", self.key)
            token = self.invoke("review", self.key)["token"]
            args = ["--status", flag] if flag else []
            self.invoke("resolve", self.key, token, *args)
            self.assertEqual(self.invoke("watch", "list")[0]["status"], expected)
            self.now += 300
        self.assertFalse(any("push-notifications" in c.args[0] for c in self.calls.call_args_list))

    def test_last_checked_at_advances_on_quiet_poll_but_not_skip_or_failure(self):
        def checked():
            return self.invoke("watch", "list")[0]["last_checked_at"]

        self.assertEqual(checked(), self.now - 300)
        self.now += 10
        self.invoke("tick", self.key)
        success = self.now
        self.assertEqual(checked(), success)
        self.now += 10
        self.invoke("tick", self.key)
        self.assertEqual(checked(), success)
        self.client.thread.side_effect = client.ApiError(500, "posts")
        self.now += 300
        self.invoke("tick", self.key)
        self.assertEqual(checked(), success)

    def test_move_keeps_schedule_and_cursor_and_releases_original_binding(self):
        # Exercise a subscription created before bindings were stored separately.
        old_id = watches.watch_id(self.client.base, ROOT, "bb", "project", "target")
        with closing(watches.connect()) as db, db:
            state = json.loads(db.execute("SELECT data FROM watches WHERE id=?", (self.key,)).fetchone()[0])
            db.execute("DELETE FROM watches WHERE id=?", (self.key,))
            state.pop("binding")
            state.update(id=old_id, schedule="job", parent_notices=["old"], pending_push=True)
            watches.save(db, old_id, state)
        move = ["edit", old_id, "--chat", "new-chat", "--environment", "new-env", "--owner", "new-project",
                "--interval", "5", "--rule", "QA"]
        self.invoke(*move)
        with closing(watches.connect()) as db:
            moved = json.loads(db.execute("SELECT data FROM watches WHERE id=?", (old_id,)).fetchone()[0])
        self.assertEqual((moved["schedule"], moved["chat"], moved["environment"]), ("job", "new-chat", "new-env"))
        self.assertEqual(moved["seen"], state["seen"])
        self.assertFalse(moved["pending_push"])
        self.assertNotIn("parent_notices", moved)
        replacement = self.invoke(*self.options, "--new")
        self.assertNotEqual(replacement["id"], old_id)
        with self.assertRaisesRegex(ValueError, "уже подключён"):
            self.invoke(*move, "--chat", "target", "--owner", "project")
        self.invoke("unwatch", old_id)
        self.calls.assert_called_with(["bb", "automation", "delete", "job", "--project", "project", "--yes"])

    def test_edit_invalidates_inflight_review_and_preserves_schedule(self):
        self.rows.append(post(REPLY, 3, ROOT))
        self.invoke("tick", self.key)
        token = self.invoke("review", self.key)["token"]
        updated = self.invoke("edit", self.key, "--rule", "QA only", "--interval", "7", "--draft")
        self.assertEqual((updated["interval"], updated["draft"], updated["rule"]), (7, True, "QA only"))
        with self.assertRaises(ValueError):
            self.invoke("resolve", self.key, token, "--status", "answer")
        self.assertEqual(self.invoke("watch", "list", "--platform", "orca"), [])

    def start_partial_channel(self):
        self.client.channel.return_value = ("team", dict(id=CHANNEL, name="qa", display_name="QA"))
        self.client.link.return_value = ("team", "qa")
        self.client.api.return_value = {"id": OTHER, "username": "owner", "name": "qa"}
        self.client.posts_by_channel_id.return_value = ([post(REPLY, 3, ROOT)], False)
        opts = self.options.copy()
        opts[1] = "https://mm.example/team/channels/qa"
        key = self.invoke(*opts, "--new")["id"]
        cursor = {"before": REPLY, "page": 0, "last_ids": [REPLY]}
        self.client.channel_page.return_value = ([post(REPLY, 3, ROOT)], cursor)
        with patch.object(watches.time, "monotonic", side_effect=[0, 21]):
            self.assertEqual(self.invoke("check", key)["outcome"], "reviewing")
        self.assertEqual(self.invoke("review", key), {"idle": True})
        self.calls.assert_not_called()
        return key, cursor

    def test_channel_scan_resumes_after_network_failure_and_compacts_the_snapshot(self):
        key, cursor = self.start_partial_channel()
        self.client.channel_page.side_effect = TimeoutError("offline")
        self.now += 60  # Continue at the next heartbeat, even with a five-minute interval.
        self.invoke("tick", key)
        self.client.channel_page.assert_called_with(CHANNEL, cursor)
        self.client.channel_page.side_effect = None
        self.client.channel_page.return_value = ([post(ROOT, 1)], None)
        self.assertEqual(self.invoke("check", key)["outcome"], "reviewing")
        self.client.channel_page.assert_called_with(CHANNEL, cursor)
        batch = self.invoke("review", key)
        self.assertEqual(batch["changed"], [ROOT, REPLY])
        self.assertTrue(batch["initial_review"])
        self.invoke("resolve", key, batch["token"])
        with closing(watches.connect()) as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM channel_scan_posts").fetchone()[0], 0)

    def test_reminder_retaining_large_initial_window_can_resume_with_old_edits(self):
        self.rows = [post(str(i).zfill(26), i) for i in range(1, 76)]
        self.client.channel.return_value = ("team", dict(id=CHANNEL, name="qa", display_name="QA"))
        self.client.link.return_value = ("team", "qa")
        self.client.api.return_value = {"id": OTHER, "username": "owner", "name": "qa"}
        self.client.posts_by_channel_id.return_value = (self.rows[-50:], False)
        self.client.channel_page.return_value = (self.rows, None)
        opts = self.options.copy()
        opts[1] = "https://mm.example/team/channels/qa"
        key = self.invoke(*opts, "--new")["id"]
        self.invoke("tick", key)
        first = self.invoke("review", key)
        deadline = self.now + 600
        self.invoke("resolve", key, first["token"], "--recheck-at", client.timestamp(deadline * 1000),
                    "--awaiting", self.rows[0]["id"])
        self.now += 300
        self.rows[0]["edit_at"] = self.now * 1000
        cursor = {"before": self.rows[-30]["id"]}
        self.client.channel_page.return_value = (self.rows[-30:], cursor)
        with patch.object(watches.time, "monotonic", side_effect=[0, 21]):
            self.invoke("tick", key)
        self.assertTrue(self.invoke("review", key)["idle"])
        self.now += 60
        self.client.channel_page.return_value = (self.rows[:-30], None)
        self.invoke("tick", key)
        self.client.channel_page.assert_called_with(CHANNEL, cursor)
        changed = self.invoke("review", key)
        self.assertFalse(changed["initial_review"])
        self.assertEqual(changed["changed"], [self.rows[0]["id"]])
        self.assertIn(self.rows[0]["id"], changed["awaiting"])
        self.invoke("resolve", key, changed["token"])

        # A deletion during the delay clears the pinned question at its deadline.
        removed = self.rows.pop(0)["id"]
        self.now = deadline
        self.client.channel_page.return_value = (self.rows, None)
        self.invoke("tick", key)
        due = self.invoke("review", key)
        self.assertEqual(due["removed_questions"], [removed])
        self.assertEqual(due["recheck_at"], deadline)
        self.invoke("resolve", key, due["token"])
        self.assertEqual(self.invoke("check", key)["outcome"], "quiet")
        self.client.posts_by_channel_id.assert_called_with(CHANNEL, 26, None)

    def test_interrupted_process_resumes_at_the_last_committed_page(self):
        key, _ = self.start_partial_channel()
        cursor = {"before": ROOT}
        self.client.channel_page.side_effect = [([post(ROOT, 1)], cursor), KeyboardInterrupt()]
        with self.assertRaises(KeyboardInterrupt):
            self.invoke("check", key)
        self.client.channel_page.side_effect = None
        self.client.channel_page.return_value = ([], None)
        self.invoke("check", key)
        self.client.channel_page.assert_called_with(CHANNEL, cursor)
        self.assertEqual(self.invoke("review", key)["changed"], [ROOT, REPLY])

    def test_pause_during_initial_page_read_discards_partial_history(self):
        key, _ = self.start_partial_channel()
        with closing(watches.connect()) as db, db:
            state = json.loads(db.execute("SELECT data FROM watches WHERE id=?", (key,)).fetchone()[0])
            state["schedule"] = "job"
            watches.save(db, key, state)
        def pause_during_request(*_):
            self.invoke("pause", key)
            return [post(ROOT, 1)], None
        self.client.channel_page.side_effect = pause_during_request
        self.assertEqual(self.invoke("check", key)["outcome"], "busy")
        with closing(watches.connect()) as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM channel_scan_posts").fetchone()[0], 0)
        self.assertEqual(self.invoke("review", key), {"idle": True})

    def test_channel_scan_discards_pages_on_account_switch_and_deletion(self):
        key, _ = self.start_partial_channel()
        self.client.api.return_value = {"id": "new-user", "username": "new", "name": "qa"}
        self.client.channel_page.return_value = ([post(ROOT, 1)], {"before": ROOT})
        with patch.object(watches.time, "monotonic", side_effect=[0, 21]):
            self.invoke("check", key)
        self.client.channel_page.assert_called_with(CHANNEL, {})
        with closing(watches.connect()) as db:
            self.assertEqual(db.execute("SELECT post FROM channel_scan_posts").fetchall(), [(ROOT,)])
        self.invoke("unwatch", key)
        with closing(watches.connect()) as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM channel_scan_posts").fetchone()[0], 0)

    def test_initial_channel_checks_older_questions_then_returns_to_incremental_window(self):
        self.rows = [post(str(i).zfill(26), i) for i in range(1, 76)]
        self.client.channel.return_value = ("team", dict(id=CHANNEL, name="qa", display_name="QA"))
        self.client.link.return_value = ("team", "qa")
        self.client.api.side_effect = lambda path: ({"id": OTHER, "username": "owner"} if path == "users/me" else {"name": "qa"})
        def channel_posts(channel, since, limit):
            rows = [p for p in self.rows if p["create_at"] >= since]
            return (rows[-limit:] if limit else rows), bool(limit and len(rows) > limit)
        self.client.posts_by_channel_id.side_effect = channel_posts
        self.client.channel_page.return_value = (self.rows, None)
        opts = self.options.copy()
        opts[1] = "https://mm.example/team/channels/qa"
        key = self.invoke(*opts, "--new")["id"]
        self.invoke("tick", key)
        initial = self.invoke("review", key)
        self.assertEqual(initial["changed"], [p["id"] for p in self.rows])
        self.invoke("resolve", key, initial["token"])
        self.assertEqual(self.invoke("check", key)["outcome"], "quiet")
        self.client.posts_by_channel_id.assert_called_with(CHANNEL, 26, None)

    def test_channel_baseline_followed_by_more_than_one_page_of_messages(self):
        self.client.channel.return_value = ("team", dict(id=CHANNEL, name="qa", display_name="QA"))
        self.client.link.return_value = ("team", "qa")
        def read(path):
            if path == "users/me":
                return {"id": OTHER, "username": "owner"}
            if path == "channels/" + CHANNEL:
                return {"name": "renamed"}
            return next(p for p in self.rows if path == "posts/" + p["id"])
        self.client.api.side_effect = read
        self.client.channel_page.return_value = (self.rows, None)
        self.client.posts_by_channel_id.side_effect = lambda channel_id, since, limit: (
            [p for p in self.rows if p["create_at"] >= since], False)
        opts = self.options.copy()
        opts[1] = "https://mm.example/team/channels/qa"
        state = self.invoke(*opts)
        self.assertEqual(state["kind"], "channel")
        key = state["id"]
        self.invoke("tick", key)
        initial = self.invoke("review", key)
        self.assertTrue(initial["initial_review"])
        self.assertEqual(initial["changed"], [ROOT])
        self.client.channel_page.assert_called_once_with(CHANNEL, {})
        self.invoke("resolve", key, initial["token"])
        self.rows.extend(post(str(i).zfill(26), i) for i in range(2, 265))
        self.now += 300
        self.invoke("tick", key)
        batch = self.invoke("review", key)
        self.assertEqual(len(batch["changed"]), 263)
        self.assertEqual(batch["url"], "https://mm.example/team/channels/renamed")
        self.client.channel.assert_called_once()
        self.client.posts_by_channel_id.assert_called_with(CHANNEL, 1, None)
        older, newer = batch["changed"][:2]
        message = Path(self.folder.name) / "summary"
        message.write_text("QA")
        self.invoke("resolve", key, batch["token"], "--awaiting", older, "--awaiting", newer,
                    "--status", "attention", "--message-file", str(message))
        self.assertEqual(self.invoke("inbox", "--chat", "target")["latest"]["status"], "answer")
        self.rows.append(post(OTHER, 300))
        self.now += 300
        self.invoke("tick", key)
        batch = self.invoke("review", key)
        self.assertIn(older, [p["id"] for p in batch["posts"]])
        self.assertEqual(set(batch["awaiting"]), {older, newer})
        self.invoke("resolve", key, batch["token"], "--answered", newer, "--status", "resolved")
        self.assertEqual(next(w for w in self.invoke("watch", "list") if w["id"] == key)["status"], "answer")
        self.now += 300
        self.invoke("tick", key)
        self.assertTrue(self.invoke("review", key)["idle"])
        next(p for p in self.rows if p["id"] == older)["edit_at"] = 400
        self.now += 300
        self.invoke("tick", key)
        batch = self.invoke("review", key)
        self.assertEqual(batch["changed"], [older])
        self.invoke("resolve", key, batch["token"], "--answered", older, "--message-file", str(message))
        self.assertEqual(self.invoke("inbox", "--chat", "target")["latest"]["status"], "resolved")
        self.assertEqual(next(w for w in self.invoke("watch", "list") if w["id"] == key)["status"], "resolved")

    def test_removed_pinned_question_and_monotonic_channel_window(self):
        self.client.link.return_value = ("team", "qa")
        pinned = post(ROOT, 1)
        window = [post(str(i).zfill(26), i) for i in range(101, 150)]
        self.client.posts_by_channel_id.return_value = (window, False)
        def read(path):
            if path == "posts/" + ROOT:
                if pinned:
                    return pinned
                raise client.ApiError(404, path)
            return {"id": OTHER, "username": "owner", "name": "qa"}
        self.client.api.side_effect = read
        with closing(watches.connect()) as db, db:
            data = json.loads(db.execute("SELECT data FROM watches WHERE id=?", (self.key,)).fetchone()[0])
            data.update(kind="channel", url="https://mm.example/team/channels/qa", channel_id=CHANNEL,
                        window_start=100, seen={}, awaiting=[ROOT], status="answer")
            watches.save(db, self.key, data)
        self.invoke("tick", self.key)
        batch = self.invoke("review", self.key)
        self.invoke("resolve", self.key, batch["token"])
        self.client.posts_by_channel_id.assert_called_with(CHANNEL, 100, None)
        pinned = None
        self.now += 300
        self.invoke("tick", self.key)
        batch = self.invoke("review", self.key)
        self.assertEqual(batch["removed_questions"], [ROOT])
        self.assertEqual(batch["awaiting"], {})
        self.invoke("resolve", self.key, batch["token"])
        self.assertEqual(self.invoke("watch", "list")[0]["status"], "normal")
        self.client.posts_by_channel_id.assert_called_with(CHANNEL, 100, None)

    def test_push_expiring_while_chat_is_being_delivered(self):
        self.invoke(*self.options, "--until", client.timestamp((self.now + 10) * 1000))
        self.rows.append(post(REPLY, 3, ROOT))
        self.invoke("tick", self.key)
        token = self.invoke("review", self.key)["token"]
        text = Path(self.folder.name) / "message"
        text.write_text("QA")
        def delivered(*args):
            self.now += 11
        self.calls.side_effect = delivered
        self.invoke("resolve", self.key, token, "--message-file", str(text), "--push")
        self.assertFalse(any("push-notifications" in c.args[0] for c in self.calls.call_args_list))

    def test_retries_review_the_same_snapshot_offline_and_deliver_once(self):
        self.rows.append(post(REPLY, 3, ROOT))
        self.invoke("tick", self.key)
        first = self.invoke("review", self.key)
        self.rows.append(post(OTHER, 4, ROOT))
        second = self.invoke("review", self.key)
        self.assertEqual(second["changed"], [REPLY])
        self.assertEqual(second["token"], first["token"])
        self.now += 300
        self.client.reset_mock()
        self.invoke("tick", self.key)
        self.assertEqual(self.calls.call_count, 2)
        self.assertEqual(self.invoke("review", self.key)["changed"], [REPLY])
        self.assertEqual(self.client.method_calls, [])
        message = Path(self.folder.name) / "message"
        message.write_text("Готово")
        self.invoke("resolve", self.key, first["token"], "--message-file", str(message))
        with self.assertRaisesRegex(ValueError, "Stale"):
            self.invoke("resolve", self.key, second["token"], "--message-file", str(message))
        self.assertEqual(self.invoke("inbox", "--chat", "target")["unread"], 1)
        state = self.invoke("watch", "list")[0]
        self.assertFalse(state["processing_pending"])
        self.assertEqual(state["last_processed_at"], self.now)
        self.now += 300
        self.invoke("tick", self.key)
        self.assertEqual(self.invoke("review", self.key)["changed"], [OTHER])

    def test_worker_can_read_committed_batch_before_spawn_returns(self):
        self.rows.append(post(REPLY, 3, ROOT))
        def worker(*args):
            self.assertEqual(self.invoke("review", self.key)["changed"], [REPLY])
        self.calls.side_effect = worker
        self.invoke("tick", self.key)
        self.calls.assert_called_once()

    def test_interrupted_preparation_preserves_snapshot_without_advancing_seen(self):
        self.rows.append(post(REPLY, 3, ROOT))
        self.client.render.side_effect = KeyboardInterrupt()
        with self.assertRaises(KeyboardInterrupt):
            self.invoke("tick", self.key)
        self.assertTrue(self.invoke("watch", "list")[0]["processing_pending"])
        self.client.thread.side_effect = AssertionError("source fetched twice")
        self.client.api.side_effect = AssertionError("network access during retry")
        self.now += 300
        self.invoke("tick", self.key)
        self.assertEqual(self.invoke("review", self.key)["changed"], [REPLY])

    def test_preparation_and_dispatch_failures_keep_the_captured_posts(self):
        self.rows.append(post(REPLY, 3, ROOT))
        self.client.render.side_effect = TimeoutError("profiles offline")
        self.calls.side_effect = OSError("spawn failed")
        self.invoke("tick", self.key)
        self.assertIn("dispatch_problem", self.invoke("watch", "list")[0])
        self.client.render_posts.assert_called_once()
        self.client.thread.side_effect = AssertionError("source fetched twice")
        self.now += 300
        self.calls.side_effect = None
        self.invoke("tick", self.key)
        self.assertEqual(self.invoke("review", self.key)["changed"], [REPLY])

    def test_legacy_raw_snapshot_is_revalidated_under_the_current_account(self):
        with closing(watches.connect()) as db, db:
            data = json.loads(db.execute("SELECT data FROM watches WHERE id=?", (self.key,)).fetchone()[0])
            data["unprepared"] = ["team", self.rows + [post(REPLY, 3, ROOT)]]
            watches.save(db, self.key, data)
        self.client.api.return_value = {"id": TEAM, "username": "new-user"}
        self.client.thread.side_effect = client.ApiError(403, "posts")
        self.invoke("tick", self.key)
        self.assertTrue(self.invoke("review", self.key)["idle"])
        self.calls.assert_not_called()
        self.assertFalse(self.invoke("watch", "list")[0]["processing_pending"])

    def test_enrichment_allows_concurrent_edit_without_overwriting_it(self):
        self.rows.append(post(REPLY, 3, ROOT))
        def edit_while_rendering(team, rows):
            self.invoke("edit", self.key, "--rule", "Updated", "--interval", "7")
            return rows
        self.client.render.side_effect = edit_while_rendering
        self.invoke("tick", self.key)
        self.calls.assert_not_called()
        with patch.object(watches, "Client", side_effect=AssertionError("unexpected network access")):
            self.invoke("tick", self.key)
            review = self.invoke("review", self.key)
        self.assertEqual((review["rule"], review["changed"]), ("Updated", [REPLY]))

    def test_edited_batch_retries_offline_as_original_owner_at_capture_time(self):
        self.rows.append(post(REPLY, 3, ROOT))
        captured = self.now
        self.invoke("tick", self.key)
        old = self.invoke("review", self.key)
        self.now += 300
        self.invoke("edit", self.key, "--rule", "Updated", "--interval", "7")
        with patch.object(watches, "Client", side_effect=AssertionError("unexpected network access")):
            self.invoke("tick", self.key)
            batch = self.invoke("review", self.key)
        self.assertEqual(batch["watching_as"], old["watching_as"])
        self.assertEqual(batch["now"], client.timestamp(captured * 1000))
        with self.assertRaisesRegex(ValueError, "Stale"):
            self.invoke("resolve", self.key, old["token"])
        self.invoke("resolve", self.key, batch["token"], "--recheck-at", client.timestamp((captured + 10) * 1000))
        self.rows.append(post(OTHER, 4, ROOT))
        self.invoke("tick", self.key)
        self.assertIn(OTHER, self.invoke("review", self.key)["changed"])

    def test_do_not_start_another_live_worker_before_lease_expires(self):
        self.rows.append(post(REPLY, 3, ROOT))
        self.calls.side_effect = [subprocess.CompletedProcess([], 0, '{"id":"worker"}'),
                                  subprocess.CompletedProcess([], 0, '{"thread":{"status":"active"}}'),
                                  subprocess.CompletedProcess([], 0, '{"thread":{"status":"idle"}}'),
                                  subprocess.CompletedProcess([], 0, '{"id":"replacement"}')]
        self.invoke("tick", self.key)
        token = self.invoke("review", self.key)["token"]
        self.now += 300
        self.invoke("tick", self.key)
        self.assertEqual(self.calls.call_args.args[0][:3], ["bb", "thread", "show"])
        self.now += 300
        self.invoke("tick", self.key)
        self.assertEqual(self.calls.call_args.args[0][:3], ["bb", "thread", "spawn"])
        self.assertEqual(self.invoke("review", self.key)["token"], token)

    def test_missing_delivery_ack_keeps_summary_and_consumes_receipt(self):
        self.rows.append(post(REPLY, 3, ROOT))
        self.invoke("tick", self.key)
        token = self.invoke("review", self.key)["token"]
        text = Path(self.folder.name) / "message"
        text.write_text("Готово")
        def no_ack(args, body):
            raise subprocess.TimeoutExpired(args, 60)
        self.calls.side_effect = no_ack
        self.invoke("resolve", self.key, token, "--message-file", str(text))
        with self.assertRaisesRegex(ValueError, "Stale"):
            self.invoke("resolve", self.key, token, "--message-file", str(text))
        self.assertIn("delivery_problem", self.invoke("watch", "list")[0])
        self.assertEqual(self.invoke("inbox", "--chat", "target")["unread"], 1)

    def test_legacy_channel_identity_is_verified_before_migration(self):
        self.client.channel.return_value = ("team", {"id":CHANNEL, "name":"qa", "display_name":"QA"})
        self.client.link.return_value = ("team", "qa")
        self.client.api.return_value = {"name":"qa"}
        self.client.posts_by_channel_id.return_value = (self.rows, False)
        source = dict(kind="channel", url="https://mm.example/team/channels/qa", window_start=0,
                      id=self.key, owner="project", platform="bb", chat="target")
        with self.assertRaises(watches.ChannelUnavailable):
            watches.read_source(self.client, source)
        source["id"] = watches.watch_id(self.client.base, CHANNEL, "bb", "project", "target")
        watches.read_source(self.client, source)
        self.assertEqual(source["channel_id"], CHANNEL)
        del source["channel_id"]
        self.client.channel.side_effect = client.ApiError(404, "channels/name/qa")
        source["seen"] = {ROOT:1}
        self.client.api.side_effect = lambda path: {"channel_id":CHANNEL} if path.startswith("posts/") else {"name":"new"}
        watches.read_source(self.client, source)
        self.assertEqual(source["channel_id"], CHANNEL)
        self.assertTrue(source["url"].endswith("/channels/new"))

    def test_expiry_during_a_worker_run_discards_delivery(self):
        self.invoke(*self.options, "--until", client.timestamp((self.now + 60) * 1000))
        self.rows.append(post(REPLY, 3, ROOT))
        self.invoke("tick", self.key)
        token = self.invoke("review", self.key)["token"]
        self.assertFalse(self.invoke("watch", "list")[0]["paused"])
        self.now += 61
        expired = self.invoke("watch", "list")[0]
        self.assertTrue(expired["paused"])
        self.assertFalse(expired["processing_pending"])
        self.assertEqual(self.invoke("review", self.key), {"idle": True})
        with self.assertRaisesRegex(ValueError, "ended"):
            self.invoke("resolve", self.key, token, "--status", "answer")
        self.assertFalse(any("tell" in c.args[0] for c in self.calls.call_args_list))
        self.invoke("tick", self.key)
        self.assertFalse(self.invoke("watch", "list")[0]["processing_pending"])
        with closing(watches.connect(readonly=True)) as db:
            data = json.loads(db.execute("SELECT data FROM watches WHERE id=?", (self.key,)).fetchone()[0])
        self.assertNotIn("batch", data)
        self.assertIsNone(data["token"])

    def test_no_wake_until_change_or_due_and_no_repeat(self):
        self.assertEqual(self.invoke("tick", self.key), 0)
        self.calls.assert_not_called()
        self.rows.append(post(REPLY, 2, ROOT))
        self.now += 300
        self.invoke("tick", self.key)
        self.assertEqual(self.calls.call_args.args[0][:3], ["bb", "thread", "spawn"])
        batch = self.invoke("review", self.key)
        self.assertEqual(batch["changed"], [REPLY])
        self.assertEqual(batch["watching_as"]["username"], "owner")
        self.invoke("resolve", self.key, batch["token"], "--recheck-at", client.timestamp((self.now + 600) * 1000))
        self.now += 300
        self.invoke("tick", self.key)
        self.assertEqual(self.calls.call_count, 1)
        self.now += 300
        self.invoke("tick", self.key)
        due = self.invoke("review", self.key)
        self.assertEqual(due["changed"], [])
        with self.assertRaisesRegex(ValueError, "Stale"):
            self.invoke("resolve", self.key, batch["token"])
        self.assertTrue(due["recheck_at"])
        reply = Path(self.folder.name) / "draft"
        reply.write_text("QA blocked")
        self.invoke("resolve", self.key, due["token"], "--message-file", str(reply), "--push", "--status", "answer")
        self.assertIn("Уведомление Mattermost · Ждут ответа", self.calls.call_args_list[-2].args[1])
        self.assertEqual(self.calls.call_args_list[-2].args[0][:4], ["bb", "thread", "tell", "target"])
        self.assertIn("push-notifications", self.calls.call_args.args[0])
        with self.assertRaises(ValueError):
            self.invoke("resolve", self.key, due["token"])
        self.rows[1]["edit_at"] = 5
        self.now += 300
        self.invoke("tick", self.key)
        self.assertEqual(self.invoke("review", self.key)["changed"], [REPLY])

    def test_expired_cookie_once_then_catch_up(self):
        self.client.thread.side_effect = client.AuthError("expired")
        self.invoke("tick", self.key)
        batch = self.invoke("review", self.key)
        self.assertIn("cookie", batch["event"])
        text = Path(self.folder.name) / "notice"
        text.write_text("Session expired")
        self.invoke("resolve", self.key, batch["token"], "--message-file", str(text))
        self.now += 300
        self.invoke("tick", self.key)
        self.assertEqual(self.calls.call_count, 2)
        self.assertIn("Сессия", self.invoke("watch", "list")[0]["source_problem"])
        self.client.thread.side_effect = lambda url: ("team", ROOT, self.rows + [post(REPLY, 3, ROOT)])
        self.now += 300
        self.invoke("tick", self.key)
        self.assertEqual(self.invoke("review", self.key)["changed"], [REPLY])

        self.assertNotIn("source_problem", self.invoke("watch", "list")[0])

    def test_incomplete_page_keeps_previous_cursor_until_recovery(self):
        self.client.thread.side_effect = client.IncompletePage("incomplete thread")
        self.invoke("tick", self.key)
        self.assertEqual(self.invoke("watch", "list")[0]["source_problem"], "incomplete thread")
        self.assertTrue(self.invoke("review", self.key)["idle"])
        self.client.thread.side_effect = lambda url: ("team", ROOT, self.rows + [post(REPLY, 3, ROOT)])
        self.now += 300
        self.invoke("tick", self.key)
        self.assertEqual(self.invoke("review", self.key)["changed"], [REPLY])
        self.assertNotIn("source_problem", self.invoke("watch", "list")[0])

    def test_manual_pause_invalidates_worker_and_resumes_from_last_processed_cursor(self):
        schedule = dict(name="mm-watch-" + self.key, id="schedule", enabled=True)

        def native(args, stdin=None):
            if "pause" in args:
                schedule["enabled"] = False
            if "resume" in args:
                schedule["enabled"] = True
            return subprocess.CompletedProcess(args, 0, json.dumps([schedule]) if "list" in args else "{}")

        self.calls.side_effect = native
        self.invoke("enable", self.key)
        self.rows.append(post(REPLY, 2, ROOT))
        self.invoke("tick", self.key)
        old = self.invoke("review", self.key)["token"]
        schedule["name"] = "Переименована в BB"
        self.invoke("pause", self.key)
        self.assertFalse(schedule["enabled"])
        self.client.reset_mock()
        self.calls.reset_mock()
        self.rows.append(post(OTHER, 3, ROOT))
        self.invoke("tick", self.key)
        self.assertEqual(self.invoke("review", self.key), {"idle": True})
        with self.assertRaisesRegex(ValueError, "на паузе"):
            self.invoke("resolve", self.key, old)
        with self.assertRaisesRegex(ValueError, "на паузе"):
            self.invoke("check", self.key)
        self.assertFalse(self.client.mock_calls)
        self.calls.assert_not_called()
        self.assertTrue(self.invoke("watch", "list")[0]["suspended"])
        self.invoke("resume", self.key)
        self.assertTrue(schedule["enabled"])
        self.assertEqual(self.calls.call_args.args[0], ["bb", "automation", "run", "schedule", "--project", "project"])
        self.assertFalse(self.client.mock_calls)
        self.invoke("tick", self.key)  # The immediate native run invokes the regular entry point.
        review = self.invoke("review", self.key)
        self.assertEqual(set(review["changed"]), {REPLY, OTHER})
        self.assertNotEqual(review["token"], old)
        with self.assertRaisesRegex(ValueError, "Stale"):
            self.invoke("resolve", self.key, old)
        self.invoke("resume", self.key)
        self.assertEqual(self.invoke("review", self.key)["token"], review["token"])

    def test_pause_cli_returns_json_and_enforces_deadline_after_manual_pause(self):
        self.calls.return_value.stdout = json.dumps([dict(name="mm-watch-" + self.key, id="job")])
        self.invoke("enable", self.key)
        with patch.object(sys, "argv", ["mm", "pause", self.key, "--platform", "bb"]), patch("sys.stdout", new_callable=io.StringIO) as stdout:
            self.assertEqual(mm.main(), 0)
            self.assertIsNone(json.loads(stdout.getvalue()))
        with closing(watches.connect()) as db, db:
            state = json.loads(db.execute("SELECT data FROM watches WHERE id=?", (self.key,)).fetchone()[0])
            state.update(until=self.now+1, pending_push=True, parent_notices=["old"])
            watches.save(db, self.key, state)
        self.calls.reset_mock()
        self.invoke("tick", self.key)
        self.calls.assert_not_called()
        self.now += 2
        with self.assertRaisesRegex(ValueError, "завершено"):
            self.invoke("resume", self.key)
        self.assertTrue(self.invoke("watch", "list")[0]["paused"])
        with self.assertRaisesRegex(ValueError, "завершено"):
            self.invoke("edit", self.key, "--rule", "QA", "--interval", "5")
        with self.assertRaisesRegex(ValueError, "завершено"):
            self.invoke(*self.options)
        self.calls.assert_not_called()

    def test_pause_after_account_read_cancels_next_source_request(self):
        self.calls.return_value.stdout = json.dumps([dict(name="mm-watch-" + self.key, id="job")])
        self.invoke("enable", self.key)
        real = client.Client(("https://mm.example", "MMAUTHTOKEN=test"))
        real.use_system_curl = False
        with patch.object(watches, "Client", return_value=real), patch.object(real.opener, "open") as request:
            def after_account(*args, **kwargs):
                self.invoke("pause", self.key)
                return io.BytesIO(b'{"id":"owner","username":"qa"}')
            request.side_effect = after_account
            self.invoke("tick", self.key)
            self.assertEqual(request.call_count, 1)
        self.assertTrue(self.invoke("watch", "list")[0]["suspended"])

    def test_paused_sources_hide_actionable_cards_and_preserve_history(self):
        self.calls.return_value.stdout = json.dumps([dict(name="mm-watch-" + self.key, id="schedule")])
        self.invoke("enable", self.key)
        self.rows.append(post(REPLY, 2, ROOT))
        self.invoke("tick", self.key)
        review = self.invoke("review", self.key)
        message = Path(self.folder.name) / "message"
        message.write_text("Нужен ответ")
        self.invoke("resolve", self.key, review["token"], "--message-file", str(message),
                    "--status", "answer", "--post-id", REPLY, "--awaiting", REPLY)
        self.assertEqual(self.invoke("board")["answer"]["total"], 1)
        self.invoke("pause", self.key)
        self.assertEqual(self.invoke("board")["answer"], {"rows": [], "total": 0})
        latest = self.invoke("inbox", "--chat", "target")["latest"]
        self.assertEqual(latest["watch_id"], self.key)
        self.invoke("resume", self.key)
        self.assertEqual(self.invoke("board")["answer"]["total"], 1)

    def test_scheduler_reconciliation_and_unwatch(self):
        name = "mm-watch-" + self.key
        schedules = []

        def native(args, stdin=None):
            if "create" in args:
                schedules.append(dict(id="auto", name=name))
            return subprocess.CompletedProcess(args, 0, json.dumps(schedules))

        self.calls.side_effect = native
        self.invoke("enable", self.key)
        self.invoke("enable", self.key)
        self.assertIn("update", self.calls.call_args.args[0])
        self.assertIn(watches.cli_command(), self.calls.call_args.args[0][-1])
        schedules[0]["enabled"] = False
        self.invoke("enable", self.key)
        self.assertIn("resume", self.calls.call_args.args[0])
        self.assertEqual(len(schedules), 1)
        self.assertEqual(self.invoke("watch", "list")[0]["schedule"], "auto")
        self.invoke("unwatch", self.key)
        self.assertEqual(self.calls.call_args.args[0][2:4], ["delete", "auto"])
        self.assertEqual(self.invoke("watch", "list"), [])

    def test_orca_precheck_and_per_recipient_rules(self):
        options = self.options[:-2]
        options[3] = "orca"
        key = self.invoke(*options)["id"]
        self.assertNotEqual(key, self.key)
        self.assertEqual(self.invoke("tick", key), 0)
        initial = self.invoke("review", key)
        self.assertTrue(initial["initial_review"])
        self.invoke("resolve", key, initial["token"])
        self.assertEqual(self.invoke("tick", key), 1)
        self.rows.append(post(REPLY, 3, ROOT))
        self.now += 300
        self.assertEqual(self.invoke("tick", key), 0)
        batch = self.invoke("review", key)
        self.invoke("resolve", key, batch["token"])
        self.calls.assert_not_called()

    def test_push_failure_retries_without_resending_chat(self):
        self.rows.append(post(REPLY, 3, ROOT))
        self.invoke("tick", self.key)
        batch = self.invoke("review", self.key)
        text = Path(self.folder.name) / "notice"
        text.write_text("Needs attention")
        self.calls.side_effect = [None, subprocess.CalledProcessError(1, "push")]
        with self.assertRaises(subprocess.CalledProcessError):
            self.invoke("resolve", self.key, batch["token"], "--message-file", str(text), "--push")
        self.assertIn("push_problem", self.invoke("watch", "list")[0])
        self.calls.side_effect = None
        self.invoke("tick", self.key)
        self.assertNotIn("push_problem", self.invoke("watch", "list")[0])
        sent = [call.args[0] for call in self.calls.call_args_list]
        self.assertEqual(sum("tell" in cmd for cmd in sent), 1)
        self.assertEqual(sum("push-notifications" in cmd for cmd in sent), 2)

    def test_disabling_push_via_watch_cancels_failed_delivery(self):
        self.rows.append(post(REPLY, 3, ROOT))
        self.invoke("tick", self.key)
        batch = self.invoke("review", self.key)
        text = Path(self.folder.name) / "notice"
        text.write_text("Needs attention")
        self.calls.side_effect = [None, subprocess.CalledProcessError(1, "push")]
        with self.assertRaises(subprocess.CalledProcessError):
            self.invoke("resolve", self.key, batch["token"], "--message-file", str(text), "--push")
        self.calls.reset_mock(side_effect=True)
        self.invoke(*self.options[:-2])
        with closing(watches.connect()) as db:
            data = db.execute("SELECT data FROM watches WHERE id=?", (self.key,)).fetchone()[0]
            self.assertFalse(json.loads(data)["pending_push"])
        self.invoke("tick", self.key)
        self.assertFalse(any("push-notifications" in c.args[0] for c in self.calls.call_args_list))

    def test_orca_schedule_and_delivery_to_selected_bot_chat(self):
        options = self.options[:-2]
        options[3] = "orca"
        key = self.invoke(*options)["id"]
        self.calls.side_effect = [subprocess.CompletedProcess([], 0, '{"result":{"automations":[]}}'), None,
                                  subprocess.CompletedProcess([], 0, json.dumps(
                                      {"result": {"automations": [{"name": "mm-watch-" + key, "id": "auto"}]}}))]
        self.invoke("enable", key)
        create = self.calls.call_args_list[1].args[0]
        self.assertEqual(create[create.index("--results-to") + 1], "none")
        self.assertIn("tick " + key, create[create.index("--precheck") + 1])
        self.calls.side_effect = None
        self.rows.append(post(REPLY, 3, ROOT))
        self.invoke("tick", key)
        batch = self.invoke("review", key)
        text = Path(self.folder.name) / "summary"
        text.write_text("QA replied")
        self.invoke("resolve", key, batch["token"], "--message-file", str(text))
        self.assertIn("target", self.calls.call_args.args[0])
        self.assertIn("bot:project", self.calls.call_args.args[0])

    def test_intervening_review_preserves_unconsumed_reminder(self):
        self.rows.append(post(REPLY, 3, ROOT))
        self.invoke("tick", self.key)
        token = self.invoke("review", self.key)["token"]
        deadline = self.now + 360
        self.invoke("resolve", self.key, token, "--recheck-at", client.timestamp(deadline * 1000))
        self.now += 300
        self.rows.append(post(OTHER, 4, ROOT))
        self.invoke("tick", self.key)
        batch = self.invoke("review", self.key)
        self.assertEqual(batch["changed"], [OTHER])
        self.now = deadline + 1
        self.invoke("resolve", self.key, batch["token"])
        self.invoke("tick", self.key)
        due = self.invoke("review", self.key)
        self.assertEqual(due["recheck_at"], deadline)
        self.assertEqual(due["changed"], [])
        self.invoke("resolve", self.key, due["token"])
        self.invoke("tick", self.key)
        self.assertTrue(self.invoke("review", self.key)["idle"])

    def test_deadline_between_regular_polls_preserves_the_next_poll(self):
        self.invoke(*self.options, "--interval", "30")
        self.rows.append(post(REPLY, 3, ROOT))
        self.invoke("tick", self.key)
        batch = self.invoke("review", self.key)
        deadline = self.now + 600
        self.invoke("resolve", self.key, batch["token"], "--recheck-at", client.timestamp(deadline * 1000))
        self.now = deadline - 60
        self.invoke("tick", self.key)
        self.assertEqual(self.invoke("review", self.key), {"idle": True})
        self.now = deadline
        self.invoke("tick", self.key)
        due = self.invoke("review", self.key)
        self.assertEqual(due["recheck_at"], deadline)
        self.invoke("resolve", self.key, due["token"])
        self.now += 1200
        self.rows.append(post(OTHER, 4, ROOT))
        self.invoke("tick", self.key)
        self.assertEqual(self.invoke("review", self.key)["changed"], [OTHER])

    def test_site_change_records_problem_until_original_site_returns(self):
        with patch.object(self.client, "thread", side_effect=client.SiteMismatch("другой сервер")) as read:
            self.invoke("tick", self.key)
            self.assertIn("другой сервер", self.invoke("watch", "list")[0]["source_problem"])
            self.now += 60
            self.invoke("tick", self.key)
            read.assert_called_once()
        self.now += 240
        self.invoke("tick", self.key)
        self.assertNotIn("source_problem", self.invoke("watch", "list")[0])

    def test_history_survives_unwatch_and_read_is_scoped_to_chat(self):
        self.invoke(*self.options, "--draft")
        self.rows.append(post(REPLY, 3, ROOT))
        self.invoke("tick", self.key)
        token = self.invoke("review", self.key)["token"]
        summary = Path(self.folder.name) / "summary"
        summary.write_text("Есть вопрос про кэш.")
        draft = Path(self.folder.name) / "draft"
        draft.write_text("Уточню.")
        self.invoke("resolve", self.key, token, "--message-file", str(summary), "--draft-file", str(draft),
                    "--headline", "Кэш", "--post-id", REPLY, "--status", "answer")
        feed = self.invoke("inbox", "--chat", "target")
        self.assertEqual(feed["unread"], 1)
        item = feed["latest"]
        self.assertEqual((item["headline"], item["url"], item["opened"]), ("Кэш", URL + REPLY, 0))
        with self.assertRaises(ValueError):
            self.invoke("open-summary", str(item["id"]), "--chat", "other")
        self.invoke("check", self.key)
        watch = self.invoke("watch", "list")[0]
        self.assertEqual(watch["latest_summary"], {"id": item["id"], "created": item["created"], "opened": False, "has_draft": True})
        self.assertTrue(watch["last_review_notified"])
        self.assertTrue(watch["last_check_quiet"])
        self.invoke("unwatch", self.key)
        recreated = self.invoke(*self.options)
        self.assertNotEqual(recreated["id"], self.key)
        self.assertNotIn("latest_summary", self.invoke("watch", "list")[0])
        opened = self.invoke("open-summary", str(item["id"]), "--chat", "target")
        self.assertEqual((opened["draft"], opened["body"]), ("Уточню.", "Есть вопрос про кэш."))
        feed = self.invoke("inbox", "--chat", "target")
        self.assertEqual((feed["latest"], feed["unread"], feed["rows"][0]["opened"]), (None, 0, 1))

    def test_two_shared_subscriptions_use_one_child_and_retry_parent_notice(self):
        self.invoke(*self.options, "--destination", "shared")
        text = Path(self.folder.name) / "summary"
        text.write_text("QA")
        self.rows.append(post(REPLY, 3, ROOT))
        self.invoke("tick", self.key)
        token = self.invoke("review", self.key)["token"]
        self.calls.reset_mock()
        self.calls.side_effect = [subprocess.CompletedProcess([], 0, '{"id":"child"}'),
                                  subprocess.CalledProcessError(1, "tell")]
        self.invoke("resolve", self.key, token, "--message-file", str(text), "--status", "answer")
        self.assertEqual(self.calls.call_count, 2)
        spawn = self.calls.call_args_list[0].args[0]
        self.assertEqual(self.calls.call_args.args[0][:4], ["bb", "thread", "tell", "target"])
        self.assertEqual(spawn[spawn.index("--parent-thread") + 1], "target")
        self.calls.side_effect = subprocess.CalledProcessError(1, "tell")
        self.invoke("tick", self.key)
        self.calls.side_effect = None
        self.invoke("tick", self.key)
        self.assertIn("@thread:child", self.calls.call_args.args[1])
        self.client.thread.side_effect = lambda url: ("team", OTHER, [post(OTHER, 1)] + self.rows)
        other = self.options.copy()
        other[1] = URL + OTHER
        key = self.invoke(*other, "--destination", "shared")["id"]
        self.rows.append(post("f"*26, 4, OTHER))
        self.invoke("tick", key)
        token = self.invoke("review", key)["token"]
        self.calls.reset_mock()
        self.calls.side_effect = [subprocess.CompletedProcess([], 0, '[{"id":"child"}]'), None]
        self.invoke("resolve", key, token, "--message-file", str(text))
        self.assertEqual(self.calls.call_args.args[0][:4], ["bb", "thread", "tell", "child"])
        self.assertEqual(self.invoke("inbox", "--chat", "target")["unread"], 2)

    def test_source_link_remains_blocked_until_identity_is_verified(self):
        for failure, blocked in [(client.ApiError(503, "posts"), False), (client.SiteMismatch("Другой сервер"), True),
                                 (client.ApiError(500, "posts"), True)]:
            self.client.thread.side_effect = failure
            self.invoke("check", self.key)
            self.assertEqual(self.invoke("watch", "list")[0]["source_link_blocked"], blocked)
        self.client.thread.side_effect = lambda _: ("team", ROOT, self.rows)
        self.invoke("check", self.key)
        self.assertNotIn("source_link_blocked", self.invoke("watch", "list")[0])
        self.client.thread.side_effect = client.AuthError("session expired")
        self.invoke("check", self.key)
        self.assertFalse(self.invoke("watch", "list")[0]["source_link_blocked"])

    def test_inaccessible_source_preserves_cadence_and_catches_up(self):
        for status in (403, 404):
            with self.subTest(status=status):
                self.client.thread.side_effect = client.ApiError(status, "posts/test")
                self.invoke("tick", self.key)
                self.assertIn(str(status), self.invoke("watch", "list")[0]["source_problem"])
                self.client.thread.reset_mock()
                self.now += 60
                self.invoke("tick", self.key)
                self.client.thread.assert_not_called()
                self.now += 240
        self.rows.append(post(REPLY, 3, ROOT))
        self.client.thread.side_effect = lambda _: ("team", ROOT, self.rows)
        self.invoke("tick", self.key)
        self.assertEqual(self.invoke("review", self.key)["changed"], [REPLY])
        self.assertNotIn("source_problem", self.invoke("watch", "list")[0])

    def test_two_questions_in_one_thread_read_then_close_only_one(self):
        self.invoke(*self.options, "--draft")
        self.rows.extend([post(REPLY, 2, ROOT), post(OTHER, 3, ROOT)])
        self.assertEqual(self.invoke("check", self.key)["outcome"], "reviewing")
        self.assertEqual(self.invoke("check", self.key)["outcome"], "busy")
        token = self.invoke("review", self.key)["token"]
        cards = Path(self.folder.name) / "cards.json"
        cards.write_text(json.dumps([dict(post_id=k, status="answer", headline=k, body="Нужен ответ", draft="Да")
                                     for k in (REPLY, OTHER)]))
        self.invoke("resolve", self.key, token, "--awaiting", REPLY, "--awaiting", OTHER, "--cards-file", str(cards))
        first, second = self.invoke("board")["answer"]["rows"]
        self.invoke("read-card", str(first["id"]), str(first["revision"]))
        self.assertTrue(self.invoke("board")["answer"]["rows"][0]["opened"])
        self.assertEqual(self.invoke("check", self.key)["outcome"], "quiet")
        confirmation = "f"*26
        self.rows.append(post(confirmation, 4, ROOT))
        self.invoke("check", self.key)
        token = self.invoke("review", self.key)["token"]
        text = Path(self.folder.name) / "reply"
        text.write_text("Решено")
        self.invoke("resolve", self.key, token, "--answered", second["url"].split("/")[-1], "--status", "resolved",
                    "--post-id", confirmation, "--message-file", str(text))
        board = self.invoke("board")
        self.assertEqual([c["id"] for c in board["resolved"]["rows"]], [second["id"]])
        self.invoke("read-card", str(second["id"]), str(second["revision"]))
        self.assertFalse(self.invoke("board")["resolved"]["rows"][0]["opened"])
        self.assertEqual(board["answer"]["rows"][0]["id"], first["id"])
        self.assertTrue(board["answer"]["rows"][0]["opened"])
        self.assertTrue(self.invoke("inbox", "--chat", "target")["rows"])

    def test_second_watch_preserves_personal_priority_and_requested_draft(self):
        self.invoke(*self.options, "--draft")
        options = self.options.copy()
        options[options.index("target")] = "other-chat"
        observer = self.invoke(*options)["id"]
        self.rows.append(post(REPLY, 2, ROOT))
        path = Path(self.folder.name) / "cards"
        for key, status, flags in ((self.key, "answer", ["--awaiting", REPLY]), (observer, "attention", [])):
            path.write_text(json.dumps([dict(post_id=REPLY, status=status, headline="Дата", body="Уточнить", draft="Завтра")]))
            self.invoke("check", key)
            review = self.invoke("review", key)
            self.invoke("resolve", key, review["token"], "--cards-file", str(path), *flags)
            row = self.invoke("board")["answer"]["rows"][0]
            self.assertEqual(row["draft"], "Завтра")
            self.assertEqual(self.invoke("board", "--chat", "missing")["answer"]["total"], 0)
            own_row = self.invoke("board", "--chat", "target")["answer"]["rows"][0]
            self.assertEqual((own_row["chat"], own_row["draft"]), ("target", "Завтра"))
            if key == self.key:
                self.invoke("read-card", str(row["id"]), str(row["revision"]))
            else:
                self.assertTrue(row["opened"])

        # While both watches are active, the observer's scoped board sees its own
        # attention status without leaking the other watch's answer status or draft.
        observer_scoped = self.invoke("board", "--chat", "other-chat")
        self.assertEqual(observer_scoped["answer"], {"total": 0, "rows": []})
        obs_row = observer_scoped["attention"]["rows"][0]
        self.assertEqual((obs_row["chat"], obs_row["draft"], obs_row["opened"]), ("other-chat", "", True))

        # A shared post stays actionable while the other source is active, reverting
        # to that active source's own status and without the paused watch's draft.
        self.calls.return_value.stdout = json.dumps([dict(name="mm-watch-" + self.key, id="job")])
        self.invoke("enable", self.key)
        self.invoke("pause", self.key)
        paused_board = self.invoke("board")
        self.assertEqual(paused_board["answer"], {"total": 0, "rows": []})
        shared = paused_board["attention"]["rows"][0]
        self.assertEqual((shared["chat"], shared["draft"], shared["opened"]), ("other-chat", "", True))

        self.invoke("resume", self.key)
        self.invoke("edit", self.key, "--interval", "5", "--rule", "QA", "--draft",
                    "--until", client.timestamp((self.now + 10) * 1000))
        self.now += 10  # Deadline passed; the scheduler has not marked this source ended yet.
        expired_board = self.invoke("board")
        self.assertEqual(expired_board["answer"], {"total": 0, "rows": []})
        shared = expired_board["attention"]["rows"][0]
        self.assertEqual((shared["chat"], shared["draft"]), ("other-chat", ""))
        self.invoke("unwatch", observer)
        self.assertEqual(self.invoke("board")["attention"], {"total": 0, "rows": []})

    def test_legacy_thread_closes_without_chat_notification(self):
        with closing(watches.connect()) as db, db:
            data = json.loads(db.execute("SELECT data FROM watches WHERE id=?", (self.key,)).fetchone()[0])
            data["status"] = "answer"
            watches.save(db, self.key, data)
            db.execute("DROP TABLE board_sources")
            db.execute("DROP TABLE board_cards")
        row = self.invoke("board")["answer"]["rows"][0]
        self.rows.append(post(REPLY, 2, ROOT))
        self.invoke("check", self.key)
        token = self.invoke("review", self.key)["token"]
        self.invoke("resolve", self.key, token, "--status", "resolved")
        self.assertEqual(self.invoke("board")["resolved"]["rows"][0]["id"], row["id"])

    def test_overlapping_subscriptions_share_one_read_state_and_survive_removal(self):
        options = self.options.copy()
        options[options.index("target")] = "other-chat"
        second = self.invoke(*options)["id"]
        self.rows.append(post(REPLY, 2, ROOT))
        cards = Path(self.folder.name) / "cards"
        cards.write_text(json.dumps([dict(post_id=REPLY, status="attention", headline="Проверить", body="Кэш")]))
        for key in (self.key, second):
            self.invoke("check", key)
            token = self.invoke("review", key)["token"]
            self.invoke("resolve", key, token, "--cards-file", str(cards))
        rows = self.invoke("board")["attention"]["rows"]
        self.assertEqual(len(rows), 1)
        self.invoke("read-card", str(rows[0]["id"]), str(rows[0]["revision"]))
        self.invoke("unwatch", self.key)
        row = self.invoke("board")["attention"]["rows"][0]
        self.assertTrue(row["opened"])
        self.assertEqual(row["chat"], "other-chat")
        self.rows = [post(ROOT, 1), post(OTHER, 4, ROOT)]
        self.invoke("check", second)
        review = self.invoke("review", second)
        self.assertIn(REPLY, review["board_items"])
        cards.write_text(json.dumps([dict(post_id=REPLY, status="resolved", headline="Готово", body="Проверено")]))
        self.invoke("resolve", second, review["token"], "--cards-file", str(cards))
        self.assertEqual(self.invoke("board")["resolved"]["rows"][0]["id"], row["id"])

    def test_new_watch_retries_setup_without_replacing_existing_settings(self):
        with self.assertRaisesRegex(ValueError, "уже подключён"):
            self.invoke(*self.options, "--new", "--interval", "40")
        second = self.options.copy()
        second[second.index("target")] = "other-chat"
        watch = self.invoke(*second, "--new")
        self.assertEqual(self.invoke(*second, "--new")["id"], watch["id"])
        with self.assertRaisesRegex(ValueError, "другими условиями"):
            self.invoke(*second, "--new", "--interval", "40")
        name = "mm-watch-" + watch["id"]
        self.calls.side_effect = [subprocess.CompletedProcess([], 0, "[]"), None,
                                 subprocess.CompletedProcess([], 0, json.dumps([dict(id="new-auto", name=name)]))]
        self.assertEqual(self.invoke("enable", watch["id"])["schedule"], "new-auto")
        with self.assertRaisesRegex(ValueError, "уже подключён"):
            self.invoke(*second, "--new")
        self.assertTrue(all(row["interval"] == 5 for row in self.invoke("watch", "list")))

    def test_unwatch_recovers_schedule_after_interrupted_enable(self):
        empty = subprocess.CompletedProcess([], 0, "[]")
        self.calls.side_effect = [empty, None, subprocess.CalledProcessError(1, "list")]
        with self.assertRaises(subprocess.CalledProcessError):
            self.invoke("enable", self.key)
        self.assertIsNone(self.invoke("watch", "list")[0]["schedule"])
        schedules = [{"name": "other", "id": "keep"}, {"name": "mm-watch-" + self.key, "id": "auto"}]
        self.calls.side_effect = [subprocess.CompletedProcess([], 0, json.dumps(schedules)), None]
        self.assertEqual(self.invoke("unwatch", self.key)["removed_schedule"], "auto")
        self.assertEqual(self.calls.call_args.args[0], ["bb", "automation", "delete", "auto", "--project", "project", "--yes"])

    def test_shared_answer_reaches_parent_before_expiry(self):
        self.invoke(*self.options, "--destination", "shared", "--until", client.timestamp((self.now + 30) * 1000))
        self.rows.append(post(REPLY, 3, ROOT))
        self.invoke("tick", self.key)
        token = self.invoke("review", self.key)["token"]
        message = Path(self.folder.name) / "summary"
        message.write_text("QA")
        self.calls.reset_mock()
        self.calls.side_effect = [subprocess.CompletedProcess([], 0, '{"id":"child"}'), None]
        self.invoke("resolve", self.key, token, "--message-file", str(message), "--status", "answer")
        self.assertIn("@thread:child", self.calls.call_args.args[1])
        self.now += 60
        self.invoke("tick", self.key)
        self.assertEqual(self.calls.call_count, 2)

    def test_unwatch_reconciles_failed_native_deletion(self):
        self.calls.side_effect = [
            subprocess.CompletedProcess([], 0, json.dumps([{"id":"auto", "name":"mm-watch-" + self.key}])),
            None,
        ]
        self.invoke("enable", self.key)
        failed = subprocess.CalledProcessError(1, "delete")
        self.calls.side_effect = [failed, subprocess.CompletedProcess([], 0, '[{"id":"auto"}]')]
        with self.assertRaises(subprocess.CalledProcessError):
            self.invoke("unwatch", self.key)
        self.assertEqual(len(self.invoke("watch", "list")), 1)
        self.calls.side_effect = [failed, subprocess.CompletedProcess([], 0, "[]")]
        self.invoke("unwatch", self.key)
        self.assertEqual(self.invoke("watch", "list"), [])

    def test_blank_rule_is_rejected_before_accessing_mattermost(self):
        self.client.thread.reset_mock()
        with self.assertRaisesRegex(ValueError, "rule"):
            self.invoke(*self.options, "--rule", "   ")
        self.client.thread.assert_not_called()
        self.assertEqual(self.invoke("watch", "list")[0]["rule"], "wait for QA")

    def test_old_worker_cannot_deliver_after_settings_change(self):
        self.rows.append(post(REPLY, 3, ROOT))
        self.invoke("tick", self.key)
        batch = self.invoke("review", self.key)
        self.invoke(*self.options, "--rule", "new rule")
        with self.assertRaises(ValueError):
            self.invoke("resolve", self.key, batch["token"])

    def test_legacy_board_sources_migration_isolates_draft_and_keeps_read_state(self):
        options = self.options.copy()
        options[options.index("target")] = "other-chat"
        observer = self.invoke(*options)["id"]
        self.invoke("edit", self.key, "--interval", "5", "--rule", "QA", "--draft")
        url = f"https://mm.example/team/pl/{ROOT}"
        with closing(watches.connect()) as db, db:
            db.execute("DROP TABLE board_sources")
            db.execute("DROP TABLE board_cards")
            db.execute("""CREATE TABLE board_cards (
                id INTEGER PRIMARY KEY AUTOINCREMENT, url TEXT NOT NULL UNIQUE, post TEXT NOT NULL,
                status TEXT NOT NULL, headline TEXT NOT NULL, body TEXT NOT NULL,
                draft TEXT NOT NULL, author TEXT NOT NULL, updated INTEGER NOT NULL,
                opened INTEGER NOT NULL DEFAULT 0, revision INTEGER NOT NULL DEFAULT 1)""")
            db.execute("CREATE TABLE board_sources (watch TEXT NOT NULL, card INTEGER NOT NULL, PRIMARY KEY(watch,card))")
            db.execute("""INSERT INTO board_cards(id,url,post,status,headline,body,draft,author,updated,opened)
                VALUES(42,?,?,'answer','Нужен ответ','Детали','Личный черновик','alice',100,1)""",
                (url, ROOT))
            db.execute("INSERT INTO board_sources(watch,card) VALUES(?,42),(?,42)", (self.key, observer))
            # Confirm self.key as the owner via summaries; observer has no confirmed summary.
            cur = db.execute("""INSERT INTO summaries(chat,source,headline,body,draft,url,status,created,platform)
                VALUES('target','src','Нужен ответ','Детали','Личный черновик',?,'answer',100,'bb')""", (url,))
            db.execute("INSERT INTO summary_sources(summary,watch) VALUES(?,?)", (cur.lastrowid, self.key))
        target_row = self.invoke("board", "--chat", "target")["answer"]["rows"][0]
        observer_row = self.invoke("board", "--chat", "other-chat")["answer"]["rows"][0]
        self.assertEqual((target_row["id"], target_row["draft"], target_row["opened"]), (42, "Личный черновик", True))
        self.assertEqual((observer_row["id"], observer_row["headline"], observer_row["draft"], observer_row["opened"]), (42, "", "", True))

    def test_scheduler_cli_calls_do_not_hold_sqlite_write_lock(self):
        import sqlite3
        db_path = Path(os.environ["MM_STATE_DIR"]) / "watches.sqlite3"
        writes_during_cli = []

        def fake_cli(args, stdin=None, **_kwargs):
            # Another connection must be able to acquire BEGIN IMMEDIATE while CLI runs.
            probe = sqlite3.connect(db_path, timeout=0.1)
            try:
                probe.execute("BEGIN IMMEDIATE")
                probe.execute("SELECT 1")
                probe.commit()
                writes_during_cli.append(args[1:3])
            finally:
                probe.close()
            if "list" in args:
                return subprocess.CompletedProcess(args, 0, json.dumps([dict(name="mm-watch-" + self.key, id="job")]))
            return subprocess.CompletedProcess(args, 0, "[]")

        self.calls.side_effect = fake_cli
        self.invoke("enable", self.key)
        self.invoke("pause", self.key)
        self.invoke("resume", self.key)
        self.invoke("unwatch", self.key)
        self.assertGreaterEqual(len(writes_during_cli), 4)

    def test_legacy_board_migration_does_not_leak_shared_draft_when_two_watches_enable_draft(self):
        options = self.options.copy()
        options[options.index("target")] = "other-chat"
        observer = self.invoke(*options)["id"]
        self.invoke("edit", self.key, "--interval", "5", "--rule", "QA", "--draft")
        self.invoke("edit", observer, "--interval", "5", "--rule", "QA", "--draft")
        with closing(watches.connect()) as db, db:
            db.execute("DROP TABLE board_sources")
            db.execute("DROP TABLE board_cards")
            db.execute("""CREATE TABLE board_cards (
                id INTEGER PRIMARY KEY AUTOINCREMENT, url TEXT NOT NULL UNIQUE, post TEXT NOT NULL,
                status TEXT NOT NULL, headline TEXT NOT NULL, body TEXT NOT NULL,
                draft TEXT NOT NULL, author TEXT NOT NULL, updated INTEGER NOT NULL,
                opened INTEGER NOT NULL DEFAULT 0, revision INTEGER NOT NULL DEFAULT 1)""")
            db.execute("CREATE TABLE board_sources (watch TEXT NOT NULL, card INTEGER NOT NULL, PRIMARY KEY(watch,card))")
            db.execute("""INSERT INTO board_cards(id,url,post,status,headline,body,draft,author,updated,opened)
                VALUES(43,?,?,'answer','Секрет A','Текст A','Черновик A','alice',100,1)""",
                (f"https://mm.example/team/pl/{ROOT}", ROOT))
            db.execute("INSERT INTO board_sources(watch,card) VALUES(?,43),(?,43)", (self.key, observer))
        for chat in ("target", "other-chat"):
            row = self.invoke("board", "--chat", chat)["answer"]["rows"][0]
            self.assertEqual((row["id"], row["headline"], row["body"], row["draft"], row["opened"]), (43, "", "", "", True))

    def test_paused_answer_source_does_not_block_unread_reset_for_active_attention(self):
        options = self.options.copy()
        options[options.index("target")] = "other-chat"
        observer = self.invoke(*options)["id"]
        self.rows.append(post(REPLY, 2, ROOT))
        self.invoke("check", self.key)
        token_a = self.invoke("review", self.key)["token"]
        msg_a = Path(self.folder.name) / "a.txt"
        msg_a.write_text("Вопрос A")
        self.invoke("resolve", self.key, token_a, "--status", "answer", "--message-file", str(msg_a))
        self.invoke("check", observer)
        token_b = self.invoke("review", observer)["token"]
        msg_b = Path(self.folder.name) / "b.txt"
        msg_b.write_text("Обновление B1")
        self.invoke("resolve", observer, token_b, "--status", "attention", "--message-file", str(msg_b))
        self.calls.return_value.stdout = json.dumps([dict(name="mm-watch-" + self.key, id="job")])
        self.invoke("enable", self.key)
        self.invoke("pause", self.key)
        before = self.invoke("board")["attention"]["rows"][0]
        self.invoke("read-card", str(before["id"]), str(before["revision"]))
        self.assertTrue(self.invoke("board")["attention"]["rows"][0]["opened"])

        self.rows.append(post("p3", 3, ROOT))
        self.invoke("check", observer)
        token_b2 = self.invoke("review", observer)["token"]
        msg_b.write_text("Обновление B2")
        self.invoke("resolve", observer, token_b2, "--status", "attention", "--message-file", str(msg_b))
        after = self.invoke("board")["attention"]["rows"][0]
        self.assertFalse(after["opened"])
        self.assertGreater(after["revision"], before["revision"])

    def test_resolve_releases_sqlite_write_lock_during_delivery_and_deduplicates_pending_push(self):
        import sqlite3
        db_path = Path(os.environ["MM_STATE_DIR"]) / "watches.sqlite3"
        self.rows.append(post(REPLY, 2, ROOT))
        self.invoke("tick", self.key)
        token = self.invoke("review", self.key)["token"]
        msg = Path(self.folder.name) / "resolve_msg.txt"
        msg.write_text("Важная сводка")
        probed = []

        def fake_cli(args, stdin=None, **_kwargs):
            probe = sqlite3.connect(db_path, timeout=0.1)
            try:
                probe.execute("BEGIN IMMEDIATE")
                probe.execute("SELECT 1")
                probe.commit()
                probed.append(args[1:3])
            finally:
                probe.close()
            return subprocess.CompletedProcess(args, 0, "[]")

        self.calls.side_effect = fake_cli
        self.invoke("resolve", self.key, token, "--status", "attention", "--message-file", str(msg), "--push")
        self.assertIn(["thread", "tell"], probed)
        self.assertIn(["push-notifications", "send"], probed)
        self.assertEqual(sum(1 for item in probed if item == ["push-notifications", "send"]), 1)
        # Subsequent tick must not re-send already delivered push.
        self.invoke("tick", self.key)
        self.assertEqual(sum(1 for item in probed if item == ["push-notifications", "send"]), 1)

    def test_updating_attention_in_chat_b_does_not_mark_unchanged_answer_in_chat_a_unread(self):
        options = self.options.copy()
        options[options.index("target")] = "other-chat"
        observer = self.invoke(*options)["id"]
        self.rows.append(post(REPLY, 2, ROOT))
        self.invoke("check", self.key)
        token_a = self.invoke("review", self.key)["token"]
        msg_a = Path(self.folder.name) / "a2.txt"
        msg_a.write_text("Вопрос A")
        self.invoke("resolve", self.key, token_a, "--status", "answer", "--message-file", str(msg_a))
        self.invoke("check", observer)
        token_b = self.invoke("review", observer)["token"]
        msg_b = Path(self.folder.name) / "b2.txt"
        msg_b.write_text("Внимание B1")
        self.invoke("resolve", observer, token_b, "--status", "attention", "--message-file", str(msg_b))
        row_a = self.invoke("board", "--chat", "target")["answer"]["rows"][0]
        row_b = self.invoke("board", "--chat", "other-chat")["attention"]["rows"][0]
        self.invoke("read-card", str(row_a["id"]), str(row_a["revision"]))
        self.invoke("read-card", str(row_b["id"]), str(row_b["revision"]))
        self.assertTrue(self.invoke("board", "--chat", "target")["answer"]["rows"][0]["opened"])
        self.assertTrue(self.invoke("board", "--chat", "other-chat")["attention"]["rows"][0]["opened"])

        self.rows.append(post("p4", 3, ROOT))
        self.invoke("check", observer)
        token_b2 = self.invoke("review", observer)["token"]
        msg_b.write_text("Внимание B2")
        self.invoke("resolve", observer, token_b2, "--status", "attention", "--message-file", str(msg_b))
        after_a = self.invoke("board", "--chat", "target")["answer"]["rows"][0]
        after_b = self.invoke("board", "--chat", "other-chat")["attention"]["rows"][0]
        self.assertTrue(after_a["opened"])
        self.assertFalse(after_b["opened"])
        self.assertGreater(after_b["revision"], row_b["revision"])

    def test_single_remaining_source_without_summary_does_not_inherit_legacy_draft(self):
        self.invoke("edit", self.key, "--interval", "5", "--rule", "QA", "--draft")
        url = f"https://mm.example/team/pl/{ROOT}"
        with closing(watches.connect()) as db, db:
            db.execute("DROP TABLE board_sources")
            db.execute("DROP TABLE board_cards")
            db.execute("""CREATE TABLE board_cards (
                id INTEGER PRIMARY KEY AUTOINCREMENT, url TEXT NOT NULL UNIQUE, post TEXT NOT NULL,
                status TEXT NOT NULL, headline TEXT NOT NULL, body TEXT NOT NULL,
                draft TEXT NOT NULL, author TEXT NOT NULL, updated INTEGER NOT NULL,
                opened INTEGER NOT NULL DEFAULT 0, revision INTEGER NOT NULL DEFAULT 1)""")
            db.execute("CREATE TABLE board_sources (watch TEXT NOT NULL, card INTEGER NOT NULL, PRIMARY KEY(watch,card))")
            db.execute("""INSERT INTO board_cards(id,url,post,status,headline,body,draft,author,updated,opened)
                VALUES(44,?,?,'answer','Чужой заголовок','Чужой текст','Чужой черновик','alice',100,1)""",
                (url, ROOT))
            db.execute("INSERT INTO board_sources(watch,card) VALUES(?,44)", (self.key,))
        row = self.invoke("board", "--chat", "target")["answer"]["rows"][0]
        self.assertEqual((row["id"], row["headline"], row["body"], row["draft"], row["opened"]), (44, "", "", "", True))


if __name__ == "__main__":
    unittest.main()
