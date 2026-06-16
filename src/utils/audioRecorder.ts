/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 * 
 * In-browser PCM Audio Recorder and Waveform/WAV Encoder.
 * Supports high-fidelity mono/stereo recordings, sampling rates (e.g., 44.1kHz, 48kHz),
 * peak visualization, clipping alerts, and automatic download-preparation.
 */

export interface RecordingOptions {
  deviceId: string;
  channels: "mono" | "stereo";
  sampleRate: number;
}

export interface RecordingResults {
  blob: Blob;
  duration: number; // in seconds
  sampleCount: number;
  fileSize: number; // in bytes
}

// Utility to write ASCII text to DataView for WAV headers
function writeString(view: DataView, offset: number, string: string): void {
  for (let i = 0; i < string.length; i++) {
    view.setUint8(offset + i, string.charCodeAt(i));
  }
}

// Convert Float32 amplitude samples [-1.0, 1.0] to saturated 16-bit PCM signed integers
function floatTo16BitPCM(view: DataView, offset: number, input: Float32Array): void {
  for (let i = 0; i < input.length; i++) {
    const s = Math.max(-1, Math.min(1, input[i]));
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7FFF, true);
    offset += 2;
  }
}

/**
 * Encodes recorded PCM floats into standard uncompressed WAV container
 * Supports both high-quality mono and stereo configurations.
 */
export function encodeWAV(
  channelBuffers: Float32Array[],
  sampleRate: number,
  channels: "mono" | "stereo"
): Blob {
  const isStereo = channels === "stereo";
  const numChannels = isStereo ? 2 : 1;
  const left = channelBuffers[0];
  const right = channelBuffers[1];

  let buffer: ArrayBuffer;
  let view: DataView;

  if (isStereo && right) {
    const numSamples = left.length + right.length;
    buffer = new ArrayBuffer(44 + numSamples * 2);
    view = new DataView(buffer);

    /* RIFF identifier */
    writeString(view, 0, "RIFF");
    /* File length */
    view.setUint32(4, 36 + numSamples * 2, true);
    /* RIFF type */
    writeString(view, 8, "WAVE");
    /* Format chunk identifier */
    writeString(view, 12, "fmt ");
    /* Format chunk length */
    view.setUint32(16, 16, true);
    /* Sample format (raw PCM = 1) */
    view.setUint16(20, 1, true);
    /* Channel count */
    view.setUint16(22, 2, true);
    /* Sample rate */
    view.setUint32(24, sampleRate, true);
    /* Byte rate (sampleRate * 2 channels * 2 bytes/sample) */
    view.setUint32(28, sampleRate * 4, true);
    /* Block align (2 channels * 2 bytes/sample) */
    view.setUint16(32, 4, true);
    /* Bits per sample */
    view.setUint16(34, 16, true);
    /* Data chunk identifier */
    writeString(view, 36, "data");
    /* Data chunk length */
    view.setUint32(40, numSamples * 2, true);

    // Interleave left and right channels
    let offset = 44;
    for (let i = 0; i < left.length; i++) {
      // Left sample
      let sL = Math.max(-1, Math.min(1, left[i]));
      view.setInt16(offset, sL < 0 ? sL * 0x8000 : sL * 0x7FFF, true);
      offset += 2;

      // Right sample
      let sR = Math.max(-1, Math.min(1, right[i]));
      view.setInt16(offset, sR < 0 ? sR * 0x8000 : sR * 0x7FFF, true);
      offset += 2;
    }
  } else {
    // Mono representation
    const numSamples = left.length;
    buffer = new ArrayBuffer(44 + numSamples * 2);
    view = new DataView(buffer);

    /* RIFF identifier */
    writeString(view, 0, "RIFF");
    /* File length */
    view.setUint32(4, 36 + numSamples * 2, true);
    /* RIFF type */
    writeString(view, 8, "WAVE");
    /* Format chunk identifier */
    writeString(view, 12, "fmt ");
    /* Format chunk length */
    view.setUint32(16, 16, true);
    /* Sample format (raw PCM = 1) */
    view.setUint16(20, 1, true);
    /* Channel count */
    view.setUint16(22, 1, true);
    /* Sample rate */
    view.setUint32(24, sampleRate, true);
    /* Byte rate (sampleRate * 1 channel * 2 bytes/sample) */
    view.setUint32(28, sampleRate * 2, true);
    /* Block align (1 channel * 2 bytes/sample) */
    view.setUint16(32, 2, true);
    /* Bits per sample */
    view.setUint16(34, 16, true);
    /* Data chunk identifier */
    writeString(view, 36, "data");
    /* Data chunk length */
    view.setUint32(40, numSamples * 2, true);

    // Write samples directly
    floatTo16BitPCM(view, 44, left);
  }

  return new Blob([view], { type: "audio/wav" });
}

export class WAVAudioRecorder {
  private audioCtx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private processor: ScriptProcessorNode | null = null;
  private analyser: AnalyserNode | null = null;

  private recordedChunks: Float32Array[][] = [];
  private totalSamples: number = 0;
  private state: "idle" | "ready" | "recording" | "paused" = "idle";
  private options: RecordingOptions;

  private onPeakLevel: (peak: number) => void;
  private onFrequencies: (freqData: Uint8Array) => void;

  constructor(
    options: RecordingOptions,
    onPeakLevel: (peak: number) => void,
    onFrequencies: (freqData: Uint8Array) => void
  ) {
    this.options = options;
    this.onPeakLevel = onPeakLevel;
    this.onFrequencies = onFrequencies;
  }

  public async init(): Promise<void> {
    if (this.state !== "idle") return;
    this.state = "ready";
  }

  public async start(): Promise<void> {
    if (this.state !== "ready" && this.state !== "idle") return;

    // Create stream config
    const constraints: MediaStreamConstraints = {
      audio: {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      }
    };

    if (this.options.deviceId && this.options.deviceId !== "default") {
      (constraints.audio as MediaTrackConstraints).deviceId = { exact: this.options.deviceId };
    }

    this.stream = await navigator.mediaDevices.getUserMedia(constraints);
    
    // Instantiate AudioContext using modern constraints.
    // If supported, we configure current sampleRate. If browser restricts it, we resample later or accept client's rate.
    const AudioCtxClass = window.AudioContext || (window as any).webkitAudioContext;
    this.audioCtx = new AudioCtxClass({
      sampleRate: this.options.sampleRate,
    });

    this.source = this.audioCtx.createMediaStreamSource(this.stream);
    
    // Set processor channels
    const channelsCount = this.options.channels === "stereo" ? 2 : 1;
    this.processor = this.audioCtx.createScriptProcessor(4096, channelsCount, channelsCount);
    
    this.analyser = this.audioCtx.createAnalyser();
    this.analyser.fftSize = 256;

    this.recordedChunks = [];
    this.totalSamples = 0;

    const bufferLength = this.analyser.frequencyBinCount;
    const freqData = new Uint8Array(bufferLength);

    this.processor.onaudioprocess = (e) => {
      if (this.state !== "recording") return;

      const channelsData: Float32Array[] = [];
      for (let c = 0; c < channelsCount; c++) {
        const inputBuffer = e.inputBuffer.getChannelData(c);
        channelsData.push(new Float32Array(inputBuffer));
      }

      this.recordedChunks.push(channelsData);
      this.totalSamples += channelsData[0].length;

      // Extract raw amplitude peak and update frequency analyzer
      let maxPeak = 0;
      const mainBuffer = channelsData[0];
      for (let i = 0; i < mainBuffer.length; i++) {
        const amp = Math.abs(mainBuffer[i]);
        if (amp > maxPeak) maxPeak = amp;
      }
      this.onPeakLevel(maxPeak);

      if (this.analyser) {
        this.analyser.getByteFrequencyData(freqData);
        this.onFrequencies(freqData);
      }
    };

    this.source.connect(this.analyser);
    this.analyser.connect(this.processor);
    this.processor.connect(this.audioCtx.destination);

    this.state = "recording";
  }

  public pause(): void {
    if (this.state === "recording") {
      this.state = "paused";
      if (this.audioCtx) {
        this.audioCtx.suspend();
      }
    }
  }

  public resume(): void {
    if (this.state === "paused") {
      this.state = "recording";
      if (this.audioCtx) {
        this.audioCtx.resume();
      }
    }
  }

  public stop(): RecordingResults {
    if (this.state !== "recording" && this.state !== "paused") {
      throw new Error("Recording is not in an active state.");
    }

    this.state = "idle";

    // Clean up nodes and streams
    if (this.processor) {
      this.processor.disconnect();
      this.processor.onaudioprocess = null;
    }
    if (this.source) {
      this.source.disconnect();
    }
    if (this.analyser) {
      this.analyser.disconnect();
    }
    if (this.stream) {
      this.stream.getTracks().forEach((track) => track.stop());
    }
    if (this.audioCtx) {
      this.audioCtx.close();
    }

    // Capture precise system sample frequency used in the actual context
    const actualSampleRate = this.audioCtx ? this.audioCtx.sampleRate : this.options.sampleRate;
    const duration = this.totalSamples / actualSampleRate;

    const channelsCount = this.options.channels === "stereo" ? 2 : 1;
    const channelBuffers: Float32Array[] = [];

    // Flatten nested recorded chunks for each channel
    for (let c = 0; c < channelsCount; c++) {
      const flat = new Float32Array(this.totalSamples);
      let offset = 0;
      for (const chunk of this.recordedChunks) {
        if (chunk[c]) {
          flat.set(chunk[c], offset);
          offset += chunk[c].length;
        }
      }
      channelBuffers.push(flat);
    }

    const wavBlob = encodeWAV(channelBuffers, actualSampleRate, this.options.channels);

    return {
      blob: wavBlob,
      duration: duration,
      sampleCount: this.totalSamples,
      fileSize: wavBlob.size,
    };
  }

  public get currentState(): "idle" | "ready" | "recording" | "paused" {
    return this.state;
  }
}
