<template>
	<div>
		<div class="d-flex flex-wrap align-center ga-2 mb-2">
			<v-autocomplete v-model="selected" :items="items" :label="$t('plugins.QualityAssurance.channels.pick')"
				density="compact" variant="outlined" hide-details multiple chips closable-chips class="qa-channels" />
			<v-select v-model="resolution" :items="resolutions" :label="$t('plugins.QualityAssurance.channels.resolution')"
				density="compact" variant="outlined" hide-details class="qa-resolution" />
			<v-btn variant="text" size="small" prepend-icon="mdi-refresh" :loading="loading" @click="load">
				{{ $t("plugins.QualityAssurance.common.refresh") }}
			</v-btn>
		</div>
		<v-range-slider v-if="durationS > 0" v-model="range" :min="0" :max="durationS" :step="1" density="compact" hide-details
			color="primary" class="mb-2" :aria-label="$t('plugins.QualityAssurance.channels.range')" @end="load">
			<template #prepend><span class="text-caption text-no-wrap qa-clock">{{ formatClock(range[0]) }}</span></template>
			<template #append>
				<span class="text-caption text-no-wrap qa-clock">{{ formatClock(range[1]) }}</span>
				<v-btn icon="mdi-arrow-expand-horizontal" size="x-small" variant="text" :disabled="!zoomed"
					:title="$t('plugins.QualityAssurance.channels.wholeJob')" @click="wholeJob" />
			</template>
		</v-range-slider>
		<v-alert v-if="error" type="error" variant="tonal" density="compact" class="mb-2">{{ error }}</v-alert>
		<v-alert v-if="rawPruned" type="info" variant="tonal" density="compact" class="mb-2">
			{{ $t("plugins.QualityAssurance.channels.pruned") }}
		</v-alert>
		<div class="qa-zoom" @pointerdown="startDrag" @pointermove="moveDrag" @pointerup="endDrag" @pointercancel="drag = null">
			<chart-canvas ref="chart" :config="config" :height="320" />
			<div v-if="drag" class="qa-zoom__area" :style="dragStyle" />
		</div>
		<div v-if="selected.length" class="text-caption text-medium-emphasis">{{ $t("plugins.QualityAssurance.channels.zoomHint") }}</div>
		<div v-if="sampled" class="text-caption text-medium-emphasis">{{ $t("plugins.QualityAssurance.channels.sampled") }}</div>
		<div v-if="downsampled" class="text-caption text-medium-emphasis">{{ $t("plugins.QualityAssurance.channels.downsampled") }}</div>
	</div>
</template>

<script lang="ts">
import { defineComponent, markRaw, type PropType } from "vue";

import type { ObjectModelSamples, QaApi, QaEvent, Resolution, SamplesAnswer } from "../core/api";
import { objectModelSeries, timeSeriesConfig, type TimeSeries } from "../core/charts";
import { EVENT_LEVELS, eventColor, formatClock } from "../core/format";
import ChartCanvas from "./ChartCanvas.vue";

function unitOf(channel: string): string {
	if (channel.endsWith(".load") || channel.endsWith(".avgPwm") || channel.endsWith("Value") || channel.endsWith(".factor")) {
		return "0..1";
	}
	if (channel.endsWith(".current") || channel.endsWith(".active") || channel.endsWith(".standby") || channel.endsWith(".lastReading") || channel.endsWith(".mcuTemp")) {
		return "°C";
	}
	if (channel.includes("Percentage")) {
		return "%";
	}
	if (channel.endsWith(".vIn") || channel.endsWith(".v12")) {
		return "V";
	}
	if (channel.endsWith(".mainsFrequency")) {
		return "Hz";
	}
	return "";
}

const OM_CELSIUS = /^(heat\.heaters\[\d+\]\.(current|active|standby)|sensors\.analog\[\d+\]\.lastReading|boards\[\d+\]\.mcuTemp\.\w+)$/;

/**
 * Time series of a job, events as vertical markers: the recorded channels and every other value of the object
 * model, read from the job's journal
 */
export default defineComponent({
	components: { ChartCanvas },
	props: {
		api: { type: Object as PropType<QaApi>, required: true },
		jobId: { type: String, required: true },
		startMs: { type: Number, required: true },
		/** End of the job; null while it runs */
		endMs: { type: Number as PropType<number | null>, default: null },
		/** The job has an object model journal */
		hasJournal: { type: Boolean, default: false },
		events: { type: Array as PropType<Array<QaEvent>>, default: () => [] },
		rawPruned: { type: Boolean, default: false },
		/** Channels shown first (the page derives them from the job's nozzle heaters) */
		defaultChannels: { type: Array as PropType<Array<string>>, default: () => [] },
		/** Bumped when the job may have new samples */
		reloadKey: { type: Number, default: 0 }
	},
	data() {
		return {
			available: [] as Array<string>,
			omPaths: [] as Array<string>,
			selected: [] as Array<string>,
			resolution: "auto" as Resolution,
			answer: null as SamplesAnswer | null,
			omAnswer: null as ObjectModelSamples | null,
			/** Shown part of the job in seconds since its start */
			range: [0, 0] as Array<number>,
			/** The part of the job the drawn curves were loaded for */
			shown: [0, 0] as Array<number>,
			durationS: 0,
			/** The part being chosen by dragging across the chart (px) */
			drag: null as { from: number; to: number } | null,
			/** Counts the loads: an answer to an older one is dropped */
			loadId: 0,
			loading: false,
			error: null as string | null
		};
	},
	computed: {
		resolutions(): Array<{ title: string; value: Resolution }> {
			return (["auto", "coarse", "fine"] as Array<Resolution>).map((value) => ({ title: this.$t(`plugins.QualityAssurance.channels.${value}`), value }));
		},
		items(): Array<string | { type: string; title: string }> {
			if (!this.omPaths.length) {
				return this.available;
			}
			return [
				{ type: "subheader", title: this.$t("plugins.QualityAssurance.channels.recorded") }, ...this.available,
				{ type: "subheader", title: this.$t("plugins.QualityAssurance.channels.objectModel") }, ...this.omPaths
			];
		},
		dragStyle(): Record<string, string> {
			const { from, to } = this.drag ?? { from: 0, to: 0 };
			return { left: `${Math.min(from, to)}px`, width: `${Math.abs(to - from)}px` };
		},
		zoomed(): boolean {
			return this.range[0] > 0 || this.range[1] < this.durationS;
		},
		sampled(): boolean {
			return this.omAnswer?.sampled ?? false;
		},
		downsampled(): boolean {
			return (this.answer?.downsampled || this.omAnswer?.downsampled) ?? false;
		},
		config(): any {
			const channels = this.answer?.channels ?? {};
			const series: Array<TimeSeries> = Object.entries(channels).map(([name, points]) => ({
				label: name, unit: unitOf(name), points, secondary: unitOf(name) === "0..1",
				stepped: name.endsWith(".state") || name.endsWith(".status") || name.endsWith(".active")
			}));
			for (const [path, points] of Object.entries(this.omAnswer?.paths ?? {})) {
				series.push(objectModelSeries(path, points, OM_CELSIUS.test(path) ? "°C" : ""));
			}
			const [from, to] = this.shown.map((s) => this.startMs + s * 1000);
			const markers = this.events
				.filter((e) => !this.zoomed || (e.ts_ms >= from && e.ts_ms <= to))
				.filter((e) => !["job_start", "job_end"].includes(e.type))
				// the worst last: of the events on one pixel the chart shows the last one's colour
				.sort((a, b) => EVENT_LEVELS.indexOf(b.severity) - EVENT_LEVELS.indexOf(a.severity))
				.map((e) => ({ ts: e.ts_ms, label: e.type, color: this.markerColor(e) }));
			return timeSeriesConfig(series, this.startMs, { markers, ...(this.zoomed ? { xMin: this.shown[0], xMax: this.shown[1] } : {}) });
		}
	},
	watch: {
		jobId() {
			this.durationS = 0;
			this.loadPaths();
			this.load();
		},
		reloadKey() {
			this.load();
		},
		selected() {
			this.load();
		},
		resolution() {
			this.load();
		}
	},
	async mounted() {
		try {
			const catalog = await this.api.channels();
			this.available = [...catalog.channels, ...catalog.derived].sort();
		} catch {
			this.available = [];
		}
		this.loadPaths();
		this.selected = this.defaultChannels.filter((c) => this.available.includes(c));
		if (this.selected.length === 0) {
			this.load();
		}
	},
	methods: {
		markerColor(event: QaEvent): string {
			return { error: "rgba(229,57,53,0.8)", warning: "rgba(251,140,0,0.8)", info: "rgba(30,136,229,0.6)" }[eventColor(event)] ?? "rgba(128,128,128,0.5)";
		},
		formatClock,
		async loadPaths() {
			const id = this.jobId;
			this.omPaths = [];
			if (!this.hasJournal) {
				return;
			}
			try {
				const { paths } = await this.api.objectModelPaths(id);
				if (id === this.jobId) {
					this.omPaths = markRaw(paths.sort((a, b) => a.localeCompare(b, "en", { numeric: true })));
				}
			} catch (e) {
				this.error = e instanceof Error ? e.message : String(e);
			}
		},
		startDrag(event: PointerEvent) {
			if (event.button === 0 && event.pointerType !== "touch" && this.chartX()) {
				const x = event.clientX - (event.currentTarget as HTMLElement).getBoundingClientRect().left;
				(event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId);
				this.drag = { from: x, to: x };
			}
		},
		moveDrag(event: PointerEvent) {
			if (this.drag) {
				this.drag.to = event.clientX - (event.currentTarget as HTMLElement).getBoundingClientRect().left;
			}
		},
		endDrag() {
			const scale = this.chartX();
			const drag = this.drag;
			this.drag = null;
			if (!scale || !drag || Math.abs(drag.to - drag.from) < 5) {
				return;   // a click
			}
			const [from, to] = [Math.min(drag.from, drag.to), Math.max(drag.from, drag.to)].map((px) => scale.getValueForPixel(px));
			this.range = [Math.max(0, Math.floor(from)), Math.min(this.durationS, Math.max(Math.ceil(to), Math.floor(from) + 1))];
			this.load();
		},
		/** The time axis of the drawn chart */
		chartX(): { getValueForPixel: (px: number) => number } | null {
			return (this.$refs.chart as { chart?: any } | undefined)?.chart?.scales?.x ?? null;
		},
		wholeJob() {
			this.range = [0, this.durationS];
			this.load();
		},
		/** The whole job stays the whole job while it goes on */
		updateDuration() {
			const duration = Math.max(1, Math.ceil(((this.endMs ?? Date.now()) - this.startMs) / 1000));
			const whole = !this.durationS || !this.zoomed;
			this.durationS = duration;
			if (whole) {
				this.range = [0, duration];
			}
		},
		async load() {
			const loadId = ++this.loadId;
			this.updateDuration();
			const shown = [...this.range];
			this.error = null;
			const channels = this.selected.filter((c) => this.available.includes(c));
			const paths = this.selected.filter((c) => !this.available.includes(c));
			const from = this.startMs + this.range[0] * 1000;
			const to = this.startMs + this.range[1] * 1000;
			// the channels do not wait for the slower journal, and one that fails leaves the other
			const part = async <T extends object>(request: Promise<T> | null, show: (answer: T | null) => void) => {
				try {
					const answer = request ? markRaw(await request) : null;
					if (loadId === this.loadId) {
						show(answer);
					}
				} catch (e) {
					if (loadId === this.loadId) {
						show(null);
						this.error = e instanceof Error ? e.message : String(e);
					}
				}
			};
			this.loading = this.selected.length > 0;
			this.shown = shown;
			await Promise.all([
				part(channels.length ? this.api.samples(this.jobId, channels, { resolution: this.resolution, ...(this.zoomed ? { from, to } : {}) }) : null,
					(answer) => { this.answer = answer; }),
				part(paths.length ? this.api.objectModelSamples(this.jobId, paths, from, to) : null, (answer) => { this.omAnswer = answer; })
			]);
			if (loadId === this.loadId) {
				this.loading = false;
			}
		}
	}
});
</script>

<style scoped>
.qa-zoom {
	position: relative;
	cursor: crosshair;
	user-select: none;
}
.qa-zoom__area {
	position: absolute;
	top: 0;
	bottom: 0;
	background: rgba(var(--v-theme-primary), 0.2);
	pointer-events: none;
}
.qa-channels {
	min-width: 280px;
	flex: 1 1 400px;
}
.qa-clock {
	min-width: 64px;
	text-align: center;
}
.qa-resolution {
	max-width: 280px;
}
</style>
