import React, { useCallback, useEffect, useRef, useState } from "react";
import { View, Text, StyleSheet, ScrollView, RefreshControl, ActivityIndicator, Pressable, AppState } from "react-native";
import { useRouter, useFocusEffect } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";
import { ReceiptText, History as HistoryIcon, Wallet, TrendingDown, LogOut, CalendarClock, Eye, EyeOff } from "lucide-react-native";
import { useAuth } from "@/auth/AuthContext";
import { loadHideBalance, saveHideBalance } from "@/auth/secureCache";
import { useIsOnline } from "@/api/useIsOnline";
import { api, ApiError } from "@/api/client";
import type { CurrentBalance, Transaction } from "@/api/types";
import { Card } from "@/components/Card";
import { QuickAction } from "@/components/QuickAction";
import { TransactionRow } from "@/components/TransactionRow";
import { OfflineBanner } from "@/components/OfflineBanner";
import { InstallAppBanner } from "@/components/InstallAppBanner";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { formatMoney } from "@/utils/money";
import { LIVE_CHECK_MS } from "@/utils/live";
import { useInProgress } from "@/live/InProgressProvider";
import { colors, radii, shadows, spacing, type as t } from "@/theme/tokens";

// "2026-10-31" -> "31 Oct 2026". Parsed as UTC so the day never shifts with the phone's timezone.
const formatDay = (ymd: string) =>
  new Date(`${ymd}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

export default function HomeScreen() {
  const router = useRouter();
  const isOnline = useIsOnline();
  const { isBootstrapping, logout } = useAuth();

  const [balance, setBalance] = useState<CurrentBalance | null>(null);
  const [recent, setRecent] = useState<Transaction[]>([]);
  const inProgress = useInProgress(); // payments the cashier hasn't answered yet (the bar above the tab bar shows them)
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [showSignOutConfirm, setShowSignOutConfirm] = useState(false);
  // Distinguishes "first ever load on this screen" from "already showed
  // data once, now quietly refreshing in the background" - only the first
  // one should show a full loading state. A slow network/busy server (a
  // queued request can genuinely take a few seconds under heavy concurrent
  // load) should look like "working, just taking a moment", never like a
  // blank, broken screen.
  const [hasLoadedOnce, setHasLoadedOnce] = useState(false);

  // The eye on the balance boxes hides the amounts when others can see the screen; remembered on this phone.
  const [hideBalance, setHideBalance] = useState(false);
  useEffect(() => {
    loadHideBalance().then(setHideBalance).catch(() => {});
  }, []);
  const toggleHideBalance = () => {
    setHideBalance(!hideBalance);
    saveHideBalance(!hideBalance).catch(() => {}); // storage unavailable: it still hides, just isn't remembered
  };
  const money = (n: number) => (hideBalance ? "₹••••" : formatMoney(n));
  const eye = (color: string) => (
    <Pressable
      onPress={toggleHideBalance}
      hitSlop={10}
      accessibilityRole="button"
      accessibilityLabel={hideBalance ? "Show balance" : "Hide balance"}
    >
      {hideBalance ? <EyeOff size={16} color={color} /> : <Eye size={16} color={color} />}
    </Pressable>
  );

  const load = useCallback(async () => {
    try {
      const [bal, txns] = await Promise.all([api.currentBalance(), api.transactions()]);
      setBalance(bal);
      setRecent(txns.transactions.slice(0, 3));
      setLoadError(false);
    } catch (err) {
      // A 401 here means the session itself is dead (expired, revoked, or
      // the employee was deactivated) - not a network blip. Showing the
      // generic offline banner forever would be misleading and leave the
      // person stuck; sign out and let the auth redirect send them to
      // /login instead.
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
      // AuthContext's own session-restore is async (reads storage, then
      // calls setAuthToken) - React fires a child's effects before its
      // parent's, so on a cold start this screen's effect would otherwise
      // run BEFORE that token is set, sending an unauthenticated request
      // that fails with a spurious "couldn't load" error every time. Wait
      // for bootstrap to finish; the dependency change re-fires this once
      // it does.
      if (isBootstrapping) return;
      load();
    }, [load, isBootstrapping])
  );

  // Live: while Home is open, check every second whether the balance (an admin update, a voucher, a payment
  // accepted at the cashier) differs from what is shown, and reload everything the moment it does. Also checks at
  // once when the app comes back from the background.
  const balanceJson = JSON.stringify(balance);
  useFocusEffect(
    useCallback(() => {
      if (isBootstrapping || !hasLoadedOnce) return;
      const check = async () => {
        try {
          if (JSON.stringify(await api.currentBalance()) !== balanceJson) load();
        } catch (err) {
          if (err instanceof ApiError && err.status === 401) logout();
          // anything else = offline or a blip: try again on the next tick
        }
      };
      const timer = setInterval(check, LIVE_CHECK_MS);
      const sub = AppState.addEventListener("change", (s) => s === "active" && check());
      return () => {
        clearInterval(timer);
        sub.remove();
      };
    }, [isBootstrapping, hasLoadedOnce, balanceJson, load, logout])
  );

  // A payment started or was answered at the cashier (the set shown in the bar changed): refresh the balance and
  // the recent list too.
  const inProgressIds = inProgress.map((txn) => txn.id).join(",");
  const seenIds = useRef(inProgressIds);
  useEffect(() => {
    if (seenIds.current === inProgressIds) return;
    seenIds.current = inProgressIds;
    if (hasLoadedOnce) load();
  }, [inProgressIds, hasLoadedOnce, load]);

  const onRefresh = async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  };

  const onConfirmSignOut = async () => {
    setShowSignOutConfirm(false);
    setLoggingOut(true);
    await logout();
  };

  if (!hasLoadedOnce) {
    return (
      <SafeAreaView style={styles.screen} edges={["top"]}>
        <View style={styles.loadingFill}>
          <ActivityIndicator color={colors.goldText} size="large" />
          <Text style={styles.loadingText}>Loading your benefits…</Text>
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
        <View style={styles.brandRow}>
          <View style={styles.brandGroup}>
            <Text style={styles.brandName}>TREAT</Text>
            <View style={styles.versionBadge}>
              <Text style={styles.versionBadgeText}>v1</Text>
            </View>
          </View>
          <Pressable
            onPress={() => setShowSignOutConfirm(true)}
            disabled={loggingOut}
            hitSlop={8}
            style={({ pressed }) => [styles.signOutButton, pressed && styles.signOutButtonPressed]}
          >
            {loggingOut ? (
              <ActivityIndicator size="small" color={colors.textMuted} />
            ) : (
              <LogOut size={18} color={colors.textMuted} />
            )}
          </Pressable>
        </View>

        <InstallAppBanner />

        {!isOnline && <OfflineBanner message="You're offline. Showing your last known balance." />}
        {isOnline && loadError && (
          <OfflineBanner message="Couldn't reach the server. Pull down to try again." />
        )}

        {balance?.ended ? (
          // Valid-to (or last working) day is over: no wallet to show, only who to ask.
          <Card style={styles.endedCard}>
            <View style={styles.endedIcon}>
              <Wallet size={28} color={colors.textMuted} />
            </View>
            <Text style={styles.endedTitle}>No balance detected</Text>
            <Text style={styles.endedText}>Please contact HR</Text>
          </Card>
        ) : (
          <>
          <Card tone="gold" style={styles.heroCard}>
            <View style={styles.heroTop}>
              <Text style={styles.heroLabel}>Remaining this month</Text>
              {eye(colors.goldText)}
            </View>
            <Text style={styles.heroNumber}>
              {balance ? money(balance.remaining) : "—"}
            </Text>
            {!!balance?.held && (
              <Text style={styles.heroHeld} onPress={() => router.push("/(tabs)/vouchers")}>
                + {money(balance.held)} held in vouchers
              </Text>
            )}
          </Card>

          <View style={styles.statsRow}>
            <Card tone="sage" style={styles.statCard}>
              <View style={styles.statIconRow}>
                <Wallet size={18} color={colors.sageText} />
                {eye(colors.sageText)}
              </View>
              <Text style={styles.statValue}>
                {balance ? money(balance.allowance) : "—"}
              </Text>
              <Text style={styles.statLabel}>Monthly allowance</Text>
            </Card>
            <Card tone="neutral" style={styles.statCard}>
              <View style={styles.statIconRow}>
                <TrendingDown size={18} color={colors.textSecondary} />
              </View>
              <Text style={styles.statValue}>
                {balance ? formatMoney(balance.used) : "—"}
              </Text>
              <Text style={styles.statLabel}>Used</Text>
            </Card>
          </View>

          <View style={styles.quickActionsRow}>
            <View style={styles.quickActions}>
              <QuickAction
                icon={ReceiptText}
                label="Add Payment"
                tone="gold"
                onPress={() => router.push("/record-benefit")}
              />
              <QuickAction icon={HistoryIcon} label="History" tone="sage" onPress={() => router.push("/(tabs)/history")} />
            </View>
            <Card tone="neutral" style={styles.validityCard}>
              <View style={styles.validityHead}>
                <CalendarClock size={16} color={colors.goldText} />
                <Text style={styles.validityTitle}>Validity</Text>
              </View>
              {balance && (balance.validFrom || balance.validTo) ? (
                <>
                  <Text style={styles.validityLine}>
                    <Text style={styles.validityKey}>From </Text>
                    {balance.validFrom ? formatDay(balance.validFrom) : "—"}
                  </Text>
                  <Text style={styles.validityLine}>
                    <Text style={styles.validityKey}>To </Text>
                    {balance.validTo ? formatDay(balance.validTo) : "No end date"}
                  </Text>
                </>
              ) : (
                <Text style={styles.validityLine}>{balance ? "No time limit" : "—"}</Text>
              )}
            </Card>
          </View>

          <View style={styles.sectionHeader}>
            <Text style={styles.sectionTitle}>Recent Transactions</Text>
            <Text style={styles.sectionLink} onPress={() => router.push("/(tabs)/history")}>
              View All
            </Text>
          </View>

          <Card>
            {recent.length === 0 ? (
              <Text style={styles.emptyText}>No transactions yet this month.</Text>
            ) : (
              recent.map((txn, i) => (
                <View key={txn.id}>
                  <TransactionRow
                    transaction={txn}
                    onPress={() =>
                      router.push({ pathname: "/transaction-detail", params: { transaction: JSON.stringify(txn) } })
                    }
                  />
                  {i < recent.length - 1 && <View style={styles.rowDivider} />}
                </View>
              ))
            )}
          </Card>
          </>
        )}
      </ScrollView>

      <ConfirmDialog
        visible={showSignOutConfirm}
        title="Sign out?"
        message="You'll need to sign in with Google again to sign back in."
        actions={[
          { label: "Cancel", variant: "secondary", onPress: () => setShowSignOutConfirm(false) },
          { label: "Sign out", onPress: onConfirmSignOut },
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
  brandRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  brandGroup: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
  brandName: { ...t.h1, color: colors.textPrimary, letterSpacing: 1 },
  versionBadge: {
    backgroundColor: colors.goldSoft,
    borderRadius: radii.pill,
    paddingHorizontal: spacing.sm,
    paddingVertical: 2,
  },
  versionBadgeText: { ...t.label, color: colors.goldText, textTransform: "uppercase" },
  signOutButton: {
    width: 36,
    height: 36,
    borderRadius: radii.pill,
    backgroundColor: colors.surface,
    alignItems: "center",
    justifyContent: "center",
    ...shadows.row,
  },
  signOutButtonPressed: { opacity: 0.7 },
  heroCard: { gap: spacing.sm },
  heroTop: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  heroLabel: { ...t.label, color: colors.goldText, textTransform: "uppercase" },
  heroNumber: { ...t.heroNumber, color: colors.goldText },
  heroHeld: { ...t.caption, color: colors.goldText },
  statsRow: { flexDirection: "row", gap: spacing.md },
  statCard: { flex: 1, gap: spacing.xs },
  statIconRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: spacing.xs },
  statValue: { ...t.h2, color: colors.textPrimary },
  statLabel: { ...t.caption, color: colors.textMuted },
  quickActionsRow: { flexDirection: "row", alignItems: "center", gap: spacing.md },
  quickActions: { flex: 1, flexDirection: "row", gap: spacing.sm },
  validityCard: { flex: 1.15, padding: spacing.md, gap: spacing.xs },
  validityHead: { flexDirection: "row", alignItems: "center", gap: spacing.xs },
  validityTitle: { ...t.label, color: colors.goldText, textTransform: "uppercase" },
  validityLine: { ...t.caption, color: colors.textPrimary },
  validityKey: { color: colors.textMuted },
  sectionHeader: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  sectionTitle: { ...t.h2, color: colors.textPrimary },
  sectionLink: { ...t.caption, color: colors.goldText },
  emptyText: { ...t.body, color: colors.textMuted },
  rowDivider: { height: 1, backgroundColor: colors.surfaceBorder },
  endedCard: { alignItems: "center", gap: spacing.sm, paddingVertical: spacing.xxxl, marginTop: spacing.xxl },
  endedIcon: {
    width: 56,
    height: 56,
    borderRadius: radii.pill,
    backgroundColor: colors.bg,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: spacing.sm,
  },
  endedTitle: { ...t.h1, color: colors.textPrimary, textAlign: "center" },
  endedText: { ...t.body, color: colors.textSecondary, textAlign: "center" },
});
