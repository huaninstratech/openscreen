import { describe, expect, it } from "vitest";
import { resolveTextStroke } from "./annotationTextStyle";

describe("resolveTextStroke", () => {
	it("is disabled when the width is missing or zero", () => {
		expect(resolveTextStroke({})).toBeNull();
		expect(resolveTextStroke({ textStrokeWidth: 0, textStrokeColor: "#fff" })).toBeNull();
	});

	it("scales the width with the render scale", () => {
		expect(resolveTextStroke({ textStrokeWidth: 3, textStrokeColor: "#ffffff" }, 2)).toEqual({
			width: 6,
			color: "#ffffff",
		});
	});

	it("falls back to black and ignores invalid widths", () => {
		expect(resolveTextStroke({ textStrokeWidth: 2 })).toEqual({ width: 2, color: "#000000" });
		expect(resolveTextStroke({ textStrokeWidth: Number.NaN })).toBeNull();
		expect(resolveTextStroke({ textStrokeWidth: 2 }, Number.NaN)).toBeNull();
	});
});
