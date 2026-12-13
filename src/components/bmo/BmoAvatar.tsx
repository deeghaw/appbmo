import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AppState, Pressable, StyleSheet, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';
import {
  buildDynamicLayerPaths,
  type BmoMood,
  GH,
  GW,
  pickMouthFrame,
  STATIC_BMO_LAYERS,
} from './bmoGeometry';

const FRAME_INTERVAL = 50; // 20 FPS matching avatar.js

export interface BmoAvatarProps {
  speaking: boolean;
  mouthLevel?: number;
  mood: BmoMood;
  size?: number;
  onPress?: () => void;
}

interface AnimState {
  lookX: number;
  lookY: number;
  lookTargetX: number;
  lookTargetY: number;
  nextLookAt: number;
  blink: number;
  blinking: boolean;
  blinkStart: number;
  nextBlinkAt: number;
  mouthFrame: number;
  nextMouthAt: number;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export const BmoAvatar: React.FC<BmoAvatarProps> = ({
  speaking,
  mouthLevel,
  mood,
  size = 280,
  onPress,
}) => {
  const speakingRef = useRef(speaking);
  const mouthLevelRef = useRef(mouthLevel);
  const moodRef = useRef(mood);

  useEffect(() => {
    speakingRef.current = speaking;
    mouthLevelRef.current = mouthLevel;
    moodRef.current = mood;
  }, [mood, mouthLevel, speaking]);

  const animRef = useRef<AnimState>({
    lookX: 0,
    lookY: 0,
    lookTargetX: 0,
    lookTargetY: 0,
    nextLookAt: 0,
    blink: 0,
    blinking: false,
    blinkStart: 0,
    nextBlinkAt: 0,
    mouthFrame: 0,
    nextMouthAt: 0,
  });

  const [frameTick, setFrameTick] = useState(() => ({
    lookX: 0,
    lookY: 0,
    blink: 0,
    mouthFrame: 0,
    activeDot: -1,
    pulseStep: 0,
  }));

  useEffect(() => {
    let mounted = true;
    let appActive = AppState.currentState === 'active';
    const initNow = Date.now();
    animRef.current.nextLookAt = initNow + 2000;
    animRef.current.nextBlinkAt = initNow + 3000;

    const step = () => {
      if (!mounted || !appActive) return;
      const now = Date.now();
      const s = animRef.current;

      if (moodRef.current === 'listening' || moodRef.current === 'vision') {
        s.lookTargetX = 0;
        s.lookTargetY = 0;
      } else if (moodRef.current === 'thinking' || moodRef.current === 'browsing') {
        if (now >= s.nextLookAt) {
          s.lookTargetX = Math.random() > 0.5 ? 1 : -1;
          s.lookTargetY = -1;
          s.nextLookAt = now + 900 + Math.random() * 900;
        }
      } else if (now >= s.nextLookAt) {
        s.lookTargetX = Math.round(Math.random() * 2 - 1);
        s.lookTargetY = Math.round(Math.random() * 2 - 1);
        s.nextLookAt = now + 2000 + Math.random() * 2000;
      }

      s.lookX = lerp(s.lookX, s.lookTargetX, 0.2);
      s.lookY = lerp(s.lookY, s.lookTargetY, 0.2);

      if (!s.blinking && now >= s.nextBlinkAt) {
        s.blinking = true;
        s.blinkStart = now;
        s.nextBlinkAt = now + 3000 + Math.random() * 2000;
      }

      if (s.blinking) {
        const t = clamp((now - s.blinkStart) / 160, 0, 1);
        s.blink = t < 0.5 ? t * 2 : (1 - t) * 2;
        if (t >= 1) {
          s.blinking = false;
          s.blink = 0;
        }
      } else {
        s.blink = lerp(s.blink, 0, 0.3);
      }

      if (speakingRef.current) {
        if (typeof mouthLevelRef.current === 'number') {
          s.mouthFrame = Math.max(0, Math.min(3, Math.round(mouthLevelRef.current)));
        } else if (now >= s.nextMouthAt) {
          s.mouthFrame = pickMouthFrame(s.mouthFrame);
          s.nextMouthAt = now + 70 + Math.random() * 70;
        }
      } else {
        s.mouthFrame = 0;
      }

      const dotsAnimating =
        speakingRef.current ||
        moodRef.current === 'thinking' ||
        moodRef.current === 'listening' ||
        moodRef.current === 'browsing';

      setFrameTick({
        lookX: s.lookX,
        lookY: s.lookY,
        blink: s.blink,
        mouthFrame: s.mouthFrame,
        activeDot: dotsAnimating ? Math.floor(now / 160) % 3 : -1,
        pulseStep: Math.floor(now / 180) % 4,
      });
    };

    const timerId = setInterval(step, FRAME_INTERVAL);

    const sub = AppState.addEventListener('change', (nextState) => {
      appActive = nextState === 'active';
    });

    return () => {
      mounted = false;
      clearInterval(timerId);
      sub.remove();
    };
  }, []);

  const dynamicLayers = useMemo(
    () =>
      buildDynamicLayerPaths({
        lookX: frameTick.lookX,
        lookY: frameTick.lookY,
        blink: frameTick.blink,
        mouthFrame: frameTick.mouthFrame,
        activeDot: frameTick.activeDot,
        mood,
        pulseStep: frameTick.pulseStep,
      }),
    [frameTick, mood]
  );

  const width = size;
  const height = Math.round((size * GH) / GW);

  const svgContent = (
    <Svg width={width} height={height} viewBox={`0 0 ${GW} ${GH}`}>
      {STATIC_BMO_LAYERS.map((layer) => (
        <Path key={`static-${layer.color}`} d={layer.d} fill={layer.color} />
      ))}
      {dynamicLayers.map((layer, idx) => (
        <Path key={`dyn-${idx}-${layer.color}`} d={layer.d} fill={layer.color} />
      ))}
    </Svg>
  );

  if (onPress) {
    return (
      <Pressable
        onPress={onPress}
        style={({ pressed }) => [styles.container, pressed && styles.pressed]}
        accessibilityRole="button"
        accessibilityLabel="Avatar do BMO"
      >
        {svgContent}
      </Pressable>
    );
  }

  return <View style={styles.container}>{svgContent}</View>;
};

const styles = StyleSheet.create({
  container: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  pressed: {
    transform: [{ scale: 0.98 }],
  },
});
