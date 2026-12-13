import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';
import { DEFAULT_BMO_SETTINGS } from '../config/defaults';
import { looksLikeSecretInMessage } from './safetyGuard';
import type { BmoSettings, ChatMessage } from '../types/bmo';

const REDACTED_MESSAGE =
  '[Mensagem removida: continha uma possível senha/código. Use o cofre de credenciais.]';

function sanitizeHistory(messages: ChatMessage[]): ChatMessage[] {
  return messages.map((message) =>
    looksLikeSecretInMessage(message.text) ? { ...message, text: REDACTED_MESSAGE } : message
  );
}

const API_KEY_STORAGE_KEY = 'bmo_google_ai_api_key_v1';
const SETTINGS_STORAGE_KEY = 'bmo_settings_v1';
const HISTORY_STORAGE_KEY = 'bmo_chat_history_v1';

/**
 * Retrieves the Google AI API key from hardware-backed SecureStore on native
 * or sessionStorage on Web (avoids persistent plaintext localStorage on web).
 */
export async function loadApiKey(): Promise<string> {
  if (Platform.OS === 'web') {
    try {
      if (typeof window !== 'undefined' && window.sessionStorage) {
        return window.sessionStorage.getItem(API_KEY_STORAGE_KEY) ?? '';
      }
    } catch {
      return '';
    }
    return '';
  }

  try {
    return (await SecureStore.getItemAsync(API_KEY_STORAGE_KEY)) ?? '';
  } catch {
    return '';
  }
}

export async function saveApiKey(apiKey: string): Promise<void> {
  const trimmed = apiKey.trim();
  if (Platform.OS === 'web') {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      if (trimmed) {
        window.sessionStorage.setItem(API_KEY_STORAGE_KEY, trimmed);
      } else {
        window.sessionStorage.removeItem(API_KEY_STORAGE_KEY);
      }
    }
    return;
  }

  if (trimmed) {
    await SecureStore.setItemAsync(API_KEY_STORAGE_KEY, trimmed, {
      keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
    });
  } else {
    await SecureStore.deleteItemAsync(API_KEY_STORAGE_KEY);
  }
}

export async function loadSettings(): Promise<BmoSettings> {
  try {
    const raw = await AsyncStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return DEFAULT_BMO_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<BmoSettings> & {
      textVisionModel?: string;
      wakeWords?: unknown;
      wakeWordEnabled?: unknown;
      activeConversationWindowSec?: unknown;
      vadSilenceMs?: unknown;
    };
    const legacyTextVisionModel = parsed.textVisionModel;
    const textVisionModels = Array.isArray(parsed.textVisionModels)
      ? parsed.textVisionModels
          .filter((model): model is string => typeof model === 'string')
          .map((model) => model.trim())
          .filter(Boolean)
      : [];
    if (textVisionModels.length === 0) {
      textVisionModels.push(...DEFAULT_BMO_SETTINGS.textVisionModels);
      if (legacyTextVisionModel?.trim()) {
        textVisionModels.push(legacyTextVisionModel.trim());
      }
    }
    const uniqueTextVisionModels = Array.from(new Set(textVisionModels));
    delete parsed.wakeWords;
    delete parsed.wakeWordEnabled;
    delete parsed.activeConversationWindowSec;
    delete parsed.vadSilenceMs;
    delete parsed.textVisionModel;
    return {
      ...DEFAULT_BMO_SETTINGS,
      ...parsed,
      textVisionModels:
        uniqueTextVisionModels.length > 0
          ? uniqueTextVisionModels
          : DEFAULT_BMO_SETTINGS.textVisionModels,
    };
  } catch {
    return DEFAULT_BMO_SETTINGS;
  }
}

export async function saveSettings(settings: BmoSettings): Promise<void> {
  await AsyncStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
}

export async function loadChatHistory(): Promise<ChatMessage[]> {
  try {
    const raw = await AsyncStorage.getItem(HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as ChatMessage[];
    return Array.isArray(parsed) ? sanitizeHistory(parsed.slice(-60)) : [];
  } catch {
    return [];
  }
}

export async function saveChatHistory(messages: ChatMessage[]): Promise<void> {
  try {
    await AsyncStorage.setItem(
      HISTORY_STORAGE_KEY,
      JSON.stringify(sanitizeHistory(messages.slice(-60)))
    );
  } catch {
    // Ignore storage quota errors cleanly
  }
}

export async function clearChatHistory(): Promise<void> {
  await AsyncStorage.removeItem(HISTORY_STORAGE_KEY);
}
