import type { BmoMood } from '../components/bmo/bmoGeometry';

export type PersonalityPreset = 'bmo_friend' | 'helpful_assistant' | 'curious_explorer' | 'custom';

export type VoiceEngineMode = 'auto' | 'gemini_live' | 'standard';

export interface BmoSettings {
  // Behavior & Identity
  wakeWords: string[]; // e.g., ['bmo', 'bimo', 'beemo']
  personality: PersonalityPreset;
  customSystemPrompt: string;
  language: 'pt-BR' | 'en-US' | 'es-ES';
  activeConversationWindowSec: number; // stays awake after wake word

  // Google AI Models
  textVisionModel: string; // e.g., 'gemini-3.8-flash' or 'gemini-2.5-flash'
  liveModel: string; // e.g., 'gemini-3.8-live'
  voiceEngineMode: VoiceEngineMode;
  geminiVoiceName: 'Puck' | 'Charon' | 'Kore' | 'Fenrir' | 'Aoede';

  // TTS (Device fallback / standard mode)
  ttsEnabled: boolean;
  ttsPitch: number;
  ttsRate: number;

  // Voice Input & Wake Word
  wakeWordEnabled: boolean;
  vadSilenceMs: number;

  // World Vision (Camera)
  cameraAutoComment: boolean;
  cameraCommentIntervalSec: number;
  defaultCameraFacing: 'back' | 'front';

  // Internal Browser & Web Agent
  browserEnabled: boolean;
  browserHomeUrl: string;
  browserAutonomousMode: boolean;
  browserMaxSteps: number;
  requireConfirmSensitiveActions: boolean;

  // Optional Integrations (e.g. external WebSocket overlay / webhook)
  externalWsEnabled: boolean;
  externalWsUrl: string;
  webhookEnabled: boolean;
  webhookUrl: string;
}

export type ChatRole = 'user' | 'bmo' | 'system';

export interface ChatMessage {
  id: string;
  role: ChatRole;
  text: string;
  timestamp: number;
  source?: 'text' | 'voice' | 'camera' | 'browser' | 'agent' | 'system';
  attachmentPreviewUri?: string;
  toolSummary?: string;
}

export interface BrowserInteractiveElement {
  id: number;
  tag: string;
  type?: string;
  text: string;
  placeholder?: string;
  ariaLabel?: string;
  href?: string;
  selector: string;
}

export interface BrowserSnapshot {
  url: string;
  title: string;
  textSummary: string;
  elements: BrowserInteractiveElement[];
  screenshotBase64?: string;
  capturedAt: number;
}

export type VoiceListenerState = 'off' | 'wakeword' | 'active' | 'recording' | 'processing';

export interface BmoRuntimeStatus {
  mood: BmoMood;
  speaking: boolean;
  voiceState: VoiceListenerState;
  liveConnected: boolean;
  cameraActive: boolean;
  browserOpen: boolean;
  agentBusy: boolean;
  statusLabel: string;
  lastTranscript: string;
}
