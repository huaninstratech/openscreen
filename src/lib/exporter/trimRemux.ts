import {
	ALL_FORMATS,
	BlobSource,
	BufferTarget,
	Conversion,
	Input,
	Mp4OutputFormat,
	Output,
	StreamTarget,
} from "mediabunny";
import type {
	CropRegion,
	SpeedRegion,
	TrimRegion,
	ZoomRegion,
} from "@/components/video-editor/types";
import type { ExportStreamWriter } from "./muxer";

/**
 * Structural subset of the video exporter config that decides whether the trim-only
 * remux fast path applies. VideoExporterConfig satisfies it.
 */
export interface TrimRemuxConfig {
	width: number;
	height: number;
	trimRegions?: TrimRegion[];
	speedRegions?: SpeedRegion[];
	zoomRegions?: ZoomRegion[];
	annotationRegions?: Array<{ startMs: number; endMs: number }>;
	webcamVideoUrl?: string;
	cursorScale?: number;
	cropRegion: CropRegion;
	padding?: number;
	videoPadding?: number;
	borderRadius?: number;
	showShadow: boolean;
	shadowIntensity: number;
	showBlur: boolean;
	motionBlurAmount?: number;
}

const EPSILON = 0.0001;

function hasActiveRegions(regions?: Array<{ startMs: number; endMs: number }>) {
	return Boolean(regions?.some((region) => region.endMs - region.startMs > EPSILON));
}

function hasActiveSpeed(regions?: SpeedRegion[]) {
	return Boolean(
		regions?.some(
			(region) => region.endMs - region.startMs > EPSILON && Math.abs(region.speed - 1) > EPSILON,
		),
	);
}

/**
 * Whether the export is a pure cut (trim only, no visual changes), i.e. the source
 * packets can be copied instead of decoded and re-encoded.
 */
export function getTrimRemuxBlockers(
	config: TrimRemuxConfig,
	videoInfo: { width: number; height: number },
): string[] {
	const blockers: string[] = [];

	if (!hasActiveRegions(config.trimRegions)) blockers.push("no trim regions");
	if (hasActiveSpeed(config.speedRegions)) blockers.push("speed regions are present");
	if (hasActiveRegions(config.zoomRegions)) blockers.push("zoom regions are present");
	if (hasActiveRegions(config.annotationRegions)) blockers.push("annotation regions are present");
	if (config.webcamVideoUrl) blockers.push("webcam overlay is enabled");
	if ((config.cursorScale ?? 0) > 0) blockers.push("editable cursor overlay is enabled");
	if (
		Math.abs(config.cropRegion.x) > EPSILON ||
		Math.abs(config.cropRegion.y) > EPSILON ||
		Math.abs(config.cropRegion.width - 1) > EPSILON ||
		Math.abs(config.cropRegion.height - 1) > EPSILON
	) {
		blockers.push("crop is not default");
	}
	if ((config.padding ?? 0) > EPSILON) blockers.push("padding is not zero");
	if ((config.videoPadding ?? 0) > EPSILON) blockers.push("video padding is not zero");
	if ((config.borderRadius ?? 0) > EPSILON) blockers.push("roundness is not zero");
	if (config.showShadow || config.shadowIntensity > EPSILON) blockers.push("shadow is enabled");
	if (config.showBlur) blockers.push("background blur is enabled");
	if ((config.motionBlurAmount ?? 0) > EPSILON) blockers.push("motion blur is enabled");
	if (config.width !== videoInfo.width || config.height !== videoInfo.height) {
		blockers.push("output size differs from source");
	}

	return blockers;
}

/** Kept time ranges after removing the trim regions, clamped to the duration. */
export function computeKeptSegments(
	durationSec: number,
	trimRegions?: TrimRegion[],
): Array<{ startSec: number; endSec: number }> {
	if (!trimRegions || trimRegions.length === 0) {
		return [{ startSec: 0, endSec: durationSec }];
	}

	const sorted = [...trimRegions].sort((a, b) => a.startMs - b.startMs);
	const segments: Array<{ startSec: number; endSec: number }> = [];
	let cursor = 0;

	for (const trim of sorted) {
		const trimStart = Math.max(0, trim.startMs / 1000);
		const trimEnd = Math.min(durationSec, trim.endMs / 1000);
		if (cursor < trimStart) {
			segments.push({ startSec: cursor, endSec: trimStart });
		}
		cursor = Math.max(cursor, trimEnd);
	}

	if (cursor < durationSec) {
		segments.push({ startSec: cursor, endSec: durationSec });
	}

	return segments.filter((segment) => segment.endSec - segment.startSec > EPSILON);
}

export interface TrimRemuxResult {
	/** Null when the output was streamed to disk. */
	blob: Blob | null;
}

/**
 * Copies the kept range of an MP4 to a new MP4 without touching the encoded samples.
 * Only supports a single kept range (cut head and/or tail); returns null when the
 * conversion cannot preserve every track, so the caller falls back to re-encoding.
 */
export async function remuxTrimmedMp4({
	sourceBlob,
	startSec,
	endSec,
	streamWriter,
	onProgress,
	isCancelled,
	registerCancel,
}: {
	sourceBlob: Blob;
	startSec: number;
	endSec: number;
	streamWriter?: ExportStreamWriter | null;
	onProgress?: (progress: number) => void;
	isCancelled?: () => boolean;
	registerCancel?: (cancel: () => void) => void;
}): Promise<TrimRemuxResult | null> {
	const input = new Input({ source: new BlobSource(sourceBlob), formats: ALL_FORMATS });

	let target: BufferTarget | null = null;
	let output: Output;
	if (streamWriter) {
		output = new Output({
			format: new Mp4OutputFormat({ fastStart: "reserve" }),
			target: new StreamTarget(
				new WritableStream<{ type: "write"; data: Uint8Array; position: number }>({
					write: (chunk) => streamWriter.write({ position: chunk.position, data: chunk.data }),
				}),
				{ chunked: true },
			),
		});
	} else {
		target = new BufferTarget();
		output = new Output({ format: new Mp4OutputFormat({ fastStart: "in-memory" }), target });
	}

	const conversion = await Conversion.init({
		input,
		output,
		trim: { start: startSec, end: endSec },
		showWarnings: false,
	});

	// Any discarded track means the copy would silently change the output, so bail out
	// and let the regular decode/encode path handle it.
	if (!conversion.isValid || conversion.discardedTracks.length > 0) {
		await output.cancel().catch(() => undefined);
		return null;
	}

	if (onProgress) {
		conversion.onProgress = onProgress;
	}
	registerCancel?.(() => {
		void conversion.cancel().catch(() => undefined);
	});

	try {
		await conversion.execute();
	} catch (error) {
		await output.cancel().catch(() => undefined);
		if (isCancelled?.()) return null;
		throw error;
	}

	if (streamWriter) {
		await streamWriter.close(true);
		return { blob: null };
	}

	const buffer = target?.buffer;
	if (!buffer) return null;
	return { blob: new Blob([buffer], { type: "video/mp4" }) };
}
