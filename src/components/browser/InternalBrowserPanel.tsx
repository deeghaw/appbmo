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
import type { BrowserInteractiveElement, BrowserSnapshot } from '../../types/bmo';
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
  clickTarget: (target: string) => Promise<string>;
  typeTarget: (target: string, text: string, submit?: boolean) => Promise<string>;
  scroll: (direction: 'up' | 'down') => Promise<string>;
}

export interface InternalBrowserPanelProps {
  visible: boolean;
  homeUrl: string;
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
      elements.push({
        id: elements.length + 1,
        tag: el.tagName.toLowerCase(),
        type: el.getAttribute('type') || undefined,
        text: (el.innerText || el.value || '').trim().slice(0, 70),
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
    var hasCaptcha = /recaptcha|hcaptcha|turnstile|verify you are human|não sou um robô/i.test(
      (document.documentElement ? document.documentElement.innerHTML : '').slice(0, 15000)
    );
    window.ReactNativeWebView && window.ReactNativeWebView.postMessage(JSON.stringify({
      type: 'BMO_SNAPSHOT',
      url: window.location.href,
      title: document.title || '',
      textSummary: hasCaptcha ? '[BLOQUEIO CAPTCHA DETECTADO] ' + bodyText : bodyText,
      elements: elements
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

export const InternalBrowserPanel = forwardRef<InternalBrowserHandle, InternalBrowserPanelProps>(
  function InternalBrowserPanel(
    { visible, homeUrl, agentBusy, agentStatusText, onAnalyzeScreen, onClose },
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
    const pendingActionResolveRef = useRef<((res: string) => void) | null>(null);
    const pendingLoadResolveRef = useRef<(() => void) | null>(null);
    const latestMetaRef = useRef<{
      url: string;
      title: string;
      textSummary: string;
      elements: BrowserInteractiveElement[];
    }>({
      url: homeUrl,
      title: 'Navegador do BMO',
      textSummary: '',
      elements: [],
    });

    const captureScreenshotBase64 = useCallback(async (): Promise<string | undefined> => {
      if (Platform.OS === 'web' || !shotContainerRef.current) {
        return undefined;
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

    useImperativeHandle(
      ref,
      () => ({
        navigate,
        observe,
        clickTarget,
        typeTarget,
        scroll,
      }),
      [clickTarget, navigate, observe, scroll, typeTarget]
    );

    const handleWebViewMessage = (event: WebViewMessageEvent) => {
      try {
        const payload = JSON.parse(event.nativeEvent.data) as {
          type?: string;
          url?: string;
          title?: string;
          textSummary?: string;
          elements?: BrowserInteractiveElement[];
          message?: string;
        };

        if (payload.type === 'BMO_SNAPSHOT') {
          const snap = {
            url: payload.url || currentUrl,
            title: payload.title || pageTitle,
            textSummary: payload.textSummary || '',
            elements: payload.elements || [],
            capturedAt: Date.now(),
          };
          latestMetaRef.current = {
            url: snap.url,
            title: snap.title,
            textSummary: snap.textSummary,
            elements: snap.elements,
          };
          if (pendingSnapshotResolveRef.current) {
            const resolve = pendingSnapshotResolveRef.current;
            pendingSnapshotResolveRef.current = null;
            resolve(snap);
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
