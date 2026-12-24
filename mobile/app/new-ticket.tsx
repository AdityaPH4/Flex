// Raise a ticket: pick HR & Benefits Query or Technical Issue, write a subject and the details.
import React, { useRef, useState } from "react";
import { View, Text, StyleSheet, ScrollView, Pressable, TextInput, KeyboardAvoidingView, Platform } from "react-native";
import { useRouter } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";
import { UserRound, Wrench, X } from "lucide-react-native";
import { useAuth } from "@/auth/AuthContext";
import { api, ApiError } from "@/api/client";
import type { TicketCategory } from "@/api/types";
import { PrimaryButton } from "@/components/PrimaryButton";
import { MESSAGE_MAX, SUBJECT_MAX, TICKET_CATEGORIES } from "@/utils/tickets";
import { colors, radii, spacing, shadows, type as t } from "@/theme/tokens";

const ICONS = { HR_BENEFITS: UserRound, TECHNICAL: Wrench } as const;

export default function NewTicketScreen() {
  const router = useRouter();
  const { logout } = useAuth();
  const sendingNow = useRef(false); // state updates too late to stop a quick double tap
  const [category, setCategory] = useState<TicketCategory | null>(null);
  const [subject, setSubject] = useState("");
  const [message, setMessage] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const ready = category !== null && subject.trim().length > 0 && message.trim().length > 0;

  const submit = async () => {
    if (!ready || sendingNow.current) return;
    sendingNow.current = true;
    setSending(true);
    setError(null);
    try {
      const { ticket } = await api.raiseTicket({ category: category!, subject: subject.trim(), message: message.trim() });
      router.replace({ pathname: "/ticket", params: { id: ticket.id } });
    } catch (err) {
      sendingNow.current = false;
      if (err instanceof ApiError && err.status === 401) {
        await logout();
        return router.replace("/login");
      }
      setError(err instanceof ApiError ? "Couldn't send the ticket. Check the details and try again." : "Couldn't reach Treat. Check your connection and try again.");
      setSending(false);
    }
  };

  return (
    <SafeAreaView style={styles.screen}>
      <View style={styles.header}>
        <View style={styles.flex}>
          <Text style={styles.title}>Raise a ticket</Text>
          <Text style={styles.subtitle}>The right team will reply in the Help tab.</Text>
        </View>
        <Pressable onPress={() => router.back()} style={styles.closeButton} accessibilityLabel="Close">
          <X size={20} color={colors.textSecondary} />
        </Pressable>
      </View>

      <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === "ios" ? "padding" : undefined}>
        <ScrollView style={styles.flex} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          <View style={styles.field}>
            <Text style={styles.fieldLabel}>What is it about?</Text>
            {TICKET_CATEGORIES.map((c) => {
              const Icon = ICONS[c.value];
              const selected = category === c.value;
              return (
                <Pressable
                  key={c.value}
                  onPress={() => setCategory(c.value)}
                  style={[styles.option, selected && styles.optionSelected]}
                  accessibilityRole="radio"
                  accessibilityState={{ selected }}
                >
                  <View style={[styles.optionIcon, selected && styles.optionIconSelected]}>
                    <Icon size={20} color={selected ? colors.goldText : colors.textSecondary} />
                  </View>
                  <View style={styles.flex}>
                    <Text style={styles.optionLabel}>{c.label}</Text>
                    <Text style={styles.optionHint}>{c.hint}</Text>
                  </View>
                </Pressable>
              );
            })}
          </View>

          <View style={styles.field}>
            <Text style={styles.fieldLabel}>Subject</Text>
            <TextInput
              value={subject}
              onChangeText={setSubject}
              placeholder="In a few words"
              placeholderTextColor={colors.textMuted}
              maxLength={SUBJECT_MAX}
              style={styles.input}
              accessibilityLabel="Subject"
            />
          </View>

          <View style={styles.field}>
            <Text style={styles.fieldLabel}>Details</Text>
            <TextInput
              value={message}
              onChangeText={setMessage}
              placeholder="What happened, and when? For a payment, add the outlet and bill number."
              placeholderTextColor={colors.textMuted}
              maxLength={MESSAGE_MAX}
              multiline
              textAlignVertical="top"
              style={[styles.input, styles.inputMultiline]}
              accessibilityLabel="Details"
            />
            <Text style={styles.counter}>{message.length}/{MESSAGE_MAX}</Text>
          </View>

          {error && <Text style={styles.error}>{error}</Text>}
          <PrimaryButton label="Submit ticket" onPress={submit} disabled={!ready} loading={sending} />
        </ScrollView>
      </KeyboardAvoidingView>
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
  content: { paddingHorizontal: spacing.lg, paddingBottom: spacing.xxxl, gap: spacing.xl },
  field: { gap: spacing.sm },
  fieldLabel: { ...t.label, color: colors.textSecondary, textTransform: "uppercase" },
  option: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
    backgroundColor: colors.surface,
    borderRadius: radii.md,
    borderWidth: 2,
    borderColor: "transparent",
    padding: spacing.lg,
    ...shadows.row,
  },
  optionSelected: { borderColor: colors.gold, backgroundColor: colors.goldSoft },
  optionIcon: { width: 40, height: 40, borderRadius: radii.pill, backgroundColor: colors.bg, alignItems: "center", justifyContent: "center" },
  optionIconSelected: { backgroundColor: colors.surface },
  optionLabel: { ...t.bodyMedium, color: colors.textPrimary },
  optionHint: { ...t.caption, color: colors.textSecondary, marginTop: 2 },
  input: {
    ...t.body,
    color: colors.textPrimary,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.surfaceBorder,
    borderRadius: radii.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.md,
  },
  inputMultiline: { minHeight: 140 },
  counter: { ...t.caption, color: colors.textMuted, alignSelf: "flex-end" },
  error: { ...t.body, color: colors.danger },
});
