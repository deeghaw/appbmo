import { buildSystemInstruction } from '../config/defaults';
import type { BmoSettings } from '../types/bmo';
import { getBmoToolDeclarations } from './geminiApi';

const LIVE_WS_ENDPOINT =
  'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';

export interface LiveToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
}

export interface GeminiLiveCallbacks {
  onOpen?: () => void;
  onSetupComplete?: () => void;
  onClose?: (reason: string) => void;
  onError?: (err: string) => void;
  onTextChunk?: (text: string) => void;
  onInputTranscript?: (text: string) => void;
  onOutputTranscript?: (text: string) => void;
  onAudioChunk?: (base64Pcm24k: string, mimeType: string) => void;
  onTurnComplete?: () => void;
  onInterrupted?: () => void;
  onToolCall?: (calls: LiveToolCall[]) => void;
}

/**
 * Bidirectional Gemini Live API WebSocket client (BidiGenerateContent)
 * supporting real-time audio, camera/browser image frames, text, and tool calling.
 */
export class GeminiLiveClient {
  private ws: WebSocket | null = null;
  private setupDone = false;
  private callbacks: GeminiLiveCallbacks;

  constructor(callbacks: GeminiLiveCallbacks) {
    this.callbacks = callbacks;
  }

  public isConnected(): boolean {
    return this.ws !== null && this.ws.readyState === WebSocket.OPEN && this.setupDone;
  }

  public connect(apiKey: string, settings: BmoSettings, responseModality: 'AUDIO' | 'TEXT' = 'AUDIO'): void {
    this.disconnect();
    const key = apiKey.trim();
    if (!key) {
      this.callbacks.onError?.('Chave de API ausente para Gemini Live.');
      return;
    }

    const url = `${LIVE_WS_ENDPOINT}?key=${encodeURIComponent(key)}`;
    const ws = new WebSocket(url);
    this.ws = ws;
    this.setupDone = false;

    ws.onopen = () => {
      this.callbacks.onOpen?.();
      const modelId = settings.liveModel.replace(/^models\//, '').trim();
      const setupPayload: Record<string, unknown> = {
        setup: {
          model: `models/${modelId}`,
          generationConfig: {
            responseModalities: [responseModality],
            ...(responseModality === 'AUDIO'
              ? {
                  speechConfig: {
                    voiceConfig: {
                      prebuiltVoiceConfig: {
                        voiceName: settings.geminiVoiceName,
                      },
                    },
                  },
                }
              : {}),
          },
          systemInstruction: {
            parts: [{ text: buildSystemInstruction(settings) }],
          },
          tools: getBmoToolDeclarations(settings),
        },
      };

      if (responseModality === 'AUDIO') {
        (setupPayload.setup as Record<string, unknown>).outputAudioTranscription = {};
        (setupPayload.setup as Record<string, unknown>).inputAudioTranscription = {};
      }

      ws.send(JSON.stringify(setupPayload));
    };

    ws.onmessage = (event) => {
      try {
        const raw = typeof event.data === 'string' ? event.data : '';
        if (!raw) return;
        const msg = JSON.parse(raw) as Record<string, unknown>;

        if (msg.setupComplete) {
          this.setupDone = true;
          this.callbacks.onSetupComplete?.();
          return;
        }

        const serverContent = msg.serverContent as Record<string, unknown> | undefined;
        if (serverContent) {
          if (serverContent.interrupted) {
            this.callbacks.onInterrupted?.();
          }

          const inputTr = serverContent.inputTranscription as { text?: string } | undefined;
          if (inputTr?.text) {
            this.callbacks.onInputTranscript?.(inputTr.text);
          }

          const outputTr = serverContent.outputTranscription as { text?: string } | undefined;
          if (outputTr?.text) {
            this.callbacks.onOutputTranscript?.(outputTr.text);
          }

          const modelTurn = serverContent.modelTurn as {
            parts?: {
              text?: string;
              inlineData?: { mimeType?: string; data?: string };
            }[];
          } | undefined;

          if (modelTurn?.parts) {
            for (const part of modelTurn.parts) {
              if (part.text) {
                this.callbacks.onTextChunk?.(part.text);
              }
              if (part.inlineData?.data) {
                this.callbacks.onAudioChunk?.(
                  part.inlineData.data,
                  part.inlineData.mimeType || 'audio/pcm;rate=24000'
                );
              }
            }
          }

          if (serverContent.turnComplete) {
            this.callbacks.onTurnComplete?.();
          }
        }

        const toolCall = msg.toolCall as {
          functionCalls?: { id?: string; name?: string; args?: Record<string, unknown> }[];
        } | undefined;
        if (toolCall?.functionCalls?.length) {
          const calls: LiveToolCall[] = toolCall.functionCalls
            .filter((fc) => fc.name)
            .map((fc, idx) => ({
              id: fc.id || `call_${Date.now()}_${idx}`,
              name: fc.name!,
              args: fc.args ?? {},
            }));
          if (calls.length > 0) {
            this.callbacks.onToolCall?.(calls);
          }
        }
      } catch {
        // Ignore malformed frame
      }
    };

    ws.onerror = () => {
      this.callbacks.onError?.('Erro na conexão WebSocket do Gemini Live.');
    };

    ws.onclose = (ev) => {
      this.setupDone = false;
      this.ws = null;
      this.callbacks.onClose?.(ev.reason || `Código ${ev.code}`);
    };
  }

  public sendText(text: string): void {
    if (!this.isConnected() || !this.ws) return;
    this.ws.send(
      JSON.stringify({
        clientContent: {
          turns: [{ role: 'user', parts: [{ text }] }],
          turnComplete: true,
        },
      })
    );
  }

  public sendMediaChunk(mimeType: string, base64Data: string): void {
    if (!this.isConnected() || !this.ws) return;
    this.ws.send(
      JSON.stringify({
        realtimeInput: {
          mediaChunks: [{ mimeType, data: base64Data }],
        },
      })
    );
  }

  public sendToolResponses(
    responses: { id: string; name: string; response: Record<string, unknown> }[]
  ): void {
    if (!this.isConnected() || !this.ws) return;
    this.ws.send(
      JSON.stringify({
        toolResponse: {
          functionResponses: responses.map((r) => ({
            id: r.id,
            name: r.name,
            response: r.response,
          })),
        },
      })
    );
  }

  public disconnect(): void {
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // Ignore close error
      }
      this.ws = null;
    }
    this.setupDone = false;
  }
}
