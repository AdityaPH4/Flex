import React, { useState } from "react";
import { View, StyleSheet, type GestureResponderEvent, type LayoutChangeEvent } from "react-native";
import { colors, radii, shadows } from "../theme/tokens";

const THUMB = 28;

/** A horizontal slider that snaps to `step` between `min` and `max` (both multiples of `step`). Drag or tap anywhere on it. */
export function StepSlider({
  min,
  max,
  step,
  value,
  onChange,
  label,
}: {
  min: number;
  max: number;
  step: number;
  value: number;
  onChange: (v: number) => void;
  label: string; // what a screen reader announces, e.g. "Up to"
}) {
  const [width, setWidth] = useState(0);
  const span = Math.max(max - min, 0);
  const frac = span === 0 ? 1 : (value - min) / span;

  // Children don't take touches, so locationX is always measured from the track's own left edge.
  const pick = (e: GestureResponderEvent) => {
    if (width <= 0 || span === 0) return;
    const x = Math.min(Math.max(e.nativeEvent.locationX - THUMB / 2, 0), width - THUMB);
    const raw = min + (x / (width - THUMB)) * span;
    const snapped = Math.min(max, Math.max(min, Math.round((raw - min) / step) * step + min));
    if (snapped !== value) onChange(snapped);
  };
  const nudge = (dir: 1 | -1) => onChange(Math.min(max, Math.max(min, value + dir * step)));

  return (
    <View
      style={styles.hit}
      onLayout={(e: LayoutChangeEvent) => setWidth(e.nativeEvent.layout.width)}
      onStartShouldSetResponder={() => true}
      onMoveShouldSetResponder={() => true}
      onResponderTerminationRequest={() => false} // keep the drag even if the sheet would like to scroll
      onResponderGrant={pick}
      onResponderMove={pick}
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel={label}
      accessibilityValue={{ min, max, now: value }}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={value}
      aria-valuetext={`₹${value}`}
      accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
      onAccessibilityAction={(e) => nudge(e.nativeEvent.actionName === "increment" ? 1 : -1)}
    >
      <View style={styles.track} pointerEvents="none">
        <View style={[styles.fill, { width: `${frac * 100}%` }]} />
      </View>
      <View pointerEvents="none" style={[styles.thumb, { left: frac * Math.max(width - THUMB, 0) }]} />
    </View>
  );
}

const styles = StyleSheet.create({
  hit: { height: 44, justifyContent: "center", width: "100%" },
  track: { height: 8, borderRadius: radii.pill, backgroundColor: colors.surfaceBorder, overflow: "hidden", marginHorizontal: THUMB / 2 },
  fill: { height: "100%", backgroundColor: colors.gold },
  thumb: {
    position: "absolute",
    width: THUMB,
    height: THUMB,
    borderRadius: THUMB / 2,
    backgroundColor: colors.surface,
    borderWidth: 3,
    borderColor: colors.gold,
    ...shadows.row,
  },
});
