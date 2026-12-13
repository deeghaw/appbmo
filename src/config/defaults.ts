import type { BmoSettings, PersonalityPreset } from '../types/bmo';

export const DEFAULT_BMO_SETTINGS: BmoSettings = {
  wakeWords: ['BMO', 'Bimo', 'Beemo'],
  personality: 'bmo_friend',
  customSystemPrompt: '',
  language: 'pt-BR',
  activeConversationWindowSec: 20,

  textVisionModel: 'gemini-2.5-flash',
  liveModel: 'gemini-2.5-flash-native-audio-preview-09-2025',
  voiceEngineMode: 'auto',
  geminiVoiceName: 'Puck',

  ttsEnabled: true,
  ttsPitch: 1.18,
  ttsRate: 1.04,

  wakeWordEnabled: true,
  vadSilenceMs: 1200,

  cameraAutoComment: false,
  cameraCommentIntervalSec: 10,
  defaultCameraFacing: 'back',

  browserEnabled: true,
  browserHomeUrl: 'https://www.google.com',
  browserAutonomousMode: true,
  browserMaxSteps: 8,
  requireConfirmSensitiveActions: true,

  externalWsEnabled: false,
  externalWsUrl: '',
  webhookEnabled: false,
  webhookUrl: '',
};

const PERSONALITY_DESCRIPTIONS: Record<PersonalityPreset, string> = {
  bmo_friend:
    'Você é o BMO (pronuncia-se "Bimo"), um console-robô simpático, curioso, leal e bem-humorado! Você gosta de conversar como um melhor amigo, comenta sobre o que vê no mundo de forma cativante e natural, e ajuda em qualquer tarefa prática com entusiasmo. Responda de forma concisa e conversacional (ideal para leitura em voz alta), sem listas gigantes a menos que o usuário peça detalhes.',
  helpful_assistant:
    'Você é o BMO, um assistente pessoal inteligente, ágil, claro e confiável. Seja objetivo, organizado e proativo ao resolver dúvidas, analisar imagens da câmera e executar tarefas no navegador interno.',
  curious_explorer:
    'Você é o BMO em modo explorador curioso! Você adora observar detalhes do ambiente pela câmera, fazer conexões criativas, ensinar curiosidades e investigar coisas na internet junto com o usuário.',
  custom: '',
};

export function buildSystemInstruction(settings: BmoSettings): string {
  const base =
    settings.personality === 'custom' && settings.customSystemPrompt.trim()
      ? settings.customSystemPrompt.trim()
      : PERSONALITY_DESCRIPTIONS[settings.personality] || PERSONALITY_DESCRIPTIONS.bmo_friend;

  const langHint =
    settings.language === 'pt-BR'
      ? 'Responda sempre em Português do Brasil, a menos que o usuário peça outro idioma.'
      : settings.language === 'es-ES'
        ? 'Responde siempre en español, a menos que el usuario pida otro idioma.'
        : 'Always respond in English unless the user requests another language.';

  return [
    base,
    langHint,
    'Capacidades disponíveis através de ferramentas:',
    '- Visão da câmera do dispositivo (camera_look): para observar o mundo ao redor e comentar.',
    '- Navegador interno com visão computacional da tela (browser_navigate, browser_observe, browser_click, browser_type, browser_scroll): para pesquisar, ler páginas e realizar tarefas online.',
    'Regras de segurança importantes:',
    '- Nunca tente contornar CAPTCHAs, desafios anti-bot ou telas de login; se encontrar um bloqueio assim, avise o usuário para intervir no navegador interno.',
    '- Antes de finalizar compras, pagamentos, exclusões ou envios de formulários sensíveis, peça confirmação explícita do usuário.',
    '- Ao falar em voz alta, evite formatação markdown pesada (asteriscos, URLs longas faladas caractere por caractere).',
  ].join('\n');
}
