/**
 * PCM to WAV conversion
 *
 * Gemini TTS outputs raw PCM (24kHz, 16-bit, mono).
 * This adds a 44-byte WAV header to make it playable.
 *
 * WAV is universally supported across all platforms.
 * Trade-off: ~3x larger than MP3, but zero encoding complexity.
 */

export interface PCMOptions {
  sampleRate: number;  // 24000 for Gemini TTS
  channels: number;    // 1 (mono)
  bitDepth: number;    // 16
}

/**
 * Default options for Gemini TTS PCM output
 */
export const GEMINI_TTS_PCM_OPTIONS: PCMOptions = {
  sampleRate: 24000,
  channels: 1,
  bitDepth: 16,
};

/**
 * Convert raw PCM audio data to WAV format
 *
 * @param pcmBuffer - Raw PCM audio data from Gemini TTS
 * @param options - PCM format options (sample rate, channels, bit depth)
 * @returns WAV formatted audio buffer
 */
export async function pcmToWav(pcmBuffer: Buffer, options: PCMOptions = GEMINI_TTS_PCM_OPTIONS): Promise<Buffer> {
  const { channels, sampleRate, bitDepth } = options;
  const frame = channels * (bitDepth / 8);
  if (!Number.isInteger(channels) || channels < 1 || !Number.isInteger(sampleRate) ||
      sampleRate < 1 || ![8, 16, 24, 32].includes(bitDepth) || frame > 65535 ||
      sampleRate * frame > 0xffffffff || pcmBuffer.length % frame !== 0 ||
      pcmBuffer.length > 0xffffffff - 37) throw Error('Invalid PCM format or frame length');

  // Buffer length is final here. A streaming writer emits provisional sizes that
  // some players interpret as a multi-hour recording.
  const size = pcmBuffer.length;
  const wav = Buffer.alloc(44 + size + size % 2);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(channels, 22);
  wav.writeUInt32LE(sampleRate, 24);
  wav.writeUInt32LE(sampleRate * frame, 28);
  wav.writeUInt16LE(frame, 32);
  wav.writeUInt16LE(bitDepth, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(size, 40);
  pcmBuffer.copy(wav, 44);
  return wav;
}

/**
 * Estimate WAV file size from PCM buffer
 * WAV adds 44-byte header + raw PCM data
 */
export function estimateWavSize(pcmBuffer: Buffer): number {
  return pcmBuffer.length + 44 + pcmBuffer.length % 2;
}

/**
 * Estimate duration in seconds from PCM buffer
 */
export function estimateDurationFromPCM(pcmBuffer: Buffer, options: PCMOptions = GEMINI_TTS_PCM_OPTIONS): number {
  const bytesPerSample = options.bitDepth / 8;
  const bytesPerSecond = options.sampleRate * options.channels * bytesPerSample;
  return pcmBuffer.length / bytesPerSecond;
}
