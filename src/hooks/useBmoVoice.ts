import {
  getRecordingPermissionsAsync,
  RecordingPresets,
  requestRecordingPermissionsAsync,
  setAudioModeAsync,
  useAudioRecorder,
  useAudioRecorderState,
  useAudioStream,
} from 'expo-audio';
import { File } from 'expo-file-system';
import { requireOptionalNativeModule } from 'expo-modules-core';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Platform } from 'react-native';
import { transcribeAudioWithGemini } from '../services/geminiApi';
import { matchWakeWord } from '../services/wakeWord';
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
    // Only import the wrapper when the native module is compiled into the binary (Dev Build).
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
  onSpeechCommand: (transcript: string, viaWakeWord: boolean) => void;
  onWakeWordHeard: () => void;
  onLivePcmChunk: (base64Pcm16k: string) => void;
  onError?: (msg: string) => void;
}

export interface UseBmoVoiceResult {
  voiceState: VoiceListenerState;
  continuousListening: boolean;
  liveTranscript: string;
  meteringDb: number | null;
  speechRecognitionSupported: boolean;
  toggleContinuousListening: () => Promise<void>;
  startPushToTalk: () => Promise<void>;
  stopPushToTalk: () => Promise<void>;
  stopAllVoice: () => void;
}

export function useBmoVoice(options: UseBmoVoiceOptions): UseBmoVoiceResult {
  const {
    apiKey,
    settings,
    liveAudioActive,
    onSpeechCommand,
    onWakeWordHeard,
    onLivePcmChunk,
    onError,
  } = options;

  const speechModRef = useRef<SpeechRecognitionLike | null>(null);
  const [speechRecognitionSupported, setSpeechRecognitionSupported] = useState(false);

  const [continuousListening, setContinuousListening] = useState(false);
  const [voiceState, setVoiceState] = useState<VoiceListenerState>('off');
  const [liveTranscript, setLiveTranscript] = useState('');

  const continuousRef = useRef(false);
  const activeUntilRef = useRef(0);
  const lastWakeAckAtRef = useRef(0);
  const isPttRef = useRef(false);
  const restartTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pttTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const settingsRef = useRef(settings);
  const apiKeyRef = useRef(apiKey);
  useEffect(() => {
    settingsRef.current = settings;
    apiKeyRef.current = apiKey;
  }, [apiKey, settings]);

  // Audio recorder fallback (works everywhere including Expo Go)
  const audioRecorder = useAudioRecorder({
    ...RecordingPresets.HIGH_QUALITY,
    isMeteringEnabled: true,
  });
  const recorderState = useAudioRecorderState(audioRecorder, 120);

  // Real-time 16kHz PCM stream for Gemini Live mode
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

  // Start/stop raw PCM stream when Gemini Live audio session toggles
  useEffect(() => {
    let cancelled = false;
    async function syncLiveStream() {
      if (liveAudioActive) {
        const perm = await requestRecordingPermissionsAsync();
        if (!perm.granted || cancelled) return;
        await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
        await audioStream.start();
        setVoiceState('active');
      } else if (audioStream.isStreaming) {
        audioStream.stop();
        if (!continuousRef.current && !isPttRef.current) {
          setVoiceState('off');
        }
      }
    }
    void syncLiveStream();
    return () => {
      cancelled = true;
    };
  }, [liveAudioActive, audioStream]);

  // Load optional ExpoSpeechRecognitionModule & attach listeners safely outside render
  useEffect(() => {
    let disposed = false;
    let cleanupListeners: (() => void) | null = null;

    async function initSpeech() {
      const mod = await loadOptionalSpeechRecognition();
      if (disposed || !mod) return;

      speechModRef.current = mod;
      setSpeechRecognitionSupported(mod.isRecognitionAvailable());

      if (!mod.addListener) return;

      const resultSub = mod.addListener('result', (rawPayload) => {
        const payload = rawPayload as {
          isFinal?: boolean;
          results?: { transcript?: string }[];
        };
        const transcript = (payload.results?.[0]?.transcript ?? '').trim();
        if (!transcript) return;

        setLiveTranscript(transcript);

        const now = Date.now();
        const wakeMatch = matchWakeWord(transcript, settingsRef.current.wakeWords);

        if (wakeMatch.matched) {
          activeUntilRef.current =
            now + settingsRef.current.activeConversationWindowSec * 1000;
          if (now - lastWakeAckAtRef.current > 1500) {
            lastWakeAckAtRef.current = now;
            setVoiceState('active');
            onWakeWordHeard();
          }
        }

        if (!payload.isFinal) return;

        if (isPttRef.current) {
          isPttRef.current = false;
          setLiveTranscript('');
          const textToSend =
            wakeMatch.matched && wakeMatch.command ? wakeMatch.command : transcript;
          if (textToSend) {
            onSpeechCommand(textToSend, wakeMatch.matched);
          }
          return;
        }

        const inActiveWindow = now <= activeUntilRef.current;
        if (wakeMatch.matched) {
          if (wakeMatch.command) {
            setLiveTranscript('');
            onSpeechCommand(wakeMatch.command, true);
          } else {
            setVoiceState('active');
          }
        } else if (inActiveWindow) {
          activeUntilRef.current =
            now + settingsRef.current.activeConversationWindowSec * 1000;
          setLiveTranscript('');
          onSpeechCommand(transcript, false);
        }
      });

      const endSub = mod.addListener('end', () => {
        if (continuousRef.current && !isPttRef.current) {
          restartTimerRef.current = setTimeout(() => {
            if (!continuousRef.current) return;
            try {
              mod.start({
                lang: settingsRef.current.language,
                interimResults: true,
                continuous: true,
                addsPunctuation: true,
              });
              const inWindow = Date.now() <= activeUntilRef.current;
              setVoiceState(inWindow ? 'active' : 'wakeword');
            } catch {
              // Ignore restart race
            }
          }, 250);
        } else if (!isPttRef.current && !liveAudioActive) {
          setVoiceState('off');
        }
      });

      const errSub = mod.addListener('error', (rawErr) => {
        const err = rawErr as { error?: string };
        if (err.error === 'not-allowed' || err.error === 'service-not-allowed') {
          continuousRef.current = false;
          setContinuousListening(false);
          setVoiceState('off');
          onError?.('Permissão de reconhecimento de voz negada.');
        }
      });

      cleanupListeners = () => {
        resultSub.remove();
        endSub.remove();
        errSub.remove();
      };
    }

    void initSpeech();

    return () => {
      disposed = true;
      cleanupListeners?.();
      if (restartTimerRef.current) clearTimeout(restartTimerRef.current);
    };
  }, [liveAudioActive, onError, onSpeechCommand, onWakeWordHeard]);

  // Periodically expire active conversation window back to wakeword state
  useEffect(() => {
    if (!continuousListening) return;
    const id = setInterval(() => {
      if (
        continuousRef.current &&
        voiceState === 'active' &&
        Date.now() > activeUntilRef.current
      ) {
        setVoiceState('wakeword');
      }
    }, 1000);
    return () => clearInterval(id);
  }, [continuousListening, voiceState]);

  const stopAllVoice = useCallback(() => {
    continuousRef.current = false;
    isPttRef.current = false;
    setContinuousListening(false);
    setVoiceState('off');
    setLiveTranscript('');
    if (restartTimerRef.current) {
      clearTimeout(restartTimerRef.current);
      restartTimerRef.current = null;
    }
    if (pttTimerRef.current) {
      clearTimeout(pttTimerRef.current);
      pttTimerRef.current = null;
    }
    try {
      speechModRef.current?.abort();
    } catch {
      // Ignore
    }
    if (audioRecorder.isRecording) {
      void audioRecorder.stop();
    }
    if (audioStream.isStreaming) {
      audioStream.stop();
    }
  }, [audioRecorder, audioStream]);

  // VAD-based recording cycle when continuous mode runs on Expo Go
  const vadActiveSpeechRef = useRef(false);
  const vadLastLoudRef = useRef(0);
  const vadProcessingRef = useRef(false);

  const finalizeFallbackRecording = useCallback(
    async (requireWakeWord: boolean) => {
      if (vadProcessingRef.current) return;
      vadProcessingRef.current = true;
      setVoiceState('processing');
      try {
        await audioRecorder.stop();
        const uri = audioRecorder.uri;
        if (uri && apiKeyRef.current.trim()) {
          const file = new File(uri);
          const audioBase64 = await file.base64();
          if (audioBase64) {
            const mimeType = Platform.OS === 'web' ? 'audio/webm' : 'audio/mp4';
            const transcript = await transcribeAudioWithGemini({
              apiKey: apiKeyRef.current,
              model: settingsRef.current.textVisionModel,
              audioBase64,
              mimeType,
              language: settingsRef.current.language,
            });
            if (transcript) {
              const wakeMatch = matchWakeWord(transcript, settingsRef.current.wakeWords);
              if (wakeMatch.matched) {
                activeUntilRef.current =
                  Date.now() + settingsRef.current.activeConversationWindowSec * 1000;
                onWakeWordHeard();
                if (wakeMatch.command) {
                  onSpeechCommand(wakeMatch.command, true);
                }
              } else if (!requireWakeWord || Date.now() <= activeUntilRef.current) {
                onSpeechCommand(transcript, false);
              }
            }
          }
        }
      } catch {
        // Ignore silent/short clip failures
      } finally {
        vadProcessingRef.current = false;
        vadActiveSpeechRef.current = false;
        if (continuousRef.current && !speechRecognitionSupported) {
          try {
            await audioRecorder.prepareToRecordAsync();
            audioRecorder.record();
            setVoiceState(Date.now() <= activeUntilRef.current ? 'active' : 'wakeword');
          } catch {
            setVoiceState('off');
          }
        } else {
          setVoiceState('off');
        }
      }
    },
    [audioRecorder, onSpeechCommand, onWakeWordHeard, speechRecognitionSupported]
  );

  // Monitor VAD metering when using expo-audio fallback in continuous mode
  useEffect(() => {
    if (!continuousListening || speechRecognitionSupported || isPttRef.current) return;
    if (!recorderState.isRecording) return;

    const db = recorderState.metering ?? -160;
    const now = Date.now();
    if (db > -34) {
      vadActiveSpeechRef.current = true;
      vadLastLoudRef.current = now;
    } else if (
      vadActiveSpeechRef.current &&
      now - vadLastLoudRef.current > settingsRef.current.vadSilenceMs
    ) {
      void finalizeFallbackRecording(true);
    }
  }, [
    continuousListening,
    finalizeFallbackRecording,
    recorderState.isRecording,
    recorderState.metering,
    speechRecognitionSupported,
  ]);

  const toggleContinuousListening = useCallback(async () => {
    if (continuousRef.current) {
      stopAllVoice();
      return;
    }

    const mod = speechModRef.current;
    if (mod && mod.isRecognitionAvailable()) {
      const perm = await mod.requestPermissionsAsync();
      if (!perm.granted) {
        onError?.('Permissão de microfone/reconhecimento de voz necessária.');
        return;
      }
      continuousRef.current = true;
      setContinuousListening(true);
      setVoiceState('wakeword');
      try {
        mod.start({
          lang: settingsRef.current.language,
          interimResults: true,
          continuous: true,
          addsPunctuation: true,
        });
      } catch {
        // Ignore if already starting
      }
      return;
    }

    const existing = await getRecordingPermissionsAsync();
    const granted = existing.granted
      ? true
      : (await requestRecordingPermissionsAsync()).granted;
    if (!granted) {
      onError?.('Permissão de microfone negada.');
      return;
    }
    if (!apiKeyRef.current.trim()) {
      onError?.('Configure sua chave de API do Google AI para transcrever voz.');
      return;
    }

    await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
    await audioRecorder.prepareToRecordAsync();
    audioRecorder.record();
    continuousRef.current = true;
    setContinuousListening(true);
    setVoiceState('wakeword');
  }, [audioRecorder, onError, stopAllVoice]);

  const startPushToTalk = useCallback(async () => {
    if (isPttRef.current) return;
    const mod = speechModRef.current;
    if (mod && mod.isRecognitionAvailable()) {
      const perm = await mod.requestPermissionsAsync();
      if (!perm.granted) {
        onError?.('Permissão de microfone necessária.');
        return;
      }
      isPttRef.current = true;
      setVoiceState('recording');
      setLiveTranscript('');
      try {
        mod.abort();
      } catch {
        // Ignore
      }
      mod.start({
        lang: settingsRef.current.language,
        interimResults: true,
        continuous: false,
        addsPunctuation: true,
      });
      return;
    }

    const perm = await requestRecordingPermissionsAsync();
    if (!perm.granted) {
      onError?.('Permissão de microfone negada.');
      return;
    }
    await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
    await audioRecorder.prepareToRecordAsync();
    audioRecorder.record();
    isPttRef.current = true;
    setVoiceState('recording');
  }, [audioRecorder, onError]);

  const stopPushToTalk = useCallback(async () => {
    if (!isPttRef.current) return;
    const mod = speechModRef.current;
    if (mod && mod.isRecognitionAvailable()) {
      try {
        mod.stop();
      } catch {
        // Ignore
      }
      pttTimerRef.current = setTimeout(() => {
        isPttRef.current = false;
        setVoiceState(continuousRef.current ? 'wakeword' : 'off');
      }, 2000);
      return;
    }

    isPttRef.current = false;
    await finalizeFallbackRecording(false);
  }, [finalizeFallbackRecording]);

  return {
    voiceState,
    continuousListening,
    liveTranscript,
    meteringDb: recorderState.metering ?? null,
    speechRecognitionSupported,
    toggleContinuousListening,
    startPushToTalk,
    stopPushToTalk,
    stopAllVoice,
  };
}
