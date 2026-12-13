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

function rmsToMouthFrame(rms: number): number {
  if (rms < 0.018) return 0;
  if (rms < 0.065) return 1;
  if (rms < 0.145) return 2;
  return 3;
}

/**
 * Manages BMO speech output (native device TTS via expo-speech + Gemini Live PCM)
 * and drives real-time mouth frame levels synchronized with actual audio output.
 */
export class BmoTtsService {
  private queue: TtsItem[] = [];
  private activeToken = 0;
  private tokenSeq = 0;
  private safetyTimer: ReturnType<typeof setTimeout> | null = null;
  private startFallbackTimer: ReturnType<typeof setTimeout> | null = null;
  private speechWatchdogTimer: ReturnType<typeof setInterval> | null = null;
  private mouthSyncTimer: ReturnType<typeof setInterval> | null = null;

  private onSpeakingChange: (speaking: boolean) => void;
  private onMouthLevelChange: (level: number) => void;
  private settings: BmoSettings;

  // Lip-sync state for word-boundary speech
  private speechActiveStarted = false;
  private boundarySeen = false;
  private currentWordEndAt = 0;
  private currentWordHasVowelHeavy = false;
  private syllableStep = 0;

  // Web Audio streaming + AnalyserNode for Gemini Live 24kHz PCM
  private webAudioCtx: AudioContext | null = null;
  private webAnalyser: AnalyserNode | null = null;
  private webAnalyserData: Float32Array<ArrayBuffer> | null = null;
  private webNextTime = 0;
  private webActiveNodes = new Set<AudioBufferSourceNode>();

  // Native PCM accumulator + RMS lookup for Gemini Live audio turns
  private nativePcmBuffer: Uint8Array[] = [];
  private nativePlayer: AudioPlayer | null = null;
  private nativePlayingFile: File | null = null;
  private nativePcmSamples: Int16Array | null = null;

  constructor(
    settings: BmoSettings,
    onSpeakingChange: (speaking: boolean) => void,
    onMouthLevelChange: (level: number) => void
  ) {
    this.settings = settings;
    this.onSpeakingChange = onSpeakingChange;
    this.onMouthLevelChange = onMouthLevelChange;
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
  }

  /**
   * Flushes accumulated native PCM turn audio to a WAV file and plays it via expo-audio
   * while computing real-time RMS mouth levels aligned to player.currentTime.
   */
  public async flushNativeLiveTurn(): Promise<void> {
    if (Platform.OS === 'web') return;
    if (this.nativePcmBuffer.length === 0) {
      if (this.activeToken === 0) {
        this.onMouthLevelChange(0);
        this.onSpeakingChange(false);
      }
      return;
    }

    const chunks = this.nativePcmBuffer;
    this.nativePcmBuffer = [];

    try {
      const wavBytes = wrapPcm16AsWav(chunks, 24000, 1);
      const pcmBytes = wavBytes.subarray(44);
      const sampleCount = Math.floor(pcmBytes.byteLength / 2);
      const samples = new Int16Array(sampleCount);
      const view = new DataView(pcmBytes.buffer, pcmBytes.byteOffset, pcmBytes.byteLength);
      for (let i = 0; i < sampleCount; i++) {
        samples[i] = view.getInt16(i * 2, true);
      }

      const file = new File(Paths.cache, `bmo_live_${Date.now()}.wav`);
      file.write(wavBytes);

      this.cleanupNativePlayer();
      this.nativePlayingFile = file;
      this.nativePcmSamples = samples;

      const player = createAudioPlayer(file.uri);
      this.nativePlayer = player;
      const token = ++this.tokenSeq;
      this.activeToken = token;

      const sub = player.addListener('playbackStatusUpdate', (status) => {
        if (this.activeToken !== token) return;
        if (status.playing) {
          this.onSpeakingChange(true);
        }
        if (status.didJustFinish) {
          sub.remove();
          this.finishSpeech(token);
          this.cleanupNativePlayer();
        }
      });

      this.startMouthTicker(() => {
        if (!this.nativePlayer || !this.nativePcmSamples || !this.nativePlayer.playing) {
          return 0;
        }
        const idx = Math.floor(this.nativePlayer.currentTime * 24000);
        const windowSize = 1200; // 50ms @ 24kHz
        const end = Math.min(this.nativePcmSamples.length, idx + windowSize);
        if (idx < 0 || idx >= end) return 0;
        let sumSq = 0;
        for (let i = idx; i < end; i++) {
          const norm = this.nativePcmSamples[i] / 32768;
          sumSq += norm * norm;
        }
        const rms = Math.sqrt(sumSq / (end - idx));
        return rmsToMouthFrame(rms);
      });

      const estimatedMs = Math.max(1500, Math.round((wavBytes.byteLength / 48000) * 1000) + 2500);
      this.armTimer(() => {
        sub.remove();
        this.finishSpeech(token);
        this.cleanupNativePlayer();
      }, estimatedMs);

      player.play();
    } catch {
      this.onMouthLevelChange(0);
      this.onSpeakingChange(false);
    }
  }

  public stopAll(): void {
    this.queue = [];
    this.activeToken = 0;
    this.nativePcmBuffer = [];
    this.clearTimers();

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
    this.onMouthLevelChange(0);
    this.onSpeakingChange(false);
  }

  private processQueue(): void {
    if (this.activeToken !== 0 || this.queue.length === 0) return;

    const item = this.queue.shift()!;
    const token = ++this.tokenSeq;
    this.activeToken = token;
    this.speechActiveStarted = false;
    this.boundarySeen = false;
    this.currentWordEndAt = 0;
    this.syllableStep = 0;

    const estimatedMs = Math.min(60000, Math.max(1400, item.text.length * 85));
    this.armTimer(() => this.finishSpeech(token), estimatedMs * 2 + 3000);

    const beginActiveSpeech = () => {
      if (this.activeToken !== token || this.speechActiveStarted) return;
      this.speechActiveStarted = true;
      this.onSpeakingChange(true);

      this.startMouthTicker(() => {
        if (!this.speechActiveStarted || this.activeToken !== token) return 0;
        const now = Date.now();
        if (this.boundarySeen) {
          if (now > this.currentWordEndAt) {
            return 0;
          }
          this.syllableStep = (this.syllableStep + 1) % 4;
          if (this.currentWordHasVowelHeavy) {
            return [2, 3, 2, 1][this.syllableStep];
          }
          return [1, 2, 1, 2][this.syllableStep];
        }
        // Fallback cadence only while Speech.speak is actively outputting sound
        this.syllableStep = (this.syllableStep + 1) % 5;
        return [1, 3, 2, 1, 0][this.syllableStep];
      });

      // Watchdog verifies native speech is still active so mouth never lingers after audio ends
      this.speechWatchdogTimer = setInterval(() => {
        if (this.activeToken !== token) return;
        void Speech.isSpeakingAsync()
          .then((stillSpeaking) => {
            if (this.activeToken === token && this.speechActiveStarted && !stillSpeaking) {
              this.finishSpeech(token);
            }
          })
          .catch(() => undefined);
      }, 160);
    };

    // If a platform delays onStart, check isSpeakingAsync before animating mouth
    this.startFallbackTimer = setTimeout(() => {
      if (this.activeToken !== token || this.speechActiveStarted) return;
      void Speech.isSpeakingAsync()
        .then((isNowSpeaking) => {
          if (isNowSpeaking) beginActiveSpeech();
        })
        .catch(() => undefined);
    }, 500);

    try {
      Speech.speak(item.text, {
        language: this.settings.language,
        pitch: 1.0,
        rate: 1.0,
        onStart: () => {
          beginActiveSpeech();
        },
        onBoundary: (ev: unknown) => {
          if (this.activeToken !== token) return;
          if (!this.speechActiveStarted) {
            beginActiveSpeech();
          }
          this.boundarySeen = true;
          const charIndex =
            typeof (ev as { charIndex?: number }).charIndex === 'number'
              ? (ev as { charIndex: number }).charIndex
              : 0;
          const rawLen = (ev as { charLength?: number }).charLength;
          let word = '';
          if (typeof rawLen === 'number' && rawLen > 0) {
            word = item.text.slice(charIndex, charIndex + rawLen);
          } else {
            const tail = item.text.slice(charIndex);
            const m = tail.match(/^\S+/);
            word = m ? m[0] : '';
          }
          const cleanLen = Math.max(1, word.replace(/[^\p{L}\p{N}]/gu, '').length);
          this.currentWordHasVowelHeavy = /[aeiouáéíóúâêôãõ]{2,}|[aáàãâoóõ]/i.test(word);
          // Open mouth strictly for the spoken word's duration, leaving natural pauses between words
          this.currentWordEndAt = Date.now() + Math.min(550, Math.max(95, cleanLen * 62));
        },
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
    this.speechActiveStarted = false;
    this.clearTimers();
    this.onMouthLevelChange(0);

    if (this.queue.length > 0) {
      this.processQueue();
    } else if (this.webActiveNodes.size === 0) {
      this.onSpeakingChange(false);
    }
  }

  private startMouthTicker(computeLevel: () => number): void {
    if (this.mouthSyncTimer) {
      clearInterval(this.mouthSyncTimer);
    }
    this.mouthSyncTimer = setInterval(() => {
      this.onMouthLevelChange(computeLevel());
    }, 55);
  }

  private armTimer(fn: () => void, ms: number): void {
    if (this.safetyTimer) clearTimeout(this.safetyTimer);
    this.safetyTimer = setTimeout(fn, ms);
  }

  private clearTimers(): void {
    if (this.safetyTimer) {
      clearTimeout(this.safetyTimer);
      this.safetyTimer = null;
    }
    if (this.startFallbackTimer) {
      clearTimeout(this.startFallbackTimer);
      this.startFallbackTimer = null;
    }
    if (this.speechWatchdogTimer) {
      clearInterval(this.speechWatchdogTimer);
      this.speechWatchdogTimer = null;
    }
    if (this.mouthSyncTimer) {
      clearInterval(this.mouthSyncTimer);
      this.mouthSyncTimer = null;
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
    this.nativePcmSamples = null;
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
      const analyser = this.webAudioCtx.createAnalyser();
      analyser.fftSize = 256;
      analyser.connect(this.webAudioCtx.destination);
      this.webAnalyser = analyser;
      this.webAnalyserData = new Float32Array(analyser.fftSize);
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
    source.connect(this.webAnalyser ?? ctx.destination);

    const startTime = Math.max(ctx.currentTime + 0.02, this.webNextTime);
    this.webNextTime = startTime + buffer.duration;

    this.webActiveNodes.add(source);
    this.onSpeakingChange(true);

    if (!this.mouthSyncTimer) {
      this.startMouthTicker(() => {
        if (!this.webAnalyser || !this.webAnalyserData || this.webActiveNodes.size === 0) {
          return 0;
        }
        this.webAnalyser.getFloatTimeDomainData(this.webAnalyserData);
        let sumSq = 0;
        for (let i = 0; i < this.webAnalyserData.length; i++) {
          const v = this.webAnalyserData[i];
          sumSq += v * v;
        }
        return rmsToMouthFrame(Math.sqrt(sumSq / this.webAnalyserData.length));
      });
    }

    source.onended = () => {
      this.webActiveNodes.delete(source);
      if (this.webActiveNodes.size === 0 && this.activeToken === 0) {
        if (this.mouthSyncTimer) {
          clearInterval(this.mouthSyncTimer);
          this.mouthSyncTimer = null;
        }
        this.onMouthLevelChange(0);
        this.onSpeakingChange(false);
      }
    };

    source.start(startTime);
  }
}
