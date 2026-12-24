import React from "react";
import { View, Text, Pressable, StyleSheet, ActivityIndicator } from "react-native";
import { Check, Copy, MessageCircle } from "lucide-react-native";
import type { Voucher } from "../api/types";
import { formatDay, formatRupees, formatVoucherCode } from "../utils/voucher";
import { colors, radii, shadows, spacing, type as t } from "../theme/tokens";

const STATUS = {
  active: { label: "Active", bg: colors.surface, fg: colors.goldText },
  pending: { label: "In progress", bg: colors.surface, fg: colors.goldText },
  used: { label: "Used", bg: colors.sageSoft, fg: colors.sageText },
  revoked: { label: "Revoked", bg: colors.bg, fg: colors.danger },
  expired: { label: "Expired", bg: colors.bg, fg: colors.textMuted },
} as const;

const DOTS = 26; // the perforation between the amount and the code

// "Used on 19 Nov" / "Revoked on 19 Nov" / "Valid till 30 Nov 2026" / "Expired 30 Nov 2026"
function footnote(v: Voucher): string {
  const day = (iso: string) => new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short" });
  if (v.status === "used" && v.usedAt) return `Used on ${day(v.usedAt)}`;
  if (v.status === "revoked" && v.revokedAt) return `Revoked on ${day(v.revokedAt)}`;
  if (v.status === "expired") return `Expired ${formatDay(v.validTill)}`;
  if (v.status === "pending") return ["With the cashier", v.bill?.outlet, v.bill?.billNo ? `Bill ${v.bill.billNo}` : null].filter(Boolean).join(" · ");
  return `Valid till ${formatDay(v.validTill)}`;
}

export function VoucherCard({
  voucher,
  copied,
  onCopy,
  onShare,
  onRevoke,
}: {
  voucher: Voucher;
  copied: boolean;
  onCopy: () => void;
  onShare: () => void;
  onRevoke: () => void;
}) {
  const active = voucher.status === "active";
  const pending = voucher.status === "pending";
  const live = active || pending; // coloured like an unused voucher; only an active one can be copied, shared or revoked
  const status = STATUS[voucher.status];
  const dead = voucher.status === "revoked" || voucher.status === "expired";
  const discount = voucher.percent != null;

  return (
    <View style={[styles.card, live ? styles.cardActive : styles.cardInactive]}>
      <View style={styles.top}>
        <View style={styles.topLeft}>
          <Text style={[styles.kicker, !live && styles.muted]}>{discount ? "DISCOUNT VOUCHER" : "VOUCHER"}</Text>
          <Text style={[styles.amount, !live && styles.muted]}>{discount ? `${voucher.percent}% off` : formatRupees(voucher.amount)}</Text>
          {discount && <Text style={[styles.upTo, !live && styles.muted]}>up to {formatRupees(voucher.amount)}</Text>}
          {voucher.note && (
            <Text style={styles.note} numberOfLines={2}>
              {voucher.note}
            </Text>
          )}
        </View>
        <View style={[styles.pill, pending && styles.pillBusy, { backgroundColor: status.bg }]}>
          {pending && <ActivityIndicator size="small" color={colors.goldText} />}
          <Text style={[styles.pillText, { color: status.fg }]}>{status.label}</Text>
        </View>
      </View>

      <View style={styles.perforation}>
        <View style={[styles.notch, styles.notchLeft]} />
        <View style={[styles.notch, styles.notchRight]} />
        {Array.from({ length: DOTS }, (_, i) => (
          <View key={i} style={styles.dot} />
        ))}
      </View>

      <View style={styles.bottom}>
        <View style={styles.codeRow}>
          <View>
            <Text style={styles.codeLabel}>CODE</Text>
            <Text style={[styles.code, !live && styles.muted, dead && styles.struck]}>{formatVoucherCode(voucher.code)}</Text>
          </View>
          {active && (
            <Pressable onPress={onCopy} hitSlop={10} style={styles.copyButton} accessibilityLabel="Copy code">
              {copied ? <Check size={18} color={colors.goldText} /> : <Copy size={18} color={colors.goldText} />}
            </Pressable>
          )}
        </View>
        <Text style={styles.footnote}>{footnote(voucher)}</Text>

        {active && (
          <View style={styles.actions}>
            <Pressable onPress={onShare} style={({ pressed }) => [styles.shareButton, pressed && styles.pressed]}>
              <MessageCircle size={16} color={colors.sageText} />
              <Text style={styles.shareText}>Share on WhatsApp</Text>
            </Pressable>
            <Pressable onPress={onRevoke} style={({ pressed }) => [styles.revokeButton, pressed && styles.pressed]}>
              <Text style={styles.revokeText}>Revoke</Text>
            </Pressable>
          </View>
        )}
      </View>
    </View>
  );
}

const NOTCH = 20;

const styles = StyleSheet.create({
  card: { borderRadius: radii.lg, ...shadows.card },
  cardActive: { backgroundColor: colors.goldSoft },
  cardInactive: { backgroundColor: colors.surface },
  top: { flexDirection: "row", justifyContent: "space-between", alignItems: "flex-start", padding: spacing.lg, paddingBottom: spacing.md },
  topLeft: { flex: 1, marginRight: spacing.md }, // a long note wraps instead of pushing the status pill off the card
  kicker: { ...t.label, color: colors.goldText },
  amount: { ...t.h1, fontSize: 30, color: colors.goldText },
  muted: { color: colors.textMuted },
  upTo: { ...t.bodyMedium, color: colors.goldText },
  note: { ...t.body, color: colors.textSecondary, marginTop: spacing.xs },
  struck: { textDecorationLine: "line-through" },
  pill: { borderRadius: radii.pill, paddingHorizontal: spacing.md, paddingVertical: spacing.xs },
  pillBusy: { flexDirection: "row", alignItems: "center", gap: spacing.xs },
  pillText: { ...t.label, textTransform: "uppercase" },
  // The dotted tear line, with a bite out of each edge in the page colour.
  perforation: { height: NOTCH, flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginHorizontal: spacing.xl },
  dot: { width: 4, height: 2, borderRadius: 1, backgroundColor: colors.textMuted, opacity: 0.45 },
  notch: { position: "absolute", top: 0, width: NOTCH, height: NOTCH, borderRadius: NOTCH / 2, backgroundColor: colors.bg },
  notchLeft: { left: -spacing.xl - NOTCH / 2 },
  notchRight: { right: -spacing.xl - NOTCH / 2 },
  bottom: { padding: spacing.lg, paddingTop: spacing.md, gap: spacing.sm },
  codeRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  codeLabel: { ...t.label, color: colors.textSecondary },
  code: { fontFamily: "SpaceGrotesk_700Bold", fontSize: 28, letterSpacing: 3, color: colors.textPrimary },
  copyButton: { width: 40, height: 40, borderRadius: radii.pill, backgroundColor: colors.surface, alignItems: "center", justifyContent: "center", ...shadows.row },
  footnote: { ...t.caption, color: colors.textSecondary },
  actions: { flexDirection: "row", gap: spacing.sm, marginTop: spacing.xs },
  shareButton: { flex: 1, height: 44, borderRadius: radii.pill, backgroundColor: colors.sageSoft, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: spacing.sm },
  shareText: { ...t.bodyMedium, fontSize: 14, color: colors.sageText },
  revokeButton: { height: 44, paddingHorizontal: spacing.lg, borderRadius: radii.pill, backgroundColor: colors.surface, alignItems: "center", justifyContent: "center" },
  revokeText: { ...t.bodyMedium, fontSize: 14, color: colors.danger },
  pressed: { opacity: 0.75 },
});
