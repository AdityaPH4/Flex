import React from "react";
import { View, Text, StyleSheet, ScrollView, Pressable } from "react-native";
import { useRouter, useLocalSearchParams } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";
import { Ticket, X } from "lucide-react-native";
import { Card } from "@/components/Card";
import { colors, radii, spacing, shadows, type as t } from "@/theme/tokens";
import { formatMoney } from "@/utils/money";
import { formatBusinessDateTime } from "@/utils/businessDay";
import type { Transaction } from "@/api/types";

export default function TransactionDetailScreen() {
  const router = useRouter();
  const { transaction: raw } = useLocalSearchParams<{ transaction?: string }>();

  let transaction: Transaction | null = null;
  try {
    transaction = raw ? JSON.parse(raw) : null;
  } catch {
    transaction = null;
  }

  return (
    <SafeAreaView style={styles.screen}>
      <View style={styles.header}>
        <View style={styles.flex}>
          <Text style={styles.title}>Transaction Details</Text>
          {transaction && <Text style={styles.subtitle}>{formatBusinessDateTime(transaction.occurredAt)}</Text>}
        </View>
        <Pressable onPress={() => router.back()} style={styles.closeButton}>
          <X size={20} color={colors.textSecondary} />
        </Pressable>
      </View>

      {!transaction ? (
        <View style={styles.centerFill}>
          <Text style={styles.emptyText}>Couldn't load this transaction.</Text>
        </View>
      ) : (
        <ScrollView style={styles.flex} contentContainerStyle={styles.content}>
          {transaction.voucher ? (
            <View style={styles.voucherBanner}>
              <Ticket size={18} color={colors.sageText} />
              <Text style={styles.voucherBannerText}>Voucher redeemed</Text>
            </View>
          ) : null}

          <View>
            <Text style={styles.fieldLabel}>Outlet</Text>
            <View style={styles.readOnlyInput}>
              <Text style={styles.readOnlyValue}>{transaction.outlet}</Text>
            </View>
          </View>

          {transaction.cashAmount ? (
            <>
              <View>
                <Text style={styles.fieldLabel}>Redeemed from Allowance</Text>
                <View style={styles.readOnlyInput}>
                  <Text style={styles.readOnlyValue}>{formatMoney(transaction.amount)}</Text>
                </View>
              </View>
              <View>
                <Text style={styles.fieldLabel}>Paid by Cash</Text>
                <View style={styles.readOnlyInput}>
                  <Text style={styles.readOnlyValue}>{formatMoney(transaction.cashAmount)}</Text>
                </View>
              </View>
            </>
          ) : (
            <View>
              <Text style={styles.fieldLabel}>Amount Redeemed</Text>
              <View style={styles.readOnlyInput}>
                <Text style={styles.readOnlyValue}>{formatMoney(transaction.amount)}</Text>
              </View>
            </View>
          )}

          {transaction.reconciliationCode && !transaction.voucher ? (
            <View>
              <Text style={styles.fieldLabel}>OTP</Text>
              <View style={styles.readOnlyInput}>
                <Text style={styles.otpValue}>{transaction.reconciliationCode}</Text>
              </View>
            </View>
          ) : null}

          {transaction.billNo ? (
            <View>
              <Text style={styles.fieldLabel}>Bill No.</Text>
              <View style={styles.readOnlyInput}>
                <Text style={styles.readOnlyValue}>{transaction.billNo}</Text>
              </View>
            </View>
          ) : null}

          {transaction.notes ? (
            <View>
              <Text style={styles.fieldLabel}>Notes</Text>
              <View style={[styles.readOnlyInput, styles.notesBox]}>
                <Text style={styles.readOnlyValue}>{transaction.notes}</Text>
              </View>
            </View>
          ) : null}

          <Card tone="gold" style={styles.totalCard}>
            <Text style={styles.totalLabel}>Total</Text>
            <Text style={styles.totalValue}>
              {formatMoney(transaction.amount + (transaction.cashAmount ?? 0))}
            </Text>
          </Card>
        </ScrollView>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  flex: { flex: 1 },
  header: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
    padding: spacing.lg,
  },
  title: { ...t.h1, color: colors.textPrimary },
  subtitle: { ...t.caption, color: colors.textMuted, marginTop: spacing.xs },
  closeButton: {
    width: 36,
    height: 36,
    borderRadius: radii.pill,
    backgroundColor: colors.surface,
    alignItems: "center",
    justifyContent: "center",
    ...shadows.row,
  },
  content: { paddingHorizontal: spacing.lg, gap: spacing.lg, paddingBottom: spacing.xl },
  voucherBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    alignSelf: "flex-start",
    backgroundColor: colors.sageSoft,
    borderRadius: radii.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
  voucherBannerText: { ...t.bodyMedium, color: colors.sageText },
  fieldLabel: { ...t.label, color: colors.textSecondary, textTransform: "uppercase", marginBottom: spacing.sm },
  readOnlyInput: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.surfaceBorder,
    borderRadius: radii.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.md,
  },
  readOnlyValue: { ...t.body, color: colors.textPrimary },
  otpValue: { ...t.bodyMedium, fontWeight: "700", color: colors.goldText, letterSpacing: 2 },
  notesBox: { minHeight: 72 },
  totalCard: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  totalLabel: { ...t.h2, color: colors.textSecondary },
  totalValue: { ...t.h1, color: colors.goldText },
  centerFill: { flex: 1, alignItems: "center", justifyContent: "center" },
  emptyText: { ...t.body, color: colors.textMuted },
});
