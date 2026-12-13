import { Ionicons } from '@expo/vector-icons';
import React, {
  type ComponentRef,
  forwardRef,
  useCallback,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import {
  ActivityIndicator,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { captureRef } from 'react-native-view-shot';
import {
  WebView,
  type WebViewMessageEvent,
  type WebViewProps,
} from 'react-native-webview';
import type { WebViewNavigation } from 'react-native-webview/lib/WebViewTypes';
import { extractHostname, validateNavigableUrl } from '../../services/safetyGuard';
import type {
  BrowserActionResult,
  BrowserInteractiveElement,
  BrowserLocationInfo,
  BrowserSnapshot,
} from '../../types/bmo';
import { PALETTE } from '../bmo/bmoGeometry';

interface WebViewRefHandle {
  goBack: () => void;
  goForward: () => void;
  reload: () => void;
  injectJavaScript: (script: string) => void;
}

const TypedWebView = WebView as unknown as React.ComponentType<
  WebViewProps & { ref?: React.Ref<WebViewRefHandle> }
>;

export interface InternalBrowserHandle {
  navigate: (urlOrQuery: string) => Promise<BrowserSnapshot>;
  observe: () => Promise<BrowserSnapshot>;
  getLocation: () => Promise<BrowserLocationInfo>;
  clickTarget: (target: string) => Promise<string>;
  typeTarget: (target: string, text: string, submit?: boolean) => Promise<string>;
  fillLogin: (username: string, secret: string, submit?: boolean) => Promise<BrowserActionResult>;
  fillVerificationCode: (code: string, submit?: boolean) => Promise<BrowserActionResult>;
  pressKey: (key: string) => Promise<string>;
  scroll: (direction: 'up' | 'down') => Promise<string>;
  goBack: () => Promise<string>;
  goForward: () => Promise<string>;
  reload: () => Promise<string>;
}

export interface InternalBrowserPanelProps {
  visible: boolean;
  homeUrl: string;
  blockPrivateNetwork: boolean;
  agentBusy: boolean;
  agentStatusText: string;
  onAnalyzeScreen: (snapshot: BrowserSnapshot) => void;
  onClose: () => void;
}

export function normalizeUrlOrSearch(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) return 'https://www.google.com';
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)+(\/.*)?$/i.test(trimmed) && !trimmed.includes(' ')) {
    return `https://${trimmed}`;
  }
  return `https://www.google.com/search?q=${encodeURIComponent(trimmed)}`;
}

const INSPECT_DOM_JS = `
(function() {
  try {
    var nodes = Array.prototype.slice.call(
      document.querySelectorAll('a, button, input, textarea, select, [role="button"]')
    );
    var elements = [];
    for (var i = 0; i < nodes.length && elements.length < 40; i++) {
      var el = nodes[i];
      var rect = el.getBoundingClientRect();
      if (rect.width < 4 || rect.height < 4) continue;
      if (rect.bottom < 0 || rect.top > window.innerHeight * 2) continue;
      el.setAttribute('data-bmo-id', String(elements.length + 1));
      var isPassword = (el.getAttribute('type') || '').toLowerCase() === 'password';
      elements.push({
        id: elements.length + 1,
        tag: el.tagName.toLowerCase(),
        type: el.getAttribute('type') || undefined,
        // Never read input values here: they can contain passwords, OTPs or card
        // data, and this snapshot is sent to the AI model.
        text: isPassword ? '••••••' : (el.innerText || '').trim().slice(0, 70),
        placeholder: el.getAttribute('placeholder') || undefined,
        ariaLabel: el.getAttribute('aria-label') || undefined,
        href: el.getAttribute('href') || undefined,
        selector: '[data-bmo-id="' + (elements.length + 1) + '"]'
      });
    }
    var bodyText = (document.body && document.body.innerText ? document.body.innerText : '')
      .replace(/\\s+/g, ' ')
      .trim()
      .slice(0, 1800);
    var hasPasswordField = !!document.querySelector('input[type="password"]');
    var hasCaptcha = !!document.querySelector(
      'iframe[src*="recaptcha"], iframe[src*="hcaptcha"], iframe[src*="turnstile"], .g-recaptcha, .h-captcha, .cf-turnstile'
    ) || /verify you are human|não sou um robô|confirme que você (não )?é um robô|i'm not a robot/i.test(bodyText);
    window.ReactNativeWebView && window.ReactNativeWebView.postMessage(JSON.stringify({
      type: 'BMO_SNAPSHOT',
      url: window.location.href,
      title: document.title || '',
      textSummary: hasCaptcha ? '[BLOQUEIO CAPTCHA DETECTADO] ' + bodyText : bodyText,
      elements: elements,
      hasPasswordField: hasPasswordField,
      hasCaptcha: hasCaptcha
    }));
  } catch (e) {
    window.ReactNativeWebView && window.ReactNativeWebView.postMessage(JSON.stringify({
      type: 'BMO_SNAPSHOT',
      url: window.location.href,
      title: document.title || '',
      textSummary: 'Não foi possível ler o DOM desta página.',
      elements: []
    }));
  }
  true;
})();
`;

const LOCATION_JS = `
(function() {
  try {
    var bodyText = document.body && document.body.innerText ? document.body.innerText.slice(0, 4000) : '';
    var hasCaptcha = !!document.querySelector(
      'iframe[src*="recaptcha"], iframe[src*="hcaptcha"], iframe[src*="turnstile"], .g-recaptcha, .h-captcha, .cf-turnstile'
    ) || /verify you are human|não sou um robô|confirme que você (não )?é um robô|i'm not a robot/i.test(bodyText);
    window.ReactNativeWebView && window.ReactNativeWebView.postMessage(JSON.stringify({
      type: 'BMO_LOCATION',
      url: window.location.href,
      title: document.title || '',
      hasPasswordField: !!document.querySelector('input[type="password"]'),
      hasCaptcha: hasCaptcha
    }));
  } catch (e) {
    window.ReactNativeWebView && window.ReactNativeWebView.postMessage(JSON.stringify({
      type: 'BMO_LOCATION',
      url: window.location.href,
      title: document.title || '',
      hasPasswordField: false,
      hasCaptcha: false
    }));
  }
  true;
})();
`;

const MASK_PASSWORD_FIELDS_JS = `
(function() {
  try {
    var fields = document.querySelectorAll('input[type="password"]');
    for (var i = 0; i < fields.length; i++) {
      var el = fields[i];
      var rect = el.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2) continue;
      var mask = document.createElement('div');
      mask.setAttribute('data-bmo-mask', '1');
      mask.style.cssText =
        'position:fixed;left:' + rect.left + 'px;top:' + rect.top + 'px;' +
        'width:' + rect.width + 'px;height:' + rect.height + 'px;' +
        'background:#000;z-index:2147483647;border-radius:4px;pointer-events:none;';
      document.body.appendChild(mask);
    }
  } catch (e) {}
  true;
})();
`;

const UNMASK_PASSWORD_FIELDS_JS = `
(function() {
  try {
    var masks = document.querySelectorAll('[data-bmo-mask="1"]');
    for (var i = 0; i < masks.length; i++) {
      if (masks[i].parentNode) masks[i].parentNode.removeChild(masks[i]);
    }
  } catch (e) {}
  true;
})();
`;

function domFilledMessage(ok: boolean, message: string): BrowserActionResult {
  return { ok, message };
}

function parseActionResult(raw: string): BrowserActionResult {
  if (raw.startsWith('OK::')) {
    return { ok: true, message: raw.slice(4), filledPassword: true, filledUsername: true };
  }
  if (raw.startsWith('OKU::')) {
    return { ok: true, message: raw.slice(5), filledPassword: false, filledUsername: true };
  }
  if (raw.startsWith('ERR::')) return domFilledMessage(false, raw.slice(5));
  return domFilledMessage(false, raw || 'Não foi possível concluir a ação.');
}

export const InternalBrowserPanel = forwardRef<InternalBrowserHandle, InternalBrowserPanelProps>(
  function InternalBrowserPanel(
    { visible, homeUrl, blockPrivateNetwork, agentBusy, agentStatusText, onAnalyzeScreen, onClose },
    ref
  ) {
    const webViewRef = useRef<WebViewRefHandle | null>(null);
    const shotContainerRef = useRef<ComponentRef<typeof View> | null>(null);

    const [currentUrl, setCurrentUrl] = useState(homeUrl);
    const [addressText, setAddressText] = useState(homeUrl);
    const [pageTitle, setPageTitle] = useState('Navegador do BMO');
    const [loading, setLoading] = useState(false);
    const [canGoBack, setCanGoBack] = useState(false);
    const [canGoForward, setCanGoForward] = useState(false);

    const pendingSnapshotResolveRef = useRef<((snap: Omit<BrowserSnapshot, 'screenshotBase64'>) => void) | null>(
      null
    );
    const pendingLocationResolveRef = useRef<
      ((info: Omit<BrowserLocationInfo, 'host'>) => void) | null
    >(null);
    const pendingActionResolveRef = useRef<((res: string) => void) | null>(null);
    const pendingLoadResolveRef = useRef<(() => void) | null>(null);
    const latestMetaRef = useRef<{
      url: string;
      title: string;
      textSummary: string;
      elements: BrowserInteractiveElement[];
      hasPasswordField: boolean;
      hasCaptcha: boolean;
    }>({
      url: homeUrl,
      title: 'Navegador do BMO',
      textSummary: '',
      elements: [],
      hasPasswordField: false,
      hasCaptcha: false,
    });

    const captureScreenshotBase64 = useCallback(async (): Promise<string | undefined> => {
      if (Platform.OS === 'web' || !shotContainerRef.current) {
        return undefined;
      }
      const shouldMask = latestMetaRef.current.hasPasswordField;
      if (shouldMask && webViewRef.current) {
        try {
          webViewRef.current.injectJavaScript(MASK_PASSWORD_FIELDS_JS);
          // Give the WebView a frame to paint the overlay before capturing.
          await new Promise((r) => setTimeout(r, 120));
        } catch {
          // Masking is best-effort; never block the capture on it.
        }
      }
      try {
        const b64 = await captureRef(shotContainerRef.current, {
          format: 'jpg',
          quality: 0.55,
          result: 'base64',
        });
        return b64 || undefined;
      } catch {
        return undefined;
      } finally {
        if (shouldMask && webViewRef.current) {
          try {
            webViewRef.current.injectJavaScript(UNMASK_PASSWORD_FIELDS_JS);
          } catch {
            // Ignore.
          }
        }
      }
    }, []);

    const observe = useCallback(async (): Promise<BrowserSnapshot> => {
      const domMeta = await new Promise<Omit<BrowserSnapshot, 'screenshotBase64'>>((resolve) => {
        if (Platform.OS === 'web' || !webViewRef.current) {
          resolve({
            url: latestMetaRef.current.url,
            title: latestMetaRef.current.title,
            textSummary:
              latestMetaRef.current.textSummary ||
              'Visualização web via iframe (em Android/iOS o BMO vê pixels da tela e DOM completos).',
            elements: [],
            hasPasswordField: latestMetaRef.current.hasPasswordField,
            hasCaptcha: latestMetaRef.current.hasCaptcha,
            capturedAt: Date.now(),
          });
          return;
        }

        const timeout = setTimeout(() => {
          pendingSnapshotResolveRef.current = null;
          resolve({
            ...latestMetaRef.current,
            capturedAt: Date.now(),
          });
        }, 1600);

        pendingSnapshotResolveRef.current = (snap) => {
          clearTimeout(timeout);
          resolve(snap);
        };
        webViewRef.current.injectJavaScript(INSPECT_DOM_JS);
      });

      const screenshotBase64 = await captureScreenshotBase64();
      return {
        ...domMeta,
        screenshotBase64,
        capturedAt: Date.now(),
      };
    }, [captureScreenshotBase64]);

    const getLocation = useCallback(async (): Promise<BrowserLocationInfo> => {
      const info = await new Promise<Omit<BrowserLocationInfo, 'host'>>((resolve) => {
        if (Platform.OS === 'web' || !webViewRef.current) {
          resolve({
            url: latestMetaRef.current.url,
            title: latestMetaRef.current.title,
            hasPasswordField: latestMetaRef.current.hasPasswordField,
            hasCaptcha: latestMetaRef.current.hasCaptcha,
          });
          return;
        }

        const timeout = setTimeout(() => {
          pendingLocationResolveRef.current = null;
          resolve({
            url: latestMetaRef.current.url,
            title: latestMetaRef.current.title,
            hasPasswordField: latestMetaRef.current.hasPasswordField,
            hasCaptcha: latestMetaRef.current.hasCaptcha,
          });
        }, 1500);

        pendingLocationResolveRef.current = (value) => {
          clearTimeout(timeout);
          resolve(value);
        };
        webViewRef.current!.injectJavaScript(LOCATION_JS);
      });

      return {
        ...info,
        host: extractHostname(info.url),
      };
    }, []);

    const navigate = useCallback(
      async (urlOrQuery: string): Promise<BrowserSnapshot> => {
        const targetUrl = normalizeUrlOrSearch(urlOrQuery);
        setAddressText(targetUrl);
        setCurrentUrl(targetUrl);
        latestMetaRef.current.url = targetUrl;

        if (Platform.OS !== 'web') {
          await new Promise<void>((resolve) => {
            const timeout = setTimeout(() => {
              pendingLoadResolveRef.current = null;
              resolve();
            }, 6000);
            pendingLoadResolveRef.current = () => {
              clearTimeout(timeout);
              resolve();
            };
          });
          await new Promise((r) => setTimeout(r, 450));
        }

        return observe();
      },
      [observe]
    );

    const runDomAction = useCallback((scriptBody: string, fallbackMsg: string): Promise<string> => {
      if (Platform.OS === 'web' || !webViewRef.current) {
        return Promise.resolve('Interação direta de DOM disponível no app mobile (Android/iOS).');
      }

      return new Promise<string>((resolve) => {
        const timeout = setTimeout(() => {
          pendingActionResolveRef.current = null;
          resolve(fallbackMsg);
        }, 2000);
        pendingActionResolveRef.current = (msg) => {
          clearTimeout(timeout);
          resolve(msg);
        };
        webViewRef.current!.injectJavaScript(scriptBody);
      });
    }, []);

    const clickTarget = useCallback(
      async (target: string): Promise<string> => {
        const safeTarget = JSON.stringify(target);
        const js = `
          (function() {
            var q = ${safeTarget};
            var el = null;
            try { el = document.querySelector(q); } catch(e) {}
            if (!el) {
              var lower = q.toLowerCase();
              var all = document.querySelectorAll('a, button, input[type="submit"], [role="button"]');
              for (var i = 0; i < all.length; i++) {
                var txt = (all[i].innerText || all[i].value || all[i].getAttribute('aria-label') || '').trim().toLowerCase();
                if (txt && txt.indexOf(lower) !== -1) { el = all[i]; break; }
              }
            }
            var msg = 'Elemento não encontrado: ' + q;
            if (el) {
              el.scrollIntoView({ block: 'center' });
              el.click();
              msg = 'Clicado em: ' + (el.innerText || el.getAttribute('aria-label') || q).slice(0, 60);
            }
            window.ReactNativeWebView && window.ReactNativeWebView.postMessage(JSON.stringify({ type: 'BMO_ACTION', message: msg }));
            true;
          })();
        `;
        const result = await runDomAction(js, 'Clique enviado.');
        await new Promise((r) => setTimeout(r, 600));
        return result;
      },
      [runDomAction]
    );

    const typeTarget = useCallback(
      async (target: string, text: string, submit = true): Promise<string> => {
        const safeTarget = JSON.stringify(target);
        const safeText = JSON.stringify(text);
        const js = `
          (function() {
            var q = ${safeTarget};
            var val = ${safeText};
            var el = null;
            try { el = document.querySelector(q); } catch(e) {}
            if (!el) {
              var lower = q.toLowerCase();
              var all = document.querySelectorAll('input, textarea');
              for (var i = 0; i < all.length; i++) {
                var ph = (all[i].getAttribute('placeholder') || all[i].getAttribute('aria-label') || all[i].getAttribute('name') || '').toLowerCase();
                if (ph.indexOf(lower) !== -1) { el = all[i]; break; }
              }
            }
            if (!el) el = document.querySelector('input[type="search"], input[name="q"], input:not([type="hidden"]), textarea');
            var msg = 'Campo não encontrado.';
            if (el) {
              if ((el.getAttribute('type') || '').toLowerCase() === 'password') {
                window.ReactNativeWebView && window.ReactNativeWebView.postMessage(JSON.stringify({
                  type: 'BMO_ACTION',
                  message: 'BLOQUEADO::O BMO não digita em campos de senha por esta ferramenta. Use browser_login para preencher logins com o cofre seguro.'
                }));
                return true;
              }
              el.focus();
              var setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value');
              if (setter && setter.set && el.tagName === 'INPUT') {
                setter.set.call(el, val);
              } else {
                el.value = val;
              }
              el.dispatchEvent(new Event('input', { bubbles: true }));
              el.dispatchEvent(new Event('change', { bubbles: true }));
              if (${submit ? 'true' : 'false'}) {
                if (el.form) el.form.submit();
                else el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }));
              }
              msg = 'Digitado "' + val + '" no campo.';
            }
            window.ReactNativeWebView && window.ReactNativeWebView.postMessage(JSON.stringify({ type: 'BMO_ACTION', message: msg }));
            true;
          })();
        `;
        const result = await runDomAction(js, 'Texto digitado.');
        await new Promise((r) => setTimeout(r, submit ? 900 : 300));
        return result;
      },
      [runDomAction]
    );

    const fillLogin = useCallback(
      async (username: string, secret: string, submit = true): Promise<BrowserActionResult> => {
        const safeUsername = JSON.stringify(username);
        const safeSecret = JSON.stringify(secret);
        const submitFlag = submit ? 'true' : 'false';
        const js = `
          (function() {
            try {
              function isVisible(el) {
                if (!el) return false;
                var r = el.getBoundingClientRect();
                if (r.width < 3 || r.height < 3) return false;
                var st = window.getComputedStyle(el);
                return st.display !== 'none' && st.visibility !== 'hidden' && st.opacity !== '0';
              }
              function setValue(el, value) {
                el.focus();
                var proto = el.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
                var desc = Object.getOwnPropertyDescriptor(proto, 'value');
                if (desc && desc.set) desc.set.call(el, value); else el.value = value;
                el.dispatchEvent(new Event('input', { bubbles: true }));
                el.dispatchEvent(new Event('change', { bubbles: true }));
                el.dispatchEvent(new Event('blur', { bubbles: true }));
              }
              function submitForm(form) {
                if (!form) return false;
                var candidates = form.querySelectorAll('button[type="submit"], input[type="submit"], button');
                for (var i = 0; i < candidates.length; i++) {
                  var c = candidates[i];
                  var label = (c.innerText || c.value || c.getAttribute('aria-label') || '').toLowerCase();
                  if (c.getAttribute('type') === 'submit' || !c.getAttribute('type') ||
                      /(entrar|login|sign in|continue|continuar|next|avançar|avancar|acessar)/i.test(label)) {
                    if (isVisible(c)) { c.click(); return true; }
                  }
                }
                if (form.requestSubmit) { form.requestSubmit(); return true; }
                if (form.submit) { form.submit(); return true; }
                return false;
              }
              var pwds = document.querySelectorAll('input[type="password"]');
              var pwd = null;
              for (var i = 0; i < pwds.length; i++) { if (isVisible(pwds[i])) { pwd = pwds[i]; break; } }
              if (!pwd && pwds.length) pwd = pwds[0];
              var scope = (pwd && pwd.form) ? pwd.form : document;
              var user = null;
              var bestScore = -1;
              var inputs = scope.querySelectorAll('input');
              for (var j = 0; j < inputs.length; j++) {
                var input = inputs[j];
                var type = (input.getAttribute('type') || 'text').toLowerCase();
                if (type === 'password' || type === 'hidden' || type === 'checkbox' || type === 'radio' || type === 'submit' || type === 'button') continue;
                if (!isVisible(input)) continue;
                var hint = ((input.getAttribute('name') || '') + ' ' + (input.getAttribute('id') || '') + ' ' +
                  (input.getAttribute('autocomplete') || '') + ' ' + (input.getAttribute('placeholder') || '')).toLowerCase();
                var score = 0;
                if (type === 'email') score += 5;
                if (input.getAttribute('autocomplete') === 'username') score += 8;
                if (/user|usuario|usuário|email|e-mail|login|account|conta/.test(hint)) score += 6;
                if (type === 'text' || type === 'email' || type === 'tel') score += 1;
                if (score > bestScore) { bestScore = score; user = input; }
              }
              if (!pwd && !user) {
                window.ReactNativeWebView && window.ReactNativeWebView.postMessage(JSON.stringify({ type: 'BMO_ACTION', message: 'ERR::Não encontrei campos de login nesta página.' }));
                return true;
              }
              if (user) setValue(user, ${safeUsername});
              if (pwd) setValue(pwd, ${safeSecret});
              var submitted = false;
              if (${submitFlag}) {
                submitted = submitForm(pwd ? pwd.form : (user ? user.form : null));
                if (!submitted && (pwd || user)) {
                  var entTarget = pwd || user;
                  entTarget.focus();
                  ['keydown', 'keypress', 'keyup'].forEach(function(evt) {
                    entTarget.dispatchEvent(new KeyboardEvent(evt, { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
                  });
                }
              }
              var msg = pwd
                ? 'OK::Usuário e senha preenchidos pelo cofre seguro.' + (submitted ? ' Formulário enviado.' : '')
                : 'OKU::Usuário preenchido no primeiro passo do login.' + (submitted ? ' Formulário enviado.' : '');
              window.ReactNativeWebView && window.ReactNativeWebView.postMessage(JSON.stringify({ type: 'BMO_ACTION', message: msg }));
            } catch (e) {
              window.ReactNativeWebView && window.ReactNativeWebView.postMessage(JSON.stringify({ type: 'BMO_ACTION', message: 'ERR::Falha ao preencher o login.' }));
            }
            true;
          })();
        `;
        const raw = await runDomAction(js, 'ERR::Tempo esgotado ao preencher o login.');
        await new Promise((r) => setTimeout(r, submit ? 1400 : 300));
        return parseActionResult(raw);
      },
      [runDomAction]
    );

    const fillVerificationCode = useCallback(
      async (code: string, submit = true): Promise<BrowserActionResult> => {
        const safeCode = JSON.stringify(code);
        const submitFlag = submit ? 'true' : 'false';
        const js = `
          (function() {
            try {
              function isVisible(el) {
                if (!el) return false;
                var r = el.getBoundingClientRect();
                if (r.width < 3 || r.height < 3) return false;
                var st = window.getComputedStyle(el);
                return st.display !== 'none' && st.visibility !== 'hidden' && st.opacity !== '0';
              }
              function setValue(el, value) {
                el.focus();
                var desc = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value');
                if (desc && desc.set) desc.set.call(el, value); else el.value = value;
                el.dispatchEvent(new Event('input', { bubbles: true }));
                el.dispatchEvent(new Event('change', { bubbles: true }));
              }
              var inputs = document.querySelectorAll('input');
              var target = null;
              var bestScore = -1;
              for (var i = 0; i < inputs.length; i++) {
                var input = inputs[i];
                var type = (input.getAttribute('type') || 'text').toLowerCase();
                if (type === 'password' || type === 'hidden' || !isVisible(input)) continue;
                var hint = ((input.getAttribute('name') || '') + ' ' + (input.getAttribute('id') || '') + ' ' +
                  (input.getAttribute('autocomplete') || '') + ' ' + (input.getAttribute('inputmode') || '') + ' ' +
                  (input.getAttribute('aria-label') || '')).toLowerCase();
                var maxLength = parseInt(input.getAttribute('maxlength') || '0', 10);
                var score = 0;
                if (input.getAttribute('autocomplete') === 'one-time-code') score += 12;
                if (input.getAttribute('inputmode') === 'numeric') score += 4;
                if (/otp|one[\\s-]?time|code|codigo|código|token|verif|2fa|auth/.test(hint)) score += 7;
                if (maxLength >= 4 && maxLength <= 8) score += 4;
                if (score > bestScore) { bestScore = score; target = input; }
              }
              if (!target || bestScore <= 0) {
                window.ReactNativeWebView && window.ReactNativeWebView.postMessage(JSON.stringify({ type: 'BMO_ACTION', message: 'ERR::Campo de código de verificação não encontrado.' }));
                return true;
              }
              setValue(target, ${safeCode});
              var submitted = false;
              if (${submitFlag}) {
                var form = target.form;
                if (form) {
                  var btn = form.querySelector('button[type="submit"], input[type="submit"], button');
                  if (btn && isVisible(btn)) { btn.click(); submitted = true; }
                  else if (form.requestSubmit) { form.requestSubmit(); submitted = true; }
                }
                if (!submitted) {
                  target.focus();
                  ['keydown', 'keypress', 'keyup'].forEach(function(evt) {
                    target.dispatchEvent(new KeyboardEvent(evt, { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
                  });
                }
              }
              window.ReactNativeWebView && window.ReactNativeWebView.postMessage(JSON.stringify({ type: 'BMO_ACTION', message: 'OK::Código de verificação preenchido.' + (submitted ? ' Formulário enviado.' : '') }));
            } catch (e) {
              window.ReactNativeWebView && window.ReactNativeWebView.postMessage(JSON.stringify({ type: 'BMO_ACTION', message: 'ERR::Falha ao preencher o código de verificação.' }));
            }
            true;
          })();
        `;
        const raw = await runDomAction(js, 'ERR::Tempo esgotado ao preencher o código.');
        await new Promise((r) => setTimeout(r, submit ? 1400 : 250));
        return parseActionResult(raw);
      },
      [runDomAction]
    );

    const pressKey = useCallback(
      async (key: string): Promise<string> => {
        const safeKey = JSON.stringify(key);
        const js = `
          (function() {
            var key = ${safeKey};
            var codes = { Enter: 13, Tab: 9, Escape: 27, ArrowDown: 40, ArrowUp: 38, PageDown: 34, PageUp: 33, Backspace: 8 };
            var el = document.activeElement || document.body;
            ['keydown', 'keypress', 'keyup'].forEach(function(evt) {
              el.dispatchEvent(new KeyboardEvent(evt, {
                key: key, code: key, keyCode: codes[key] || 0, which: codes[key] || 0, bubbles: true
              }));
            });
            window.ReactNativeWebView && window.ReactNativeWebView.postMessage(JSON.stringify({
              type: 'BMO_ACTION',
              message: 'Tecla ' + key + ' enviada.'
            }));
            true;
          })();
        `;
        return runDomAction(js, 'Tecla enviada.');
      },
      [runDomAction]
    );

    const scroll = useCallback(
      async (direction: 'up' | 'down'): Promise<string> => {
        const dy = direction === 'down' ? 520 : -520;
        const js = `
          (function() {
            window.scrollBy({ top: ${dy}, behavior: 'smooth' });
            window.ReactNativeWebView && window.ReactNativeWebView.postMessage(JSON.stringify({
              type: 'BMO_ACTION',
              message: 'Página rolada para ${direction === 'down' ? 'baixo' : 'cima'}.'
            }));
            true;
          })();
        `;
        return runDomAction(js, 'Rolagem executada.');
      },
      [runDomAction]
    );

    const waitAfterNavigation = useCallback(async (): Promise<void> => {
      await new Promise((r) => setTimeout(r, 800));
    }, []);

    const goBack = useCallback(async (): Promise<string> => {
      if (Platform.OS === 'web' || !webViewRef.current) return 'Histórico indisponível na Web.';
      webViewRef.current.goBack();
      await waitAfterNavigation();
      return 'Voltou para a página anterior.';
    }, [waitAfterNavigation]);

    const goForward = useCallback(async (): Promise<string> => {
      if (Platform.OS === 'web' || !webViewRef.current) return 'Histórico indisponível na Web.';
      webViewRef.current.goForward();
      await waitAfterNavigation();
      return 'Avançou para a próxima página.';
    }, [waitAfterNavigation]);

    const reload = useCallback(async (): Promise<string> => {
      if (Platform.OS === 'web' || !webViewRef.current) return 'Recarregamento indisponível na Web.';
      webViewRef.current.reload();
      await waitAfterNavigation();
      return 'Página recarregada.';
    }, [waitAfterNavigation]);

    useImperativeHandle(
      ref,
      () => ({
        navigate,
        observe,
        getLocation,
        clickTarget,
        typeTarget,
        fillLogin,
        fillVerificationCode,
        pressKey,
        scroll,
        goBack,
        goForward,
        reload,
      }),
      [
        clickTarget,
        fillLogin,
        fillVerificationCode,
        getLocation,
        goBack,
        goForward,
        navigate,
        observe,
        pressKey,
        reload,
        scroll,
        typeTarget,
      ]
    );

    const handleWebViewMessage = (event: WebViewMessageEvent) => {
      try {
        const payload = JSON.parse(event.nativeEvent.data) as {
          type?: string;
          url?: string;
          title?: string;
          textSummary?: string;
          elements?: BrowserInteractiveElement[];
          hasPasswordField?: boolean;
          hasCaptcha?: boolean;
          message?: string;
        };

        if (payload.type === 'BMO_SNAPSHOT') {
          const snap = {
            url: payload.url || currentUrl,
            title: payload.title || pageTitle,
            textSummary: payload.textSummary || '',
            elements: payload.elements || [],
            hasPasswordField: !!payload.hasPasswordField,
            hasCaptcha: !!payload.hasCaptcha,
            capturedAt: Date.now(),
          };
          latestMetaRef.current = {
            url: snap.url,
            title: snap.title,
            textSummary: snap.textSummary,
            elements: snap.elements,
            hasPasswordField: snap.hasPasswordField,
            hasCaptcha: snap.hasCaptcha,
          };
          if (pendingSnapshotResolveRef.current) {
            const resolve = pendingSnapshotResolveRef.current;
            pendingSnapshotResolveRef.current = null;
            resolve(snap);
          }
        } else if (payload.type === 'BMO_LOCATION') {
          const info = {
            url: payload.url || latestMetaRef.current.url,
            title: payload.title || latestMetaRef.current.title,
            hasPasswordField: !!payload.hasPasswordField,
            hasCaptcha: !!payload.hasCaptcha,
          };
          latestMetaRef.current.url = info.url;
          latestMetaRef.current.title = info.title;
          latestMetaRef.current.hasPasswordField = info.hasPasswordField;
          latestMetaRef.current.hasCaptcha = info.hasCaptcha;
          if (pendingLocationResolveRef.current) {
            const resolve = pendingLocationResolveRef.current;
            pendingLocationResolveRef.current = null;
            resolve(info);
          }
        } else if (payload.type === 'BMO_ACTION') {
          if (pendingActionResolveRef.current) {
            const resolve = pendingActionResolveRef.current;
            pendingActionResolveRef.current = null;
            resolve(payload.message || 'Ação concluída.');
          }
        }
      } catch {
        // Ignore malformed bridge messages
      }
    };

    const handleGo = () => {
      const target = normalizeUrlOrSearch(addressText);
      setAddressText(target);
      setCurrentUrl(target);
    };

    if (!visible) return null;

    return (
      <View style={styles.container}>
        <View style={styles.toolbar}>
          <Pressable
            style={[styles.navBtn, !canGoBack && styles.navDisabled]}
            onPress={() => webViewRef.current?.goBack()}
            disabled={!canGoBack}
          >
            <Ionicons name="chevron-back" size={18} color="#d9fceb" />
          </Pressable>
          <Pressable
            style={[styles.navBtn, !canGoForward && styles.navDisabled]}
            onPress={() => webViewRef.current?.goForward()}
            disabled={!canGoForward}
          >
            <Ionicons name="chevron-forward" size={18} color="#d9fceb" />
          </Pressable>

          <TextInput
            style={styles.urlInput}
            value={addressText}
            onChangeText={setAddressText}
            onSubmitEditing={handleGo}
            placeholder="URL ou pesquisa..."
            placeholderTextColor="#5c8a73"
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            returnKeyType="go"
          />

          <Pressable style={styles.navBtn} onPress={() => webViewRef.current?.reload()}>
            {loading ? (
              <ActivityIndicator size="small" color={PALETTE.neon} />
            ) : (
              <Ionicons name="refresh" size={17} color={PALETTE.neon} />
            )}
          </Pressable>

          <Pressable
            style={styles.visionBtn}
            onPress={() => {
              void observe().then(onAnalyzeScreen);
            }}
          >
            <Ionicons name="scan-outline" size={16} color="#06150f" />
            <Text style={styles.visionBtnText}>Ver Tela</Text>
          </Pressable>

          <Pressable style={styles.navBtn} onPress={onClose}>
            <Ionicons name="close" size={19} color="#ffb3b3" />
          </Pressable>
        </View>

        {agentBusy && (
          <View style={styles.agentBanner}>
            <ActivityIndicator size="small" color="#06150f" />
            <Text style={styles.agentText} numberOfLines={1}>
              {agentStatusText || 'BMO está navegando e analisando a tela...'}
            </Text>
          </View>
        )}

        <View ref={shotContainerRef} collapsable={false} style={styles.webviewWrap}>
          {Platform.OS === 'web' ? (
            <View style={styles.webIframeFallback}>
              <Text style={styles.webNote}>
                Preview Web ({currentUrl}) — Alguns sites bloqueiam iframe no navegador desktop; no app Android/iOS a WebView + Visão Computacional de Tela funcionam sem restrições de iframe.
              </Text>
              <View style={styles.iframeBox}>
                {React.createElement('iframe', {
                  src: currentUrl,
                  style: { width: '100%', height: '100%', border: 'none', backgroundColor: '#fff' },
                  title: 'BMO Internal Browser',
                })}
              </View>
            </View>
          ) : (
            <TypedWebView
              ref={webViewRef}
              source={{ uri: currentUrl }}
              style={styles.webview}
              javaScriptEnabled
              domStorageEnabled
              sharedCookiesEnabled
              allowsBackForwardNavigationGestures
              onLoadStart={() => setLoading(true)}
              onLoadEnd={() => {
                setLoading(false);
                if (pendingLoadResolveRef.current) {
                  const resolve = pendingLoadResolveRef.current;
                  pendingLoadResolveRef.current = null;
                  resolve();
                }
              }}
              onNavigationStateChange={(navState: WebViewNavigation) => {
                setCanGoBack(navState.canGoBack);
                setCanGoForward(navState.canGoForward);
                if (navState.url) {
                  setCurrentUrl(navState.url);
                  setAddressText(navState.url);
                  latestMetaRef.current.url = navState.url;
                }
                if (navState.title) {
                  setPageTitle(navState.title);
                  latestMetaRef.current.title = navState.title;
                }
              }}
              onShouldStartLoadWithRequest={(request) => {
                // Defense in depth: block non-http(s) schemes and private hosts on
                // every main-frame navigation, including redirects.
                if (request.url === 'about:blank') return true;
                return !validateNavigableUrl(request.url, blockPrivateNetwork).blocked;
              }}
              onMessage={handleWebViewMessage}
            />
          )}
        </View>
      </View>
    );
  }
);

const styles = StyleSheet.create({
  container: {
    flex: 1,
    borderRadius: 16,
    overflow: 'hidden',
    borderWidth: 1.5,
    borderColor: PALETTE.neon,
    backgroundColor: '#091811',
  },
  toolbar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 8,
    paddingVertical: 6,
    backgroundColor: '#0c2419',
    borderBottomWidth: 1,
    borderBottomColor: '#1b4d37',
  },
  navBtn: {
    padding: 5,
    borderRadius: 8,
    backgroundColor: '#103122',
  },
  navDisabled: {
    opacity: 0.4,
  },
  urlInput: {
    flex: 1,
    height: 34,
    backgroundColor: '#06150f',
    color: '#eafff3',
    borderRadius: 8,
    paddingHorizontal: 10,
    fontSize: 12,
    borderWidth: 1,
    borderColor: '#1f5a40',
  },
  visionBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: PALETTE.neon,
    paddingHorizontal: 9,
    paddingVertical: 6,
    borderRadius: 8,
  },
  visionBtnText: {
    color: '#06150f',
    fontWeight: '800',
    fontSize: 11,
  },
  agentBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: PALETTE.neon,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  agentText: {
    color: '#06150f',
    fontSize: 12,
    fontWeight: '700',
    flex: 1,
  },
  webviewWrap: {
    flex: 1,
    backgroundColor: '#fff',
  },
  webview: {
    flex: 1,
  },
  webIframeFallback: {
    flex: 1,
    backgroundColor: '#081710',
  },
  webNote: {
    color: '#9ee8c4',
    fontSize: 11,
    padding: 8,
    backgroundColor: '#0b2217',
  },
  iframeBox: {
    flex: 1,
  },
});
