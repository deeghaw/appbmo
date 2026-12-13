import { createAudioPlayer, type AudioPlayer } from 'expo-audio';
import { File, Paths } from 'expo-file-system';
import * as Speech from 'expo-speech';
import { Platform } from 'react-native';
import type { BmoSettings } from '../types/bmo';
import { base64ToUint8, wrapPcm16AsWav } from '../utils/audioCodec';

interface TtsItem {
  id: string;
  text: string;
}

function cleanTextForSpeech(raw: string): string {
  return raw
    .replace(/```[\s\S]*?```/g, 'código omitido')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/https?:\/\/[^\s)]+/g, 'link na tela')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Manages BMO speech output (expo-speech TTS queue + Gemini Live 24kHz PCM playback)
 * and keeps mouth lip-sync state synchronized via onSpeakingChange.
 */
export class BmoTtsService {
  private queue: TtsItem[] = [];
  private activeToken = 0;
  private tokenSeq = 0;
  private safetyTimer: ReturnType<typeof setTimeout> | null = null;
  private onSpeakingChange: (speaking: boolean) => void;
  private settings: BmoSettings;

  // Web Audio streaming context for Gemini Live 24kHz PCM
  private webAudioCtx: AudioContext | null = null;
  private webNextTime = 0;
  private webActiveNodes = new Set<AudioBufferSourceNode>();

  // Native PCM accumulator for Gemini Live audio turns
  private nativePcmBuffer: Uint8Array[] = [];
  private nativePlayer: AudioPlayer | null = null;
  private nativePlayingFile: File | null = null;

  constructor(settings: BmoSettings, onSpeakingChange: (speaking: boolean) => void) {
    this.settings = settings;
    this.onSpeakingChange = onSpeakingChange;
  }

  public updateSettings(settings: BmoSettings): void {
    this.settings = settings;
  }

  public enqueueText(text: string, id?: string): void {
    if (!this.settings.ttsEnabled) return;
    const cleaned = cleanTextForSpeech(text);
    if (!cleaned) return;

    if (this.queue.length >= 16) {
      this.queue.shift();
    }
    this.queue.push({ id: id ?? `${Date.now()}`, text: cleaned });
    this.processQueue();
  }

  /**
   * Streams 24kHz 16-bit PCM chunks received from Gemini Live API.
   */
  public pushLivePcmChunk(base64Pcm: string): void {
    if (!this.settings.ttsEnabled || !base64Pcm) return;
    const bytes = base64ToUint8(base64Pcm);
    if (bytes.byteLength < 2) return;

    if (Platform.OS === 'web') {
      this.playWebPcmChunk(bytes, 24000);
      return;
    }

    this.nativePcmBuffer.push(bytes);
    this.onSpeakingChange(true);
  }

  /**
   * Flushes accumulated native PCM turn audio to a WAV file and plays it via expo-audio.
   */
  public async flushNativeLiveTurn(): Promise<void> {
    if (Platform.OS === 'web') return;
    if (this.nativePcmBuffer.length === 0) {
      if (this.activeToken === 0) {
        this.onSpeakingChange(false);
      }
      return;
    }

    const chunks = this.nativePcmBuffer;
    this.nativePcmBuffer = [];

    try {
      const wavBytes = wrapPcm16AsWav(chunks, 24000, 1);
      const file = new File(Paths.cache, `bmo_live_${Date.now()}.wav`);
      file.write(wavBytes);

      this.cleanupNativePlayer();
      this.nativePlayingFile = file;

      const player = createAudioPlayer(file.uri);
      this.nativePlayer = player;
      const token = ++this.tokenSeq;
      this.activeToken = token;
      this.onSpeakingChange(true);

      const sub = player.addListener('playbackStatusUpdate', (status) => {
        if (this.activeToken !== token) return;
        if (status.didJustFinish) {
          sub.remove();
          this.finishSpeech(token);
          this.cleanupNativePlayer();
        }
      });

      const estimatedMs = Math.max(1500, Math.round((wavBytes.byteLength / 48000) * 1000) + 2500);
      this.armTimer(() => {
        sub.remove();
        this.finishSpeech(token);
        this.cleanupNativePlayer();
      }, estimatedMs);

      player.play();
    } catch {
      this.onSpeakingChange(false);
    }
  }

  public stopAll(): void {
    this.queue = [];
    this.activeToken = 0;
    this.nativePcmBuffer = [];
    this.clearTimer();

    try {
      Speech.stop();
    } catch {
      // Ignore if speech engine inactive
    }

    for (const node of this.webActiveNodes) {
      try {
        node.stop();
      } catch {
        // Ignore already stopped
      }
    }
    this.webActiveNodes.clear();
    this.webNextTime = 0;

    this.cleanupNativePlayer();
    this.onSpeakingChange(false);
  }

  private processQueue(): void {
    if (this.activeToken !== 0 || this.queue.length === 0) return;

    const item = this.queue.shift()!;
    const token = ++this.tokenSeq;
    this.activeToken = token;
    this.onSpeakingChange(true);

    const estimatedMs = Math.min(60000, Math.max(1200, item.text.length * 80));
    this.armTimer(() => this.finishSpeech(token), estimatedMs * 2 + 2500);

    try {
      Speech.speak(item.text, {
        language: this.settings.language,
        pitch: this.settings.ttsPitch,
        rate: this.settings.ttsRate,
        onDone: () => this.finishSpeech(token),
        onStopped: () => this.finishSpeech(token),
        onError: () => this.finishSpeech(token),
      });
    } catch {
      this.finishSpeech(token);
    }
  }

  private finishSpeech(token: number): void {
    if (this.activeToken !== token) return;
    this.activeToken = 0;
    this.clearTimer();

    if (this.queue.length > 0) {
      this.processQueue();
    } else if (this.webActiveNodes.size === 0) {
      this.onSpeakingChange(false);
    }
  }

  private armTimer(fn: () => void, ms: number): void {
    this.clearTimer();
    this.safetyTimer = setTimeout(fn, ms);
  }

  private clearTimer(): void {
    if (this.safetyTimer) {
      clearTimeout(this.safetyTimer);
      this.safetyTimer = null;
    }
  }

  private cleanupNativePlayer(): void {
    if (this.nativePlayer) {
      try {
        this.nativePlayer.pause();
        this.nativePlayer.remove();
      } catch {
        // Ignore cleanup errors
      }
      this.nativePlayer = null;
    }
    if (this.nativePlayingFile) {
      try {
        if (this.nativePlayingFile.exists) {
          this.nativePlayingFile.delete();
        }
      } catch {
        // Ignore file delete errors
      }
      this.nativePlayingFile = null;
    }
  }

  private playWebPcmChunk(bytes: Uint8Array, sampleRate: number): void {
    if (typeof window === 'undefined') return;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    if (!this.webAudioCtx) {
      this.webAudioCtx = new AudioCtx({ sampleRate });
    }
    const ctx = this.webAudioCtx;
    if (ctx.state === 'suspended') {
      void ctx.resume();
    }

    const samples = Math.floor(bytes.byteLength / 2);
    if (samples === 0) return;

    const float32 = new Float32Array(samples);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (let i = 0; i < samples; i++) {
      float32[i] = view.getInt16(i * 2, true) / 32768;
    }

    const buffer = ctx.createBuffer(1, samples, sampleRate);
    buffer.copyToChannel(float32, 0);

    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(ctx.destination);

    const startTime = Math.max(ctx.currentTime + 0.02, this.webNextTime);
    this.webNextTime = startTime + buffer.duration;

    this.webActiveNodes.add(source);
    this.onSpeakingChange(true);

    source.onended = () => {
      this.webActiveNodes.delete(source);
      if (this.webActiveNodes.size === 0 && this.activeToken === 0) {
        this.onSpeakingChange(false);
      }
    };

    source.start(startTime);
  }
}
