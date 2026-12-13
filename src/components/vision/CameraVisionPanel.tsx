import { Ionicons } from '@expo/vector-icons';
import { CameraView, useCameraPermissions } from 'expo-camera';
import React, { forwardRef, useCallback, useImperativeHandle, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { PALETTE } from '../bmo/bmoGeometry';

export interface CameraVisionHandle {
  captureFrameBase64: () => Promise<string | null>;
}

export interface CameraVisionPanelProps {
  visible: boolean;
  defaultFacing: 'front' | 'back';
  autoComment: boolean;
  expanded: boolean;
  onToggleExpand: () => void;
  onToggleAutoComment: () => void;
  onCaptureAndAsk: (base64: string) => void;
  onClose: () => void;
}

export const CameraVisionPanel = forwardRef<CameraVisionHandle, CameraVisionPanelProps>(
  function CameraVisionPanel(
    {
      visible,
      defaultFacing,
      autoComment,
      expanded,
      onToggleExpand,
      onToggleAutoComment,
      onCaptureAndAsk,
      onClose,
    },
    ref
  ) {
    const cameraRef = useRef<CameraView | null>(null);
    const [permission, requestPermission] = useCameraPermissions();
    const [facing, setFacing] = useState<'front' | 'back'>(defaultFacing);
    const [capturing, setCapturing] = useState(false);

    const captureFrameBase64 = useCallback(async (): Promise<string | null> => {
      if (!visible || !permission?.granted || !cameraRef.current) {
        return null;
      }
      try {
        const photo = await cameraRef.current.takePictureAsync({
          base64: true,
          quality: 0.55,
          skipProcessing: true,
        });
        return photo?.base64 ?? null;
      } catch {
        return null;
      }
    }, [permission?.granted, visible]);

    useImperativeHandle(
      ref,
      () => ({
        captureFrameBase64,
      }),
      [captureFrameBase64]
    );

    if (!visible) return null;

    const handleSnapPress = async () => {
      if (capturing) return;
      setCapturing(true);
      try {
        const b64 = await captureFrameBase64();
        if (b64) onCaptureAndAsk(b64);
      } finally {
        setCapturing(false);
      }
    };

    if (!permission) {
      return (
        <View style={[styles.container, expanded ? styles.expanded : styles.pip]}>
          <ActivityIndicator color={PALETTE.neon} />
        </View>
      );
    }

    if (!permission.granted) {
      return (
        <View style={[styles.container, expanded ? styles.expanded : styles.pip, styles.permBox]}>
          <Ionicons name="camera-outline" size={26} color={PALETTE.neon} />
          <Text style={styles.permText}>Permitir câmera para o BMO ver ao redor</Text>
          <View style={styles.permActions}>
            <Pressable style={styles.permBtn} onPress={() => void requestPermission()}>
              <Text style={styles.permBtnText}>Permitir</Text>
            </Pressable>
            <Pressable style={styles.closeSmall} onPress={onClose}>
              <Ionicons name="close" size={16} color="#ccc" />
            </Pressable>
          </View>
        </View>
      );
    }

    return (
      <View style={[styles.container, expanded ? styles.expanded : styles.pip]}>
        <CameraView ref={cameraRef} style={styles.camera} facing={facing} />

        <View style={styles.topOverlay}>
          <View style={styles.liveTag}>
            <View style={[styles.dot, autoComment && styles.dotAuto]} />
            <Text style={styles.liveText}>{autoComment ? 'AUTO VISÃO' : 'CÂMERA'}</Text>
          </View>
          <View style={styles.topBtns}>
            <Pressable
              style={styles.iconBtn}
              onPress={() => setFacing((prev) => (prev === 'back' ? 'front' : 'back'))}
              accessibilityLabel="Alternar câmera"
            >
              <Ionicons name="camera-reverse-outline" size={16} color="#fff" />
            </Pressable>
            <Pressable
              style={styles.iconBtn}
              onPress={onToggleExpand}
              accessibilityLabel="Expandir câmera"
            >
              <Ionicons name={expanded ? 'contract-outline' : 'expand-outline'} size={16} color="#fff" />
            </Pressable>
            <Pressable style={styles.iconBtn} onPress={onClose} accessibilityLabel="Fechar câmera">
              <Ionicons name="close" size={16} color="#fff" />
            </Pressable>
          </View>
        </View>

        <View style={styles.bottomOverlay}>
          <Pressable
            style={[styles.pillBtn, autoComment && styles.pillBtnActive]}
            onPress={onToggleAutoComment}
          >
            <Ionicons
              name={autoComment ? 'eye' : 'eye-outline'}
              size={14}
              color={autoComment ? '#05150c' : PALETTE.neon}
            />
            <Text style={[styles.pillText, autoComment && styles.pillTextActive]}>
              {autoComment ? 'Comentando' : 'Auto'}
            </Text>
          </Pressable>

          <Pressable style={styles.snapBtn} onPress={() => void handleSnapPress()}>
            {capturing ? (
              <ActivityIndicator size="small" color="#05150c" />
            ) : (
              <>
                <Ionicons name="sparkles" size={14} color="#05150c" />
                <Text style={styles.snapText}>Ver</Text>
              </>
            )}
          </Pressable>
        </View>
      </View>
    );
  }
);

const styles = StyleSheet.create({
  container: {
    borderRadius: 16,
    overflow: 'hidden',
    borderWidth: 1.5,
    borderColor: PALETTE.neon,
    backgroundColor: '#07140e',
  },
  pip: {
    width: 158,
    height: 204,
    shadowColor: '#000',
    shadowOpacity: 0.45,
    shadowRadius: 8,
    elevation: 6,
  },
  expanded: {
    width: '100%',
    height: 300,
  },
  camera: {
    flex: 1,
  },
  permBox: {
    padding: 12,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  permText: {
    color: '#d9fceb',
    fontSize: 12,
    textAlign: 'center',
  },
  permActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  permBtn: {
    backgroundColor: PALETTE.neon,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 10,
  },
  permBtnText: {
    color: '#06150f',
    fontWeight: '700',
    fontSize: 12,
  },
  closeSmall: {
    padding: 6,
    backgroundColor: 'rgba(255,255,255,0.1)',
    borderRadius: 8,
  },
  topOverlay: {
    position: 'absolute',
    top: 6,
    left: 6,
    right: 6,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  liveTag: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: 'rgba(5, 16, 11, 0.75)',
    paddingHorizontal: 6,
    paddingVertical: 3,
    borderRadius: 8,
  },
  dot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: '#ff5252',
  },
  dotAuto: {
    backgroundColor: PALETTE.neon,
  },
  liveText: {
    color: '#eafff3',
    fontSize: 9,
    fontWeight: '700',
  },
  topBtns: {
    flexDirection: 'row',
    gap: 4,
  },
  iconBtn: {
    backgroundColor: 'rgba(5, 16, 11, 0.75)',
    padding: 5,
    borderRadius: 8,
  },
  bottomOverlay: {
    position: 'absolute',
    bottom: 6,
    left: 6,
    right: 6,
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: 6,
  },
  pillBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: 'rgba(5, 16, 11, 0.85)',
    borderWidth: 1,
    borderColor: PALETTE.neon,
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderRadius: 10,
  },
  pillBtnActive: {
    backgroundColor: PALETTE.neon,
  },
  pillText: {
    color: PALETTE.neon,
    fontSize: 11,
    fontWeight: '700',
  },
  pillTextActive: {
    color: '#05150c',
  },
  snapBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: PALETTE.neon,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 10,
  },
  snapText: {
    color: '#05150c',
    fontSize: 11,
    fontWeight: '800',
  },
});
