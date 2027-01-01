# Quality Assurance — Developer Guide (DWC/DSF 3.7)

Plugin `QualityAssurance` records process parameters of every print job on the CHX 350 and
serves them over HTTP. It **records only**; judging, findings and reports belong to the later
Quality Control plugin. The design and every decision behind it: [PLAN.md](PLAN.md).
Neighbours whose conventions apply: `../dwc-vigil` (machine counters, its `CLAUDE.md` holds the
DWC/DSF lessons), `../DuetWebControl/src/plugins/CHX350` (operator UI + SBC backend).

## ⚠️ Rule 1: never guess an interface
Read the code or the wiki before writing against dsf-python, DSF, DWC or RRF:

| What | Where |
|---|---|
| dsf-python 3.7.0b1 (what the image runs) | `pip download dsf-python==3.7.0b1`, or git `Duet3D/dsf-python@3.7.0-beta.1` |
| dsf-python 3.7.0.post1 (what the unpinned `sbcPythonDependencies` installs anywhere else since 2026-10-08) | `pip download dsf-python==3.7.0.post1`, or git `Duet3D/dsf-python@3.7.0.post1` |
| DSF | `../DuetSoftwareFramework` (Meltingplot fork, v3.7-dev) |
| DWC | `../DuetWebControl` (Meltingplot fork, v3.7-dev; builder in `scripts/build-plugin*.js`) |
| RRF behaviour | Duet3D wiki `../wiki-content` first, RRF source (`Duet3D/RepRapFirmware@3.7-dev`, `Duet3D/CANlib`) second |

## ⚠️ Rule 2: every fact carries its source and date
A comment or note that states how DSF/DWC/RRF/dsf-python behaves names what it was verified
against and when, e.g. `(DuetSoftwareFramework v3.7-dev @ cd3ae65f, 2026-09-26)`. Upstream
`-dev` branches move; the date tells the next reader whether to re-check. QA is 3.7-only, so
no generation tags.

## Layout
```
plugin.json                 manifest (data keys = PLUGIN_DATA_KEYS in dsf/qa-daemon.py)
src/                        DWC 3.7 frontend, TypeScript + Vue 3.5 + Vuetify 4
  index.ts                  entry: registerPluginMessages, registerRoute, ensureBackendRunning
  host.ts                   HostAdapter on DWC's Pinia machine store — the only DWC seam
  core/                     framework-neutral (no store imports): backend, api, charts, …
  components/, i18n/
dsf/                        Python daemon (copied verbatim into the package, minus tests)
  qa-daemon.py              entry point: subscription loop, heartbeat, retention, plugin data
  qa_patches.py             dsf-python patches (§ Object model)
  qa_log.py                 errors → stderr, warnings → write_message
  qa_api.py                 HTTP endpoint registry, ApiContext, LiveHub (WebSocket fan-out)
  qa_settings.py            settings.json with defaults and validation
  qa_db.py                  SQLite: schema, writer thread, quarantine/restore, backup, retention
  qa_collector.py           jobs, ring buffer, blocks, events, layers (the main-thread logic)
  qa_channels.py            channel extraction, heater roles, positions
  qa_heaterload.py          heater load, same definition as the CHX UI banner
  qa_machine.py             MFM globals of chx350-config, context globals
  qa_context.py             job context snapshot, CRC32
  qa_summary.py             layer aggregates, job summary (time-weighted)
  qa_severity.py            event levels info/warning/error, worked out when read
  qa_slicer.py              CONFIG_BLOCK parser (copy from the CHX350 backend)
  qa_gcode.py               layer index (as job.layer counts), per-layer stats, toolpath
  qa_planner.py             RRF's look-ahead: planned top speed of every move (replay fusion view)
  qa_timelapse.py           snapshot per layer, AV1 encoding after the job (ffmpeg), frames
  qa_intercept.py           M240 "trigger camera": holds the code, photo at standstill, resolves
  qa_accel.py               M956 recordings, CSV, spectra (pure-Python FFT), references
  qa_calibration.py         mesh (G29), levelling (G32), scanning probe (M558.1/.2) per job
  qa_journal.py             object model journal: every DSF patch + snapshots per job, replay
tests/                      pytest (test_*.py, real dsf-python) + vitest (*.test.js)
scripts/                    ci-local.sh, verify-package.sh, version.js
docs/                       image.md (work order for the image build), …
```

## Object model access (dsf-python 3.7.0b1 and 3.7.0.post1)
Typed model: `get_object_model()` once, then per patch `json.loads(get_object_model_patch())`
→ `model.update_from_json(patch)`. Read with `getattr()` and snake_case names.
`dsf/qa_patches.py` fixes what the library gets wrong; `tests/test_patches.py` runs it against
the real library; CI runs every Python test against both versions. Verified 2026-09-26 against dsf-python
3.7.0b1 and DSF v3.7-dev @ cd3ae65f; 3.7.0.post1 compared 2026-12-11 (it fixes several of these itself, the
patch then returns False; `test_all_patches_apply` lists which):

| Problem | Patch |
|---|---|
| Greeting read with `recv(50)`, DSF 3.7 sends more | full JSON read in `_connect` (from Vigil/CHX350) |
| `"customInfo": null` → TypeError drops the whole patch | `_set_model_prop(None)` clears dict/collection (from Vigil) |
| Unknown enum values (`timedOut`, `motorStallEncoder`) abort the update | `_missing_` hook + safe `Board.state`/`Axis.letter` setters (from Vigil) |
| `camel_to_snake("k0") == "k_0"`: `pressAdv.k0/k1`, `build.m486Names/m486Numbers` never written (stay default) | alias property under the split name |
| `RotatingMagnetFilamentMonitor.agc`, `calibrated.mmPerRev`, `FilamentMonitor.filamentPresent` missing | added as `model_prop`s |
| `BuildObject.cancelled` spelled `canceled` | alias |
| `sensors.accelerometers` missing (DuetAPI moved it from `Board`, 524fdc4c), no `port`/`resolution`/`samplingRate` | collection of the library's `Accelerometer` + the three props (verified 2026-09-27) |
| `receive_json` counts braces inside strings, decodes each 4 KiB `recv` alone (split `°` → UnicodeDecodeError), spins on EOF | string-aware `json_object_end`, incremental UTF-8 decoder, `ConnectionError` on EOF (2026-09-28) |
| `HttpEndpointUnixSocket.close` calls `loop.stop()` from another thread: loops stay in epoll, Python joins them at exit → DSF SIGKILLs after 4 s | stop via `call_soon_threadsafe`; SIGTERM also shuts the subscription socket (2026-09-28, CHX 350: stop 126 ms) |
| 3.7.0.post1 renamed the enum members (`PlainText` → `PLAIN_TEXT`); the old names warn (`DeprecatedWarning`, a UserWarning: stderr, an error in DSF's console), 3.7.0b1 has only those; `HttpEndpointType.WebSocket` is "webSocket" in 3.7.0b1, "WebSocket" in 3.7.0.post1 | `qa_patches.enum_member(cls, "NEW", "Old")` reads `__members__` by name; tests fail on a `DeprecatedWarning` (conftest) |
| 3.7.0.post1 names `k_0`/`k_1`/`m_486_names` as the deserializer does; 3.7.0b1 `k0`/`k1` (alias above) | QA reads `k_0`/`k_1`, which both versions have |
| DSF 3.7.1 sends null for `state.powerFailScript` (no M911), `job.file.fileName`, `ledStrips` items and `move.keepout[].coords` items (DuetSoftwareFramework 35d31a58f): TypeError drops the whole `get_object_model()`, QA restarts every 2-4 s | declared nullable as DuetAPI declares them now (2026-12-11; 3.7.0b1 refuses three, 3.7.0.post1 all four) |
| `heat.mainsFrequency` of the Meltingplot forks (RepRapFirmware#135, DuetSoftwareFramework#346) is unknown to dsf-python and skipped | added as nullable float (2027-01-01) |

`messages[]` is read from the raw patch dict, not from the typed model (the typed collection
is overwritten index by index by every patch). DSF sends only new messages in a patch
(`ModelSubscription.cs`, MessageCollection).

## DSF facts QA relies on (DuetSoftwareFramework v3.7-dev @ cd3ae65f, 2026-09-26)
- A job runs while `job.duration is not None`; `job.file.fileName` keeps the last name after a
  job on DSF 3.7. The outcome flags `lastFileCancelled/Aborted` arrive **after** the job-end
  patch: wait for them to change, or 10 s (dwc-vigil `VigilTracker`, same DSF source).
  Detectors record nothing in that wait: DSF polls the live values (`job.duration` is live) before the
  keys that changed with them (`UpdateService.cs:282-330` @ 3ae80501), and RRF runs cancel.g after the
  print stopped (RRF 3.7-dev @ 3796dc422 `GCodes2.cpp:787-792`), so stop.g's/cancel.g's CE default mode
  arrived as job events (2026-10-01).
- `state.status` can come after `job.duration`: DSF selects the file before RRF runs the M37
  (`MCodeHandler.cs:478-501` @ 3ae80501), "simulating" came 0.3-3.8 s after the job began on the lab CHX 350,
  "processing" up to 0.3 s after it (2026-10-07). A job starts on the first status saying print or simulation.
- A heater on a CAN board reports its `state` from the board's last report (`RemoteHeater::GetMode`,
  RRF 3.7-dev @ 3796dc422 `RemoteHeater.cpp:436-446`; offline after 2 s without one), while M143 changes
  `monitors[].limit` at once: `heater_monitor` counts a violation after 2 s, or at once when it ends in a
  heater fault (M143 A0), 2026-10-01.
- dsf-python serves each endpoint in its own thread + asyncio loop; `read_request` reads
  ≤ 32 KiB. The shared `CommandConnection` is used only under `ApiContext.cmd_lock`.
- ⚠️ DSF does **not** authorize plugin endpoints (`/machine/*` routes require a session, plugin
  requests reach `CustomEndpointMiddleware` only when no route matched). It looks the session up
  (`X-Session-Key`; WebSocket: `?sessionKey=`) and passes `request.session_id`, −1 = anonymous.
  QA refuses −1 everywhere (`qa_api.call`, `make_live_handler`): 401, WebSocket close 1008.
  Frontend requests only through the connector (`host.request`), files as Blobs.
- Custom WebSocket endpoints: DSF opens one Unix-socket connection per browser client and
  forwards every `send_response` as a text frame (status ≥ 1000 closes with that code); nothing
  is sent on connect, the session comes with each client text frame (`CustomEndpointMiddleware.cs`).
- `HttpResponseType.File`: DSF streams the file as `application/octet-stream`, no Range support.
- DSF keeps a crashed daemon's endpoints registered: "running" is `plugins.QualityAssurance.pid > 0`.
- Manifest: `sbcAutoRestart` restarts 2 s after an unexpected exit; permissions used:
  commandExecution, objectModelReadWrite, registerHttpEndpoints, fileSystemAccess, readGCodes,
  networkAccess (camera), launchProcesses (ffmpeg), readSystem/writeSystem (accelerometer CSVs
  in `0:/sys/accelerometer`), codeInterceptionReadWrite (M240; resolving needs it). `sbcPackageDependencies: ["ffmpeg"]`, no Python packages beyond dsf-python.
- Accelerometers are `sensors.accelerometers[]`, the index is the M955/M956 P number; `runs` counts
  every finished run (`points` 0 = failed). M956 on the SBC channel starts at once without a
  movement lock (RRF 3.7-dev @ 3638836 `Accelerometers.cpp`); in SBC mode `runs` advances before the
  CSV's last line is written.
- `move.currentMove.filePosition` is the byte offset of the executing move's line in the job file (null between
  moves and for macro moves: `GCodeBuffer::GetJobFilePosition`); DSF's `Code.FilePosition` is the same offset, so it
  joins the journal to the G-code (`job/toolpath/om`). RRF 3.7-dev @ ea93885 `Move.cpp:214` (upstream since 2026-10-13;
  the CHX 350's 3.7.0-mp.2 has it), DuetSoftwareFramework 3.7.0+mp.4 @ fb3b475a; all 24 692 positions of Benchy
  20261008-120236 were line starts (2026-10-20). DSF patches `currentMove` about every 130 ms (7.8 Hz:
  `ModelUpdateInterval` 100 ms + the round trip; DuetControlServer Settings.cs:278, UpdateService.cs:359).
- RRF's planner as `qa_planner.py` models it (RRF 3.7-dev @ ea93885, 2026-10-20; DDA.cpp, DDA_3rdOrder.cpp,
  CoreKinematics.cpp): M204 P/T per move within M201 and the motors (CoreXY family: X+Y and X−Y, the CHX 350's
  diagonals get 6000/√2 = 4242.6 mm/s²); junctions within M566 (max) and M205 (printing, ≤ M566) jerk, only
  print↔print with ≥ 1/5 of the extrusion per mm or travel↔travel (jerk policy 0); M201, M400, G4, G10/G11,
  macros stop the motion, M204/M205/M566/M106/M220/M221 do not. OM units: `axes[].acceleration` mm/s², `jerk`,
  `printingJerk`, `speed`, `minSpeed` mm/min.
- DSF evaluates `plugins.*` in expressions itself (`Plugins` is `[SbcProperty(false)]`, DuetAPI `ObjectModel.cs:100`;
  `Expressions.IsSbcExpression`; v3.7-dev @ 82822bcf, 2026-09-29), so a macro can read
  `plugins.QualityAssurance.data.<key>`. QA writes plugin data as strings (`PluginData.set`).

## Recording decisions (details in the module docstrings)
- Event levels (Tim 2026-10-01): every event is info, warning or error; a job's warnings + errors are a QA
  criterion (more events, a worse print), info never counts. `qa_severity.level()` decides when an event is read,
  nothing is stored, so every job is counted by the current rules. One incident counts once (follow-ups are
  info), setpoint changes are info inside `expectedRanges`. A new event type needs a rule (`tests/test_severity.py`
  finds every type in `dsf/`).
- Timestamps are epoch ms (wall clock); jobs have a text id for the API and an integer key for
  the sample tables. Samples: coarse every `sampleIntervalS`; fine rows only for changed values
  inside a block (ring buffer + `postTriggerS`).
- Layers follow `job.layer`. The G-code index counts layers the way DSF forwards comments and RRF
  parses them (`qa_gcode.py`), so index and `job.layer` agree. A layer's `z` is the Z of its last
  extruding sample; `height`/`fractionPrinted` come from `job.layers[]` when DSF has the layer.
- Gear passes: M207 and e-steps are known only while printing and change during it, so each layer's
  `filamentPath` is counted at its end with the values from its start, the layer index and the called
  macros as read during the job; `gear_passes` event from `thresholds.gearPasses` 5 (3 = every piece
  of filament back and forth once; Tim 2026-09-28). `gearForecast` (context) and the `gear_passes_forecast`
  event give every layer in advance, at the first layer start (after print_start's M207; Tim 2026-09-29).
- Feed factor per layer (`feed`): e-steps / reference × M221 over the extruder's forward movement. The
  reference is the e-steps at the first feeding inside a layer, because `print_start` sets M92 after the
  context snapshot. It is kept as `context.feedReference` (Tim 2026-09-29).
- `filament_percent_level`: the monitor ≥ `thresholds.filamentLevelPoints` (20) away from its own level in the
  job (median so far, after `filamentLevelMinS` 300 s), for a drop that stays inside percentMin/Max (L140 of the
  Benchy that broke there; Tim 2026-09-29).
- `filament_percent_drift`: layer means ≥ `thresholds.filamentDriftPoints` (6) on one side of that level for
  `filamentDriftLayers` (3) layers, for a slow drift. The Benchy "reference" 20260928-134928 was bad too (cabin
  from ≈ L140, chimney; Tim 2026-09-29), and only this rule catches it (L138-194, L236-265).
- Calibration (G29 mesh, G32 levelling, M558.1/.2 probe) comes from the object model; only what it lacks comes
  from the height map file it names (min/max, points, heights) and from `messages[]` (M558.1 rms error, M558.2
  drive current/offset). Tim 2026-09-29: never parse a message for a value the model has. An event per
  calibration in the job, context `calibration` = what the job prints with (`ts` null: before QA started).
- Filament monitor `configured` is a setpoint (event on change); `calibrated` only as appearing /
  disappearing, its values are channels (they change continuously).
- Object model journal (Tim 2026-09-29: every change, so unforeseen problems can be investigated): DSF's patches
  as raw text (dsf-python 3.7.0b1 makes `json.dumps` write floats with `%g`, 6 digits; 3.7.0.post1 does not) plus DSF snapshots every 10 min, in
  `journal/<job>/` files, not the DB (the backup after each job would copy them); ≈ 5 MB per printing hour.
  DSF patch rules (ModelSubscription.cs): objects carry what changed, lists their new length with `{}`, `messages`
  only new ones; `GetObjectModel` answers `{"success":true,"result":<model>}` raw (Command.cs:106-113).
- Retention keeps a job's raw data while it is one of the newest `retention.jobs` **or** younger
  than `retention.days`, then the size cap removes the oldest.
- Firmware restart: `state.upTime` (RRF's `millis()/1000` since boot, RRF 3.7-dev @ 32a84d2 `RepRap.cpp:375`)
  starting over = event `firmware_restart` (in the job, or listed by the next job when seen between jobs; Tim
  2026-09-30), context `boot`. After an M999 DSF stopped patching two boards' driver objects
  (Meltingplot/DuetSoftwareFramework#28, 2026-09-30), so a restart before a job explains gaps in its recording.
- Phantom reading: a jump ≥ `phantomJumpK` within one patch that returns to within
  `temperatureK` of the value before inside `phantomReturnS`.
- Timelapse: the snapshot at the change to layer n is layer n − 1's frame; the last layer gets none
  (the job end comes after the end G-code, which lowers the CHX 350's bed; Tim 2026-09-28: suppress
  it); a job that sends M240 (slicer macro: park, M400, M240, return; Tim 2026-09-28) gets its frames
  from M240 only, QA holds the code (`qa_intercept.py`, always resolved) and never parks itself; the
  photo waits until the camera picture stood still (`stillMs`: the CHX 350 camera shows the machine
  1.3–2.3 s late, measured 2026-09-28; thumbnails via ffmpeg); frames numbered without gaps;
  each M240 frame's thumbnail against the M240 frame before (`changedPx`; a run ≥
  `thresholds.frameChangePixels` 8 = `frame_change` event: something moved, e.g. the spaghetti of 20260929-085035
  from L49 (its hull tipping over at L37 changed only 3-8 px); needs the head parked in the same place every
  photo; Tim 2026-09-29);
  encoding only while no job prints (SIGSTOP/SIGCONT), with nice 19 + I/O idle set on the encoder
  thread and inherited by ffmpeg; verified video (packets = frames) before the JPEGs go. Tested against trixie's ffmpeg 7.1.5 in a container
  (`test_real_ffmpeg` runs where ffmpeg has libsvtav1).
- Accelerometer: only the one on the board `accelerometer.board` names (CAN address; default `null`
  = none, Tim 2026-09-27: chosen by setting, never automatically); every `intervalMin` while
  `processing`, from layer 2 on, one recording at a time;
  spectra exactly as DWC's input-shaping plugin (@duet3d/motionanalysis, checked number for number in
  `test_spectrum_equals_dwc_motionanalysis`); no retries, one `accelerometer_failed` event. Each recording keeps
  the fans with a tachometer (PWM, rpm, line at rpm / 60, each axis' amplitude there), drawn as lines in the
  spectra and followed by the `fan_rpm`/`fan_amplitude` trends: the CHX 350's part-cooling blowers (≈ 9200 rpm) made
  the largest peak at 152-155 Hz in X, Y and Z of every recording, which read like a resonance (Tim 2026-09-30).
- Driver errors: new bits of CANlib's `StandardDriverStatus` ErrorMask/WarningMask/stall on
  boards that report status; RRF's event text in `messages[]` for the others (only printed when
  no `driver-*.g` handler exists — RRF `GCodes::ProcessEvent`). `boards[].drivers[].status` is raw,
  the boards raise open load (bits 6/7) only after 500 ms (Duet3Expansion 3.7-dev @ 806ef34
  `Move.cpp:389-410`, CANlib `OpenLoadTimeout`; 2026-09-28): QA records every open-load episode as
  one event, `confirmed: false` until it lasted 500 ms (then a fine block), with its duration — so
  boards with many transients show (Tim 2026-09-28).

## Analysing a job (lessons from the Benchy chimney, 2026-09-29)
- The journal (`job/om/journal`) holds every DSF patch, live values about every 270 ms, including what QA keeps
  no channel for (`boards[].drivers[].closedLoop.positionError`, driver status, `fm.position` at full rate).
- `sensors.filamentMonitors[].position` is the monitor's raw 10-bit magnet angle (`lastKnownPosition`; 1024 counts =
  configured `mmPerRev`). A CAN monitor sends it every 250 ms while it has live data, else every 2 s (RRF 3.7-dev @
  32a84d2 `FilamentMonitor.h:195-196`, `Duet3DFilamentMonitor.cpp:45, 292-296`). Unwrapped (±512 counts between two
  readings; largest step seen 36 counts at 250 ms, 161 at 2 s, jobs 20260929-100722/125727) it measures the filament
  continuously; `lastPercentage` is one value per `sampleDistance` (5 mm = ≈ 10 layers of a Benchy chimney).
- `boards[].drivers[].status` bit 16 is the TMC standstill flag (CANlib 3.7.0-rc.2 `RRF3Common.h:161-201`): it shows
  whether a driver got steps. Decode status bits; a time average of `status` means nothing.
- `job.layer` runs ahead of the motion: in job 20260929-125727 the photo G10 right after the layer comment ran ≈ 2.1 s
  after `job.layer` changed, so a layer's first seconds print the previous G-code layer's tail.
- RRF carries fractional extruder microsteps from move to move (`DriveMovement.cpp:288-290, 445-451` @ 32a84d2; CAN
  boards get part microsteps, wiki `Duet_3_Expansion_1HCL.md:435-436`), so tiny E values lose nothing in firmware.
- Before stating a cause, check it against a counterexample in the same job and against physics, and call it a
  hypothesis until measured. Three claims about the chimney failed that test (low flow, monitor reading low at low
  flow, a 7 mm deficit that would have been a grind that cannot restart). How the part looks is the ground truth,
  not a monitor percentage (the cabin read 83 % and was good).

## Build, test, release
```bash
npm ci && npm run lint && npm test              # vitest, real Vuetify 4, [Vue warn] = failure
scripts/ci-local.sh python                      # pytest against dsf-python 3.7.0b1 and 3.7.0.post1 (DSF_PYTHON=...)
scripts/ci-local.sh build                       # package against Meltingplot/DuetWebControl v3.7-dev
scripts/sideload.sh [status|remove]             # onto a CHX 350 through its HMI, no image build (docs/sideload.md)
```
- DWC's builder type-checks every `*.ts` in the plugin dir against DWC's sources, which is
  why tests are `.js`. It externalises `@/stores/*`, `@/plugins`, `@/i18n`, `@/utils/*`, `vue`,
  `vuetify`, `pinia`; `chart.js` is bundled from our `node_modules`.
- The builder writes `dist/`, `pkg/`, `QualityAssurance-<ver>.zip` and `-srcmap.zip` into the repo;
  address the package by exact name.
- Releases: push to `release` (or dispatch). Assets: ZIP + `.sha256`; the release notes carry the
  `plugins.list` line for the image build (docs/image.md). Pre-releases only from `main`.
- PR track: never commit to `main` directly.

## Checklist for a change
1. Interface read, not guessed (Rule 1); facts dated (Rule 2).
2. New `set_plugin_data` key → `plugin.json#data` and `PLUGIN_DATA_KEYS`. New event type → a level in
   `qa_severity.RULES`, a name in `eventTypes` (en, de), a row in docs/api.md.
3. New dsf-python patch → `qa_patches.py` + a case in `tests/test_patches.py` (real library).
4. Persistent data only under `/opt/dsf/sd/QualityAssurance/`. A new endpoint goes into
   `ENDPOINTS` (so `qa_api.call` refuses requests without a session), never around it.
5. Components mount against real Vuetify 4 without warnings; i18n keys in en **and** de.
6. New DB column/table → a step in `qa_db.migrate` + `SCHEMA_VERSION`; raise `SCHEMA_COMPATIBLE` only
   when an older QA would misread the layout (the image's QA must keep running after a sideload:
   docs/schema.md, "Versions and downgrades").
7. `npm run lint`, `npm test`, `pytest` green; `ci-local.sh build` when build or manifest changed.
