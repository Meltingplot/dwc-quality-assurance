"""qa-daemon.py main loop with fake DSF connections (the model itself is real dsf-python)."""

import importlib.util
import json
import os
import subprocess
import sys
import textwrap
import threading

import pytest

from conftest import BASE_MODEL, make_model

DAEMON = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "dsf", "qa-daemon.py")


@pytest.fixture
def daemon(data_dir):
    spec = importlib.util.spec_from_file_location("qa_daemon_under_test", DAEMON)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    module._shutdown.clear()
    module.InterceptConnection = FakeIntercept
    return module


class FakeIntercept:
    """The M240 interceptor: connected, never receives a code"""

    def __init__(self, *args, **kwargs):
        self.closed = threading.Event()
        self.socket = None

    def connect(self):
        pass

    def receive_code(self):
        self.closed.wait(5)
        raise ConnectionError("closed")

    def close(self):
        self.closed.set()


class FakeEndpoint:
    def __init__(self, path):
        self.path = path
        self.closed = False
        self.handler = None

    def set_endpoint_handler(self, handler):
        self.handler = handler

    def close(self):
        self.closed = True


class FakeCommand:
    instances = []

    def __init__(self, *args, **kwargs):
        self.plugin_data = {}
        self.endpoints = []
        self.messages = []
        FakeCommand.instances.append(self)

    def connect(self):
        pass

    def close(self):
        pass

    def add_http_endpoint(self, endpoint_type, namespace, path):
        endpoint = FakeEndpoint(path)
        self.endpoints.append(endpoint)
        return endpoint

    def set_plugin_data(self, plugin, key, value):
        self.plugin_data[key] = value

    def write_message(self, *args):
        self.messages.append(args)

    def resolve_path(self, path):
        class R:
            result = "/nonexistent" + path[2:]
        return R()

    def get_serialized_object_model(self):
        # DSF's raw answer (IPC/Connection.cs:698-703)
        return '{"success":true,"result":' + json.dumps(BASE_MODEL) + "}"


def fake_subscribe(patches, daemon, error=None):
    class FakeSubscribe:
        def __init__(self, *args, **kwargs):
            self.left = list(patches)

        def connect(self):
            pass

        def close(self):
            pass

        def get_object_model(self):
            return make_model()

        def get_object_model_patch(self):
            if error is not None:
                raise error
            if self.left:
                return json.dumps(self.left.pop(0))
            daemon._shutdown.set()
            raise TimeoutError()

    return FakeSubscribe


def test_main_records_a_job_and_publishes_status(daemon, data_dir, monkeypatch):
    FakeCommand.instances.clear()
    patches = [
        {"state": {"status": "processing"}, "job": {"duration": 0, "file": {"fileName": "0:/gcodes/a.gcode"}}},
        {"job": {"duration": 3, "layer": 1}},
    ]
    monkeypatch.setattr(daemon, "CommandConnection", FakeCommand)
    monkeypatch.setattr(daemon, "SubscribeConnection", fake_subscribe(patches, daemon))
    monkeypatch.setattr(daemon, "PLUGIN_DATA_INTERVAL_S", 0)
    daemon.main()
    cmd = FakeCommand.instances[0]
    assert "status" in [e.path for e in cmd.endpoints]
    assert all(e.closed for e in cmd.endpoints)
    assert cmd.plugin_data["status"] == "recording"
    assert cmd.plugin_data["currentJobId"]
    import qa_db
    con = qa_db.Readers(data_dir).get()
    assert con.execute("SELECT result FROM jobs").fetchone()[0] == "running"  # resumed on the next start
    assert con.execute("SELECT COUNT(*) FROM events WHERE type='job_start'").fetchone()[0] == 1
    assert set(cmd.plugin_data) <= set(daemon.PLUGIN_DATA_KEYS)
    # the object model journal: DSF's snapshot at the job start, then the patches as they came
    import qa_journal
    job_id = con.execute("SELECT id FROM jobs").fetchone()[0]
    state = qa_journal.state_at(qa_journal.job_dir(data_dir, job_id))
    assert state["snapshotAt"] is not None and state["value"]["job"]["layer"] == 1
    assert qa_journal.history(qa_journal.job_dir(data_dir, job_id), "job.duration")["points"][-1]["value"] == 3


def test_main_gives_up_after_repeated_errors(daemon, monkeypatch):
    monkeypatch.setattr(daemon, "CommandConnection", FakeCommand)
    monkeypatch.setattr(daemon, "SubscribeConnection", fake_subscribe([], daemon, error=ConnectionResetError("gone")))
    monkeypatch.setattr(daemon._shutdown, "wait", lambda _t=None: False)
    with pytest.raises(ConnectionResetError):
        daemon.main()


def test_sigterm_wakes_the_main_loop(daemon, monkeypatch):
    """The handler shuts the subscription socket down: the blocked read ends at once (patched receive_json
    raises ConnectionError on end of stream) instead of after the 3 s subscription timeout"""
    import socket

    ours, theirs = socket.socketpair()

    class BlockingSubscribe:
        def __init__(self, *args, **kwargs):
            self.socket = ours

        def connect(self):
            pass

        def close(self):
            pass

        def get_object_model(self):
            return make_model()

        def get_object_model_patch(self):
            daemon._signal_handler(15, None)          # SIGTERM arrives while QA waits for DSF
            if not self.socket.recv(4096):
                raise ConnectionError("DSF closed the connection")
            raise AssertionError("the socket should be shut down")

    monkeypatch.setattr(daemon, "CommandConnection", FakeCommand)
    monkeypatch.setattr(daemon, "SubscribeConnection", BlockingSubscribe)
    daemon.main()
    assert daemon._shutdown.is_set()
    theirs.close()


def test_connect_with_retry(daemon, monkeypatch):
    attempts = []

    class Flaky:
        def connect(self):
            attempts.append(1)
            if len(attempts) < 3:
                raise FileNotFoundError("no socket")

    monkeypatch.setattr(daemon._shutdown, "wait", lambda _t=None: False)
    assert daemon.connect_with_retry(Flaky(), "test", attempts=5, delay=0) is True
    assert len(attempts) == 3
    with pytest.raises(RuntimeError):
        daemon.connect_with_retry(type("Never", (), {"connect": lambda self: (_ for _ in ()).throw(OSError())})(),
                                  "test", attempts=2, delay=0)


def test_base_model_is_json_serialisable():
    json.dumps(BASE_MODEL)


# A fresh interpreter: SQLite reads SQLITE_TMPDIR once, when Python imports sqlite3, which this test process
# did long ago. The script loads the daemon before it touches sqlite3 itself.
SPILL_SCRIPT = textwrap.dedent("""
    import importlib.util, os, sys
    spec = importlib.util.spec_from_file_location("qa_daemon_under_test", sys.argv[1])
    spec.loader.exec_module(importlib.util.module_from_spec(spec))
    import sqlite3
    con = sqlite3.connect(os.path.join(sys.argv[2], "spill.db"))
    con.execute("CREATE TABLE t (x INTEGER, pad TEXT)")
    con.executemany("INSERT INTO t VALUES (?, ?)", ((-i, "x" * 10000) for i in range(400)))
    cursor = con.execute("SELECT * FROM t ORDER BY x")  # 4 MB, past the sorter's 2 MB in memory
    cursor.fetchone()  # sorted: the temporary file is open while the rows are read
    for fd in os.listdir("/proc/self/fd"):
        try:
            print(os.readlink(f"/proc/self/fd/{fd}"))
        except OSError:
            pass
""")


@pytest.mark.skipif(not os.path.isdir("/proc/self/fd"), reason="lists open files through /proc")
def test_sqlite_temporary_files_go_to_the_data_directory(tmp_path):
    """The CHX 350 image's AppArmor profile allows the data directory, not /var/tmp, which SQLite would
    take: "unable to open database file" for the spectra of a 32 h job (2026-12-07)."""
    data = tmp_path / "data"
    data.mkdir()
    env = {k: v for k, v in os.environ.items() if k not in ("SQLITE_TMPDIR", "TMPDIR")}
    env["QA_DATA_DIR"] = str(data)
    result = subprocess.run([sys.executable, "-c", SPILL_SCRIPT, DAEMON, str(tmp_path)], env=env,
                            capture_output=True, text=True, timeout=120)
    assert result.returncode == 0, result.stderr
    temporary = [line for line in result.stdout.splitlines() if "etilqs_" in line]
    assert temporary and all(line.startswith(f"{data}/etilqs_") for line in temporary), result.stdout
