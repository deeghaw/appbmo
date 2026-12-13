import { Ionicons } from '@expo/vector-icons';
import React, { useState } from 'react';
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import type { CredentialPromptRequest, CredentialPromptResult } from '../../types/bmo';
import { PALETTE } from '../bmo/bmoGeometry';

interface CredentialRequestModalProps {
  request: CredentialPromptRequest | null;
  onSubmit: (result: CredentialPromptResult) => void;
  onCancel: () => void;
}

export function CredentialRequestModal({
  request,
  onSubmit,
  onCancel,
}: CredentialRequestModalProps) {
  // The parent remounts this component with a fresh `key` for every request, so
  // initializing directly from props is enough and avoids effect-driven resets.
  const [username, setUsername] = useState(request?.usernameHint ?? '');
  const [secret, setSecret] = useState('');
  const [showSecret, setShowSecret] = useState(false);
  const [remember, setRemember] = useState(
    !!(request?.allowRemember && request?.kind === 'login')
  );
  const [error, setError] = useState('');

  const isCode = request?.kind === 'verification_code';

  const handleSubmit = () => {
    if (!request) return;
    if (!secret.trim()) {
      setError(isCode ? 'Digite o código de verificação.' : 'Digite a senha ou token.');
      return;
    }
    if (!isCode && !username.trim()) {
      setError('Digite o usuário ou e-mail.');
      return;
    }
    if (isCode) {
      onSubmit({ username: '', secret: secret.trim(), remember: false });
      return;
    }
    onSubmit({ username: username.trim(), secret, remember });
  };

  return (
    <Modal
      visible={!!request}
      transparent
      animationType="fade"
      onRequestClose={onCancel}
    >
      <KeyboardAvoidingView
        style={styles.overlay}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <View style={styles.card}>
          <View style={styles.header}>
            <View style={styles.headerIcon}>
              <Ionicons name="lock-closed" size={18} color="#05150c" />
            </View>
            <View style={styles.headerTextWrap}>
              <Text style={styles.title}>
                {isCode ? 'Código de verificação' : 'Login necessário'}
              </Text>
              <Text style={styles.subtitle} numberOfLines={2}>
                {request?.label || request?.site}
              </Text>
            </View>
            <Pressable style={styles.closeBtn} onPress={onCancel} accessibilityLabel="Cancelar">
              <Ionicons name="close" size={18} color="#ffb3b3" />
            </Pressable>
          </View>

          <ScrollView
            style={styles.body}
            contentContainerStyle={styles.bodyContent}
            keyboardShouldPersistTaps="handled"
          >
            {!!request?.reason && <Text style={styles.reason}>{request.reason}</Text>}

            <View style={styles.domainRow}>
              <Ionicons name="globe-outline" size={14} color="#8cc9ab" />
              <Text style={styles.domainText}>{request?.site}</Text>
            </View>

            {!isCode && (
              <>
                <Text style={styles.label}>Usuário ou e-mail</Text>
                <TextInput
                  style={styles.input}
                  value={username}
                  onChangeText={(value) => {
                    setUsername(value);
                    setError('');
                  }}
                  placeholder="seu@email.com"
                  placeholderTextColor="#547f69"
                  autoCapitalize="none"
                  autoCorrect={false}
                  autoComplete="username"
                  textContentType="username"
                />
              </>
            )}

            <Text style={styles.label}>
              {isCode ? 'Código recebido (SMS, e-mail ou app autenticador)' : 'Senha ou token'}
            </Text>
            <View style={styles.secretRow}>
              <TextInput
                style={styles.secretInput}
                value={secret}
                onChangeText={(value) => {
                  setSecret(value);
                  setError('');
                }}
                placeholder={isCode ? '123456' : '••••••••'}
                placeholderTextColor="#547f69"
                secureTextEntry={!showSecret}
                autoCapitalize="none"
                autoCorrect={false}
                autoComplete={isCode ? 'one-time-code' : 'current-password'}
                textContentType={isCode ? 'oneTimeCode' : 'password'}
                keyboardType={isCode ? 'number-pad' : 'default'}
              />
              <Pressable
                style={styles.eyeBtn}
                onPress={() => setShowSecret((value) => !value)}
                accessibilityLabel={showSecret ? 'Ocultar valor' : 'Mostrar valor'}
              >
                <Ionicons
                  name={showSecret ? 'eye-off-outline' : 'eye-outline'}
                  size={18}
                  color="#d9fceb"
                />
              </Pressable>
            </View>

            {!isCode && request?.allowRemember && (
              <View style={styles.rememberRow}>
                <View style={styles.rememberTextWrap}>
                  <Text style={styles.rememberTitle}>Lembrar neste dispositivo</Text>
                  <Text style={styles.rememberHint}>
                    Guardado no cofre criptografado do sistema (Keystore/Keychain).
                  </Text>
                </View>
                <Switch
                  value={remember}
                  onValueChange={setRemember}
                  trackColor={{ false: '#1b3d2c', true: PALETTE.neon }}
                  thumbColor="#05150c"
                />
              </View>
            )}

            {!!error && <Text style={styles.error}>{error}</Text>}

            <View style={styles.securityNote}>
              <Ionicons name="shield-checkmark-outline" size={15} color={PALETTE.neon} />
              <Text style={styles.securityText}>
                O valor digitado vai direto para o cofre e para o formulário do site. Ele nunca é
                enviado para a IA nem aparece no histórico da conversa.
              </Text>
            </View>
          </ScrollView>

          <View style={styles.actions}>
            <Pressable style={styles.cancelBtn} onPress={onCancel}>
              <Text style={styles.cancelBtnText}>Cancelar</Text>
            </Pressable>
            <Pressable style={styles.submitBtn} onPress={handleSubmit}>
              <Ionicons name={isCode ? 'checkmark' : 'log-in-outline'} size={17} color="#05150c" />
              <Text style={styles.submitBtnText}>
                {isCode ? 'Enviar código' : 'Entrar com segurança'}
              </Text>
            </Pressable>
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(1, 8, 5, 0.82)',
    justifyContent: 'center',
    padding: 18,
  },
  card: {
    backgroundColor: '#081a12',
    borderRadius: 18,
    borderWidth: 1.5,
    borderColor: PALETTE.neon,
    overflow: 'hidden',
    maxHeight: '88%',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: 14,
    backgroundColor: '#0c261a',
    borderBottomWidth: 1,
    borderBottomColor: '#1b4d37',
  },
  headerIcon: {
    width: 34,
    height: 34,
    borderRadius: 10,
    backgroundColor: PALETTE.neon,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTextWrap: {
    flex: 1,
  },
  title: {
    color: '#ebfff4',
    fontSize: 15,
    fontWeight: '800',
  },
  subtitle: {
    color: '#8cc9ab',
    fontSize: 12,
    marginTop: 1,
  },
  closeBtn: {
    width: 32,
    height: 32,
    borderRadius: 8,
    backgroundColor: '#1a2c22',
    alignItems: 'center',
    justifyContent: 'center',
  },
  body: {
    flexGrow: 0,
  },
  bodyContent: {
    padding: 14,
    gap: 8,
  },
  reason: {
    color: '#c9ffe3',
    fontSize: 12,
    lineHeight: 17,
  },
  domainRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: '#06150f',
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#1e543b',
    paddingHorizontal: 9,
    paddingVertical: 7,
  },
  domainText: {
    color: '#b7ebd0',
    fontSize: 12,
    fontWeight: '700',
  },
  label: {
    color: '#b7ebd0',
    fontSize: 12,
    fontWeight: '700',
    marginTop: 4,
  },
  input: {
    height: 42,
    backgroundColor: '#040e09',
    borderWidth: 1,
    borderColor: '#1e543b',
    borderRadius: 10,
    paddingHorizontal: 12,
    color: '#ebfff4',
    fontSize: 13,
  },
  secretRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  secretInput: {
    flex: 1,
    height: 42,
    backgroundColor: '#040e09',
    borderWidth: 1,
    borderColor: '#1e543b',
    borderRadius: 10,
    paddingHorizontal: 12,
    color: '#ebfff4',
    fontSize: 13,
  },
  eyeBtn: {
    width: 42,
    height: 42,
    borderRadius: 10,
    backgroundColor: '#0f2d1f',
    borderWidth: 1,
    borderColor: '#1e543b',
    alignItems: 'center',
    justifyContent: 'center',
  },
  rememberRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 4,
  },
  rememberTextWrap: {
    flex: 1,
  },
  rememberTitle: {
    color: '#dffef0',
    fontSize: 12,
    fontWeight: '700',
  },
  rememberHint: {
    color: '#8cc9ab',
    fontSize: 10,
    lineHeight: 14,
  },
  error: {
    color: '#ff9e9e',
    fontSize: 12,
  },
  securityNote: {
    flexDirection: 'row',
    gap: 7,
    backgroundColor: '#0b2b1c',
    borderRadius: 10,
    padding: 9,
    marginTop: 4,
  },
  securityText: {
    flex: 1,
    color: '#9ee8c4',
    fontSize: 11,
    lineHeight: 15,
  },
  actions: {
    flexDirection: 'row',
    gap: 8,
    padding: 12,
    borderTopWidth: 1,
    borderTopColor: '#153b29',
    backgroundColor: '#07160f',
  },
  cancelBtn: {
    flex: 1,
    height: 42,
    borderRadius: 10,
    backgroundColor: '#0e2c1e',
    borderWidth: 1,
    borderColor: '#1f543b',
    alignItems: 'center',
    justifyContent: 'center',
  },
  cancelBtnText: {
    color: '#b7ebd0',
    fontWeight: '700',
    fontSize: 13,
  },
  submitBtn: {
    flex: 1.5,
    height: 42,
    borderRadius: 10,
    backgroundColor: PALETTE.neon,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  submitBtnText: {
    color: '#05150c',
    fontWeight: '800',
    fontSize: 13,
  },
});
