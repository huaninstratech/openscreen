export interface ResolvedTextStroke {
	/** Stroke width in output pixels (already scaled). */
	width: number;
	color: string;
}

/**
 * Resolves the optional text outline for an annotation style. The stored width is in
 * pixels at 100% scale, so callers pass their render scale (preview = 1, export =
 * output/preview ratio). Returns null when the outline is disabled.
 */
export function resolveTextStroke(
	style: { textStrokeWidth?: number; textStrokeColor?: string },
	scaleFactor = 1,
): ResolvedTextStroke | null {
	const rawWidth = style.textStrokeWidth ?? 0;
	if (!Number.isFinite(rawWidth) || rawWidth <= 0 || !Number.isFinite(scaleFactor)) {
		return null;
	}

	return {
		width: rawWidth * scaleFactor,
		color: style.textStrokeColor || "#000000",
	};
}
