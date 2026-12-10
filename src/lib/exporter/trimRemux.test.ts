import { describe, expect, it } from "vitest";
import { computeKeptSegments, getTrimRemuxBlockers, type TrimRemuxConfig } from "./trimRemux";

const defaultCrop = { x: 0, y: 0, width: 1, height: 1 };

function createConfig(overrides: Partial<TrimRemuxConfig> = {}): TrimRemuxConfig {
	return {
		width: 1920,
		height: 1080,
		trimRegions: [{ id: "trim", startMs: 1000, endMs: 2000 }],
		speedRegions: [],
		zoomRegions: [],
		annotationRegions: [],
		cropRegion: defaultCrop,
		showShadow: false,
		shadowIntensity: 0,
		showBlur: false,
		...overrides,
	};
}

const videoInfo = { width: 1920, height: 1080 };

describe("getTrimRemuxBlockers", () => {
	it("allows a pure cut with no visual changes", () => {
		expect(getTrimRemuxBlockers(createConfig(), videoInfo)).toEqual([]);
	});

	it("requires trims and rejects effects that need re-rendering", () => {
		expect(getTrimRemuxBlockers(createConfig({ trimRegions: [] }), videoInfo)).toContain(
			"no trim regions",
		);
		expect(getTrimRemuxBlockers(createConfig({ showShadow: true }), videoInfo)).toContain(
			"shadow is enabled",
		);
		expect(
			getTrimRemuxBlockers(
				createConfig({ speedRegions: [{ id: "s", startMs: 0, endMs: 1000, speed: 2 }] }),
				videoInfo,
			),
		).toContain("speed regions are present");
		expect(getTrimRemuxBlockers(createConfig({ cursorScale: 1 }), videoInfo)).toContain(
			"editable cursor overlay is enabled",
		);
	});

	it("ignores speed regions that do not actually change speed", () => {
		expect(
			getTrimRemuxBlockers(
				createConfig({ speedRegions: [{ id: "s", startMs: 0, endMs: 1000, speed: 1 }] }),
				videoInfo,
			),
		).toEqual([]);
	});
});

describe("computeKeptSegments", () => {
	it("returns the whole timeline when nothing is trimmed", () => {
		expect(computeKeptSegments(10, [])).toEqual([{ startSec: 0, endSec: 10 }]);
	});

	it("removes a middle region", () => {
		expect(computeKeptSegments(10, [{ id: "a", startMs: 2000, endMs: 4000 }])).toEqual([
			{ startSec: 0, endSec: 2 },
			{ startSec: 4, endSec: 10 },
		]);
	});

	it("merges overlapping trims and clamps to the duration", () => {
		expect(
			computeKeptSegments(10, [
				{ id: "a", startMs: 2000, endMs: 6000 },
				{ id: "b", startMs: 3000, endMs: 4000 },
				{ id: "c", startMs: 9000, endMs: 12000 },
			]),
		).toEqual([
			{ startSec: 0, endSec: 2 },
			{ startSec: 6, endSec: 9 },
		]);
	});

	it("drops the leading segment when the video starts with a trim", () => {
		expect(computeKeptSegments(10, [{ id: "a", startMs: 0, endMs: 3000 }])).toEqual([
			{ startSec: 3, endSec: 10 },
		]);
	});
});
