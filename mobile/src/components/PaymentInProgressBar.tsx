import React, { useState } from "react";
import { View, Text, ScrollView, Pressable, StyleSheet, ActivityIndicator, useWindowDimensions } from "react-native";
import { ChevronRight } from "lucide-react-native";
import { colors, radii, shadows, spacing, TAB_BAR_HEIGHT, type as t } from "../theme/tokens";
import { formatMoney } from "../utils/money";
import type { Transaction } from "../api/types";

// Sits just above the tab bar while the cashier hasn't answered a payment yet. One card per payment;
// with several, they swipe sideways (one card per page) and dots show where you are.
export function PaymentInProgressBar({
  transactions,
  onOpen,
}: {
  transactions: Transaction[];
  onOpen: (t: Transaction) => void;
}) {
  const window = useWindowDimensions();
  const [measured, setMeasured] = useState(0);
  const [index, setIndex] = useState(0);
  if (transactions.length === 0) return null;

  const pageWidth = measured || window.width; // a page is exactly as wide as the strip, so paging snaps card by card
  const current = Math.min(index, transactions.length - 1);

  return (
    <View style={styles.wrap} onLayout={(e) => setMeasured(e.nativeEvent.layout.width)}>
      <ScrollView
        horizontal
        pagingEnabled
        showsHorizontalScrollIndicator={false}
        scrollEventThrottle={16}
        onScroll={(e) => setIndex(Math.round(e.nativeEvent.contentOffset.x / pageWidth))}
      >
        {transactions.map((txn) => (
          <View key={txn.id} style={{ width: pageWidth, paddingHorizontal: spacing.lg }}>
            <Pressable onPress={() => onOpen(txn)} style={({ pressed }) => [styles.card, pressed && styles.cardPressed]}>
              <ActivityIndicator size="small" color={colors.goldText} />
              <View style={styles.textBlock}>
                <Text style={styles.title}>Payment in progress</Text>
                <Text style={styles.detail} numberOfLines={1}>
                  {formatMoney(txn.amount)} · {txn.outlet}
                  {txn.billNo ? ` · Bill ${txn.billNo}` : ""}
                </Text>
              </View>
              <ChevronRight size={18} color={colors.goldText} />
            </Pressable>
          </View>
        ))}
      </ScrollView>
      {transactions.length > 1 && (
        <View style={styles.dots}>
          {transactions.map((txn, i) => (
            <View key={txn.id} style={[styles.dot, i === current && styles.dotActive]} />
          ))}
        </View>
      )}
    </View>
  );
}

// Sits over every tab (it is rendered by the tabs layout): the offset is the tab bar's height plus a gap that
// clears the raised "+" button, which reaches 22px above the bar.
const styles = StyleSheet.create({
  wrap: { position: "absolute", left: 0, right: 0, bottom: TAB_BAR_HEIGHT + 30 },
  card: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
    backgroundColor: colors.goldSoft,
    borderRadius: radii.md,
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.lg,
    ...shadows.card,
  },
  cardPressed: { opacity: 0.85 },
  textBlock: { flex: 1 },
  title: { ...t.bodyMedium, color: colors.goldText },
  detail: { ...t.caption, color: colors.textSecondary, marginTop: 2 },
  dots: { flexDirection: "row", justifyContent: "center", gap: spacing.xs, marginTop: spacing.sm },
  dot: { width: 6, height: 6, borderRadius: radii.pill, backgroundColor: colors.surfaceBorder },
  dotActive: { backgroundColor: colors.goldText },
});
