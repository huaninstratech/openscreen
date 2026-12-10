import { WebDemuxer } from "web-demuxer";
import type { SpeedRegion, TrimRegion } from "@/components/video-editor/types";
import type { ExportAudioMuxerCodec, VideoMuxer } from "./muxer";
import { computeKeptSegments } from "./trimRemux";

const AUDIO_BITRATE = 128_000;
const DECODE_BACKPRESSURE_LIMIT = 20;
const MIN_SPEED_REGION_DELTA_MS = 0.0001;
const SPEED_EPSILON = 0.0001;
// WSOLA analysis parameters, in seconds.
const WSOLA_FRAME_SEC = 0.02;
const WSOLA_SEARCH_SEC = 0.008;

export interface ExportAudioCodec {
	encoderCodec: string;
	muxerCodec: ExportAudioMuxerCodec;
	label: string;
	sampleRate: number;
	numberOfChannels: number;
}

type ExportAudioCodecCandidate = Omit<ExportAudioCodec, "sampleRate" | "numberOfChannels">;

const EXPORT_AUDIO_CODECS: ExportAudioCodecCandidate[] = [
	{ encoderCodec: "mp4a.40.2", muxerCodec: "aac", label: "AAC" },
	{ encoderCodec: "opus", muxerCodec: "opus", label: "Opus" },
];

function averageChannels(sourcePlanes: Float32Array[], frame: number) {
	let mixed = 0;
	for (const plane of sourcePlanes) {
		mixed += plane[frame] ?? 0;
	}
	return mixed / Math.max(1, sourcePlanes.length);
}

function weightedSample(
	sourcePlanes: Float32Array[],
	frame: number,
	weights: Array<[channel: number, weight: number]>,
) {
	let mixed = 0;
	let weightSum = 0;
	for (const [channel, weight] of weights) {
		const sample = sourcePlanes[channel]?.[frame];
		if (typeof sample !== "number") {
			continue;
		}
		mixed += sample * weight;
		weightSum += weight;
	}
	return weightSum > 0 ? mixed / weightSum : averageChannels(sourcePlanes, frame);
}

function getStereoDownmixWeights(sourceChannels: number) {
	const centerWeight = Math.SQRT1_2;
	const surroundWeight = Math.SQRT1_2;
	const lfeWeight = 0.5;

	if (sourceChannels >= 8) {
		// Windows 7.1 order: FL, FR, FC, LFE, BL, BR, SL, SR.
		return {
			left: [
				[0, 1],
				[2, centerWeight],
				[3, lfeWeight],
				[4, surroundWeight],
				[6, surroundWeight],
			] satisfies Array<[number, number]>,
			right: [
				[1, 1],
				[2, centerWeight],
				[3, lfeWeight],
				[5, surroundWeight],
				[7, surroundWeight],
			] satisfies Array<[number, number]>,
		};
	}

	if (sourceChannels >= 6) {
		// Windows 5.1 order: FL, FR, FC, LFE, BL, BR.
		return {
			left: [
				[0, 1],
				[2, centerWeight],
				[3, lfeWeight],
				[4, surroundWeight],
			] satisfies Array<[number, number]>,
			right: [
				[1, 1],
				[2, centerWeight],
				[3, lfeWeight],
				[5, surroundWeight],
			] satisfies Array<[number, number]>,
		};
	}

	if (sourceChannels >= 4) {
		return {
			left: [
				[0, 1],
				[2, surroundWeight],
			] satisfies Array<[number, number]>,
			right: [
				[1, 1],
				[3, surroundWeight],
			] satisfies Array<[number, number]>,
		};
	}

	return {
		left: [
			[0, 1],
			[2, centerWeight],
		] satisfies Array<[number, number]>,
		right: [
			[1, 1],
			[2, centerWeight],
		] satisfies Array<[number, number]>,
	};
}

export function downmixPlanarChannelsForExport(
	sourcePlanes: Float32Array[],
	targetChannels: number,
): Float32Array {
	const frameCount = sourcePlanes[0]?.length ?? 0;
	const output = new Float32Array(frameCount * targetChannels);

	if (targetChannels === 1) {
		for (let frame = 0; frame < frameCount; frame++) {
			output[frame] = averageChannels(sourcePlanes, frame);
		}
		return output;
	}

	if (targetChannels !== 2) {
		throw new Error(`Unsupported target channel count: ${targetChannels}`);
	}

	if (sourcePlanes.length === 1) {
		output.set(sourcePlanes[0], 0);
		output.set(sourcePlanes[0], frameCount);
		return output;
	}

	if (sourcePlanes.length === 2) {
		output.set(sourcePlanes[0], 0);
		output.set(sourcePlanes[1], frameCount);
		return output;
	}

	const weights = getStereoDownmixWeights(sourcePlanes.length);
	for (let frame = 0; frame < frameCount; frame++) {
		output[frame] = weightedSample(sourcePlanes, frame, weights.left);
		output[frameCount + frame] = weightedSample(sourcePlanes, frame, weights.right);
	}
	return output;
}

/**
 * Splits kept segments at speed-region boundaries, mirroring the video timeline
 * semantics. Segments outside any speed region play at 1x.
 */
export function splitKeptSegmentsBySpeed(
	segments: Array<{ startSec: number; endSec: number }>,
	speedRegions?: SpeedRegion[],
): Array<{ startSec: number; endSec: number; speed: number }> {
	if (!speedRegions || speedRegions.length === 0) {
		return segments.map((segment) => ({ ...segment, speed: 1 }));
	}

	const result: Array<{ startSec: number; endSec: number; speed: number }> = [];
	for (const segment of segments) {
		const overlapping = speedRegions
			.filter(
				(region) =>
					region.startMs / 1000 < segment.endSec && region.endMs / 1000 > segment.startSec,
			)
			.sort((a, b) => a.startMs - b.startMs);

		if (overlapping.length === 0) {
			result.push({ ...segment, speed: 1 });
			continue;
		}

		let cursor = segment.startSec;
		for (const region of overlapping) {
			const regionStart = Math.max(region.startMs / 1000, segment.startSec);
			const regionEnd = Math.min(region.endMs / 1000, segment.endSec);
			if (cursor < regionStart) {
				result.push({ startSec: cursor, endSec: regionStart, speed: 1 });
			}
			result.push({ startSec: regionStart, endSec: regionEnd, speed: region.speed });
			cursor = regionEnd;
		}
		if (cursor < segment.endSec) {
			result.push({ startSec: cursor, endSec: segment.endSec, speed: 1 });
		}
	}
	return result.filter((segment) => segment.endSec - segment.startSec > SPEED_EPSILON);
}

/**
 * Time-stretches `input` by `speed` (2 = twice as fast, half the length) with WSOLA,
 * which preserves pitch by overlap-adding similar input frames instead of resampling.
 */
export function wsolaTimeStretch(
	input: Float32Array,
	speed: number,
	sampleRate = 48000,
): Float32Array {
	if (!(speed > 0) || Math.abs(speed - 1) <= SPEED_EPSILON) {
		return input.slice();
	}

	const outputLength = Math.max(1, Math.round(input.length / speed));
	const frameLength = Math.max(32, Math.round(WSOLA_FRAME_SEC * sampleRate));
	const synthesisHop = Math.floor(frameLength / 2);
	const analysisHop = Math.max(1, Math.round(synthesisHop * speed));
	const searchRadius = Math.max(1, Math.round(WSOLA_SEARCH_SEC * sampleRate));

	const window = new Float32Array(frameLength);
	for (let i = 0; i < frameLength; i++) {
		window[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / frameLength);
	}

	const output = new Float32Array(outputLength);
	const normalizer = new Float32Array(outputLength);

	const maxStart = Math.max(0, input.length - frameLength);
	const expected = new Float32Array(synthesisHop);

	for (let outPos = 0, frameIndex = 0; outPos < outputLength; frameIndex++) {
		const nominalStart = Math.min(maxStart, frameIndex * analysisHop);

		// Pick the offset near the nominal position whose overlap best continues the
		// previous frame (max normalized cross-correlation).
		let bestStart = nominalStart;
		if (frameIndex > 0) {
			let bestScore = -Infinity;
			const lower = Math.max(0, nominalStart - searchRadius);
			const upper = Math.min(maxStart, nominalStart + searchRadius);
			for (let candidate = lower; candidate <= upper; candidate++) {
				let correlation = 0;
				let energy = 0;
				for (let i = 0; i < synthesisHop; i++) {
					const sample = input[candidate + i];
					correlation += sample * expected[i];
					energy += sample * sample;
				}
				const score = correlation / Math.sqrt(energy + 1e-9);
				if (score > bestScore) {
					bestScore = score;
					bestStart = candidate;
				}
			}
		}

		for (let i = 0; i < frameLength && outPos + i < outputLength; i++) {
			output[outPos + i] += window[i] * input[bestStart + i];
			// Normalize by the window sum (not its square) so Hann overlap-add is unity gain.
			normalizer[outPos + i] += window[i];
		}

		// The natural continuation of this frame is what the next frame should match.
		for (let i = 0; i < synthesisHop; i++) {
			expected[i] = input[Math.min(input.length - 1, bestStart + synthesisHop + i)];
		}

		outPos += synthesisHop;
	}

	// Near the very edges of the signal the window (and thus the overlap sum) is close
	// to zero; dividing there would amplify numerical noise into huge samples.
	for (let i = 0; i < outputLength; i++) {
		if (normalizer[i] > 1e-3) {
			output[i] /= normalizer[i];
		}
	}

	return output;
}

export class AudioProcessor {
	private cancelled = false;

	static async selectSupportedExportCodec(
		sampleRate: number,
		numberOfChannels: number,
		preferredMuxerCodec?: ExportAudioMuxerCodec,
	): Promise<ExportAudioCodec | null> {
		const channelOptions = [numberOfChannels];
		if (numberOfChannels > 2) {
			channelOptions.push(2);
		}

		if (!channelOptions.includes(1)) {
			channelOptions.push(1);
		}

		// Prefer the codec the output container can hold (AAC for MP4, Opus for WebM).
		const codecs = preferredMuxerCodec
			? [
					...EXPORT_AUDIO_CODECS.filter((codec) => codec.muxerCodec === preferredMuxerCodec),
					...EXPORT_AUDIO_CODECS.filter((codec) => codec.muxerCodec !== preferredMuxerCodec),
				]
			: EXPORT_AUDIO_CODECS;

		for (const codec of codecs) {
			for (const channels of channelOptions) {
				const support = await AudioEncoder.isConfigSupported({
					codec: codec.encoderCodec,
					sampleRate,
					numberOfChannels: channels,
					bitrate: AUDIO_BITRATE,
				});
				if (support.supported) {
					return { ...codec, sampleRate, numberOfChannels: channels };
				}
			}
		}

		return null;
	}

	static async selectSupportedExportCodecForSource(
		demuxer: WebDemuxer,
		preferredMuxerCodec?: ExportAudioMuxerCodec,
	): Promise<ExportAudioCodec | null> {
		let audioConfig: AudioDecoderConfig;
		try {
			audioConfig = await demuxer.getDecoderConfig("audio");
		} catch {
			return null;
		}

		const codecCheck = await AudioDecoder.isConfigSupported(audioConfig);
		if (!codecCheck.supported) {
			console.warn("[AudioProcessor] Audio codec not supported:", audioConfig.codec);
			return null;
		}

		return AudioProcessor.selectSupportedExportCodec(
			audioConfig.sampleRate || 48000,
			audioConfig.numberOfChannels || 2,
			preferredMuxerCodec,
		);
	}

	/**
	 * Two modes: no speed regions uses the fast WebCodecs trim-only pipeline; speed
	 * regions use the pitch-preserving rendered timeline pipeline.
	 */
	async process(
		demuxer: WebDemuxer,
		muxer: VideoMuxer,
		_videoUrl: string,
		trimRegions: TrimRegion[] | undefined,
		speedRegions: SpeedRegion[] | undefined,
		validatedDurationSec: number,
		exportCodec: ExportAudioCodec,
	): Promise<void> {
		const sortedTrims = trimRegions ? [...trimRegions].sort((a, b) => a.startMs - b.startMs) : [];
		const sortedSpeedRegions = speedRegions
			? [...speedRegions]
					.filter((region) => region.endMs - region.startMs > MIN_SPEED_REGION_DELTA_MS)
					.sort((a, b) => a.startMs - b.startMs)
			: [];

		// Speed edits are rendered offline with pitch-preserving time stretching.
		if (sortedSpeedRegions.length > 0) {
			await this.renderSpeedAdjustedAudioOffline(
				demuxer,
				muxer,
				sortedTrims,
				sortedSpeedRegions,
				validatedDurationSec,
				exportCodec,
			);
			return;
		}

		// No speed edits: demux/decode/encode with trim timestamp remap. The +0.5s mirrors
		// streamingDecoder.decodeAll's read window so both paths read the same distance past
		// the validated duration boundary.
		const readEndSec = validatedDurationSec + 0.5;
		await this.processTrimOnlyAudio(demuxer, muxer, sortedTrims, readEndSec, exportCodec);
	}

	// Trim-only path, used for projects without speed regions.
	private async processTrimOnlyAudio(
		demuxer: WebDemuxer,
		muxer: VideoMuxer,
		sortedTrims: TrimRegion[],
		readEndSec?: number,
		exportCodec?: ExportAudioCodec,
	): Promise<void> {
		let audioConfig: AudioDecoderConfig;
		try {
			audioConfig = await demuxer.getDecoderConfig("audio");
		} catch {
			console.warn("[AudioProcessor] No audio track found, skipping");
			return;
		}

		const codecCheck = await AudioDecoder.isConfigSupported(audioConfig);
		if (!codecCheck.supported) {
			console.warn("[AudioProcessor] Audio codec not supported:", audioConfig.codec);
			return;
		}

		const sampleRate = audioConfig.sampleRate || 48000;
		const channels = audioConfig.numberOfChannels || 2;
		const selectedCodec =
			exportCodec ?? (await AudioProcessor.selectSupportedExportCodec(sampleRate, channels));
		if (!selectedCodec) {
			console.warn("[AudioProcessor] No supported audio export codec, skipping audio");
			return;
		}

		const outputSampleRate = selectedCodec.sampleRate || sampleRate;
		const outputChannels = selectedCodec.numberOfChannels || channels;
		const encodeConfig: AudioEncoderConfig = {
			codec: selectedCodec.encoderCodec,
			sampleRate: outputSampleRate,
			numberOfChannels: outputChannels,
			bitrate: AUDIO_BITRATE,
		};

		const encodeSupport = await AudioEncoder.isConfigSupported(encodeConfig);
		if (!encodeSupport.supported) {
			console.warn(
				`[AudioProcessor] ${selectedCodec.label} encoding not supported, skipping audio`,
			);
			return;
		}

		// Streaming: decoded frames are re-encoded as they arrive and encoded chunks are
		// fed to the muxer immediately, so memory stays bounded by the backpressure limits
		// instead of holding the whole track's PCM (and every encoded chunk) at once.
		let decodedFrameCount = 0;
		let encodedChunkCount = 0;
		let decodeError: Error | null = null;
		let encodeError: Error | null = null;
		let muxChain: Promise<void> = Promise.resolve();
		let muxError: Error | null = null;

		const encoder = new AudioEncoder({
			output: (chunk: EncodedAudioChunk, meta?: EncodedAudioChunkMetadata) => {
				encodedChunkCount++;
				muxChain = muxChain
					.then(() => muxer.addAudioChunk(chunk, meta))
					.catch((e) => {
						muxError = muxError ?? (e instanceof Error ? e : new Error(String(e)));
					});
			},
			error: (e: DOMException) => {
				console.error("[AudioProcessor] Encode error:", e);
				encodeError = new Error(`Audio encoder error: ${e.message}`);
			},
		});
		encoder.configure(encodeConfig);

		const decoder = new AudioDecoder({
			output: (data: AudioData) => {
				decodedFrameCount++;
				if (this.cancelled || encodeError) {
					data.close();
					return;
				}

				const timestampMs = data.timestamp / 1000;
				const trimOffsetMs = this.computeTrimOffset(timestampMs, sortedTrims);
				const adjustedTimestampUs = data.timestamp - trimOffsetMs * 1000;

				const adjusted = this.cloneForEncoding(
					data,
					Math.max(0, adjustedTimestampUs),
					outputChannels,
				);
				data.close();

				try {
					encoder.encode(adjusted);
				} finally {
					adjusted.close();
				}
			},
			error: (e: DOMException) => {
				console.error("[AudioProcessor] Decode error:", e);
				decodeError = new Error(`Audio decoder error: ${e.message}`);
			},
		});
		decoder.configure(audioConfig);

		const safeReadEndSec =
			typeof readEndSec === "number" && Number.isFinite(readEndSec)
				? Math.max(0, readEndSec)
				: undefined;
		const audioStream =
			safeReadEndSec !== undefined
				? demuxer.read("audio", 0, safeReadEndSec)
				: demuxer.read("audio");
		const reader = audioStream.getReader();

		try {
			while (!this.cancelled && !decodeError && !encodeError) {
				const { done, value: chunk } = await reader.read();
				if (done || !chunk) break;

				const timestampMs = chunk.timestamp / 1000;
				if (this.isInTrimRegion(timestampMs, sortedTrims)) continue;

				decoder.decode(chunk);

				while (
					(decoder.decodeQueueSize > DECODE_BACKPRESSURE_LIMIT ||
						encoder.encodeQueueSize > DECODE_BACKPRESSURE_LIMIT) &&
					!this.cancelled
				) {
					await new Promise((resolve) => setTimeout(resolve, 1));
				}
			}
		} finally {
			try {
				await reader.cancel();
			} catch {
				/* reader already closed */
			}
		}

		if (decoder.state === "configured") {
			await decoder.flush();
			decoder.close();
		}

		if (encoder.state === "configured") {
			await encoder.flush();
			encoder.close();
		}

		await muxChain;

		if (decodeError) throw decodeError;
		if (encodeError) throw encodeError;
		if (muxError) throw muxError;

		console.log(
			`[AudioProcessor] Processed ${decodedFrameCount} audio frames, encoded ${encodedChunkCount} chunks`,
		);
	}
	// Speed-aware path: renders the final audio timeline offline instead of replaying
	// it in real time. Each kept segment is time-stretched with WSOLA (pitch preserved),
	// laid into its slot of the output timeline, then encoded once.
	private async renderSpeedAdjustedAudioOffline(
		demuxer: WebDemuxer,
		muxer: VideoMuxer,
		sortedTrims: TrimRegion[],
		sortedSpeedRegions: SpeedRegion[],
		validatedDurationSec: number,
		exportCodec?: ExportAudioCodec,
	): Promise<void> {
		let audioConfig: AudioDecoderConfig;
		try {
			audioConfig = await demuxer.getDecoderConfig("audio");
		} catch {
			console.warn("[AudioProcessor] No audio track found, skipping");
			return;
		}

		const codecCheck = await AudioDecoder.isConfigSupported(audioConfig);
		if (!codecCheck.supported) {
			console.warn("[AudioProcessor] Audio codec not supported:", audioConfig.codec);
			return;
		}

		const sourcePlanes = await this.decodeAllAudioPlanes(
			demuxer,
			audioConfig,
			validatedDurationSec,
		);
		if (this.cancelled || !sourcePlanes || sourcePlanes[0].length === 0) {
			return;
		}

		const sampleRate = audioConfig.sampleRate || 48000;
		const segments = splitKeptSegmentsBySpeed(
			computeKeptSegments(validatedDurationSec, sortedTrims),
			sortedSpeedRegions,
		);
		const timelineDurationSec = segments.reduce(
			(sum, segment) => sum + (segment.endSec - segment.startSec) / segment.speed,
			0,
		);
		const targetLength = Math.max(1, Math.round(timelineDurationSec * sampleRate));

		const stretched = sourcePlanes.map(() => new Float32Array(targetLength));
		let writeOffset = 0;

		for (const segment of segments) {
			if (this.cancelled) return;

			const from = Math.max(0, Math.round(segment.startSec * sampleRate));
			const to = Math.min(sourcePlanes[0].length, Math.round(segment.endSec * sampleRate));
			const segmentLength = Math.max(0, to - from);
			if (segmentLength === 0) continue;

			const slotLength = Math.max(1, Math.round(segmentLength / segment.speed));
			const maxSlot = Math.min(slotLength, targetLength - writeOffset);
			if (maxSlot <= 0) break;

			for (let channel = 0; channel < sourcePlanes.length; channel++) {
				const slice = sourcePlanes[channel].subarray(from, to);
				const rendered =
					Math.abs(segment.speed - 1) <= SPEED_EPSILON
						? slice
						: wsolaTimeStretch(slice, segment.speed);
				stretched[channel].set(rendered.subarray(0, maxSlot), writeOffset);
			}

			writeOffset += maxSlot;
		}

		await this.encodePlanarAudio(stretched, sampleRate, muxer, exportCodec);
	}

	/** Decodes the whole audio track into planar channel buffers. */
	private async decodeAllAudioPlanes(
		demuxer: WebDemuxer,
		audioConfig: AudioDecoderConfig,
		durationSec: number,
	): Promise<Float32Array[] | null> {
		const sampleRate = audioConfig.sampleRate || 48000;
		const channelCount = audioConfig.numberOfChannels || 2;
		const maxFrames = Math.max(1, Math.ceil((durationSec + 1) * sampleRate));
		const planes = Array.from({ length: channelCount }, () => new Float32Array(maxFrames));
		let writtenFrames = 0;
		let decodeError: Error | null = null;

		const decoder = new AudioDecoder({
			output: (data: AudioData) => {
				const frameCount = data.numberOfFrames;
				const frameChannels = data.numberOfChannels;
				if (writtenFrames + frameCount > maxFrames) {
					data.close();
					return;
				}
				const scratch = new Float32Array(frameCount);
				for (let channel = 0; channel < channelCount; channel++) {
					const sourceChannel = Math.min(channel, frameChannels - 1);
					data.copyTo(scratch, { format: "f32-planar", planeIndex: sourceChannel });
					planes[channel].set(scratch, writtenFrames);
				}
				writtenFrames += frameCount;
				data.close();
			},
			error: (e: DOMException) => {
				console.error("[AudioProcessor] Decode error:", e);
				decodeError = new Error(`Audio decoder error: ${e.message}`);
			},
		});
		decoder.configure(audioConfig);

		const reader = demuxer.read("audio", 0, durationSec + 0.5).getReader();
		try {
			while (!this.cancelled && !decodeError) {
				const { done, value: chunk } = await reader.read();
				if (done || !chunk) break;
				decoder.decode(chunk);
				while (decoder.decodeQueueSize > DECODE_BACKPRESSURE_LIMIT && !this.cancelled) {
					await new Promise((resolve) => setTimeout(resolve, 1));
				}
			}
		} finally {
			try {
				await reader.cancel();
			} catch {
				/* reader already closed */
			}
		}

		if (decoder.state === "configured") {
			await decoder.flush();
			decoder.close();
		}

		if (decodeError) throw decodeError;
		if (writtenFrames === 0) return null;
		return planes.map((plane) => plane.subarray(0, writtenFrames));
	}

	/** Downmixes, encodes and muxes a planar timeline buffer. */
	private async encodePlanarAudio(
		planes: Float32Array[],
		sampleRate: number,
		muxer: VideoMuxer,
		exportCodec?: ExportAudioCodec,
	): Promise<void> {
		const sourceChannels = planes.length;
		const selectedCodec =
			exportCodec ?? (await AudioProcessor.selectSupportedExportCodec(sampleRate, sourceChannels));
		if (!selectedCodec) {
			console.warn("[AudioProcessor] No supported audio export codec, skipping audio");
			return;
		}

		const outputChannels = selectedCodec.numberOfChannels || sourceChannels;
		const outputSampleRate = selectedCodec.sampleRate || sampleRate;
		if (outputSampleRate !== sampleRate) {
			console.warn("[AudioProcessor] Sample rate conversion not supported on this path, skipping");
			return;
		}

		const encodeConfig: AudioEncoderConfig = {
			codec: selectedCodec.encoderCodec,
			sampleRate: outputSampleRate,
			numberOfChannels: outputChannels,
			bitrate: AUDIO_BITRATE,
		};

		const encodeSupport = await AudioEncoder.isConfigSupported(encodeConfig);
		if (!encodeSupport.supported) {
			console.warn(
				`[AudioProcessor] ${selectedCodec.label} encoding not supported, skipping audio`,
			);
			return;
		}

		let encodeError: Error | null = null;
		let muxError: Error | null = null;
		let muxChain: Promise<void> = Promise.resolve();

		const encoder = new AudioEncoder({
			output: (chunk: EncodedAudioChunk, meta?: EncodedAudioChunkMetadata) => {
				muxChain = muxChain
					.then(() => muxer.addAudioChunk(chunk, meta))
					.catch((e) => {
						muxError = muxError ?? (e instanceof Error ? e : new Error(String(e)));
					});
			},
			error: (e: DOMException) => {
				console.error("[AudioProcessor] Encode error:", e);
				encodeError = new Error(`Audio encoder error: ${e.message}`);
			},
		});
		encoder.configure(encodeConfig);

		const totalFrames = planes[0].length;
		const blockSize = 1024;
		for (
			let offset = 0;
			offset < totalFrames && !this.cancelled && !encodeError;
			offset += blockSize
		) {
			const frameCount = Math.min(blockSize, totalFrames - offset);
			const blockPlanes = planes.map((plane) => plane.subarray(offset, offset + frameCount));
			const mixed = downmixPlanarChannelsForExport(blockPlanes, outputChannels);

			const audioData = new AudioData({
				format: "f32-planar",
				sampleRate: outputSampleRate,
				numberOfFrames: frameCount,
				numberOfChannels: outputChannels,
				timestamp: Math.round((offset / sampleRate) * 1_000_000),
				data: mixed.buffer instanceof ArrayBuffer ? mixed.buffer : mixed.slice().buffer,
			});
			encoder.encode(audioData);
			audioData.close();

			while (encoder.encodeQueueSize > DECODE_BACKPRESSURE_LIMIT && !this.cancelled) {
				await new Promise((resolve) => setTimeout(resolve, 1));
			}
		}

		if (encoder.state === "configured") {
			await encoder.flush();
			encoder.close();
		}
		await muxChain;

		if (encodeError) throw encodeError;
		if (muxError) throw muxError;
	}

	private cloneForEncoding(
		src: AudioData,
		newTimestamp: number,
		targetChannels: number,
	): AudioData {
		if (targetChannels !== src.numberOfChannels) {
			return this.downmixWithTimestamp(src, newTimestamp, targetChannels);
		}

		if (!src.format) {
			throw new Error("AudioData format is required for cloning");
		}
		const isPlanar = src.format.includes("planar");
		const numPlanes = isPlanar ? src.numberOfChannels : 1;

		let totalSize = 0;
		for (let planeIndex = 0; planeIndex < numPlanes; planeIndex++) {
			totalSize += src.allocationSize({ planeIndex });
		}

		const buffer = new ArrayBuffer(totalSize);
		let offset = 0;
		for (let planeIndex = 0; planeIndex < numPlanes; planeIndex++) {
			const planeSize = src.allocationSize({ planeIndex });
			src.copyTo(new Uint8Array(buffer, offset, planeSize), { planeIndex });
			offset += planeSize;
		}

		return new AudioData({
			format: src.format,
			sampleRate: src.sampleRate,
			numberOfFrames: src.numberOfFrames,
			numberOfChannels: src.numberOfChannels,
			timestamp: newTimestamp,
			data: buffer,
		});
	}

	private downmixWithTimestamp(
		src: AudioData,
		newTimestamp: number,
		targetChannels: number,
	): AudioData {
		const sourceChannels = src.numberOfChannels;
		const frameCount = src.numberOfFrames;
		if (targetChannels < 1 || targetChannels > 2) {
			throw new Error(`Unsupported target channel count: ${targetChannels}`);
		}

		const sourcePlanes = Array.from({ length: sourceChannels }, () => new Float32Array(frameCount));
		for (let channel = 0; channel < sourceChannels; channel++) {
			src.copyTo(sourcePlanes[channel], {
				format: "f32-planar",
				planeIndex: channel,
			});
		}

		const output = downmixPlanarChannelsForExport(sourcePlanes, targetChannels);

		return new AudioData({
			format: "f32-planar",
			sampleRate: src.sampleRate,
			numberOfFrames: frameCount,
			numberOfChannels: targetChannels,
			timestamp: newTimestamp,
			data: output.buffer instanceof ArrayBuffer ? output.buffer : output.slice().buffer,
		});
	}

	private isInTrimRegion(timestampMs: number, trims: TrimRegion[]): boolean {
		return trims.some((trim) => timestampMs >= trim.startMs && timestampMs < trim.endMs);
	}

	private computeTrimOffset(timestampMs: number, trims: TrimRegion[]): number {
		let offset = 0;
		for (const trim of trims) {
			if (trim.endMs <= timestampMs) {
				offset += trim.endMs - trim.startMs;
			}
		}
		return offset;
	}

	cancel(): void {
		this.cancelled = true;
	}
}
