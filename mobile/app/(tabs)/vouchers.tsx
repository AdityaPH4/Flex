import React, { useCallback, useState } from "react";
import { View, Text, StyleSheet, ScrollView, RefreshControl, ActivityIndicator, Pressable, Modal, Linking } from "react-native";
import { useFocusEffect } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";
import * as Clipboard from "expo-clipboard";
import { Check, Info, MessageCircle, Minus, Plus, Ticket } from "lucide-react-native";
import { useAuth } from "@/auth/AuthContext";
import { useIsOnline } from "@/api/useIsOnline";
import { api, ApiError } from "@/api/client";
import type { CurrentBalance, Voucher } from "@/api/types";
import { Card } from "@/components/Card";
import { PrimaryButton } from "@/components/PrimaryButton";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { OfflineBanner } from "@/components/OfflineBanner";
import { VoucherCard } from "@/components/VoucherCard";
import { formatMoney } from "@/utils/money";
import { VOUCHER_STEP, formatDay, formatRupees, formatVoucherCode, whatsappShareUrl } from "@/utils/voucher";
import { colors, radii, shadows, spacing, type as t } from "@/theme/tokens";

const WHATSAPP_GREEN = "#128C7E"; // WhatsApp's own dark green: recognisable, and white text on it stays readable

export default function VouchersScreen() {
  const isOnline = useIsOnline();
  const { isBootstrapping, logout } = useAuth();

  const [balance, setBalance] = useState<CurrentBalance | null>(null);
  const [vouchers, setVouchers] = useState<Voucher[]>([]);
  const [hasLoadedOnce, setHasLoadedOnce] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  // create
  const [showCreate, setShowCreate] = useState(false);
  const [amount, setAmount] = useState(VOUCHER_STEP);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [ready, setReady] = useState<Voucher | null>(null); // the voucher just made, shown with its share buttons

  // revoke + copy
  const [revokeTarget, setRevokeTarget] = useState<Voucher | null>(null);
  const [revoking, setRevoking] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const redeemable = balance?.remaining ?? 0;
  const held = balance?.held ?? 0;
  const maxAmount = Math.floor(redeemable / VOUCHER_STEP) * VOUCHER_STEP;
  const canCreate = !!balance && !balance.ended && maxAmount >= VOUCHER_STEP;

  const load = useCallback(async () => {
    try {
      const [bal, list] = await Promise.all([api.currentBalance(), api.vouchers()]);
      setBalance(bal);
      setVouchers(list.vouchers);
      setLoadError(false);
    } catch (err) {
      // Session is dead (expired / revoked / deactivated): sign out, same as Home.
      if (err instanceof ApiError && err.status === 401) {
        await logout();
        return;
      }
      setLoadError(true);
    } finally {
      setHasLoadedOnce(true);
    }
  }, [logout]);

  useFocusEffect(
    useCallback(() => {
      if (isBootstrapping) return; // the token isn't set until the session restore finishes
      load();
    }, [load, isBootstrapping])
  );

  const onRefresh = async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  };

  const openCreate = () => {
    setAmount(VOUCHER_STEP);
    setCreateError(null);
    setShowCreate(true);
  };

  const onCreate = async () => {
    if (creating) return;
    setCreating(true);
    setCreateError(null);
    try {
      const { voucher } = await api.createVoucher(amount);
      setShowCreate(false);
      setReady(voucher);
      await load();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        await logout();
        return;
      }
      if (err instanceof ApiError && err.code === "insufficient_balance") {
        setCreateError("Your redeemable balance changed. Check the amount and try again.");
        await load();
      } else if (err instanceof ApiError && err.code === "wallet_not_valid") {
        setCreateError("Your benefit wallet isn't active right now. Contact HR if this seems wrong.");
      } else {
        setCreateError("Couldn't create the voucher. Check your connection and try again.");
      }
    } finally {
      setCreating(false);
    }
  };

  const onShare = (v: Voucher) => {
    Linking.openURL(whatsappShareUrl(v)).catch(() => setNotice("Couldn't open WhatsApp. Copy the code and send it yourself."));
  };

  const onCopy = async (v: Voucher) => {
    await Clipboard.setStringAsync(v.code);
    setCopiedId(v.id);
    setTimeout(() => setCopiedId((id) => (id === v.id ? null : id)), 1500);
  };

  const onConfirmRevoke = async () => {
    if (!revokeTarget || revoking) return;
    setRevoking(true);
    try {
      await api.revokeVoucher(revokeTarget.id);
      setNotice(null);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        await logout();
        return;
      }
      if (err instanceof ApiError && (err.code === "voucher_not_active" || err.code === "voucher_expired")) {
        setNotice("That voucher was already used, is being redeemed at the till, or has expired, so it can't be revoked.");
      } else {
        setNotice("Couldn't revoke the voucher. Check your connection and try again.");
      }
    } finally {
      setRevoking(false);
      setRevokeTarget(null);
      await load();
    }
  };

  if (!hasLoadedOnce) {
    return (
      <SafeAreaView style={styles.screen} edges={["top"]}>
        <View style={styles.loadingFill}>
          <ActivityIndicator color={colors.goldText} size="large" />
          <Text style={styles.loadingText}>Loading your vouchers…</Text>
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.screen} edges={["top"]}>
      <ScrollView
        contentContainerStyle={styles.scrollContent}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.gold} />}
      >
        <View>
          <Text style={styles.title}>Vouchers</Text>
          <Text style={styles.subtitle}>Treat someone with part of your balance</Text>
        </View>

        {!isOnline && <OfflineBanner message="You're offline. Showing what was last loaded." />}
        {isOnline && loadError && <OfflineBanner message="Couldn't reach the server. Pull down to try again." />}
        {notice && (
          <Pressable onPress={() => setNotice(null)} style={styles.notice}>
            <Info size={16} color={colors.goldText} />
            <Text style={styles.noticeText}>{notice}</Text>
          </Pressable>
        )}

        <View style={styles.balanceRow}>
          <Card tone="gold" style={[styles.balanceCard, styles.balanceMain]}>
            <Text style={styles.balanceLabelGold}>Redeemable</Text>
            <Text style={styles.balanceNumberGold}>{formatMoney(redeemable)}</Text>
          </Card>
          <Card tone="sage" style={styles.balanceCard}>
            <Text style={styles.balanceLabelSage}>Held in vouchers</Text>
            <Text style={styles.balanceNumberSage}>{formatMoney(held)}</Text>
          </Card>
        </View>

        <View style={styles.createWrap}>
          <PrimaryButton label="Create a voucher" onPress={openCreate} disabled={!canCreate} />
          {!canCreate && (
            <Text style={styles.createHint}>
              {balance?.ended
                ? "Your wallet has ended. Please contact HR."
                : `You need at least ${formatRupees(VOUCHER_STEP)} of redeemable balance to create a voucher.`}
            </Text>
          )}
        </View>

        <View style={styles.sectionHeader}>
          <Text style={styles.sectionTitle}>Your vouchers</Text>
          {vouchers.length > 0 && <Text style={styles.sectionCount}>{vouchers.length}</Text>}
        </View>

        {vouchers.length === 0 ? (
          <Card style={styles.emptyCard}>
            <View style={styles.emptyIcon}>
              <Ticket size={26} color={colors.goldText} />
            </View>
            <Text style={styles.emptyTitle}>No vouchers yet</Text>
            <Text style={styles.emptyText}>
              Set aside part of your balance, then share the code on WhatsApp with a friend, family member or guest. They only need the code.
            </Text>
          </Card>
        ) : (
          vouchers.map((v) => (
            <VoucherCard
              key={v.id}
              voucher={v}
              copied={copiedId === v.id}
              onCopy={() => onCopy(v)}
              onShare={() => onShare(v)}
              onRevoke={() => setRevokeTarget(v)}
            />
          ))
        )}

        <Card style={styles.rulesCard}>
          <View style={styles.rulesHead}>
            <Info size={16} color={colors.goldText} />
            <Text style={styles.rulesTitle}>How vouchers work</Text>
          </View>
          <Text style={styles.ruleLine}>• Vouchers come in multiples of {formatRupees(VOUCHER_STEP)}, up to your redeemable balance.</Text>
          <Text style={styles.ruleLine}>• A voucher is used in one go. If the bill is smaller, the difference is lost.</Text>
          <Text style={styles.ruleLine}>• Revoke an unused voucher any time this month to get the amount back.</Text>
          <Text style={styles.ruleLine}>• Unused vouchers expire at the end of the month, with the rest of your balance.</Text>
        </Card>
      </ScrollView>

      {/* Create: pick an amount */}
      <Modal visible={showCreate} transparent animationType="slide" onRequestClose={() => setShowCreate(false)}>
        <View style={styles.sheetOverlay}>
          <View style={styles.sheet}>
            <Text style={styles.sheetTitle}>Create a voucher</Text>
            <View style={styles.stepper}>
              <Pressable
                onPress={() => setAmount((a) => Math.max(VOUCHER_STEP, a - VOUCHER_STEP))}
                disabled={amount <= VOUCHER_STEP}
                style={[styles.stepButton, amount <= VOUCHER_STEP && styles.stepButtonOff]}
                accessibilityLabel="Decrease amount"
              >
                <Minus size={22} color={colors.textPrimary} />
              </Pressable>
              <Text style={styles.stepAmount}>{formatRupees(amount)}</Text>
              <Pressable
                onPress={() => setAmount((a) => Math.min(maxAmount, a + VOUCHER_STEP))}
                disabled={amount + VOUCHER_STEP > maxAmount}
                style={[styles.stepButton, amount + VOUCHER_STEP > maxAmount && styles.stepButtonOff]}
                accessibilityLabel="Increase amount"
              >
                <Plus size={22} color={colors.textPrimary} />
              </Pressable>
            </View>
            <Text style={styles.sheetHint}>
              Redeemable {formatMoney(redeemable)} · multiples of {formatRupees(VOUCHER_STEP)}
              {maxAmount > amount ? "" : " · that's the most you can set aside"}
            </Text>
            {maxAmount > amount && (
              <Pressable onPress={() => setAmount(maxAmount)} hitSlop={8}>
                <Text style={styles.maxLink}>Use the most: {formatRupees(maxAmount)}</Text>
              </Pressable>
            )}
            <Text style={styles.sheetNote}>
              The amount is held as soon as you create the voucher. It's used in full, so if the bill is smaller the difference is lost. You can revoke it while it's unused.
            </Text>
            {createError && <Text style={styles.sheetError}>{createError}</Text>}
            <View style={styles.sheetActions}>
              <PrimaryButton label={`Create ${formatRupees(amount)} voucher`} onPress={onCreate} loading={creating} />
              <PrimaryButton label="Cancel" variant="secondary" onPress={() => setShowCreate(false)} disabled={creating} />
            </View>
          </View>
        </View>
      </Modal>

      {/* Ready: the new code, with the share buttons */}
      <Modal visible={!!ready} transparent animationType="slide" onRequestClose={() => setReady(null)}>
        <View style={styles.sheetOverlay}>
          <View style={styles.sheet}>
            {ready && (
              <>
                <View style={styles.readyIcon}>
                  <Check size={28} color={colors.sageText} />
                </View>
                <Text style={styles.sheetTitle}>Voucher ready</Text>
                <Text style={styles.readyAmount}>{formatRupees(ready.amount)}</Text>
                <Card tone="gold" style={styles.readyCode}>
                  <Text style={styles.readyCodeLabel}>CODE</Text>
                  <Text style={styles.readyCodeValue}>{formatVoucherCode(ready.code)}</Text>
                </Card>
                <Text style={styles.sheetHint}>Valid till {formatDay(ready.validTill)}. Anyone with this code can use it at the till.</Text>
                <View style={styles.sheetActions}>
                  <Pressable onPress={() => onShare(ready)} style={({ pressed }) => [styles.whatsappButton, pressed && styles.pressed]}>
                    <MessageCircle size={20} color="#FFFFFF" />
                    <Text style={styles.whatsappText}>Share on WhatsApp</Text>
                  </Pressable>
                  <PrimaryButton label={copiedId === ready.id ? "Copied" : "Copy code"} variant="secondary" onPress={() => onCopy(ready)} />
                  <Pressable onPress={() => setReady(null)} hitSlop={8} style={styles.doneLink}>
                    <Text style={styles.doneText}>Done</Text>
                  </Pressable>
                </View>
              </>
            )}
          </View>
        </View>
      </Modal>

      <ConfirmDialog
        visible={!!revokeTarget}
        title="Revoke this voucher?"
        message="The code stops working and the amount goes back to your redeemable balance."
        amountRows={revokeTarget ? [{ value: formatRupees(revokeTarget.amount) }] : undefined}
        actions={[
          { label: revoking ? "Revoking…" : "Revoke voucher", onPress: onConfirmRevoke },
          { label: "Keep it", variant: "secondary", onPress: () => setRevokeTarget(null) },
        ]}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  loadingFill: { flex: 1, alignItems: "center", justifyContent: "center", gap: spacing.md },
  loadingText: { ...t.body, color: colors.textSecondary },
  scrollContent: { padding: spacing.lg, paddingBottom: spacing.xxxl, gap: spacing.lg },
  title: { ...t.h1, color: colors.textPrimary },
  subtitle: { ...t.body, color: colors.textSecondary },
  notice: { flexDirection: "row", alignItems: "center", gap: spacing.sm, backgroundColor: colors.goldSoft, borderRadius: radii.sm, paddingVertical: spacing.sm, paddingHorizontal: spacing.md },
  noticeText: { ...t.caption, color: colors.goldText, flex: 1 },

  balanceRow: { flexDirection: "row", gap: spacing.md },
  balanceCard: { flex: 1, gap: spacing.xs, justifyContent: "center" },
  balanceMain: { flex: 1.25 },
  balanceLabelGold: { ...t.label, color: colors.goldText, textTransform: "uppercase" },
  balanceNumberGold: { ...t.h1, fontSize: 28, color: colors.goldText },
  balanceLabelSage: { ...t.label, color: colors.sageText, textTransform: "uppercase" },
  balanceNumberSage: { ...t.h1, fontSize: 22, color: colors.sageText },

  createWrap: { gap: spacing.sm },
  createHint: { ...t.caption, color: colors.textSecondary, textAlign: "center" },

  sectionHeader: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
  sectionTitle: { ...t.h2, color: colors.textPrimary },
  sectionCount: { ...t.label, color: colors.goldText, backgroundColor: colors.goldSoft, borderRadius: radii.pill, paddingHorizontal: spacing.sm, paddingVertical: 2, overflow: "hidden" },

  emptyCard: { alignItems: "center", gap: spacing.sm, paddingVertical: spacing.xxl },
  emptyIcon: { width: 56, height: 56, borderRadius: radii.pill, backgroundColor: colors.goldSoft, alignItems: "center", justifyContent: "center", marginBottom: spacing.xs },
  emptyTitle: { ...t.h2, color: colors.textPrimary },
  emptyText: { ...t.body, color: colors.textSecondary, textAlign: "center" },

  rulesCard: { gap: spacing.sm },
  rulesHead: { flexDirection: "row", alignItems: "center", gap: spacing.xs },
  rulesTitle: { ...t.label, color: colors.goldText, textTransform: "uppercase" },
  ruleLine: { ...t.body, color: colors.textSecondary },

  sheetOverlay: { flex: 1, backgroundColor: colors.scrim, justifyContent: "flex-end" },
  sheet: {
    backgroundColor: colors.surface,
    borderTopLeftRadius: radii.xl,
    borderTopRightRadius: radii.xl,
    padding: spacing.xl,
    paddingBottom: spacing.xxl,
    gap: spacing.md,
    alignItems: "center",
    width: "100%",
    maxWidth: 560,
    alignSelf: "center",
  },
  sheetTitle: { ...t.h1, color: colors.textPrimary, textAlign: "center" },
  sheetHint: { ...t.caption, color: colors.textSecondary, textAlign: "center" },
  sheetNote: { ...t.caption, color: colors.textMuted, textAlign: "center" },
  sheetError: { ...t.body, color: colors.danger, textAlign: "center" },
  sheetActions: { width: "100%", gap: spacing.sm, marginTop: spacing.xs },

  stepper: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", width: "100%", marginTop: spacing.sm },
  stepButton: { width: 56, height: 56, borderRadius: radii.pill, backgroundColor: colors.goldSoft, alignItems: "center", justifyContent: "center", ...shadows.row },
  stepButtonOff: { opacity: 0.35 },
  stepAmount: { ...t.heroNumber, fontSize: 44, color: colors.goldText },
  maxLink: { ...t.bodyMedium, color: colors.goldText },

  readyIcon: { width: 56, height: 56, borderRadius: radii.pill, backgroundColor: colors.sageSoft, alignItems: "center", justifyContent: "center" },
  readyAmount: { ...t.heroNumber, fontSize: 40, color: colors.goldText },
  readyCode: { width: "100%", alignItems: "center", gap: spacing.xs },
  readyCodeLabel: { ...t.label, color: colors.goldText },
  readyCodeValue: { fontFamily: "SpaceGrotesk_700Bold", fontSize: 44, letterSpacing: 5, color: colors.textPrimary },
  whatsappButton: { height: 52, borderRadius: radii.pill, backgroundColor: WHATSAPP_GREEN, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: spacing.sm },
  whatsappText: { ...t.bodyMedium, fontSize: 16, color: "#FFFFFF" },
  doneLink: { alignSelf: "center", paddingVertical: spacing.sm },
  doneText: { ...t.bodyMedium, color: colors.textSecondary },
  pressed: { opacity: 0.8 },
});
