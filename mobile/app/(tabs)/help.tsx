// Help: the employee raises a support ticket (HR & Benefits Query -> HR, Technical Issue -> tech) and follows
// the answers here. Backend: routes/tickets.ts.
import React, { useCallback, useState } from "react";
import { View, Text, StyleSheet, FlatList, ActivityIndicator, Pressable } from "react-native";
import { useFocusEffect, useRouter } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";
import { ChevronRight, LifeBuoy } from "lucide-react-native";
import { useAuth } from "@/auth/AuthContext";
import { useIsOnline } from "@/api/useIsOnline";
import { api, ApiError } from "@/api/client";
import type { Ticket } from "@/api/types";
import { Card } from "@/components/Card";
import { PrimaryButton } from "@/components/PrimaryButton";
import { OfflineBanner } from "@/components/OfflineBanner";
import { TicketStatusPill } from "@/components/TicketStatusPill";
import { useInProgress } from "@/live/InProgressProvider";
import { categoryLabel } from "@/utils/tickets";
import { formatBusinessDay } from "@/utils/businessDay";
import { colors, radii, shadows, spacing, type as t } from "@/theme/tokens";

export default function HelpScreen() {
  const router = useRouter();
  const isOnline = useIsOnline();
  const { logout, isBootstrapping } = useAuth();
  const inProgress = useInProgress();
  const [tickets, setTickets] = useState<Ticket[] | null>(null);
  const [error, setError] = useState(false);

  const load = useCallback(async () => {
    try {
      setTickets((await api.tickets()).tickets);
      setError(false);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) return void (await logout());
      setError(true);
    }
  }, [logout]);

  useFocusEffect(
    useCallback(() => {
      if (isBootstrapping) return; // the session token isn't set yet (see home.tsx)
      load();
    }, [load, isBootstrapping])
  );

  const header = (
    <View style={styles.top}>
      <Card tone="gold" style={styles.raiseCard}>
        <View style={styles.raiseIcon}>
          <LifeBuoy size={22} color={colors.goldText} />
        </View>
        <Text style={styles.raiseTitle}>Need help with Treat?</Text>
        <Text style={styles.raiseText}>Raise a ticket. HR answers questions about your balance, allowance and vouchers; our tech team answers app problems. The reply appears here.</Text>
        <PrimaryButton label="Raise a ticket" onPress={() => router.push("/new-ticket")} />
      </Card>
      {tickets && tickets.length > 0 && <Text style={styles.sectionLabel}>Your tickets</Text>}
    </View>
  );

  return (
    <SafeAreaView style={styles.screen} edges={["top"]}>
      <View style={styles.header}>
        <Text style={styles.title}>Help & Support</Text>
      </View>

      {!isOnline && <OfflineBanner message="You're offline - showing your tickets as last loaded." />}
      {isOnline && error && <OfflineBanner message="Couldn't load your tickets. Try again in a moment." />}

      {tickets === null && !error ? (
        <View style={styles.centerFill}>
          <ActivityIndicator color={colors.goldText} />
        </View>
      ) : (
        <FlatList
          data={tickets ?? []}
          keyExtractor={(x) => x.id}
          ListHeaderComponent={header}
          ListEmptyComponent={tickets ? <Text style={styles.emptyText}>No tickets yet.</Text> : null}
          contentContainerStyle={[styles.listContent, inProgress.length > 0 && styles.listContentWithBar]}
          renderItem={({ item }) => (
            <Pressable
              onPress={() => router.push({ pathname: "/ticket", params: { id: item.id } })}
              style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
              accessibilityRole="button"
              accessibilityLabel={`Ticket ${item.number}: ${item.subject}`}
            >
              <View style={styles.flex}>
                <View style={styles.rowTop}>
                  <Text style={styles.rowKicker}>#{item.number} · {categoryLabel(item.category)}</Text>
                  <TicketStatusPill status={item.status} />
                </View>
                <Text style={styles.rowSubject} numberOfLines={2}>{item.subject}</Text>
                <Text style={styles.rowWhen}>Updated {formatBusinessDay(item.updatedAt)}</Text>
              </View>
              <ChevronRight size={18} color={colors.textMuted} />
            </Pressable>
          )}
        />
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  flex: { flex: 1 },
  header: { paddingHorizontal: spacing.lg, paddingTop: spacing.sm, paddingBottom: spacing.md },
  title: { ...t.h1, color: colors.textPrimary },
  top: { gap: spacing.lg, marginBottom: spacing.sm },
  raiseCard: { gap: spacing.md },
  raiseIcon: { width: 44, height: 44, borderRadius: radii.pill, backgroundColor: colors.surface, alignItems: "center", justifyContent: "center" },
  raiseTitle: { ...t.h2, color: colors.textPrimary },
  raiseText: { ...t.body, color: colors.textSecondary },
  sectionLabel: { ...t.label, color: colors.textMuted, textTransform: "uppercase" },
  listContent: { paddingHorizontal: spacing.lg, paddingBottom: spacing.xxxl, gap: spacing.sm },
  listContentWithBar: { paddingBottom: 140 }, // room for the "Payment in progress" bar
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
    backgroundColor: colors.surface,
    borderRadius: radii.md,
    padding: spacing.lg,
    ...shadows.row,
  },
  rowPressed: { opacity: 0.8 },
  rowTop: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: spacing.sm },
  rowKicker: { ...t.caption, color: colors.textMuted, flexShrink: 1 },
  rowSubject: { ...t.bodyMedium, color: colors.textPrimary, marginTop: spacing.xs },
  rowWhen: { ...t.caption, color: colors.textMuted, marginTop: spacing.xs },
  centerFill: { flex: 1, alignItems: "center", justifyContent: "center" },
  emptyText: { ...t.body, color: colors.textMuted, textAlign: "center", marginTop: spacing.lg },
});
