import { useEffect, useRef, useState } from "react";
import { formatRecordingElapsed } from "@/lib/recordingElapsed";

/**
 * The frame drawn around the recorded display while a take runs. It exists because a
 * take the user did not start from the HUD (an MCP client's, typically) left no
 * always-visible sign that recording was on: the tray only says it on hover and the
 * HUD may be behind other windows.
 *
 * The window is transparent, full-display, click-through and content-protected, so
 * this is purely paint: a 2 px rim plus the running counter.
 */
export function RecordingFrame() {
	const startedAt = useRef(Date.now());
	const [elapsedSeconds, setElapsedSeconds] = useState(0);

	useEffect(() => {
		const update = () => setElapsedSeconds(Math.floor((Date.now() - startedAt.current) / 1000));
		update();
		const interval = window.setInterval(update, 500);
		return () => window.clearInterval(interval);
	}, []);

	return (
		<div
			className="pointer-events-none fixed inset-0 select-none"
			style={{ border: "2px solid rgba(248, 113, 113, 0.95)", boxSizing: "border-box" }}
		>
			<div className="absolute left-1/2 top-2 flex -translate-x-1/2 items-center gap-2 rounded-full bg-black/70 px-3 py-1 text-xs font-semibold text-white shadow-lg">
				<span className="h-2 w-2 animate-pulse rounded-full bg-[#f87171]" />
				<span className="tabular-nums">REC {formatRecordingElapsed(elapsedSeconds)}</span>
			</div>
		</div>
	);
}
