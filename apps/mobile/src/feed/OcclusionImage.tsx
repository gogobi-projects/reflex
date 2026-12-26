import React, { useEffect, useMemo, useState } from 'react';
import {
  Image,
  type ImageLoadEvent,
  type LayoutChangeEvent,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { Ionicons } from '@expo/vector-icons';
import {
  clampMask,
  type FeedPalette,
  isValidDataImageUri,
  type NormalizedMask,
} from './theme';

export type OcclusionImageProps = {
  uri: string;
  mask?: NormalizedMask;
  revealed: boolean;
  reducedMotion: boolean;
  palette: FeedPalette;
  compact?: boolean;
};

type Size = { width: number; height: number };

/**
 * Computes the rendered image rectangle inside a container when using
 * resizeMode="contain" so normalized occlusion masks align with the image
 * rather than any letterbox margins.
 */
export function computeContainedRect(
  container: Size,
  natural: Size | null
): { left: number; top: number; width: number; height: number } | null {
  if (container.width <= 0 || container.height <= 0) return null;
  if (!natural || natural.width <= 0 || natural.height <= 0) {
    return {
      left: 0,
      top: 0,
      width: container.width,
      height: container.height,
    };
  }

  const containerAspect = container.width / container.height;
  const naturalAspect = natural.width / natural.height;

  if (naturalAspect > containerAspect) {
    const width = container.width;
    const height = container.width / naturalAspect;
    return {
      left: 0,
      top: (container.height - height) / 2,
      width,
      height,
    };
  }

  const height = container.height;
  const width = container.height * naturalAspect;
  return {
    left: (container.width - width) / 2,
    top: 0,
    width,
    height,
  };
}

export function OcclusionImage({
  uri,
  mask,
  revealed,
  reducedMotion,
  palette,
  compact = false,
}: OcclusionImageProps) {
  const [container, setContainer] = useState<Size>({ width: 0, height: 0 });
  const [natural, setNatural] = useState<Size | null>(null);
  const [failed, setFailed] = useState(false);

  const normalizedMask = useMemo(() => clampMask(mask), [mask]);
  const coverOpacity = useSharedValue(revealed ? 0 : 1);

  useEffect(() => {
    setFailed(false);
    setNatural(null);
  }, [uri]);

  useEffect(() => {
    coverOpacity.value = withTiming(revealed ? 0 : 1, {
      duration: reducedMotion ? 0 : 180,
    });
  }, [coverOpacity, reducedMotion, revealed]);

  const animatedCoverStyle = useAnimatedStyle(() => ({
    opacity: coverOpacity.value,
  }));

  const animatedOutlineStyle = useAnimatedStyle(() => ({
    opacity: 1 - coverOpacity.value,
  }));

  const handleLayout = (event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout;
    setContainer({ width, height });
  };

  const handleLoad = (event: ImageLoadEvent) => {
    const source = event.nativeEvent?.source;
    if (source && source.width > 0 && source.height > 0) {
      setNatural({ width: source.width, height: source.height });
    }
  };

  const maskBoxStyle = useMemo(() => {
    if (!normalizedMask) return null;
    const rect = computeContainedRect(container, natural);
    if (!rect) {
      // Fallback before onLayout so the occluded region is never exposed.
      return {
        left: `${normalizedMask.x * 100}%` as const,
        top: `${normalizedMask.y * 100}%` as const,
        width: `${normalizedMask.width * 100}%` as const,
        height: `${normalizedMask.height * 100}%` as const,
      };
    }

    return {
      left: rect.left + normalizedMask.x * rect.width,
      top: rect.top + normalizedMask.y * rect.height,
      width: normalizedMask.width * rect.width,
      height: normalizedMask.height * rect.height,
    };
  }, [container, natural, normalizedMask]);

  const validUri = isValidDataImageUri(uri) ? uri.trim() : null;
  const frameHeight = compact ? 156 : 196;

  if (!validUri || failed) {
    return (
      <View
        testID="occlusion-image-fallback"
        style={[
          styles.fallback,
          {
            height: frameHeight,
            backgroundColor: palette.surfaceSubtle,
            borderColor: palette.border,
          },
        ]}
        accessibilityRole="image"
        accessibilityLabel="Study image unavailable"
      >
        <Ionicons
          name="image-outline"
          size={24}
          color={palette.textMuted}
        />
        <Text style={[styles.fallbackText, { color: palette.textMuted }]}>
          Image unavailable
        </Text>
      </View>
    );
  }

  const a11yLabel = normalizedMask
    ? revealed
      ? 'Study image with masked region revealed'
      : 'Study image with masked region hidden'
    : 'Study image';

  return (
    <View
      testID="occlusion-image-frame"
      onLayout={handleLayout}
      style={[
        styles.frame,
        {
          height: frameHeight,
          backgroundColor: palette.surfaceSubtle,
          borderColor: palette.border,
        },
      ]}
      accessible
      accessibilityRole="image"
      accessibilityLabel={a11yLabel}
    >
      <Image
        testID="occlusion-image"
        source={{ uri: validUri }}
        resizeMode="contain"
        onLoad={handleLoad}
        onError={() => setFailed(true)}
        style={styles.image}
      />

      {normalizedMask && maskBoxStyle ? (
        <>
          <Animated.View
            testID="occlusion-mask-cover"
            pointerEvents="none"
            style={[
              styles.maskCover,
              maskBoxStyle,
              {
                backgroundColor: palette.accent,
                borderColor: palette.onAccent,
              },
              animatedCoverStyle,
            ]}
          >
            {!revealed ? (
              <Ionicons
                name="eye-off-outline"
                size={14}
                color={palette.onAccent}
              />
            ) : null}
          </Animated.View>

          <Animated.View
            testID="occlusion-mask-outline"
            pointerEvents="none"
            style={[
              styles.maskOutline,
              maskBoxStyle,
              {
                borderColor: palette.accent,
              },
              animatedOutlineStyle,
            ]}
          />
        </>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  frame: {
    width: '100%',
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
    position: 'relative',
  },
  image: {
    width: '100%',
    height: '100%',
  },
  maskCover: {
    position: 'absolute',
    borderRadius: 6,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
    minWidth: 16,
    minHeight: 16,
  },
  maskOutline: {
    position: 'absolute',
    borderRadius: 6,
    borderWidth: 2,
    borderStyle: 'dashed',
  },
  fallback: {
    width: '100%',
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  fallbackText: {
    fontSize: 13,
    fontWeight: '500',
  },
});
