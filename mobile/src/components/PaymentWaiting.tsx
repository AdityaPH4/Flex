import React, { useState } from "react";
import { View, Text, Pressable, StyleSheet, ActivityIndicator } from "react-native";
import * as Clipboard from "expo-clipboard";
import { Check, Copy } from "lucide-react-native";
import { Card } from "./Card";
import { colors, radii, spacing, type as t } from "../theme/tokens";
import { formatMoney } from "../utils/money";
import type { Bill } from "../api/types";

// "123456" -> "123 456": easier to read aloud, and for the cashier to hold in their head while typing it.
const formatCode = (code: string) => `${code.slice(0, 3)} ${code.slice(3)}`;

/**
 * Everything on screen while a payment waits for the cashier: this person's own OTP and, once somebody
 * else has paid the same bill, who they are, what each paid and what the bill adds up to.
 */
export function PaymentWaiting({
  code,
  codeLoading,
  codeError,
  amount,
  outlet,
  bill,
}: {
  code: string | null;
  codeLoading: boolean;
  codeError: string | null;
  amount: number;
  outlet: string;
  bill: Bill | null;
}) {
  const [copied, setCopied] = useState(false);
  // A bill paid by one person alone needs no list; as soon as somebody else is on it, show who.
  const showPeople = !!bill && bill.payers.length > 1;

  const onCopy = async () => {
    if (!code) return;
    await Clipboard.setStringAsync(code);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <>
      <Card tone="gold" style={styles.codeCard}>
        {codeLoading && !code ? (
          <ActivityIndicator color={colors.goldText} />
        ) : code ? (
          <>
            <Text style={styles.codeLabel}>GIVE THIS CODE TO THE CASHIER</Text>
            <View style={styles.codeRow}>
              <Text style={styles.codeValue}>{formatCode(code)}</Text>
              <Pressable onPress={onCopy} hitSlop={10} style={styles.copyButton}>
                {copied ? <Check size={18} color={colors.goldText} /> : <Copy size={18} color={colors.goldText} />}
              </Pressable>
            </View>
            <Text style={styles.codeSummary}>
              {formatMoney(amount)}
              {outlet ? ` · ${outlet}` : ""}
            </Text>
          </>
        ) : (
          <Text style={styles.codeError}>{codeError}</Text>
        )}
      </Card>

      {showPeople && bill ? (
        <Card style={styles.peopleCard}>
          <View style={styles.peopleHead}>
            <Text style={styles.peopleTitle}>Payments on the bill</Text>
            <Text style={styles.peopleCount}>{bill.payers.length} payments</Text>
          </View>
          {bill.payers.map((p, i) => (
            <View key={`${p.name}-${i}`} style={[styles.personRow, i > 0 && styles.rowDivider]}>
              <View style={[styles.avatar, p.you && styles.avatarYou]}>
                <Text style={[styles.avatarText, p.you && styles.avatarTextYou]}>{p.name.trim().charAt(0).toUpperCase()}</Text>
              </View>
              <View style={styles.personText}>
                <Text style={styles.personName} numberOfLines={1}>
                  {p.name}
                  {p.you ? <Text style={styles.tag}>  · You</Text> : null}
                  {p.voucher ? <Text style={styles.tag}>  · Voucher</Text> : null}
                </Text>
              </View>
              <Text style={styles.personAmount}>{formatMoney(p.amount)}</Text>
            </View>
          ))}
          <View style={[styles.personRow, styles.rowDivider]}>
            <Text style={styles.totalLabel}>Bill total</Text>
            <Text style={styles.totalValue}>{formatMoney(bill.total)}</Text>
          </View>
        </Card>
      ) : null}

      <View style={styles.waitingRow}>
        <ActivityIndicator size="small" color={colors.textSecondary} />
        <Text style={styles.waitingText}>Waiting for the cashier to accept…</Text>
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  codeCard: { alignItems: "center", paddingVertical: spacing.xxl, gap: spacing.sm },
  codeLabel: { ...t.label, color: colors.textSecondary, textTransform: "uppercase" },
  codeValue: { ...t.heroNumber, color: colors.goldText, letterSpacing: 4 },
  codeRow: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
  copyButton: {
    width: 32,
    height: 32,
    borderRadius: radii.pill,
    backgroundColor: colors.goldSoft,
    alignItems: "center",
    justifyContent: "center",
  },
  codeSummary: { ...t.bodyMedium, color: colors.textPrimary, textAlign: "center", marginTop: spacing.xs },
  codeError: { ...t.body, color: colors.danger, textAlign: "center" },

  peopleCard: { paddingVertical: spacing.md },
  peopleHead: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", paddingBottom: spacing.sm },
  peopleTitle: { ...t.h2, color: colors.textPrimary },
  peopleCount: { ...t.label, color: colors.sageText, backgroundColor: colors.sageSoft, borderRadius: radii.pill, paddingHorizontal: spacing.sm + 2, paddingVertical: 3, overflow: "hidden" },
  personRow: { flexDirection: "row", alignItems: "center", gap: spacing.md, paddingVertical: spacing.md },
  rowDivider: { borderTopWidth: 1, borderTopColor: colors.surfaceBorder },
  avatar: { width: 36, height: 36, borderRadius: radii.pill, backgroundColor: colors.bg, alignItems: "center", justifyContent: "center" },
  avatarYou: { backgroundColor: colors.goldSoft },
  avatarText: { ...t.bodyMedium, color: colors.textSecondary },
  avatarTextYou: { color: colors.goldText },
  personText: { flex: 1 },
  personName: { ...t.bodyMedium, color: colors.textPrimary },
  tag: { ...t.caption, color: colors.goldText },
  personAmount: { ...t.bodyMedium, color: colors.textPrimary },
  totalLabel: { ...t.h2, color: colors.textSecondary, flex: 1 },
  totalValue: { ...t.h1, color: colors.goldText },

  waitingRow: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: spacing.sm },
  waitingText: { ...t.body, color: colors.textSecondary },
});
