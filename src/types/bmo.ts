import type { BmoMood } from '../components/bmo/bmoGeometry';

export type PersonalityPreset = 'bmo_friend' | 'helpful_assistant' | 'curious_explorer' | 'custom';

export type VoiceEngineMode = 'auto' | 'gemini_live' | 'standard';

export interface BmoSettings {
  // Behavior & Identity
  personality: PersonalityPreset;
  customSystemPrompt: string;
  language: 'pt-BR' | 'en-US' | 'es-ES';

  // Google AI Models
  textVisionModels: string[]; // Ordered fallback list for text and vision requests
  liveModel: string; // e.g., 'gemini-2.5-flash-native-audio-preview-09-2025'
  voiceEngineMode: VoiceEngineMode;

  // TTS (Native Device)
  ttsEnabled: boolean;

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
  browserBlockPrivateNetwork: boolean;

  // Encrypted Credential Vault (site logins)
  credentialsEnabled: boolean;

  // Optional Webhook Integration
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
  hasPasswordField?: boolean;
  hasCaptcha?: boolean;
  capturedAt: number;
}

export interface BrowserLocationInfo {
  url: string;
  title: string;
  host: string;
  hasPasswordField: boolean;
  hasCaptcha: boolean;
}

export interface BrowserActionResult {
  ok: boolean;
  message: string;
  filledPassword?: boolean;
  filledUsername?: boolean;
}

export interface VaultCredentialSummary {
  id: string;
  site: string;
  label: string;
  usernameMasked: string;
  updatedAt: number;
  lastUsedAt?: number;
}

export type CredentialPromptKind = 'login' | 'verification_code';

export interface CredentialPromptRequest {
  id: string;
  kind: CredentialPromptKind;
  site: string;
  label?: string;
  reason?: string;
  usernameHint?: string;
  allowRemember: boolean;
}

export interface CredentialPromptResult {
  username: string;
  secret: string;
  remember: boolean;
}

export interface ConfirmationRequest {
  id: string;
  title: string;
  message: string;
  confirmLabel?: string;
  danger?: boolean;
}

export type VoiceListenerState = 'off' | 'recording' | 'processing';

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
