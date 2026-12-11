import { describe, expect, it } from "vitest";
import { formatRecordingElapsed } from "./recordingElapsed";

describe("formatRecordingElapsed", () => {
	it("formats minutes and seconds below an hour", () => {
		expect(formatRecordingElapsed(0)).toBe("00:00");
		expect(formatRecordingElapsed(9)).toBe("00:09");
		expect(formatRecordingElapsed(75)).toBe("01:15");
		expect(formatRecordingElapsed(3599)).toBe("59:59");
	});

	it("adds hours above an hour", () => {
		expect(formatRecordingElapsed(3600)).toBe("1:00:00");
		expect(formatRecordingElapsed(3725)).toBe("1:02:05");
	});

	it("floors fractions and clamps bad input", () => {
		expect(formatRecordingElapsed(12.9)).toBe("00:12");
		expect(formatRecordingElapsed(-5)).toBe("00:00");
		expect(formatRecordingElapsed(Number.NaN)).toBe("00:00");
	});
});
