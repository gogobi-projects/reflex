import * as Haptics from 'expo-haptics';

function safeCall(fn: () => Promise<void> | undefined): void {
  try {
    const result = fn();
    if (result && typeof result.catch === 'function') {
      result.catch(() => {});
    }
  } catch {
    // Haptics may be unavailable on web, simulators, or test runners.
  }
}

export function hapticReveal(): void {
  safeCall(() => Haptics.selectionAsync());
}

export function hapticGood(): void {
  safeCall(() => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light));
}

export function hapticAgain(): void {
  safeCall(() =>
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning)
  );
}

export function hapticSkip(): void {
  safeCall(() => Haptics.selectionAsync());
}

export function hapticUndo(): void {
  safeCall(() => Haptics.selectionAsync());
}

export function hapticBookmark(): void {
  safeCall(() => Haptics.selectionAsync());
}

export function hapticSource(): void {
  safeCall(() => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light));
}

export function hapticThreshold(): void {
  safeCall(() => Haptics.selectionAsync());
}

export function hapticBlocked(): void {
  safeCall(() =>
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning)
  );
}
