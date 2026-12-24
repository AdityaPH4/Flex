import React from "react";
import { Text, StyleSheet } from "react-native";
import type { TicketStatus } from "@/api/types";
import { STATUS_LOOK } from "@/utils/tickets";
import { colors, radii, spacing, type as t } from "@/theme/tokens";

export function TicketStatusPill({ status }: { status: TicketStatus }) {
  const { label, tone } = STATUS_LOOK[status];
  return <Text style={[styles.pill, styles[tone]]}>{label}</Text>;
}

const styles = StyleSheet.create({
  pill: { ...t.label, paddingHorizontal: spacing.sm, paddingVertical: 3, borderRadius: radii.pill, overflow: "hidden" },
  gold: { backgroundColor: colors.goldSoft, color: colors.goldText },
  sage: { backgroundColor: colors.sageSoft, color: colors.sageText },
  muted: { backgroundColor: colors.surfaceBorder, color: colors.textSecondary },
});
