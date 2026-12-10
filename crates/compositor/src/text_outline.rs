//! Directions used to fake a text outline by redrawing the glyphs a few times.
//!
//! None of the three text backends exposes a cheap "stroke this text" primitive:
//! Windows draws through `IDWriteTextLayout`, macOS through CoreText, Linux
//! through its own rasteriser. But all of them already know how to fill text at
//! an arbitrary offset, so an outline of radius `r` is the union of the glyph
//! shifted in every direction of a circle of radius `r`, painted in the outline
//! colour *before* the fill. The fill then covers the inner half, exactly like
//! `CanvasRenderingContext2D.strokeText` followed by `fillText`.
//!
//! Twelve directions keep the rim even at the widths the inspector offers
//! (up to a few px at 1080p); the cost is paid once per rasterisation because
//! text textures are cached by their spec.

/// Unit offsets around the circle, starting at 3 o'clock (12 directions).
pub const OUTLINE_DIRECTIONS: [(f32, f32); 12] = [
	(1.0, 0.0),
	(0.866_025_4, 0.5),
	(0.5, 0.866_025_4),
	(0.0, 1.0),
	(-0.5, 0.866_025_4),
	(-0.866_025_4, 0.5),
	(-1.0, 0.0),
	(-0.866_025_4, -0.5),
	(-0.5, -0.866_025_4),
	(0.0, -1.0),
	(0.5, -0.866_025_4),
	(0.866_025_4, -0.5),
];

/// Offsets in pixels for an outline of `radius` px. Empty when the outline is off.
pub fn outline_offsets(radius: f32) -> impl Iterator<Item = (f32, f32)> {
	let radius = if radius.is_finite() && radius > 0.0 {
		radius
	} else {
		0.0
	};
	OUTLINE_DIRECTIONS.into_iter().filter_map(move |(dx, dy)| {
		if radius > 0.0 {
			Some((dx * radius, dy * radius))
		} else {
			None
		}
	})
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn no_offsets_without_radius() {
		assert_eq!(outline_offsets(0.0).count(), 0);
		assert_eq!(outline_offsets(-3.0).count(), 0);
		assert_eq!(outline_offsets(f32::NAN).count(), 0);
	}

	#[test]
	fn offsets_sit_on_the_circle() {
		for (dx, dy) in outline_offsets(4.0) {
			assert!((dx.hypot(dy) - 4.0).abs() < 1e-3);
		}
		assert_eq!(outline_offsets(4.0).count(), OUTLINE_DIRECTIONS.len());
	}
}
