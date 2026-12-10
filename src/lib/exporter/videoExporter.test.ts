import { describe, expect, it } from "vitest";
import {
	getSourceCopyFastPathBlockers,
	isSourceContainerMatch,
	isSourceCopyFastPathEligible,
	resolveEncoderPreferences,
	resolveExportFrameRate,
	resolveVideoCodec,
	type VideoExporterConfig,
} from "./videoExporter";

function createConfig(overrides: Partial<VideoExporterConfig> = {}): VideoExporterConfig {
	return {
		videoUrl: "recording.mp4",
		width: 1920,
		height: 1080,
		frameRate: 60,
		bitrate: 30_000_000,
		wallpaper: "#000000",
		zoomRegions: [],
		trimRegions: [],
		speedRegions: [],
		showShadow: false,
		shadowIntensity: 0,
		showBlur: false,
		cropRegion: { x: 0, y: 0, width: 1, height: 1 },
		...overrides,
	};
}

describe("isSourceCopyFastPathEligible", () => {
	it("allows a no-op MP4 export at source dimensions", () => {
		expect(
			isSourceCopyFastPathEligible(createConfig(), {
				width: 1920,
				height: 1080,
			}),
		).toBe(true);
	});

	it("rejects timeline edits and frame-level effects", () => {
		const videoInfo = { width: 1920, height: 1080 };

		expect(
			isSourceCopyFastPathEligible(
				createConfig({ trimRegions: [{ id: "trim", startMs: 100, endMs: 200 }] }),
				videoInfo,
			),
		).toBe(false);
		expect(
			isSourceCopyFastPathEligible(
				createConfig({
					speedRegions: [{ id: "speed", startMs: 100, endMs: 200, speed: 1.5 }],
				}),
				videoInfo,
			),
		).toBe(false);
		expect(
			isSourceCopyFastPathEligible(
				createConfig({
					zoomRegions: [
						{
							id: "zoom",
							startMs: 100,
							endMs: 200,
							depth: 2,
							focus: { cx: 0.5, cy: 0.5 },
						},
					],
				}),
				videoInfo,
			),
		).toBe(false);
		expect(isSourceCopyFastPathEligible(createConfig({ showBlur: true }), videoInfo)).toBe(false);
	});

	it("rejects resizing and overlays", () => {
		const videoInfo = { width: 1920, height: 1080 };

		expect(isSourceCopyFastPathEligible(createConfig({ width: 1280 }), videoInfo)).toBe(false);
		expect(
			isSourceCopyFastPathEligible(
				createConfig({
					cursorScale: 2,
				}),
				videoInfo,
			),
		).toBe(false);
		expect(
			isSourceCopyFastPathEligible(
				createConfig({
					cursorScale: 2,
					cursorRecordingData: {
						version: 2,
						provider: "native",
						assets: [
							{
								id: "cursor",
								platform: "win32",
								imageDataUrl: "data:image/png;base64,AA==",
								width: 32,
								height: 32,
								hotspotX: 0,
								hotspotY: 0,
							},
						],
						samples: [{ timeMs: 0, cx: 0.5, cy: 0.5, visible: true, assetId: "cursor" }],
					},
				}),
				videoInfo,
			),
		).toBe(false);
	});
});

describe("getSourceCopyFastPathBlockers", () => {
	it("reports the source-size mismatch that blocks copy-only export", () => {
		expect(
			getSourceCopyFastPathBlockers(createConfig({ height: 1080 }), {
				width: 1920,
				height: 1032,
			}),
		).toContain("output-size 1920x1080 differs from source 1920x1032");
	});
});

describe("resolveExportFrameRate", () => {
	it("caps the requested rate at the source frame rate", () => {
		expect(resolveExportFrameRate(60, 30)).toBe(30);
		expect(resolveExportFrameRate(60, 29.97)).toBe(29.97);
	});

	it("keeps the requested rate when the source is faster", () => {
		expect(resolveExportFrameRate(30, 60)).toBe(30);
		expect(resolveExportFrameRate(60, 60)).toBe(60);
	});

	it("falls back to sane values for bad input", () => {
		expect(resolveExportFrameRate(60, Number.NaN)).toBe(60);
		expect(resolveExportFrameRate(Number.NaN, 30)).toBe(30);
		expect(resolveExportFrameRate(60, 1)).toBe(10);
	});
});

describe("resolveEncoderPreferences", () => {
	it("defaults to software-first on Windows and hardware-first elsewhere", () => {
		expect(resolveEncoderPreferences("Mozilla/5.0 (Windows NT 10.0)")).toEqual([
			"prefer-software",
			"prefer-hardware",
		]);
		expect(resolveEncoderPreferences("Mozilla/5.0 (Macintosh)")).toEqual([
			"prefer-hardware",
			"prefer-software",
		]);
	});

	it("honours an explicit preference while keeping a fallback", () => {
		expect(resolveEncoderPreferences("Mozilla/5.0 (Windows NT 10.0)", "hardware")).toEqual([
			"prefer-hardware",
			"prefer-software",
		]);
		expect(resolveEncoderPreferences("Mozilla/5.0 (Macintosh)", "software")).toEqual([
			"prefer-software",
			"prefer-hardware",
		]);
	});
});

describe("resolveVideoCodec", () => {
	it("picks a codec the container can hold", () => {
		expect(resolveVideoCodec("mp4")).toBe("avc1.640033");
		expect(resolveVideoCodec("webm")).toBe("vp09.00.10.08");
	});

	it("keeps an explicit codec", () => {
		expect(resolveVideoCodec("mp4", "av01.0.04M.08")).toBe("av01.0.04M.08");
	});
});

describe("isSourceContainerMatch", () => {
	it("matches by blob type", () => {
		expect(isSourceContainerMatch("x", { type: "video/mp4" }, "mp4")).toBe(true);
		expect(isSourceContainerMatch("x", { type: "video/webm" }, "webm")).toBe(true);
		expect(isSourceContainerMatch("x", { type: "video/webm" }, "mp4")).toBe(false);
	});

	it("matches by file extension when the type is unknown", () => {
		expect(isSourceContainerMatch("/tmp/recording.webm", { type: "" }, "webm")).toBe(true);
		expect(isSourceContainerMatch("/tmp/recording.mp4", { type: "" }, "webm")).toBe(false);
	});
});
