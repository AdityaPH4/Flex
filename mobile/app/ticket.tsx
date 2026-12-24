// One ticket: the conversation with HR / Tech support, and a reply box until it is resolved.
// Refreshes every few seconds while open, so a reply shows without leaving the screen.
import React, { useCallback, useEffect, useRef, useState } from "react";
import { View, Text, StyleSheet, ScrollView, Pressable, TextInput, ActivityIndicator, KeyboardAvoidingView, Platform } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";
import { Send, X } from "lucide-react-native";
import { useAuth } from "@/auth/AuthContext";
import { api, ApiError } from "@/api/client";
import type { TicketDetail } from "@/api/types";
import { PrimaryButton } from "@/components/PrimaryButton";
import { TicketStatusPill } from "@/components/TicketStatusPill";
import { MESSAGE_MAX, categoryLabel } from "@/utils/tickets";
import { formatBusinessDateTime } from "@/utils/businessDay";
import { colors, radii, spacing, shadows, type as t } from "@/theme/tokens";

const REFRESH_MS = 5000;

export default function TicketScreen() {
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id?: string }>();
  const { logout, isBootstrapping } = useAuth();
  const [ticket, setTicket] = useState<TicketDetail | null>(null);
  const [missing, setMissing] = useState(false);
  const [reply, setReply] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const scroll = useRef<ScrollView>(null);
  const latest = useRef(0); // only the newest answer is shown: an older, slower refresh must not hide a reply just sent
  const stopped = useRef(false);
  const sendingNow = useRef(false); // state updates too late to stop a quick double tap

  const load = useCallback(async () => {
    if (!id) return setMissing(true);
    if (stopped.current) return;
    const n = ++latest.current;
    try {
      const { ticket: fresh } = await api.ticket(id);
      if (n === latest.current) setTicket(fresh);
    } catch (err) {
      if (err instanceof ApiError && (err.status === 401 || err.status === 404)) stopped.current = true;
      if (err instanceof ApiError && err.status === 401) {
        await logout();
        return router.replace("/login");
      }
      if (err instanceof ApiError && err.status === 404) setMissing(true);
      // anything else: keep what is on screen and try again on the next tick
    }
  }, [id, logout, router]);

  useEffect(() => {
    if (isBootstrapping) return;
    load();
    const timer = setInterval(load, REFRESH_MS);
    return () => clearInterval(timer);
  }, [load, isBootstrapping]);

  const send = async () => {
    const message = reply.trim();
    if (!ticket || !message || sendingNow.current) return;
    sendingNow.current = true;
    setSending(true);
    setError(null);
    try {
      await api.replyToTicket(ticket.id, message);
      setReply("");
      await load();
    } catch (err) {
      setError(err instanceof ApiError && err.code === "ticket_resolved" ? "This ticket was resolved. Raise a new one if you still need help." : "Couldn't send. Try again.");
      await load();
    } finally {
      sendingNow.current = false;
      setSending(false);
    }
  };

  return (
    <SafeAreaView style={styles.screen}>
      <View style={styles.header}>
        <View style={styles.flex}>
          <Text style={styles.title}>{ticket ? `Ticket #${ticket.number}` : "Ticket"}</Text>
          {ticket && <Text style={styles.subtitle}>{categoryLabel(ticket.category)}</Text>}
        </View>
        <Pressable onPress={() => router.back()} style={styles.closeButton} accessibilityLabel="Close">
          <X size={20} color={colors.textSecondary} />
        </Pressable>
      </View>

      {missing ? (
        <View style={styles.centerFill}>
          <Text style={styles.muted}>Couldn't find this ticket.</Text>
        </View>
      ) : !ticket ? (
        <View style={styles.centerFill}>
          <ActivityIndicator color={colors.goldText} />
        </View>
      ) : (
        <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === "ios" ? "padding" : undefined}>
          <ScrollView
            ref={scroll}
            style={styles.flex}
            contentContainerStyle={styles.thread}
            onContentSizeChange={() => scroll.current?.scrollToEnd({ animated: false })}
          >
            <View style={styles.subjectRow}>
              <Text style={styles.subject}>{ticket.subject}</Text>
              <TicketStatusPill status={ticket.status} />
            </View>
            {ticket.messages.map((m) => {
              const mine = m.from === "you";
              return (
                <View key={m.id} style={[styles.bubble, mine ? styles.mine : styles.theirs]}>
                  {!mine && <Text style={styles.from}>{m.from}</Text>}
                  <Text style={styles.body}>{m.body}</Text>
                  <Text style={styles.when}>{formatBusinessDateTime(m.createdAt)}</Text>
                </View>
              );
            })}
            {ticket.status === "OPEN" && <Text style={styles.waiting}>Waiting for a reply from {ticket.category === "TECHNICAL" ? "Tech support" : "the HR team"}.</Text>}
          </ScrollView>

          {ticket.status === "RESOLVED" ? (
            <View style={styles.footer}>
              <Text style={styles.muted}>This ticket is resolved. If you still need help, raise a new one.</Text>
              <PrimaryButton label="Raise a new ticket" variant="secondary" onPress={() => router.replace("/new-ticket")} />
            </View>
          ) : (
            <View style={styles.footer}>
              {error && <Text style={styles.error}>{error}</Text>}
              <View style={styles.replyRow}>
                <TextInput
                  value={reply}
                  onChangeText={setReply}
                  placeholder="Write a reply"
                  placeholderTextColor={colors.textMuted}
                  maxLength={MESSAGE_MAX}
                  multiline
                  style={styles.replyInput}
                  accessibilityLabel="Reply"
                />
                <Pressable
                  onPress={send}
                  disabled={!reply.trim() || sending}
                  style={[styles.sendButton, (!reply.trim() || sending) && styles.sendDisabled]}
                  accessibilityLabel="Send reply"
                >
                  {sending ? <ActivityIndicator color={colors.textPrimary} /> : <Send size={20} color={colors.textPrimary} />}
                </Pressable>
              </View>
            </View>
          )}
        </KeyboardAvoidingView>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  flex: { flex: 1 },
  header: { flexDirection: "row", justifyContent: "space-between", alignItems: "flex-start", padding: spacing.lg },
  title: { ...t.h1, color: colors.textPrimary },
  subtitle: { ...t.caption, color: colors.textMuted, marginTop: spacing.xs },
  closeButton: { width: 36, height: 36, borderRadius: radii.pill, backgroundColor: colors.surface, alignItems: "center", justifyContent: "center", ...shadows.row },
  centerFill: { flex: 1, alignItems: "center", justifyContent: "center", padding: spacing.lg },
  thread: { paddingHorizontal: spacing.lg, paddingBottom: spacing.lg, gap: spacing.md },
  subjectRow: { flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", gap: spacing.md, marginBottom: spacing.xs },
  subject: { ...t.h2, color: colors.textPrimary, flex: 1 },
  bubble: { maxWidth: "85%", borderRadius: radii.md, padding: spacing.md, gap: spacing.xs, ...shadows.row },
  mine: { alignSelf: "flex-end", backgroundColor: colors.goldSoft, borderBottomRightRadius: radii.sm / 2 },
  theirs: { alignSelf: "flex-start", backgroundColor: colors.surface, borderBottomLeftRadius: radii.sm / 2 },
  from: { ...t.label, color: colors.sageText },
  body: { ...t.body, color: colors.textPrimary },
  when: { ...t.caption, color: colors.textMuted },
  waiting: { ...t.caption, color: colors.textMuted, textAlign: "center", marginTop: spacing.sm },
  footer: { padding: spacing.lg, gap: spacing.sm, borderTopWidth: 1, borderTopColor: colors.surfaceBorder, backgroundColor: colors.bg },
  replyRow: { flexDirection: "row", alignItems: "flex-end", gap: spacing.sm },
  replyInput: {
    ...t.body,
    flex: 1,
    maxHeight: 120,
    color: colors.textPrimary,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.surfaceBorder,
    borderRadius: radii.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.md,
  },
  sendButton: { width: 48, height: 48, borderRadius: radii.pill, backgroundColor: colors.gold, alignItems: "center", justifyContent: "center", ...shadows.row },
  sendDisabled: { opacity: 0.4 },
  muted: { ...t.body, color: colors.textMuted, textAlign: "center" },
  error: { ...t.caption, color: colors.danger },
});
