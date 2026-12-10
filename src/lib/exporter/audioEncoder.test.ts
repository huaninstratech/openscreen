import { afterEach, describe, expect, it, vi } from "vitest";
import {
	AudioProcessor,
	downmixPlanarChannelsForExport,
	splitKeptSegmentsBySpeed,
	wsolaTimeStretch,
} from "./audioEncoder";

describe("AudioProcessor.selectSupportedExportCodec", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("falls back to stereo when the source channel count cannot be encoded", async () => {
		const isConfigSupported = vi.fn(async (config: AudioEncoderConfig) => ({
			config,
			supported:
				config.codec === "mp4a.40.2" &&
				config.sampleRate === 44100 &&
				config.numberOfChannels === 2,
		}));
		vi.stubGlobal("AudioEncoder", { isConfigSupported });

		const codec = await AudioProcessor.selectSupportedExportCodec(44100, 8);

		expect(codec).toMatchObject({
			encoderCodec: "mp4a.40.2",
			muxerCodec: "aac",
			sampleRate: 44100,
			numberOfChannels: 2,
		});
		expect(isConfigSupported).toHaveBeenCalledWith({
			codec: "mp4a.40.2",
			sampleRate: 44100,
			numberOfChannels: 8,
			bitrate: 128000,
		});
		expect(isConfigSupported).toHaveBeenCalledWith({
			codec: "mp4a.40.2",
			sampleRate: 44100,
			numberOfChannels: 2,
			bitrate: 128000,
		});
	});
});

describe("downmixPlanarChannelsForExport", () => {
	it("preserves non-front Windows system audio channels when exporting stereo", () => {
		const sourcePlanes = Array.from({ length: 8 }, (_, channel) => {
			const plane = new Float32Array(2);
			if (channel === 2) {
				plane[0] = 0.8;
				plane[1] = 0.4;
			}
			if (channel === 6) {
				plane[0] = 0.2;
				plane[1] = 0.1;
			}
			return plane;
		});

		const stereo = downmixPlanarChannelsForExport(sourcePlanes, 2);

		expect(stereo[0]).toBeGreaterThan(0);
		expect(stereo[1]).toBeGreaterThan(0);
		expect(stereo[2]).toBeGreaterThan(0);
		expect(stereo[3]).toBeGreaterThan(0);
	});

	it("duplicates mono microphone audio when exporting stereo", () => {
		const mono = new Float32Array([0.25, -0.5]);

		const stereo = downmixPlanarChannelsForExport([mono], 2);

		expect(Array.from(stereo)).toEqual([0.25, -0.5, 0.25, -0.5]);
	});
});

describe("splitKeptSegmentsBySpeed", () => {
	it("keeps segments at 1x without speed regions", () => {
		expect(splitKeptSegmentsBySpeed([{ startSec: 0, endSec: 5 }])).toEqual([
			{ startSec: 0, endSec: 5, speed: 1 },
		]);
	});

	it("splits a kept segment around a speed region", () => {
		expect(
			splitKeptSegmentsBySpeed(
				[{ startSec: 0, endSec: 10 }],
				[{ id: "s", startMs: 2000, endMs: 6000, speed: 2 }],
			),
		).toEqual([
			{ startSec: 0, endSec: 2, speed: 1 },
			{ startSec: 2, endSec: 6, speed: 2 },
			{ startSec: 6, endSec: 10, speed: 1 },
		]);
	});

	it("clips speed regions to the kept segment", () => {
		expect(
			splitKeptSegmentsBySpeed(
				[{ startSec: 4, endSec: 8 }],
				[{ id: "s", startMs: 2000, endMs: 6000, speed: 0.5 }],
			),
		).toEqual([
			{ startSec: 4, endSec: 6, speed: 0.5 },
			{ startSec: 6, endSec: 8, speed: 1 },
		]);
	});
});

describe("wsolaTimeStretch", () => {
	const sampleRate = 48000;
	const input = new Float32Array(sampleRate).map((_, i) =>
		Math.sin((2 * Math.PI * 440 * i) / sampleRate),
	);

	it("returns a copy at 1x", () => {
		const output = wsolaTimeStretch(input, 1, sampleRate);
		expect(output).not.toBe(input);
		expect(Array.from(output)).toEqual(Array.from(input));
	});

	it("halves the length when doubled in speed", () => {
		const output = wsolaTimeStretch(input, 2, sampleRate);
		expect(output.length).toBe(sampleRate / 2);
	});

	it("doubles the length when halved in speed", () => {
		const output = wsolaTimeStretch(input, 0.5, sampleRate);
		expect(output.length).toBe(sampleRate * 2);
	});

	it("preserves signal energy instead of going silent", () => {
		const output = wsolaTimeStretch(input, 1.5, sampleRate);
		const rms = Math.sqrt(output.reduce((sum, sample) => sum + sample * sample, 0) / output.length);
		// A 440 Hz sine has an RMS of ~0.707; allow generous slack for WSOLA artifacts.
		expect(rms).toBeGreaterThan(0.4);
		expect(rms).toBeLessThan(1);
	});
});
