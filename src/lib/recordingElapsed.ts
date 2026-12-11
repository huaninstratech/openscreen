/**
 * mm:ss below an hour, h:mm:ss above it. The tray's recording status shows this so
 * the user can tell a take is still running (and how long) even when the recording
 * HUD is hidden or driven by an MCP client rather than by hand.
 */
export function formatRecordingElapsed(totalSeconds: number): string {
	const seconds = Number.isFinite(totalSeconds) ? Math.max(0, Math.floor(totalSeconds)) : 0;
	const hours = Math.floor(seconds / 3600);
	const minutes = Math.floor((seconds % 3600) / 60);
	const rest = seconds % 60;
	const pad = (value: number) => String(value).padStart(2, "0");

	return hours > 0 ? `${hours}:${pad(minutes)}:${pad(rest)}` : `${pad(minutes)}:${pad(rest)}`;
}
