import React, { useCallback, useState } from "react";
import { View, Text, StyleSheet, ScrollView, RefreshControl, ActivityIndicator, Pressable, Modal, Linking, AppState, TextInput, KeyboardAvoidingView, Platform } from "react-native";
import { useFocusEffect } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";
import * as Clipboard from "expo-clipboard";
import { Check, Info, MessageCircle, Minus, Percent, Plus, Ticket } from "lucide-react-native";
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
import { LIVE_CHECK_MS } from "@/utils/live";
import { useInProgress } from "@/live/InProgressProvider";
import { StepSlider } from "@/components/StepSlider";
import { DISCOUNT_STEP, VOUCHER_NOTE_MAX, VOUCHER_STEP, discountLabel, formatDay, formatRupees, formatVoucherCode, whatsappShareUrl } from "@/utils/voucher";
import { colors, radii, shadows, spacing, type as t } from "@/theme/tokens";

const WHATSAPP_GREEN = "#128C7E"; // WhatsApp's own dark green: recognisable, and white text on it stays readable

// A voucher at the cashier right now first, then active ones, then the rest (used / revoked / expired); newest first within each group.
const rank = (v: Voucher) => (v.status === "pending" ? 0 : v.status === "active" ? 1 : 2);
const sortVouchers = (list: Voucher[]) => [...list].sort((a, b) => rank(a) - rank(b) || b.createdAt.localeCompare(a.createdAt));
const stateOf = (list: Voucher[]) => list.map((v) => `${v.id}:${v.status}`).join(",");

// The same screen serves two tabs: Vouchers (fixed amounts, used in full) and Discounts (percent% off one bill,
// up to an amount; app/(tabs)/discounts.tsx). Each lists only its own kind.
type Kind = "fixed" | "discount";
const ofKind = (kind: Kind) => (v: Voucher) => (v.percent != null) === (kind === "discount");
const DEFAULT_PERCENT = "10";
const DEFAULT_UP_TO = 500;

export default function VouchersScreen() {
  return <VoucherKindScreen kind="fixed" />;
}

export function VoucherKindScreen({ kind }: { kind: Kind }) {
  const isDiscount = kind === "discount";
  const step = isDiscount ? DISCOUNT_STEP : VOUCHER_STEP;
  const isOnline = useIsOnline();
  const { isBootstrapping, logout } = useAuth();
  const inProgress = useInProgress(); // room at the bottom for the "Payment in progress" bar

  const [balance, setBalance] = useState<CurrentBalance | null>(null);
  const [vouchers, setVouchers] = useState<Voucher[]>([]);
  const [hasLoadedOnce, setHasLoadedOnce] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  // create
  const [showCreate, setShowCreate] = useState(false);
  const [amount, setAmount] = useState(step);
  const [percentText, setPercentText] = useState(DEFAULT_PERCENT); // discount only: typed by the employee, 1-100
  const [note, setNote] = useState("");
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [ready, setReady] = useState<Voucher | null>(null); // the voucher just made, shown with its share buttons

  // revoke + copy
  const [revokeTarget, setRevokeTarget] = useState<Voucher | null>(null);
  const [revoking, setRevoking] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const redeemable = balance?.remaining ?? 0;
  const held = balance?.held ?? 0;
  const maxAmount = Math.floor(redeemable / step) * step;
  const canCreate = !!balance && !balance.ended && maxAmount >= step;
  const percent = Number(percentText);
  const percentOk = /^\d{1,3}$/.test(percentText) && percent >= 1 && percent <= 100;

  const load = useCallback(async () => {
    try {
      const [bal, list] = await Promise.all([api.currentBalance(), api.vouchers()]);
      setBalance(bal);
      setVouchers(sortVouchers(list.vouchers.filter(ofKind(kind))));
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
  }, [logout, kind]);

  useFocusEffect(
    useCallback(() => {
      if (isBootstrapping) return; // the token isn't set until the session restore finishes
      load();
    }, [load, isBootstrapping])
  );

  // Live: a voucher the cashier puts on a bill (-> "In progress"), accepts (-> "Used") or rejects (-> "Active"),
  // or a balance the admin changes, shows here by itself. Cheap requests; everything reloads only when something differs.
  const shownState = stateOf(vouchers);
  const balanceJson = JSON.stringify(balance);
  useFocusEffect(
    useCallback(() => {
      if (isBootstrapping || !hasLoadedOnce) return;
      const check = async () => {
        try {
          const [{ vouchers: fresh }, bal] = await Promise.all([api.vouchers(), api.currentBalance()]);
          if (stateOf(sortVouchers(fresh.filter(ofKind(kind)))) !== shownState || JSON.stringify(bal) !== balanceJson) load();
        } catch (err) {
          if (err instanceof ApiError && err.status === 401) logout();
          // anything else = offline or a blip: try again on the next tick
        }
      };
      const timer = setInterval(check, LIVE_CHECK_MS);
      // Back from another app or a locked screen: catch up at once instead of waiting for the next tick.
      const sub = AppState.addEventListener("change", (s) => s === "active" && check());
      return () => {
        clearInterval(timer);
        sub.remove();
      };
    }, [isBootstrapping, hasLoadedOnce, shownState, balanceJson, load, logout, kind])
  );

  const onRefresh = async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  };

  const openCreate = () => {
    setAmount(isDiscount ? Math.min(DEFAULT_UP_TO, maxAmount) : step);
    setPercentText(DEFAULT_PERCENT);
    setNote("");
    setCreateError(null);
    setShowCreate(true);
  };

  const onCreate = async () => {
    if (creating || (isDiscount && !percentOk)) return;
    setCreating(true);
    setCreateError(null);
    try {
      const { voucher } = await api.createVoucher(amount, note.trim() || undefined, isDiscount ? percent : undefined);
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
        setNotice("That voucher was already used, is being redeemed at the cashier, or has expired, so it can't be revoked.");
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
          <Text style={styles.loadingText}>{isDiscount ? "Loading your discount vouchers…" : "Loading your vouchers…"}</Text>
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.screen} edges={["top"]}>
      <ScrollView
        contentContainerStyle={[styles.scrollContent, inProgress.length > 0 && styles.scrollContentWithBar]}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.gold} />}
      >
        <View>
          <Text style={styles.title}>{isDiscount ? "Discounts" : "Vouchers"}</Text>
          <Text style={styles.subtitle}>{isDiscount ? "Give someone a % off their bill, paid from your balance" : "Treat someone with part of your balance"}</Text>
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
          <PrimaryButton label={isDiscount ? "Create a discount voucher" : "Create a voucher"} onPress={openCreate} disabled={!canCreate} />
          {!canCreate && (
            <Text style={styles.createHint}>
              {balance?.ended
                ? "Your wallet has ended. Please contact HR."
                : `You need at least ${formatRupees(step)} of redeemable balance to create ${isDiscount ? "a discount voucher" : "a voucher"}.`}
            </Text>
          )}
        </View>

        <View style={styles.sectionHeader}>
          <Text style={styles.sectionTitle}>{isDiscount ? "Your discount vouchers" : "Your vouchers"}</Text>
          {vouchers.length > 0 && <Text style={styles.sectionCount}>{vouchers.length}</Text>}
        </View>

        {vouchers.length === 0 ? (
          <Card style={styles.emptyCard}>
            <View style={styles.emptyIcon}>
              {isDiscount ? <Percent size={26} color={colors.goldText} /> : <Ticket size={26} color={colors.goldText} />}
            </View>
            <Text style={styles.emptyTitle}>{isDiscount ? "No discount vouchers yet" : "No vouchers yet"}</Text>
            <Text style={styles.emptyText}>
              {isDiscount
                ? "Choose a % off and the most it can take off the bill, then share the code on WhatsApp. They only need the code."
                : "Set aside part of your balance, then share the code on WhatsApp with a friend, family member or guest. They only need the code."}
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
            <Text style={styles.rulesTitle}>{isDiscount ? "How discount vouchers work" : "How vouchers work"}</Text>
          </View>
          {isDiscount ? (
            <>
              <Text style={styles.ruleLine}>• The guest gets your % off their bill, but never more than the “up to” amount.</Text>
              <Text style={styles.ruleLine}>• The “up to” amount is set aside from your balance. Only the discount actually given is spent; the rest comes back to you.</Text>
              <Text style={styles.ruleLine}>• One discount voucher per bill. Revoke an unused one any time this month.</Text>
              <Text style={styles.ruleLine}>• Unused discount vouchers expire at the end of the month, with the rest of your balance.</Text>
            </>
          ) : (
            <>
              <Text style={styles.ruleLine}>• Vouchers come in multiples of {formatRupees(VOUCHER_STEP)}, up to your redeemable balance.</Text>
              <Text style={styles.ruleLine}>• A voucher is used in one go. If the bill is smaller, the difference is lost.</Text>
              <Text style={styles.ruleLine}>• Revoke an unused voucher any time this month to get the amount back.</Text>
              <Text style={styles.ruleLine}>• Unused vouchers expire at the end of the month, with the rest of your balance.</Text>
            </>
          )}
        </Card>
      </ScrollView>

      {/* Create: pick an amount */}
      <Modal visible={showCreate} transparent animationType="slide" onRequestClose={() => setShowCreate(false)}>
        <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : "height"} style={styles.sheetOverlay}>
          <View style={styles.sheet}>
            <Text style={styles.sheetTitle}>{isDiscount ? "Create a discount voucher" : "Create a voucher"}</Text>
            {isDiscount ? (
              <>
                <View style={styles.fieldBlock}>
                  <Text style={styles.noteLabel}>Discount</Text>
                  <View style={[styles.percentBox, !percentOk && percentText !== "" && styles.percentBoxBad]}>
                    <TextInput
                      value={percentText}
                      onChangeText={(v) => setPercentText(v.replace(/\D/g, "").slice(0, 3))}
                      keyboardType="number-pad"
                      inputMode="numeric"
                      maxLength={3}
                      style={styles.percentInput}
                      accessibilityLabel="Discount percent"
                      selectTextOnFocus
                    />
                    <Text style={styles.percentSuffix}>% off</Text>
                  </View>
                  {!percentOk && <Text style={styles.fieldError}>Type a whole number from 1 to 100.</Text>}
                </View>
                <View style={styles.fieldBlock}>
                  <View style={styles.upToHead}>
                    <Text style={styles.noteLabel}>Up to</Text>
                    <Text style={styles.upToValue}>{formatRupees(amount)}</Text>
                  </View>
                  <StepSlider min={step} max={maxAmount} step={step} value={amount} onChange={setAmount} label="Up to" />
                  <View style={styles.upToScale}>
                    <Text style={styles.noteHint}>{formatRupees(step)}</Text>
                    <Text style={styles.noteHint}>{formatRupees(maxAmount)}</Text>
                  </View>
                  <Text style={styles.sheetHint}>
                    {percentOk ? `${percent}% off the bill, never more than ${formatRupees(amount)}. ` : ""}This amount is set aside from your balance.
                  </Text>
                </View>
              </>
            ) : (
              <>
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
              <Pressable
                onPress={() => setAmount(maxAmount)}
                accessibilityRole="button"
                style={({ pressed }) => [styles.maxButton, pressed && styles.pressed]}
              >
                <Text style={styles.maxButtonText}>Use max {formatRupees(maxAmount)}</Text>
              </Pressable>
            )}
              </>
            )}
            <View style={styles.noteField}>
              <Text style={styles.noteLabel}>Note (optional)</Text>
              <TextInput
                value={note}
                onChangeText={setNote}
                placeholder="Add notes here"
                placeholderTextColor={colors.textMuted}
                maxLength={VOUCHER_NOTE_MAX}
                style={styles.noteInput}
              />
              <Text style={styles.noteHint}>Only you see this note.</Text>
            </View>
            {createError && <Text style={styles.sheetError}>{createError}</Text>}
            <View style={styles.sheetActions}>
              <PrimaryButton
                label={isDiscount ? (percentOk ? `Create ${percent}% off · up to ${formatRupees(amount)}` : "Create discount voucher") : `Create ${formatRupees(amount)} voucher`}
                onPress={onCreate}
                loading={creating}
                disabled={isDiscount && !percentOk}
              />
              <PrimaryButton label="Cancel" variant="secondary" onPress={() => setShowCreate(false)} disabled={creating} />
            </View>
          </View>
        </KeyboardAvoidingView>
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
                <Text style={styles.sheetTitle}>{ready.percent != null ? "Discount voucher ready" : "Voucher ready"}</Text>
                <Text style={styles.readyAmount}>{ready.percent != null ? `${ready.percent}% off` : formatRupees(ready.amount)}</Text>
                {ready.percent != null && <Text style={styles.readyUpTo}>up to {formatRupees(ready.amount)}</Text>}
                {ready.note && <Text style={styles.readyNote}>{ready.note}</Text>}
                <Card tone="gold" style={styles.readyCode}>
                  <Text style={styles.readyCodeLabel}>CODE</Text>
                  <Text style={styles.readyCodeValue}>{formatVoucherCode(ready.code)}</Text>
                </Card>
                <Text style={styles.sheetHint}>Valid till {formatDay(ready.validTill)}. Anyone with this code can use it at the cashier.</Text>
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
        title={isDiscount ? "Revoke this discount voucher?" : "Revoke this voucher?"}
        message="The code stops working and the amount goes back to your redeemable balance."
        amountRows={revokeTarget ? [{ value: revokeTarget.percent != null ? discountLabel(revokeTarget) : formatRupees(revokeTarget.amount) }] : undefined}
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
  scrollContentWithBar: { paddingBottom: 140 }, // room for the in-progress bar above the tab bar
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
  sheetError: { ...t.body, color: colors.danger, textAlign: "center" },
  sheetActions: { width: "100%", gap: spacing.sm, marginTop: spacing.xs },

  stepper: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", width: "100%", marginTop: spacing.sm },
  stepButton: { width: 56, height: 56, borderRadius: radii.pill, backgroundColor: colors.goldSoft, alignItems: "center", justifyContent: "center", ...shadows.row },
  stepButtonOff: { opacity: 0.35 },
  stepAmount: { ...t.heroNumber, fontSize: 44, color: colors.goldText },
  maxButton: { height: 44, paddingHorizontal: spacing.xl, borderRadius: radii.pill, backgroundColor: colors.goldSoft, alignItems: "center", justifyContent: "center" },
  maxButtonText: { ...t.bodyMedium, color: colors.goldText },
  noteField: { width: "100%", gap: spacing.xs },
  noteLabel: { ...t.label, color: colors.textSecondary, textTransform: "uppercase" },
  noteInput: {
    ...t.body,
    color: colors.textPrimary,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.surfaceBorder,
    borderRadius: radii.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.md,
  },
  noteHint: { ...t.caption, color: colors.textMuted },

  readyIcon: { width: 56, height: 56, borderRadius: radii.pill, backgroundColor: colors.sageSoft, alignItems: "center", justifyContent: "center" },
  readyAmount: { ...t.heroNumber, fontSize: 40, color: colors.goldText },
  readyNote: { ...t.body, color: colors.textSecondary, textAlign: "center" },
  readyUpTo: { ...t.bodyMedium, fontSize: 18, color: colors.goldText, marginTop: -spacing.sm },

  fieldBlock: { width: "100%", gap: spacing.sm },
  percentBox: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: spacing.sm, backgroundColor: colors.goldSoft, borderRadius: radii.md, paddingHorizontal: spacing.lg, borderWidth: 2, borderColor: "transparent" },
  percentBoxBad: { borderColor: colors.danger },
  percentInput: { ...t.heroNumber, fontSize: 44, color: colors.goldText, width: 96, textAlign: "right", paddingVertical: spacing.sm },
  percentSuffix: { ...t.h2, color: colors.goldText },
  fieldError: { ...t.caption, color: colors.danger },
  upToHead: { flexDirection: "row", justifyContent: "space-between", alignItems: "baseline" },
  upToValue: { ...t.heroNumber, fontSize: 32, color: colors.goldText },
  upToScale: { flexDirection: "row", justifyContent: "space-between", marginTop: -spacing.xs },
  readyCode: { width: "100%", alignItems: "center", gap: spacing.xs },
  readyCodeLabel: { ...t.label, color: colors.goldText },
  readyCodeValue: { fontFamily: "SpaceGrotesk_700Bold", fontSize: 44, letterSpacing: 5, color: colors.textPrimary },
  whatsappButton: { height: 52, borderRadius: radii.pill, backgroundColor: WHATSAPP_GREEN, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: spacing.sm },
  whatsappText: { ...t.bodyMedium, fontSize: 16, color: "#FFFFFF" },
  doneLink: { alignSelf: "center", paddingVertical: spacing.sm },
  doneText: { ...t.bodyMedium, color: colors.textSecondary },
  pressed: { opacity: 0.8 },
});
