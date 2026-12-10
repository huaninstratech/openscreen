import {
	BufferTarget,
	EncodedAudioPacketSource,
	EncodedPacket,
	EncodedVideoPacketSource,
	Mp4OutputFormat,
	Output,
	StreamTarget,
	WebMOutputFormat,
} from "mediabunny";
import type { ExportConfig } from "./types";

export type ExportAudioMuxerCodec = "aac" | "opus";

/** One positional write as produced by the MP4 muxer. */
export interface ExportStreamWrite {
	position: number;
	data: Uint8Array;
}

/**
 * Sink for writing the muxed MP4 straight to disk instead of buffering it in memory.
 * Implemented by the Electron renderer bridge (see VideoEditor) so a multi-GB export
 * never has to exist twice in RAM.
 */
export interface ExportStreamWriter {
	write(chunk: ExportStreamWrite): Promise<void>;
	close(success: boolean): Promise<void>;
}

export class VideoMuxer {
	private output: Output | null = null;
	private videoSource: EncodedVideoPacketSource | null = null;
	private audioSource: EncodedAudioPacketSource | null = null;
	private hasAudio: boolean;
	private target: BufferTarget | null = null;
	private config: ExportConfig;
	private audioCodec: ExportAudioMuxerCodec;
	private streamWriter: ExportStreamWriter | null;
	private finalized = false;

	constructor(
		config: ExportConfig,
		hasAudio = false,
		audioCodec: ExportAudioMuxerCodec = "aac",
		streamWriter: ExportStreamWriter | null = null,
	) {
		this.config = config;
		this.hasAudio = hasAudio;
		this.audioCodec = audioCodec;
		this.streamWriter = streamWriter;
	}

	async initialize(): Promise<void> {
		const container = this.config.container ?? "mp4";

		if (this.streamWriter) {
			// "reserve" keeps the moov header space up front so the file is streamable
			// while the mdat is written incrementally through the IPC sink.
			this.output = new Output({
				format:
					container === "webm"
						? new WebMOutputFormat()
						: new Mp4OutputFormat({ fastStart: "reserve" }),
				target: new StreamTarget(
					new WritableStream<{ type: "write"; data: Uint8Array; position: number }>({
						write: (chunk) =>
							this.streamWriter!.write({ position: chunk.position, data: chunk.data }),
					}),
					{ chunked: true },
				),
			});
		} else {
			this.target = new BufferTarget();
			this.output = new Output({
				format:
					container === "webm"
						? new WebMOutputFormat()
						: new Mp4OutputFormat({
								fastStart: "in-memory",
							}),
				target: this.target,
			});
		}

		// Codec is deduced from the chunk metadata.
		this.videoSource = new EncodedVideoPacketSource(container === "webm" ? "vp9" : "avc");
		this.output.addVideoTrack(this.videoSource, {
			frameRate: this.config.frameRate,
		});

		if (this.hasAudio) {
			this.audioSource = new EncodedAudioPacketSource(this.audioCodec);
			this.output.addAudioTrack(this.audioSource);
		}

		await this.output.start();
	}

	async addVideoChunk(chunk: EncodedVideoChunk, meta?: EncodedVideoChunkMetadata): Promise<void> {
		if (!this.videoSource) {
			throw new Error("Muxer not initialized");
		}

		const packet = EncodedPacket.fromEncodedChunk(chunk);

		await this.videoSource.add(packet, meta);
	}

	async addAudioChunk(chunk: EncodedAudioChunk, meta?: EncodedAudioChunkMetadata): Promise<void> {
		if (!this.audioSource) {
			throw new Error("Audio not configured for this muxer");
		}

		const packet = EncodedPacket.fromEncodedChunk(chunk);

		await this.audioSource.add(packet, meta);
	}

	async finalize(): Promise<Blob | null> {
		if (!this.output) {
			throw new Error("Muxer not initialized");
		}

		await this.output.finalize();
		this.finalized = true;

		if (this.streamWriter) {
			await this.streamWriter.close(true);
			return null;
		}

		const buffer = this.target?.buffer;
		if (!buffer) {
			throw new Error("Failed to finalize output");
		}

		const mimeType = (this.config.container ?? "mp4") === "webm" ? "video/webm" : "video/mp4";
		return new Blob([buffer], { type: mimeType });
	}

	/** Aborts the output and releases the stream writer without a valid file. */
	async cancel(): Promise<void> {
		if (this.finalized) return;
		this.finalized = true;

		try {
			await this.output?.cancel();
		} catch {
			/* output may already be errored */
		}

		if (this.streamWriter) {
			await this.streamWriter.close(false).catch(() => undefined);
		}
		this.output = null;
		this.videoSource = null;
		this.audioSource = null;
		this.target = null;
	}
}
