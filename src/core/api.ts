import { PLUGIN_ID } from "./backend";
import type { EventLevel } from "./format";
import type { HostAdapter } from "./host";

/**
 * Typed client of the daemon's HTTP API (docs/api.md). Requests go through DWC's REST connector
 * (host.request), which knows the base URL and the session key.
 */

export type QaResult = "running" | "completed" | "cancelled" | "aborted" | "unknown";

export interface JobSummaryExcerpt {
	abortReason: string | null;
	layers: number | null;
	events: Record<string, number>;
	filamentRatio: Record<string, number>;
	avgPercentage: Record<string, number>;
	heaterLoadMean: Record<string, number>;
	heaterLoadEvents: Record<string, number>;
	spoolUsageG: Record<string, number> | null;
}

export interface JobEntry {
	id: string;
	file: string;
	result: "running" | "finished" | "cancelled" | "aborted" | "unknown";
	printTimeS: number | null;
	timestamp: string | null;
	analysable: boolean;
	qaResult: QaResult;
	startedAt: string;
	endedAt: string | null;
	partial: boolean;
	numLayers: number | null;
	material: string | null;
	rawPruned: boolean;
	summary: JobSummaryExcerpt | null;
	/** Events per level; warnings and errors rate the job (docs/api.md) */
	events: Record<EventLevel, number> | null;
}

export interface JobDetail extends Omit<JobEntry, "summary"> {
	fileCrc32: string | null;
	startLayer: number | null;
	durationS: number | null;
	warmupS: number | null;
	pauseS: number | null;
	context: Record<string, any> | null;
	summary: Record<string, any> | null;
	/** The object model journal (qa_journal.py), null without one */
	journal?: JournalInfo | null;
}

export interface JournalInfo {
	bytes: number;
	/** epoch ms of its first and last entry */
	start: number;
	end: number;
	snapshots: number;
}

export interface ObjectModelAnswer {
	/** epoch ms */
	at: number;
	/** epoch ms of the snapshot it was replayed from, null: none, only what the patches carried */
	snapshotAt: number | null;
	path: string;
	value: unknown;
}

export interface ObjectModelHistory {
	path: string;
	points: Array<{ t: number; value: unknown }>;
	truncated: boolean;
}

/** Curves of object model values: true/false as 1/0, texts as they are */
export interface ObjectModelSamples {
	/** The window is too long for every change: points of evenly spread minutes */
	sampled: boolean;
	downsampled: boolean;
	paths: Record<string, Array<[number, number | string | null]>>;
}

export interface Stats {
	min: number;
	max: number;
	mean: number;
	std: number;
}

export interface LayerRecord {
	layer: number;
	startedAt: string | null;
	endedAt: string | null;
	durationS: number | null;
	height: number | null;
	z: number | null;
	fractionPrinted: number | null;
	filament: Record<string, { commandedMm: number | null; measuredMm: number | null; extruderMm: number | null; ratio?: number }>;
	flow: Record<string, number>;
	temps: {
		heaters: Record<string, Stats & { setpoint: number | null }>;
		sensors: Record<string, Stats & { name: string | null }>;
		chamber: Stats | null;
	};
	fmStats: Record<string, Stats & { avgPercentage: number | null; mmPerRev: number | null }>;
	pwmStats: Record<string, { avgPwmMean: number; avgPwmStd: number; currentStd: number | null; timeS: number }>;
	loadStats: Record<string, {
		mean: number; max: number; p95: number; maxMean60: number | null; atSetpointS: number;
		shareAtSetpoint?: number; shareHigh: number; shareLimit: number; setpoint: number | null;
	} | null>;
	/** absent until the layer index is ready, null for a layer the file does not have */
	gcode?: LayerGcodeStats | null;
	/** the filament's path through the extruder gear, counted at the layer's end (docs/api.md) */
	filamentPath: FilamentPath | null;
	/** per extruder that fed filament in the layer; absent in layers recorded before schema version 3 */
	feed?: Record<string, LayerFeed> | null;
}

/** Filament pushed per millimetre of the file, relative to the e-steps the job started feeding with */
export interface LayerFeed {
	factor: number;
	min: number;
	max: number;
	stepsPerMm: number;
	extrusionFactor: number;
	reference: number;
}

export interface FilamentPath {
	mm: number;
	netMm: number;
	gearPasses: number | null;
	stepsPerMm: number | null;
	motorSteps: number | null;
	retraction: { length: number; extraRestart: number };
	unknownMacros?: Array<string>;
}

export interface LayersAnswer {
	jobId: string;
	meta: {
		sensors: Array<{ index: number; name: string | null; type: string | null }>;
		heaters: Array<{ index: number; role: "nozzle" | "bed" | "chamber" | "other"; tool: number | null; sensor: number | null; sensorName: string | null }>;
		chamber: ["sensor" | "heater", number] | null;
		filamentDiameters: Record<string, number | null>;
		heaterLoad: { high: number; limit: number };
		/** state of the file's layer index: ready, building, missing, gone, changed or "error: …" */
		gcode: string;
	};
	layers: Array<LayerRecord>;
}

/** A layer's figures from the file's layer index (docs/api.md, job/layers) */
export interface LayerGcodeStats {
	extrudeMm: number;
	types: Record<string, number>;
	retracts: number;
	fwRetracts: number;
	retractMm: number;
	macros: Record<string, number>;
	pathMm: number;
	macrosRetracted: Record<string, number>;
}

export interface QaEvent {
	id: number;
	ts_ms: number;
	ts: string;
	end_ms: number | null;
	type: string;
	subtype: string | null;
	layer: number | null;
	x: number | null;
	y: number | null;
	z: number | null;
	positions: Record<string, number> | null;
	workplace: number | null;
	offsets: Record<string, number> | null;
	tool: number | null;
	object_id: number | null;
	device: number | null;
	payload: Record<string, any> | null;
	block_id: number | null;
	severity: EventLevel;
}

export type Resolution = "coarse" | "fine" | "auto";

export interface SamplesAnswer {
	jobId: string;
	from: number;
	to: number;
	resolution: Resolution;
	downsampled: boolean;
	channels: Record<string, Array<[number, number]>>;
}

export interface TrendPoint {
	jobId: string;
	ts: string;
	result: QaResult;
	material: string | null;
	value: number;
	[key: string]: any;
}

export type TrendMetric = "heater_load_mean" | "fm_avg_percentage" | "filament_ratio" | "esteps_suggested"
	| "mm_per_rev" | "heat_up_s" | "duration_s" | "events" | "spectrum_peak_hz" | "spectrum_rms" | "fan_rpm" | "fan_amplitude";

export type Axis = "X" | "Y" | "Z";

/** A fan with a tachometer while a recording ran (docs/api.md "Spectra") */
export interface SpectrumFan {
	/** index in fans[] */
	fan: number;
	name: string | null;
	/** mean actualValue 0..1, null when unknown */
	pwm: number | null;
	/** mean rpm; 0 with pwm > 0 = stands although driven */
	rpm: number;
	/** its line, rpm / 60; null while it stands */
	hz: number | null;
	/** this axis' amplitude at the line (g); null for a standing fan or a line above Nyquist */
	amplitude: number | null;
	/** fans whose lines are so close that they share this peak */
	sharedWith: Array<number>;
}

/** One axis of an accelerometer recording (docs/api.md "Spectra") */
export interface Spectrum {
	id: number;
	ts_ms: number;
	layer: number | null;
	/** CAN address of the board carrying the accelerometer */
	board: number | null;
	axis: Axis;
	/** Measured rate of the run (Hz) */
	sampling_rate: number;
	n_samples: number;
	/** Hz, ascending */
	freqs: Array<number>;
	/** g, like DWC's input-shaping plugin (Hann window, 4/N) */
	amplitudes: Array<number>;
	peak_hz: number | null;
	/** g, without the mean */
	rms: number;
	/** Accelerometer port, e.g. 60.i2c.lis */
	source: string | null;
	/** fans with a tachometer that turned or were driven; null: not recorded (older QA, no tachometer) */
	fans?: Array<SpectrumFan> | null;
	job_id?: string;
	ts?: string;
}

export interface ReferenceSpectrum {
	axis: Axis;
	mode: "auto" | "manual";
	setAt: string | null;
	spectrumIds: Array<number>;
	jobIds: Array<string>;
	/** auto: false while fewer than ``autoCount`` spectra exist */
	complete: boolean;
	freqs: Array<number>;
	amplitudes: Array<number>;
	peakHz: number | null;
	rms: number | null;
}

export interface AccelerometerStatus {
	enabled: boolean;
	reason?: string | null;
	accelerometer?: { index: number; port: string; board: number; samplingRate: number; resolution: number } | null;
	/** every configured accelerometer (M955), to choose ``accelerometer.board`` from */
	available?: Array<{ index: number; port: string; board: number }>;
	intervalMin?: number;
	pending?: boolean;
	lastRecording?: number | null;
	lastError?: string | null;
}

export interface StatusAnswer {
	version: string;
	uptimeS: number;
	collector: { state: "idle" | "recording"; currentJobId: string | null; lastJobId: string | null; layer: number | null } | null;
	database: { sizeBytes: number | null; startup: string; queue: number | null; lastError: string | null; lastBackup: string | null };
	settingsErrors: Array<string>;
	liveClients: number;
	timelapse: Record<string, any>;
	accelerometer: AccelerometerStatus;
}

export interface ToolpathAnswer {
	layer: number;
	segments: {
		x0: Array<number>; y0: Array<number>; x1: Array<number>; y1: Array<number>; z: Array<number>;
		e: Array<number>; flow: Array<number>; object: Array<number | null>; type: Array<number>; travel: Array<0 | 1>;
		/** byte offset of the segment's G-code line: the file position RRF reports for the move */
		pos: Array<number>;
	};
	types: Array<string | null>;
	objects: Record<string, string>;
	meta: { numLayers: number; source: "comments" | "z"; objects: Record<string, string>; filamentDiameter: number };
}

/**
 * The flow RRF planned for a layer's moves (``job/toolpath/om``): ``move.currentMove`` from the object model
 * journal, per G-code line (``pos`` as the toolpath's), sampled as often as DSF patches (≈ 130 ms)
 */
export interface ToolpathOmAnswer {
	layer: number;
	/** journal window read (epoch ms): the layer from its start to 30 s after its end; ``to`` null while it prints */
	from: number;
	to: number | null;
	moves: {
		pos: Array<number>;
		/** mm³/s: ``extrusionRate`` (at the move's top speed) × filament cross-section, the line's samples averaged */
		flow: Array<number>;
		n: Array<number>;
	};
	/** samples of the layer's moves */
	samples: number;
	/** samples with a file position in the window, any layer: 0 when the firmware reports none */
	seen: number;
	/**
	 * Every printing move of the layer as a look-ahead over its G-code plans it (dsf/qa_planner.py, RRF's rules
	 * with the machine's limits from the journal): mm³/s at the move's top speed
	 */
	plan: { pos: Array<number>; flow: Array<number> };
	/** median of sampled / planned over the sampled moves, null without one */
	correction: number | null;
}

/** Printed extent of a job file (``job/toolpath/stack`` meta; from the layer index) */
export interface PrintBounds {
	minX: number;
	minY: number;
	maxX: number;
	maxY: number;
	maxZ: number;
}

/** One layer of the replay's 3D stack as the daemon reduced it: vertices with the bulge of the piece
 * ending there (tan of a quarter of the arc's sweep, positive counter-clockwise, 0 for a line), the first
 * vertex and object of each path; ``z`` null when the layer extrudes nothing */
export interface StackLayerAnswer {
	layer: number;
	z: number | null;
	x: Array<number>;
	y: Array<number>;
	bulge: Array<number>;
	start: Array<number>;
	object: Array<number | null>;
}

export interface ToolpathStackAnswer {
	layers: Array<StackLayerAnswer>;
	/** Layer to ask for next (``from``), null after the last */
	next: number | null;
	meta: ToolpathAnswer["meta"] & { bounds: PrintBounds | null; resolution: number; step: number };
}

export type TimelapseStatus = "none" | "capturing" | "queued" | "encoding" | "done" | "failed" | "pruned";

/** One snapshot: the frame that shows ``layer`` finished; ``frame`` null when it was skipped or failed */
export interface TimelapseEntry {
	layer: number;
	frame: number | null;
	ts: number;
	reason?: string;
	/** M240 photo: ms from the M240 to the snapshot, and whether the picture had stood still (null: not judged) */
	waitMs?: number;
	still?: boolean | null;
	/** M240 photo against the M240 frame before it: pixels of the 160×90 thumbnails that differ, where
	 * (fractions of the picture: left, top, right, bottom; null when none), and whether a pause lay between */
	changedPx?: number;
	changedBox?: [number, number, number, number] | null;
	afterPause?: boolean;
}

export interface TimelapseMeta {
	jobId: string;
	status: TimelapseStatus;
	/** Why nothing was recorded (status none) */
	reason?: string | null;
	codec?: string | null;
	fps?: number | null;
	frames?: number | null;
	sizeBytes?: number | null;
	error?: string | null;
	/** ``job/timelapse`` has the video */
	video: boolean;
	/** In capture order, so frame numbers ascend */
	layers: Array<TimelapseEntry>;
}

const TIMEOUT_MS = 15000;
/**
 * Layers and events come in pages of about 0.5 MB, each with its own timeout: a job of days (3204 layers, 7799
 * events) is 10 MB, which a connection of 5 Mbit/s did not carry within one request's 15 s (CHX 350, 2026-12-31)
 */
const PAGE_TIMEOUT_MS = 60000;
const LAYERS_PER_PAGE = 250;
const EVENTS_PER_PAGE = 1000;
/** About 1 MB: the 1416 spectra of the same job are 13 MB */
const SPECTRA_PER_PAGE = 100;
/** A video of a long job is tens of MB */
const VIDEO_TIMEOUT_MS = 180000;
/** The daemon replays the journal: up to 10 min of patches for a model, the whole job for a history */
const REPLAY_TIMEOUT_MS = 60000;

/**
 * HTTP status of a failed request. DWC's REST connector (@duet3d/connectors RestConnector.request)
 * turns 404 into FileNotFoundError, 401/403 into InvalidPasswordError, other 4xx into
 * OperationFailedError("bad status code <n>") and 5xx into OperationFailedError(<body>)
 */
export function statusOf(error: unknown): number | null {
	const name = (error as { name?: string })?.name ?? "";
	if (name === "FileNotFoundError") {
		return 404;
	}
	if (name === "InvalidPasswordError") {
		return 401;
	}
	const match = /bad status code (\d+)/.exec(error instanceof Error ? error.message : String(error));
	return match ? Number(match[1]) : null;
}

export class QaApi {
	constructor(private readonly host: HostAdapter) {}

	private get<T>(path: string, params: Record<string, string | number | boolean> | null = null, responseType: XMLHttpRequestResponseType = "json",
		timeout = TIMEOUT_MS): Promise<T> {
		return this.host.request("GET", `machine/${PLUGIN_ID}/${path}`, params, responseType, null, timeout) as Promise<T>;
	}

	private post<T>(path: string, body: unknown): Promise<T> {
		return this.host.request("POST", `machine/${PLUGIN_ID}/${path}`, null, "json", JSON.stringify(body), TIMEOUT_MS) as Promise<T>;
	}

	status() {
		return this.get<StatusAnswer>("status");
	}

	settings() {
		return this.get<{ settings: Record<string, any>; errors: Array<string> }>("settings");
	}

	/** Always resolves with ``saved``; ``errors`` names every invalid value */
	saveSettings(settings: Record<string, any>) {
		return this.post<{ saved: boolean; settings: Record<string, any>; errors: Array<string> }>("settings", settings);
	}

	jobs(params: { limit?: number; offset?: number; result?: string; material?: string } = {}) {
		const query: Record<string, string | number> = {};
		for (const [key, value] of Object.entries(params)) {
			if (value !== undefined && value !== null && value !== "") {
				query[key] = value;
			}
		}
		return this.get<{ total: number; offset: number; jobs: Array<JobEntry> }>("jobs", query);
	}

	job(id: string) {
		return this.get<JobDetail>("job", { id });
	}

	/** All pages of a list; ``add`` takes an answer and returns how many items it had */
	private async pages<T extends { total?: number }>(path: string, params: Record<string, string>, limit: number, add: (answer: T) => number) {
		for (let offset = 0, total = 1; offset < total;) {
			const answer = await this.get<T>(path, { ...params, limit, offset }, "json", PAGE_TIMEOUT_MS);
			const count = add(answer);
			offset += count;
			total = count > 0 ? answer.total ?? 0 : 0;
		}
	}

	async layers(id: string): Promise<LayersAnswer> {
		let first: LayersAnswer | null = null;
		const layers: LayersAnswer["layers"] = [];
		await this.pages<LayersAnswer & { total?: number }>("job/layers", { id }, LAYERS_PER_PAGE, (answer) => {
			first ??= answer;
			layers.push(...answer.layers);
			return answer.layers.length;
		});
		return { ...first!, layers };
	}

	async events(id: string, type?: string): Promise<{ jobId: string; events: Array<QaEvent> }> {
		// by id: in a running job an event may be stored between two pages and move the others on by one
		const events = new Map<number, QaEvent>();
		await this.pages<{ total?: number; events: Array<QaEvent> }>("job/events", type ? { id, type } : { id }, EVENTS_PER_PAGE, (answer) => {
			for (const event of answer.events) {
				events.set(event.id, event);
			}
			return answer.events.length;
		});
		return { jobId: id, events: [...events.values()] };
	}

	samples(id: string, channels: Array<string>, options: { from?: number; to?: number; resolution?: Resolution } = {}) {
		const params: Record<string, string | number> = { id, channels: channels.join(","), resolution: options.resolution ?? "auto" };
		if (options.from !== undefined) {
			params.from = options.from;
		}
		if (options.to !== undefined) {
			params.to = options.to;
		}
		return this.get<SamplesAnswer>("job/samples", params);
	}

	blocks(id: string) {
		return this.get<{ jobId: string; blocks: Array<{ id: number; start_ms: number; end_ms: number | null; triggers: Array<{ ts: number; reason: string }> }> }>("job/blocks", { id });
	}

	channels() {
		return this.get<{ channels: Array<string>; derived: Array<string> }>("channels");
	}

	trends(metric: TrendMetric, params: { limit?: number; material?: string } = {}) {
		const query: Record<string, string | number> = { metric };
		if (params.limit) {
			query.limit = params.limit;
		}
		if (params.material) {
			query.material = params.material;
		}
		return this.get<{ metric: TrendMetric; points: Array<TrendPoint> }>("trends", query);
	}

	toolpath(id: string, layer: number) {
		return this.get<ToolpathAnswer | { state: "building" }>("job/toolpath", { id, layer });
	}

	/** The flow RRF planned for the layer's moves, from the object model journal */
	toolpathOm(id: string, layer: number) {
		return this.get<ToolpathOmAnswer | { state: "building" }>("job/toolpath/om", { id, layer }, "json", REPLAY_TIMEOUT_MS);
	}

	/** The reduced layers of the 3D stack from layer ``from`` on, as many as one answer holds */
	toolpathStack(id: string, from: number) {
		return this.get<ToolpathStackAnswer | { state: "building" }>("job/toolpath/stack", { id, from });
	}

	/** The export as a Blob (DSF sends it as a file) */
	exportBlob(id: string) {
		return this.get<Blob>("job/export", { id }, "blob");
	}

	async spectra(id: string): Promise<{ jobId: string; spectra: Array<Spectrum> }> {
		const spectra: Array<Spectrum> = [];
		await this.pages<{ total?: number; spectra: Array<Spectrum> }>("job/spectra", { id }, SPECTRA_PER_PAGE, (answer) => {
			spectra.push(...answer.spectra);
			return answer.spectra.length;
		});
		return { jobId: id, spectra };
	}

	references() {
		return this.get<{ references: Array<ReferenceSpectrum>; autoCount: number }>("spectra/reference");
	}

	/** A spectrum as the axis' reference, or back to the automatic one with ``null`` */
	setReference(axis: Axis, spectrumId: number | null) {
		return this.post<{ references: Array<ReferenceSpectrum>; autoCount: number }>("spectra/reference",
			spectrumId === null ? { axis, mode: "auto" } : { axis, spectrumId });
	}

	/** The newest spectrum of each of the last ``limit`` jobs, newest first */
	latestSpectra(axis: Axis, limit = 5) {
		return this.get<{ axis: Axis; spectra: Array<Spectrum> }>("spectra/latest", { axis, limit });
	}

	timelapseMeta(id: string) {
		return this.get<TimelapseMeta>("job/timelapse/meta", { id });
	}

	/**
	 * The AV1/MP4 video as a Blob. DSF sends files as application/octet-stream without Range
	 * support, so a `<video>` seeks reliably only in an object URL; a bare URL would also lack
	 * the session key (docs/api.md "Authentication")
	 */
	timelapseVideo(id: string) {
		return this.get<Blob>("job/timelapse", { id }, "blob", VIDEO_TIMEOUT_MS);
	}

	/** The object model (or the value at ``path``) as it was at ``at`` (epoch ms; null: the journal's end) */
	objectModel(id: string, at: number | null, path = "") {
		const params: Record<string, string | number> = { id };
		if (at !== null) {
			params.at = Math.round(at);
		}
		if (path) {
			params.path = path;
		}
		return this.get<ObjectModelAnswer>("job/om", params, "json", REPLAY_TIMEOUT_MS);
	}

	/** Every change of the value at ``path`` (from the value it had at ``from``) */
	objectModelHistory(id: string, path: string, from: number | null = null, to: number | null = null) {
		const params: Record<string, string | number> = { id, path };
		if (from !== null) {
			params.from = Math.round(from);
		}
		if (to !== null) {
			params.to = Math.round(to);
		}
		return this.get<ObjectModelHistory>("job/om/history", params, "json", REPLAY_TIMEOUT_MS);
	}

	/** The path of every single value of the object model during the job */
	objectModelPaths(id: string) {
		return this.get<{ paths: Array<string> }>("job/om/paths", { id }, "json", REPLAY_TIMEOUT_MS);
	}

	objectModelSamples(id: string, paths: Array<string>, from: number, to: number) {
		return this.get<ObjectModelSamples>("job/om/samples", { id, paths: paths.join(","), from: Math.round(from), to: Math.round(to) },
			"json", REPLAY_TIMEOUT_MS);
	}

	/** The journal as a Blob: one gzip file of JSON lines */
	journalBlob(id: string) {
		return this.get<Blob>("job/om/journal", { id }, "blob", VIDEO_TIMEOUT_MS);
	}

	/** JPEG of a layer's frame as a Blob */
	timelapseFrame(id: string, layer: number) {
		return this.get<Blob>("job/timelapse/frame", { id, layer }, "blob");
	}
}
