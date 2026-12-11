"""qa_log: warnings reach DSF's console as warnings, through the real dsf-python enums."""

import logging
import threading

import qa_log


class Cmd:
    def __init__(self, refuse=False):
        self.messages = []
        self.refuse = refuse

    def write_message(self, *args):
        if self.refuse:
            raise ConnectionError("DSF is gone")
        self.messages.append(args)


def test_pending_warnings_go_to_dsf_as_warnings():
    handler = qa_log.DeferredWarnings()
    handler.setFormatter(logging.Formatter("%(message)s"))
    handler.handle(logging.makeLogRecord({"msg": "spool low", "levelno": logging.WARNING, "levelname": "WARNING"}))
    cmd = Cmd()
    handler.send_to(cmd, threading.Lock())
    (message_type, text, output, log_level), = cmd.messages
    # MessageType.Warning = 1 and LogLevel.Warn = "warn"; WARNING and WARN in dsf-python 3.7.0.post1
    assert (message_type.value, text, output, log_level.value) == (1, "[QualityAssurance]: spool low", True, "warn")
    assert handler.pending == []


def test_a_refused_warning_falls_back_to_stderr(capsys):
    handler = qa_log.DeferredWarnings()
    handler.pending.append("spool low")
    handler.send_to(Cmd(refuse=True))
    assert capsys.readouterr().err == "spool low\n"
    assert handler.pending == []
