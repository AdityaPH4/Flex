import React from "react";
import { View, Text, StyleSheet, Pressable } from "react-native";
import { Ticket, UtensilsCrossed } from "lucide-react-native";
import { colors, radii, spacing, shadows, type as t } from "../theme/tokens";
import { formatMoney } from "../utils/money";
import { formatBusinessDay } from "../utils/businessDay";
import type { Transaction } from "../api/types";

export function TransactionRow({
  transaction,
  onPress: onPressProp,
}: {
  transaction: Transaction;
  onPress?: () => void;
}) {
  // A rejected payment has nothing to open: its details are on the row already.
  const onPress = transaction.status === "void" ? undefined : onPressProp;
  const Wrapper = onPress ? Pressable : View;
  const voucher = !!transaction.voucher;
  return (
    <Wrapper style={styles.row} onPress={onPress}>
      {/* A redeemed voucher reads differently at a glance: sage ticket icon + "Voucher redeemed" under the outlet. */}
      <View style={[styles.iconBox, voucher && { backgroundColor: colors.sageSoft }]}>
        {voucher ? <Ticket size={18} color={colors.sageText} /> : <UtensilsCrossed size={18} color={colors.goldText} />}
      </View>
      <View style={styles.nameBlock}>
        <Text style={styles.outlet}>{transaction.outlet}</Text>
        <Text style={styles.day}>
          {voucher ? <Text style={styles.voucherTag}>Voucher redeemed</Text> : null}
          {voucher ? "  ·  " : null}
          {formatBusinessDay(transaction.occurredAt)}
        </Text>
      </View>
      {/* The OTP is the cashier's business for a voucher line, so there is no code column on it (more room for the label). */}
      {voucher ? null : (
        <View style={styles.otpBlock}>
          {transaction.status === "void" ? (
            <Text style={styles.day}>Rejected</Text>
          ) : transaction.reconciliationCode ? (
            <Text style={styles.otp}>{transaction.reconciliationCode}</Text>
          ) : null}
        </View>
      )}
      <View style={styles.amountBlock}>
        <Text style={[styles.amount, transaction.status === "void" && { textDecorationLine: "line-through", color: colors.textMuted }]}>{formatMoney(transaction.amount)}</Text>
        {transaction.cashAmount ? (
          <Text style={styles.cashNote}>+{formatMoney(transaction.cashAmount)} cash</Text>
        ) : null}
      </View>
    </Wrapper>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: spacing.md,
    gap: spacing.md,
  },
  iconBox: {
    width: 40,
    height: 40,
    borderRadius: radii.sm,
    backgroundColor: colors.goldSoft,
    alignItems: "center",
    justifyContent: "center",
    ...shadows.row,
  },
  nameBlock: {
    flex: 1,
  },
  outlet: {
    ...t.bodyMedium,
    color: colors.textPrimary,
  },
  day: {
    ...t.caption,
    color: colors.textMuted,
    marginTop: 2,
  },
  voucherTag: {
    color: colors.sageText,
    fontWeight: "600",
  },
  // Fixed width (not flex) so the OTP column lines up the same way on every
  // row, regardless of how long the outlet name or the amount next to it
  // is - codes are always 6 digits, so a fixed width is exact, not a guess.
  otpBlock: {
    width: 72,
    alignItems: "center",
  },
  otp: {
    ...t.bodyMedium,
    fontWeight: "700",
    color: colors.goldText,
    letterSpacing: 1,
  },
  amountBlock: {
    alignItems: "flex-end",
  },
  amount: {
    ...t.bodyMedium,
    color: colors.textPrimary,
  },
  cashNote: {
    ...t.caption,
    color: colors.textMuted,
    marginTop: 2,
  },
});
