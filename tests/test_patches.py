"""The dsf-python patches, run against the real library: 3.7.0b1 as on the image, 3.7.0.post1 as a
new installation gets it (CI runs both)."""

import json
import warnings
from importlib.metadata import version

import pytest

import qa_patches

qa_patches.apply()

from dsf.object_model import ObjectModel  # noqa: E402

DSF_PYTHON = version("dsf-python")
# Patches 3.7.0.post1 no longer needs: it has the fix itself and the patch says so (2026-12-11)
FIXED_AFTER_B1 = {"board_state", "axis_letter", "missing_properties", "sensor_accelerometers",
                  "digit_property_names"}


def model_from(data):
    om = ObjectModel()
    om.update_from_json(json.loads(json.dumps(data)))
    return om


def test_all_patches_apply():
    expected = {name for name, _ in qa_patches.PATCHES}
    if DSF_PYTHON != "3.7.0b1":
        expected -= FIXED_AFTER_B1
    assert set(qa_patches.apply()) == expected


def test_rotating_magnet_keeps_agc_and_mm_per_rev():
    om = model_from({"sensors": {"filamentMonitors": [{
        "type": "rotatingMagnet", "status": "ok", "agc": 117, "avgPercentage": 97,
        "calibrated": {"mmPerRev": 27.8, "percentMin": 90, "percentMax": 105, "totalDistance": 800.2},
        "configured": {"mmPerRev": 28.8, "percentMin": 70, "percentMax": 150, "sampleDistance": 3},
    }]}})
    fm = om.sensors.filament_monitors[0]
    assert fm.agc == 117
    assert fm.calibrated.mm_per_rev == pytest.approx(27.8)
    assert fm.calibrated.total_distance == pytest.approx(800.2)
    assert fm.configured.mm_per_rev == pytest.approx(28.8)
    assert fm.avg_percentage == 97


def test_patch_updates_agc_and_clears_calibration():
    om = model_from({"sensors": {"filamentMonitors": [{
        "type": "rotatingMagnet", "agc": 100, "calibrated": {"mmPerRev": 27.0}}]}})
    om.update_from_json({"sensors": {"filamentMonitors": [{"agc": 120, "calibrated": None}]}})
    fm = om.sensors.filament_monitors[0]
    assert fm.agc == 120
    assert fm.calibrated is None


def test_sensor_accelerometers():
    """As on the CHX 350 (2026-09-27): the SZP's accelerometer at CAN address 60."""
    om = model_from({"sensors": {"accelerometers": [{"orientation": 25, "points": 0, "port": "60.i2c.lis",
                                                     "resolution": 14, "runs": 0, "samplingRate": 800}]}})
    acc = om.sensors.accelerometers[0]
    assert (acc.orientation, acc.points, acc.port, acc.resolution, acc.runs, acc.sampling_rate) == \
        (25, 0, "60.i2c.lis", 14, 0, 800)
    om.update_from_json({"sensors": {"accelerometers": [{"runs": 1, "points": 1000, "samplingRate": 798}]}})
    acc = om.sensors.accelerometers[0]
    assert (acc.runs, acc.points, acc.sampling_rate, acc.port) == (1, 1000, 798, "60.i2c.lis")
    om.update_from_json({"sensors": {"accelerometers": [None, {"port": "121.i2c.lis"}]}})
    assert om.sensors.accelerometers[0] is None
    assert om.sensors.accelerometers[1].port == "121.i2c.lis"
    assert len(model_from({}).sensors.accelerometers) == 0  # not shared between models


def test_pressure_advance_k0_k1_survive():
    # k_0/k_1, the names the deserializer looks for: 3.7.0.post1 declares them so, 3.7.0b1 gets an alias
    om = model_from({"move": {"extruders": [{"pressAdv": {"k0": 0.05, "k1": 0.01, "d": 0.02}}]}})
    pa = om.move.extruders[0].press_adv
    assert (pa.k_0, pa.k_1, pa.d) == pytest.approx((0.05, 0.01, 0.02))


def test_build_object_cancelled():
    om = model_from({"job": {"build": {"currentObject": 1, "m486Names": True,
                                       "objects": [{"name": "a", "cancelled": True}]}}})
    assert om.job.build.objects[0].cancelled is True
    assert om.job.build.m_486_names is True


def test_null_custom_info_does_not_drop_the_patch():
    om = model_from({"job": {"file": {"fileName": "0:/gcodes/a.gcode", "customInfo": {"x": "1"}}}})
    om.update_from_json({"job": {"file": {"customInfo": None, "numLayers": 5}}})
    assert om.job.file.num_layers == 5
    assert dict(om.job.file.custom_info) == {}


def test_whole_model_with_the_nulls_of_dsf_371():
    """DSF 3.7.1 sends these nulls (35d31a58f); get_object_model() reads the model with ObjectModel.from_json"""
    om = ObjectModel.from_json(json.loads(json.dumps({
        "state": {"powerFailScript": None, "status": "idle"},
        "job": {"file": {"fileName": None, "numLayers": 3}},
        "ledStrips": [None, {"board": 0, "pin": "led"}],
        "move": {"keepout": [{"active": True, "coords": [None, {"min": 10, "max": 20}]}]},
    })))
    assert om.state.power_fail_script is None
    assert om.state.status == "idle"
    assert om.job.file.file_name is None
    assert om.job.file.num_layers == 3
    assert om.led_strips[0] is None
    assert om.led_strips[1].pin == "led"
    assert om.move.keepout[0].coords[0] is None
    assert om.move.keepout[0].coords[1].max == 20


def test_power_fail_script_and_file_name_can_be_cleared():
    om = model_from({"state": {"powerFailScript": "M913 X0"}, "job": {"file": {"fileName": "0:/gcodes/a.gcode"}}})
    om.update_from_json({"state": {"powerFailScript": None, "upTime": 7}, "job": {"file": {"fileName": None, "numLayers": 5}}})
    assert om.state.power_fail_script is None
    assert om.state.up_time == 7
    assert om.job.file.file_name is None
    assert om.job.file.num_layers == 5


def test_mains_frequency():
    """heat.mainsFrequency of our firmware: a number, a whole number (DSF writes 50, not 50.0) or null"""
    om = ObjectModel.from_json({"heat": {"mainsFrequency": None, "coldExtrudeTemperature": 160}})
    assert om.heat.mains_frequency is None
    for value in (49.98, 50, None, 50.01):
        om.update_from_json({"heat": {"mainsFrequency": value}})
        assert om.heat.mains_frequency == value
    assert ObjectModel().heat.mains_frequency is None


def test_null_led_strip_and_keepout_coordinates_items():
    om = model_from({"ledStrips": [{"pin": "a"}, {"pin": "b"}], "move": {"keepout": [{"coords": [{"min": 1}, {"min": 2}]}]}})
    om.update_from_json({"ledStrips": [None, {"pin": "c"}], "move": {"keepout": [{"coords": [{"min": 3}, None]}]}})
    assert om.led_strips[0] is None
    assert om.led_strips[1].pin == "c"
    assert om.move.keepout[0].coords[0].min == 3
    assert om.move.keepout[0].coords[1] is None
    assert len(model_from({}).led_strips) == 0  # not shared between models


def test_unknown_enum_value_is_kept():
    # an expansion board: 3.7.0.post1 keeps `state` on ExpansionBoard only
    om = model_from({"sensors": {"endstops": [{"type": "somethingNew", "triggered": False}],
                                 "analog": [{"name": "x", "lastReading": 20}]},
                     "boards": [{}, {"state": "timedOut"}, {"state": "somethingNewer"}]})
    assert om.sensors.endstops[0].type == "somethingNew"
    assert om.sensors.analog[0].last_reading == 20
    assert om.boards[1].state == "timedOut"
    assert om.boards[2].state == "somethingNewer"


def test_motor_stall_encoder_is_a_real_member():
    from dsf.object_model.sensors.endstop_type import EndstopType

    member = EndstopType("motorStallEncoder")
    # MotorStallEncoder (added by QA to 3.7.0b1) or MOTOR_STALL_ENCODER (3.7.0.post1's own); never renamed
    assert member in list(EndstopType)
    assert member.name == ("MotorStallEncoder" if DSF_PYTHON == "3.7.0b1" else "MOTOR_STALL_ENCODER")


@pytest.mark.parametrize("module,cls,names,value", [
    ("dsf.http", "HttpResponseType", ("PLAIN_TEXT", "PlainText"), "plainText"),
    ("dsf.object_model", "MessageType", ("WARNING", "Warning"), 1),
    ("dsf.object_model", "LogLevel", ("WARN", "Warn"), "warn"),
    ("dsf.commands.code_channel", "CodeChannel", ("FILE2", "File2"), "File2"),
    # the one value that differs between the versions
    ("dsf.object_model", "HttpEndpointType", ("WEBSOCKET", "WebSocket"),
     "webSocket" if DSF_PYTHON == "3.7.0b1" else "WebSocket"),
])
def test_enum_member_finds_the_name_without_a_deprecation_warning(module, cls, names, value):
    import importlib

    enum_cls = getattr(importlib.import_module(module), cls)
    with warnings.catch_warnings():
        warnings.simplefilter("error")
        member = qa_patches.enum_member(enum_cls, *names)
    assert member.value == value
    assert member.name == (names[1] if DSF_PYTHON == "3.7.0b1" else names[0])
    with pytest.raises(AttributeError):
        qa_patches.enum_member(enum_cls, "NO_SUCH_MEMBER")


def test_axis_letter_null_byte():
    om = model_from({"move": {"axes": [{"letter": "\x00", "machinePosition": 1.0}]}})
    assert om.move.axes[0].machine_position == 1.0


@pytest.mark.parametrize("text,end", [
    ('{"a":1}', 7),
    ('{"a":"}"}rest', 9),
    ('{"a":"\\"}"}x', 11),
    ('{"a":{', -1),
    ('', -1),
])
def test_json_object_end(text, end):
    assert qa_patches.json_object_end(text) == end


def test_read_json_object_keeps_leftover():
    chunks = [b'{"id":"abc', b'def","version":12}{"next"', b""]
    json_string, leftover = qa_patches.read_json_object(lambda _n: chunks.pop(0))
    assert json.loads(json_string) == {"id": "abcdef", "version": 12}
    assert leftover == '{"next"'


def test_read_json_object_closed_connection():
    with pytest.raises(ConnectionError):
        qa_patches.read_json_object(lambda _n: b"")


def _connection(timeout=1):
    import socket

    from dsf.connections.base_connection import BaseConnection
    ours, theirs = socket.socketpair()
    conn = BaseConnection(timeout=timeout)
    conn.socket = ours
    ours.settimeout(timeout)
    return conn, theirs


def test_receive_json_braces_in_strings_and_split_characters():
    conn, dsf = _connection()
    message = '{"content":"Error: expected \'}\' in G1 {E","temp":"25 °C"}{"next":1}'.encode("utf-8")
    cut = message.index("°".encode("utf-8")) + 1          # inside the two bytes of °
    dsf.sendall(message[:cut])
    dsf.sendall(message[cut:])
    assert json.loads(conn.receive_json()) == {"content": "Error: expected '}' in G1 {E", "temp": "25 °C"}
    assert json.loads(conn.receive_json()) == {"next": 1}   # from the leftover, no further recv
    assert conn.has_data_available() is False


def test_receive_json_end_of_stream_and_timeout():
    import time

    conn, dsf = _connection(timeout=0.3)
    start = time.monotonic()
    with pytest.raises(TimeoutError):
        conn.receive_json()
    assert time.monotonic() - start < 1.5
    dsf.sendall(b'{"a":')
    dsf.close()
    with pytest.raises(ConnectionError):   # not an endless loop on b""
        conn.receive_json()


def test_endpoint_close_ends_its_thread(tmp_path):
    """With a client connected, the unpatched close() left the loop in epoll and the process hung at exit"""
    import socket
    import time

    from dsf.http import HttpEndpointUnixSocket
    from dsf.object_model import HttpEndpointType
    endpoints, clients = [], []
    for n in range(3):
        endpoints.append(HttpEndpointUnixSocket(HttpEndpointType.GET, "qa", f"t{n}", str(tmp_path / f"ep{n}.sock")))
    time.sleep(0.3)
    for n in range(3):
        client = socket.socket(socket.AF_UNIX)
        client.connect(str(tmp_path / f"ep{n}.sock"))
        clients.append(client)
    time.sleep(0.2)
    for endpoint in endpoints:
        endpoint.close()
    threads = [t for endpoint in endpoints for t in endpoint.executor._threads]
    deadline = time.monotonic() + 3
    while any(t.is_alive() for t in threads) and time.monotonic() < deadline:
        time.sleep(0.05)
    assert not any(t.is_alive() for t in threads)
    for client in clients:
        client.close()
