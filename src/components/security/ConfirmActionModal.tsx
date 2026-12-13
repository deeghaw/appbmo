import { Ionicons } from '@expo/vector-icons';
import React from 'react';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import type { ConfirmationRequest } from '../../types/bmo';
import { PALETTE } from '../bmo/bmoGeometry';

interface ConfirmActionModalProps {
  request: ConfirmationRequest | null;
  onApprove: () => void;
  onDeny: () => void;
}

export function ConfirmActionModal({ request, onApprove, onDeny }: ConfirmActionModalProps) {
  return (
    <Modal visible={!!request} transparent animationType="fade" onRequestClose={onDeny}>
      <View style={styles.overlay}>
        <View style={styles.card}>
          <View style={styles.header}>
            <View style={[styles.iconWrap, request?.danger && styles.iconWrapDanger]}>
              <Ionicons
                name={request?.danger ? 'warning' : 'help-circle'}
                size={20}
                color={request?.danger ? '#ffd7d7' : '#05150c'}
              />
            </View>
            <Text style={styles.title}>{request?.title || 'Confirmar ação'}</Text>
          </View>

          <Text style={styles.message}>{request?.message}</Text>

          <View style={styles.noteRow}>
            <Ionicons name="shield-outline" size={14} color="#8cc9ab" />
            <Text style={styles.noteText}>
              O BMO pausou a tarefa e só continua se você autorizar esta ação.
            </Text>
          </View>

          <View style={styles.actions}>
            <Pressable style={styles.denyBtn} onPress={onDeny}>
              <Text style={styles.denyBtnText}>Não permitir</Text>
            </Pressable>
            <Pressable
              style={[styles.approveBtn, request?.danger && styles.approveBtnDanger]}
              onPress={onApprove}
            >
              <Ionicons name="checkmark" size={17} color="#05150c" />
              <Text style={styles.approveBtnText}>
                {request?.confirmLabel || 'Permitir ação'}
              </Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(1, 8, 5, 0.82)',
    justifyContent: 'center',
    padding: 20,
  },
  card: {
    backgroundColor: '#081a12',
    borderRadius: 18,
    borderWidth: 1.5,
    borderColor: '#ffae42',
    padding: 16,
    gap: 12,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  iconWrap: {
    width: 36,
    height: 36,
    borderRadius: 10,
    backgroundColor: PALETTE.neon,
    alignItems: 'center',
    justifyContent: 'center',
  },
  iconWrapDanger: {
    backgroundColor: '#7a2b2b',
  },
  title: {
    flex: 1,
    color: '#ebfff4',
    fontSize: 15,
    fontWeight: '800',
  },
  message: {
    color: '#e8fff3',
    fontSize: 13,
    lineHeight: 19,
  },
  noteRow: {
    flexDirection: 'row',
    gap: 7,
    backgroundColor: '#0b2b1c',
    borderRadius: 10,
    padding: 9,
  },
  noteText: {
    flex: 1,
    color: '#9ee8c4',
    fontSize: 11,
    lineHeight: 15,
  },
  actions: {
    flexDirection: 'row',
    gap: 8,
  },
  denyBtn: {
    flex: 1,
    height: 42,
    borderRadius: 10,
    backgroundColor: '#0e2c1e',
    borderWidth: 1,
    borderColor: '#1f543b',
    alignItems: 'center',
    justifyContent: 'center',
  },
  denyBtnText: {
    color: '#b7ebd0',
    fontWeight: '700',
    fontSize: 13,
  },
  approveBtn: {
    flex: 1.3,
    height: 42,
    borderRadius: 10,
    backgroundColor: PALETTE.neon,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  approveBtnDanger: {
    backgroundColor: '#ffae42',
  },
  approveBtnText: {
    color: '#05150c',
    fontWeight: '800',
    fontSize: 13,
  },
});
