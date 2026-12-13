import {
  RecordingPresets,
  requestRecordingPermissionsAsync,
  setAudioModeAsync,
  useAudioRecorder,
  useAudioStream,
} from 'expo-audio';
import { File } from 'expo-file-system';
import { requireOptionalNativeModule } from 'expo-modules-core';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Platform } from 'react-native';
import { transcribeAudioWithFallback } from '../services/geminiApi';
import type { BmoSettings, VoiceListenerState } from '../types/bmo';
import { uint8ToBase64 } from '../utils/audioCodec';

interface SpeechRecognitionLike {
  requestPermissionsAsync: () => Promise<{ granted: boolean }>;
  isRecognitionAvailable: () => boolean;
  start: (opts: {
    lang: string;
    interimResults?: boolean;
    continuous?: boolean;
    addsPunctuation?: boolean;
  }) => void;
  stop: () => void;
  abort: () => void;
  addListener?: (event: string, listener: (payload: unknown) => void) => { remove: () => void };
}

async function loadOptionalSpeechRecognition(): Promise<SpeechRecognitionLike | null> {
  if (Platform.OS !== 'web') {
    const nativeMod = requireOptionalNativeModule('ExpoSpeechRecognition');
    if (!nativeMod) return null;
  }

  try {
    const mod = (await import('expo-speech-recognition')) as unknown as {
      ExpoSpeechRecognitionModule?: SpeechRecognitionLike;
    };
    return mod.ExpoSpeechRecognitionModule ?? null;
  } catch {
    return null;
  }
}

export interface UseBmoVoiceOptions {
  apiKey: string;
  settings: BmoSettings;
  liveAudioActive: boolean;
  onSpeechCommand: (transcript: string) => void;
  onLivePcmChunk: (base64Pcm16k: string) => void;
  onError?: (msg: string) => void;
}

export interface UseBmoVoiceResult {
  voiceState: VoiceListenerState;
  liveTranscript: string;
  startPushToTalk: () => Promise<void>;
  stopPushToTalk: () => Promise<void>;
  stopAllVoice: () => void;
}

export function useBmoVoice(options: UseBmoVoiceOptions): UseBmoVoiceResult {
  const { apiKey, settings, liveAudioActive, onSpeechCommand, onLivePcmChunk, onError } = options;

  const speechModRef = useRef<SpeechRecognitionLike | null>(null);
  const [voiceState, setVoiceState] = useState<VoiceListenerState>('off');
  const [liveTranscript, setLiveTranscript] = useState('');
  const pttRequestedRef = useRef(false);
  const isPttRef = useRef(false);
  const isProcessingRef = useRef(false);
  const pendingTranscriptRef = useRef('');
  const pttTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const settingsRef = useRef(settings);
  const apiKeyRef = useRef(apiKey);
  useEffect(() => {
    settingsRef.current = settings;
    apiKeyRef.current = apiKey;
  }, [apiKey, settings]);

  const audioRecorder = useAudioRecorder({
    ...RecordingPresets.HIGH_QUALITY,
    isMeteringEnabled: false,
  });

  const { stream: audioStream } = useAudioStream({
    sampleRate: 16000,
    channels: 1,
    encoding: 'int16',
    onBuffer: (buf) => {
      if (!liveAudioActive) return;
      const bytes = new Uint8Array(buf.data);
      if (bytes.byteLength > 0) {
        onLivePcmChunk(uint8ToBase64(bytes));
      }
    },
  });

  useEffect(() => {
    let cancelled = false;
    async function syncLiveStream() {
      if (liveAudioActive) {
        const perm = await requestRecordingPermissionsAsync();
        if (!perm.granted || cancelled) return;
        await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
        await audioStream.start();
      } else if (audioStream.isStreaming) {
        audioStream.stop();
      }
    }
    void syncLiveStream();
    return () => {
      cancelled = true;
    };
  }, [liveAudioActive, audioStream]);

  useEffect(() => {
    let disposed = false;
    let cleanupListeners: (() => void) | null = null;

    async function initSpeech() {
      const mod = await loadOptionalSpeechRecognition();
      if (disposed || !mod) return;

      speechModRef.current = mod;
      if (!mod.addListener) return;

      const resultSub = mod.addListener('result', (rawPayload) => {
        const payload = rawPayload as {
          isFinal?: boolean;
          results?: { transcript?: string }[];
        };
        const transcript = (payload.results?.[0]?.transcript ?? '').trim();
        if (!transcript) return;

        setLiveTranscript(transcript);
        if (!payload.isFinal || !isPttRef.current) return;
        const previousTranscript = pendingTranscriptRef.current;
        const completeTranscript = !previousTranscript || transcript.startsWith(previousTranscript)
          ? transcript
          : previousTranscript.startsWith(transcript)
            ? previousTranscript
            : `${previousTranscript} ${transcript}`;
        if (pttRequestedRef.current) {
          pendingTranscriptRef.current = completeTranscript;
          return;
        }

        isPttRef.current = false;
        pendingTranscriptRef.current = '';
        if (pttTimerRef.current) {
          clearTimeout(pttTimerRef.current);
          pttTimerRef.current = null;
        }
        setLiveTranscript('');
        setVoiceState('off');
        onSpeechCommand(completeTranscript);
      });

      const errSub = mod.addListener('error', (rawErr) => {
        const err = rawErr as { error?: string };
        if (!isPttRef.current) return;
        isPttRef.current = false;
        pttRequestedRef.current = false;
        pendingTranscriptRef.current = '';
        if (pttTimerRef.current) {
          clearTimeout(pttTimerRef.current);
          pttTimerRef.current = null;
        }
        setVoiceState('off');
        if (err.error === 'not-allowed' || err.error === 'service-not-allowed') {
          onError?.('Permissão de reconhecimento de voz negada.');
        } else if (err.error) {
          onError?.(`Falha no reconhecimento de voz: ${err.error}`);
        }
      });

      cleanupListeners = () => {
        resultSub.remove();
        errSub.remove();
      };
    }

    void initSpeech();

    return () => {
      disposed = true;
      cleanupListeners?.();
      if (pttTimerRef.current) clearTimeout(pttTimerRef.current);
    };
  }, [onError, onSpeechCommand]);

  const finalizeFallbackRecording = useCallback(async () => {
    if (isProcessingRef.current) return;
    isProcessingRef.current = true;
    setVoiceState('processing');
    try {
      await audioRecorder.stop();
      const uri = audioRecorder.uri;
      if (uri && apiKeyRef.current.trim()) {
        const file = new File(uri);
        const audioBase64 = await file.base64();
        if (audioBase64) {
          const transcript = await transcribeAudioWithFallback({
            apiKey: apiKeyRef.current,
            models: settingsRef.current.textVisionModels,
            audioBase64,
            mimeType: Platform.OS === 'web' ? 'audio/webm' : 'audio/mp4',
            language: settingsRef.current.language,
          });
          if (transcript) onSpeechCommand(transcript);
        }
      }
    } catch (error) {
      onError?.(
        error instanceof Error ? `Falha ao transcrever áudio: ${error.message}` : 'Falha ao transcrever áudio.'
      );
    } finally {
      isProcessingRef.current = false;
      setLiveTranscript('');
      setVoiceState('off');
    }
  }, [audioRecorder, onError, onSpeechCommand]);

  const startPushToTalk = useCallback(async () => {
    if (pttRequestedRef.current || isPttRef.current || isProcessingRef.current) return;
    pttRequestedRef.current = true;
    setLiveTranscript('');

    const mod = speechModRef.current;
    if (mod && mod.isRecognitionAvailable()) {
      try {
        const perm = await mod.requestPermissionsAsync();
        if (!pttRequestedRef.current) return;
        if (!perm.granted) {
          pttRequestedRef.current = false;
          onError?.('Permissão de microfone necessária.');
          return;
        }
        isPttRef.current = true;
        setVoiceState('recording');
        mod.start({
          lang: settingsRef.current.language,
          interimResults: true,
          continuous: true,
          addsPunctuation: true,
        });
      } catch (error) {
        isPttRef.current = false;
        pttRequestedRef.current = false;
        setVoiceState('off');
        onError?.(
          error instanceof Error ? `Não foi possível iniciar o microfone: ${error.message}` : 'Não foi possível iniciar o microfone.'
        );
      }
      return;
    }

    if (!apiKeyRef.current.trim()) {
      pttRequestedRef.current = false;
      onError?.('Configure sua chave de API do Google AI para transcrever voz.');
      return;
    }

    try {
      const perm = await requestRecordingPermissionsAsync();
      if (!pttRequestedRef.current) return;
      if (!perm.granted) {
        pttRequestedRef.current = false;
        onError?.('Permissão de microfone negada.');
        return;
      }
      await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
      if (!pttRequestedRef.current) return;
      await audioRecorder.prepareToRecordAsync();
      if (!pttRequestedRef.current) return;
      isPttRef.current = true;
      setVoiceState('recording');
      audioRecorder.record();
    } catch (error) {
      isPttRef.current = false;
      pttRequestedRef.current = false;
      setVoiceState('off');
      onError?.(
        error instanceof Error ? `Não foi possível iniciar o microfone: ${error.message}` : 'Não foi possível iniciar o microfone.'
      );
    }
  }, [audioRecorder, onError]);

  const stopPushToTalk = useCallback(async () => {
    pttRequestedRef.current = false;
    if (!isPttRef.current) return;

    const mod = speechModRef.current;
    if (mod && mod.isRecognitionAvailable()) {
      const transcript = pendingTranscriptRef.current;
      if (transcript) {
        try {
          mod.stop();
        } catch {
          // Recognition may have ended while the button was still held.
        }
        isPttRef.current = false;
        pendingTranscriptRef.current = '';
        if (pttTimerRef.current) {
          clearTimeout(pttTimerRef.current);
          pttTimerRef.current = null;
        }
        setLiveTranscript('');
        setVoiceState('off');
        onSpeechCommand(transcript);
        return;
      }

      try {
        mod.stop();
        pttTimerRef.current = setTimeout(() => {
          isPttRef.current = false;
          pttTimerRef.current = null;
          setLiveTranscript('');
          setVoiceState('off');
        }, 5000);
      } catch (error) {
        isPttRef.current = false;
        setVoiceState('off');
        onError?.(
          error instanceof Error ? `Não foi possível encerrar o microfone: ${error.message}` : 'Não foi possível encerrar o microfone.'
        );
      }
      return;
    }

    isPttRef.current = false;
    await finalizeFallbackRecording();
  }, [finalizeFallbackRecording, onError, onSpeechCommand]);

  const stopAllVoice = useCallback(() => {
    pttRequestedRef.current = false;
    isPttRef.current = false;
    pendingTranscriptRef.current = '';
    setVoiceState('off');
    setLiveTranscript('');
    if (pttTimerRef.current) {
      clearTimeout(pttTimerRef.current);
      pttTimerRef.current = null;
    }
    try {
      speechModRef.current?.abort();
    } catch {
      // Ignore abort races.
    }
    if (audioRecorder.isRecording) void audioRecorder.stop();
    if (audioStream.isStreaming) audioStream.stop();
  }, [audioRecorder, audioStream]);

  return {
    voiceState,
    liveTranscript,
    startPushToTalk,
    stopPushToTalk,
    stopAllVoice,
  };
}
