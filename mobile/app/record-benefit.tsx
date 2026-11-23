import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  View,
  Text,
  TextInput,
  StyleSheet,
  ScrollView,
  Pressable,
  KeyboardAvoidingView,
  Platform,
  ActivityIndicator,
  Keyboard,
  Modal,
} from "react-native";
import { useRouter } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";
import * as Crypto from "expo-crypto";
import * as Clipboard from "expo-clipboard";
import { X, ChevronDown, Copy, Check } from "lucide-react-native";
import { api, ApiError } from "@/api/client";
import { useAuth } from "@/auth/AuthContext";
import { Card } from "@/components/Card";
import { PrimaryButton } from "@/components/PrimaryButton";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { PaymentSuccess } from "@/components/PaymentSuccess";
import { formatMoney, roundMoney } from "@/utils/money";
import { colors, radii, spacing, shadows, type as t } from "@/theme/tokens";

interface Split {
  allowance: number; // portion actually deducted from the monthly allowance
  cash: number; // portion paid separately, outside the benefit system
}

// Bill numbers are exactly this many digits; the server enforces it too (backend/src/routes/me.ts).
const BILL_NO_DIGITS = 8;

const OUTLETS = ["TOIT Indiranagar", "TOIT Bagmane", "TOIT Pune"];

function formatCode(code: string): string {
  // "123456" -> "123 456" - easier to read aloud and easier for the cashier
  // to hold in their head while typing it into Digitory.
  return `${code.slice(0, 3)} ${code.slice(3)}`;
}

// Strips everything but digits and a single decimal point, capped at 2
// decimal places - robust against a stray second "." (easy to fat-finger on
// a numeric keypad), unlike a single regex pass which simply gives up and
// leaves the raw text untouched the moment a second "." shows up.
function cleanAmountInput(raw: string): string {
  let cleaned = raw.replace(/[^0-9.]/g, "");
  const firstDot = cleaned.indexOf(".");
  if (firstDot !== -1) {
    cleaned = cleaned.slice(0, firstDot + 1) + cleaned.slice(firstDot + 1).replace(/\./g, "");
  }
  const dot = cleaned.indexOf(".");
  if (dot !== -1 && cleaned.length > dot + 3) {
    cleaned = cleaned.slice(0, dot + 3);
  }
  return cleaned;
}

export default function RecordBenefitScreen() {
  const router = useRouter();
  const { logout, isAuthenticated, isBootstrapping } = useAuth();
  // This screen sits above the tabs, whose own sign-in check can't move it: once
  // signed out here (session revoked/expired), go to the login screen ourselves.
  useEffect(() => {
    if (!isBootstrapping && !isAuthenticated) router.replace("/login");
  }, [isBootstrapping, isAuthenticated, router]);
  // Generated lazily on first submit attempt and REUSED across retries of
  // the same logical payment (e.g. a dropped connection, or the insufficient-
  // balance -> split-payment retry flow) - this is what makes the backend's
  // idempotency guarantee ("safe to resend verbatim") actually hold in
  // practice. Only cleared when the person edits the form afterward, since
  // that means they're now entering a genuinely different payment.
  const idempotencyKeyRef = useRef<string | null>(null);
  const [outletName, setOutletName] = useState("");
  const [outletPickerOpen, setOutletPickerOpen] = useState(false);
  const outletFieldRef = useRef<View>(null);
  const [outletFieldRect, setOutletFieldRect] = useState({ x: 0, y: 0, width: 0, height: 0 });
  const [amount, setAmount] = useState(""); // final amount from the bill, incl. GST/taxes
  const [billNo, setBillNo] = useState("");
  const [notes, setNotes] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [closing, setClosing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Set once the person picks "Pay Remaining by Cash" on the over-balance
  // popup - reviewed on-screen before they confirm again. Stays set through
  // a successful submit so the result screen can mention both amounts too.
  const [split, setSplit] = useState<Split | null>(null);
  const [pendingRemaining, setPendingRemaining] = useState(0); // captured right before the split prompt opens
  const [showSplitPrompt, setShowSplitPrompt] = useState(false);
  const [showConfirmPrompt, setShowConfirmPrompt] = useState(false);

  // Checked once, the moment this screen opens (from Home's "Add Payment" or
  // the tab bar's "+") - if there's nothing left this month, say so right
  // away instead of letting them fill out a form that can never go through.
  const [checkingBalance, setCheckingBalance] = useState(true);
  const [allowanceExhausted, setAllowanceExhausted] = useState(false);
  const [walletEnded, setWalletEnded] = useState(false); // valid-to day over: "contact HR", not "used up"
  const [allHeld, setAllHeld] = useState(false); // nothing redeemable only because it's set aside in vouchers

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const balance = await api.currentBalance();
        if (!cancelled && balance.remaining <= 0) {
          setWalletEnded(!!balance.ended);
          setAllHeld(!balance.ended && (balance.held ?? 0) > 0);
          setAllowanceExhausted(true);
        }
      } catch {
        // Can't check right now (e.g. offline) - don't block them; the
        // normal insufficient_balance handling on submit still applies.
      } finally {
        if (!cancelled) setCheckingBalance(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Once the payment is recorded, we switch this screen from the form into
  // showing the code generated for that specific transaction.
  const [transactionId, setTransactionId] = useState<string | null>(null);
  const [code, setCode] = useState<string | null>(null);
  const [codeLoading, setCodeLoading] = useState(false);
  const [codeError, setCodeError] = useState<string | null>(null);
  const [codeCopied, setCodeCopied] = useState(false);
  // While "Payment in progress" is on screen we check what the cashier did:
  // accepted -> success tick; rejected -> back to this form, still filled in.
  const [rejected, setRejected] = useState(false);
  const [accepted, setAccepted] = useState(false);

  useEffect(() => {
    if (!transactionId || rejected || accepted) return;
    const timer = setInterval(async () => {
      try {
        const s = await api.transactionStatus(transactionId);
        if (s.status === "void") setRejected(true);
        else if (s.accepted) setAccepted(true);
      } catch (err) {
        // Session ended meanwhile (revoked, expired, deactivated): no check can
        // succeed any more, so sign out instead of "Waiting..." forever.
        if (err instanceof ApiError && err.status === 401) logout();
        // anything else = offline or a blip: try again on the next tick
      }
    }, 2500);
    return () => clearInterval(timer);
  }, [transactionId, rejected, accepted, logout]);

  // Rejected: show the same bill again so they can fix it and pay. A fresh
  // idempotency key, since the old one belongs to the voided payment; the split
  // is dropped so the balance (refunded by the reject) is checked again.
  const backToForm = () => {
    idempotencyKeyRef.current = null;
    setSplit(null);
    setTransactionId(null);
    setCode(null);
    setCodeError(null);
    setCodeCopied(false);
    setRejected(false);
  };

  const onCopyCode = async () => {
    if (!code) return;
    await Clipboard.setStringAsync(code);
    setCodeCopied(true);
    setTimeout(() => setCodeCopied(false), 1500);
  };

  const total = parseFloat(amount) || 0;

  const canSubmit = total > 0 && billNo.length === BILL_NO_DIGITS; // the bill number is mandatory: exactly 8 digits
  const [outletError, setOutletError] = useState(false);

  const fetchCode = useCallback(async (forTransactionId: string) => {
    setCodeLoading(true);
    setCodeError(null);
    try {
      const res = await api.createReconciliationCode({ transactionId: forTransactionId });
      setCode(res.code);
    } catch {
      setCodeError("Payment recorded, but couldn't generate a code. Please contact support.");
    } finally {
      setCodeLoading(false);
    }
  }, []);

  // Tapping "Confirm Payment" needs to know up front whether this amount is
  // over the remaining balance, so the *first* popup shown is the right
  // one - the balance/cash choice before the final confirm, not after it.
  const onConfirmPress = async () => {
    if (!outletName.trim()) {
      setOutletError(true);
      return;
    }
    if (split) {
      // Already resolved earlier - go straight to reviewing the split.
      setShowConfirmPrompt(true);
      return;
    }
    try {
      const balance = await api.currentBalance();
      if (roundMoney(total) > balance.remaining) {
        if (balance.remaining <= 0) {
          setError("This would go over your remaining balance for the month.");
          return;
        }
        setPendingRemaining(roundMoney(balance.remaining));
        setShowSplitPrompt(true);
        return;
      }
    } catch {
      // Can't check right now - fall through to the normal confirm; the
      // actual submit still enforces the real limit server-side either way.
    }
    setShowConfirmPrompt(true);
  };

  const submitTransaction = async (spendAmount: number, cashAmount?: number) => {
    if (!idempotencyKeyRef.current) {
      idempotencyKeyRef.current = Crypto.randomUUID();
    }
    const result = await api.recordTransaction({
      amount: spendAmount,
      cashAmount,
      outletName: outletName.trim() || undefined,
      billNo: billNo.trim() || undefined,
      notes: notes.trim() || undefined,
      idempotencyKey: idempotencyKeyRef.current,
    });
    setTransactionId(result.transaction.id);
    await fetchCode(result.transaction.id);
  };

  const onConfirm = async () => {
    // Dismiss now, before the network call, so the keyboard is fully closed
    // and the layout has settled by the time the result view (and its Done
    // button) appears - otherwise the button can render mid keyboard-close
    // animation and a tap lands where it used to be, not where it is now.
    Keyboard.dismiss();
    setError(null);
    setSubmitting(true);
    try {
      if (split) {
        // Already resolved on a previous attempt - submit the reviewed split
        // directly, no need to try the full amount again.
        await submitTransaction(split.allowance, split.cash);
        return;
      }

      try {
        await submitTransaction(roundMoney(total));
      } catch (err) {
        if (!(err instanceof ApiError && err.code === "insufficient_balance")) throw err;

        const balance = await api.currentBalance();
        if (balance.remaining <= 0) {
          setError("This would go over your remaining balance for the month.");
          return;
        }
        setPendingRemaining(roundMoney(balance.remaining));
        setShowSplitPrompt(true);
      }
    } catch (err) {
      if (err instanceof ApiError && err.code === "insufficient_balance") {
        // The pre-computed split itself got rejected - balance must have
        // changed underneath us (e.g. another device). The atomic check is
        // still what's protecting correctness here; just have them retry.
        setSplit(null);
        setError("Your balance changed just now - please review the amount and try again.");
      } else if (err instanceof ApiError && err.code === "wallet_not_valid") {
        setError("Your benefit wallet isn't active right now - contact HR if this seems wrong.");
      } else if (err instanceof ApiError && err.status === 401) {
        // Session is dead (expired/revoked/employee deactivated), not a
        // network blip - signing out sends them back to /login instead of
        // leaving them stuck on a generic "couldn't save" message forever.
        setError("Your session has ended - signing you out.");
        await logout();
      } else {
        setError("Couldn't save this right now. Check your connection and try again.");
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <SafeAreaView style={styles.screen}>
      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={styles.flex}>
        <View style={styles.header}>
          <Text style={styles.title}>{accepted ? "" : transactionId ? "Payment in progress" : "Add Payment"}</Text>
          <Pressable onPress={() => router.back()} style={styles.closeButton}>
            <X size={20} color={colors.textSecondary} />
          </Pressable>
        </View>

        {checkingBalance ? (
          <View style={styles.centerFill}>
            <ActivityIndicator color={colors.goldText} />
          </View>
        ) : accepted ? (
          <View style={styles.centerFill}>
            <PaymentSuccess
              amount={formatMoney(split ? split.allowance : total)}
              detail={[outletName.trim(), `Bill ${billNo}`, split ? `+ ${formatMoney(split.cash)} cash` : ""].filter(Boolean).join(" · ")}
            />
          </View>
        ) : transactionId ? (
          <ScrollView style={styles.flex} contentContainerStyle={styles.content}>
            <Card tone="gold" style={styles.codeCard}>
              {codeLoading && !code ? (
                <ActivityIndicator color={colors.goldText} />
              ) : code ? (
                <>
                  <Text style={styles.codeLabel}>GIVE THIS CODE TO THE CASHIER</Text>
                  <View style={styles.codeRow}>
                    <Text style={styles.codeValue}>{formatCode(code)}</Text>
                    <Pressable onPress={onCopyCode} hitSlop={10} style={styles.copyButton}>
                      {codeCopied ? (
                        <Check size={18} color={colors.goldText} />
                      ) : (
                        <Copy size={18} color={colors.goldText} />
                      )}
                    </Pressable>
                  </View>
                  <Text style={styles.codeSummary}>
                    {split
                      ? `${formatMoney(split.allowance)} allowance + ${formatMoney(split.cash)} cash`
                      : formatMoney(total)}
                    {outletName.trim() ? ` · ${outletName.trim()}` : ""}
                  </Text>
                </>
              ) : (
                <Text style={styles.codeError}>{codeError}</Text>
              )}
            </Card>
            <View style={styles.waitingRow}>
              <ActivityIndicator size="small" color={colors.textSecondary} />
              <Text style={styles.waitingText}>Waiting for the cashier to accept…</Text>
            </View>
          </ScrollView>
        ) : (
          <ScrollView style={styles.flex} contentContainerStyle={styles.content}>
            <View
              ref={outletFieldRef}
              style={styles.outletField}
              onLayout={() => {
                outletFieldRef.current?.measureInWindow((x, y, width, height) => {
                  setOutletFieldRect({ x, y, width, height });
                });
              }}
            >
              <Text style={styles.fieldLabel}>
                Outlet{outletError && <Text style={styles.requiredAsterisk}> *</Text>}
              </Text>
              <Pressable
                onPress={() => {
                  outletFieldRef.current?.measureInWindow((x, y, width, height) => {
                    setOutletFieldRect({ x, y, width, height });
                    setOutletPickerOpen(true);
                  });
                }}
                style={[styles.input, styles.selectInput, outletError && styles.inputError]}
              >
                <Text style={outletName ? styles.selectValue : styles.selectPlaceholder}>
                  {outletName || "Select Outlet"}
                </Text>
                <ChevronDown size={18} color={colors.textMuted} />
              </Pressable>
            </View>

            <View>
              <Text style={styles.fieldLabel}>Final Amount</Text>
              <TextInput
                value={amount}
                onChangeText={(v) => {
                  setAmount(cleanAmountInput(v));
                  setSplit(null); // stale once the amount changes
                  idempotencyKeyRef.current = null; // this is now a different payment
                }}
                placeholder="₹0"
                placeholderTextColor={colors.textMuted}
                keyboardType="decimal-pad"
                style={styles.input}
              />
            </View>

            <View>
              <Text style={styles.fieldLabel}>Bill No. (8 digits, required)</Text>
              <TextInput
                value={billNo}
                onChangeText={(v) => {
                  setBillNo(v.replace(/[^0-9]/g, "").slice(0, BILL_NO_DIGITS));
                  idempotencyKeyRef.current = null; // a different bill is a different payment
                }}
                placeholder="8-digit bill number"
                placeholderTextColor={colors.textMuted}
                keyboardType="number-pad"
                maxLength={BILL_NO_DIGITS}
                style={styles.input}
              />
            </View>

            <View>
              <Text style={styles.fieldLabel}>Notes (optional)</Text>
              <TextInput
                value={notes}
                onChangeText={setNotes}
                placeholder="Anything worth remembering about this one"
                placeholderTextColor={colors.textMuted}
                multiline
                style={[styles.input, styles.notesInput]}
              />
            </View>

            {split ? (
              <Card tone="gold" style={{ gap: spacing.sm }}>
                <View style={styles.totalCard}>
                  <Text style={styles.totalLabel}>From Allowance</Text>
                  <Text style={styles.totalValue}>{formatMoney(split.allowance)}</Text>
                </View>
                <View style={styles.totalCard}>
                  <Text style={styles.totalLabel}>By Cash</Text>
                  <Text style={styles.totalValue}>{formatMoney(split.cash)}</Text>
                </View>
              </Card>
            ) : (
              <Card tone="gold" style={styles.totalCard}>
                <Text style={styles.totalLabel}>Total</Text>
                <Text style={styles.totalValue}>{formatMoney(total)}</Text>
              </Card>
            )}

            {error ? <Text style={styles.error}>{error}</Text> : null}
          </ScrollView>
        )}

        <Modal visible={outletPickerOpen} transparent animationType="fade" onRequestClose={() => setOutletPickerOpen(false)}>
          <Pressable style={styles.dropdownBackdrop} onPress={() => setOutletPickerOpen(false)}>
            <View
              style={[
                styles.dropdown,
                { position: "absolute", top: outletFieldRect.y + outletFieldRect.height, left: outletFieldRect.x, width: outletFieldRect.width },
              ]}
            >
              {OUTLETS.map((outlet) => (
                <Pressable
                  key={outlet}
                  onPress={() => {
                    setOutletName(outlet);
                    setOutletPickerOpen(false);
                    setOutletError(false);
                    idempotencyKeyRef.current = null; // different payment now
                  }}
                  style={styles.dropdownOption}
                >
                  <Text style={styles.dropdownOptionText}>{outlet}</Text>
                </Pressable>
              ))}
            </View>
          </Pressable>
        </Modal>

        <ConfirmDialog
          visible={showConfirmPrompt}
          title="Confirm Amount"
          amountRows={
            split
              ? [
                  { label: "From Allowance", value: formatMoney(split.allowance) },
                  { label: "By Cash", value: formatMoney(split.cash) },
                ]
              : [{ value: formatMoney(total) }]
          }
          actions={[
            {
              label: "Confirm",
              onPress: () => {
                setShowConfirmPrompt(false);
                onConfirm();
              },
            },
            { label: "Cancel", variant: "secondary", onPress: () => setShowConfirmPrompt(false) },
          ]}
        />

        <ConfirmDialog
          visible={rejected}
          title="Payment Rejected"
          message="The cashier rejected this payment. Your balance is unchanged. Check the bill details and pay again."
          actions={[{ label: "OK", onPress: backToForm }]}
        />

        <ConfirmDialog
          visible={allowanceExhausted}
          title={walletEnded ? "No balance detected" : allHeld ? "Balance Held in Vouchers" : "Allowance Used Up"}
          message={
            walletEnded
              ? "Please contact HR"
              : allHeld
                ? "The rest of your balance is set aside in vouchers. Revoke an unused voucher to pay with it."
                : "Your allowance for this month is over."
          }
          actions={[{ label: "OK", onPress: () => router.back() }]}
        />

        <ConfirmDialog
          visible={showSplitPrompt}
          title="Over Your Balance"
          message="This would go over your remaining balance for the month."
          actions={[
            {
              label: "Pay Remaining by Cash",
              onPress: () => {
                setShowSplitPrompt(false);
                setSplit({ allowance: pendingRemaining, cash: roundMoney(roundMoney(total) - pendingRemaining) });
                setShowConfirmPrompt(true);
              },
            },
            { label: "Cancel", variant: "secondary", onPress: () => setShowSplitPrompt(false) },
          ]}
        />

        {/* No button while the payment is in progress: they wait for the cashier (the X still closes). */}
        {!checkingBalance && !allowanceExhausted && (!transactionId || accepted) && (
          <View style={styles.footer}>
            {accepted ? (
              <PrimaryButton
                label="Done"
                loading={closing}
                onPress={() => {
                  if (closing) return;
                  setClosing(true);
                  router.back();
                }}
              />
            ) : (
              <PrimaryButton
                label="Confirm Payment"
                onPress={onConfirmPress}
                loading={submitting}
                disabled={!canSubmit}
              />
            )}
          </View>
        )}
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  flex: { flex: 1 },
  header: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    padding: spacing.lg,
  },
  title: { ...t.h1, color: colors.textPrimary },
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
  fieldLabel: { ...t.label, color: colors.textSecondary, textTransform: "uppercase", marginBottom: spacing.sm },
  requiredAsterisk: { color: colors.danger },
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
  inputError: { borderColor: colors.danger },
  selectInput: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  selectValue: { ...t.body, color: colors.textPrimary },
  selectPlaceholder: { ...t.body, color: colors.textMuted },
  outletField: {},
  dropdownBackdrop: { flex: 1 },
  dropdown: {
    marginTop: spacing.xs,
    backgroundColor: colors.surface,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.surfaceBorder,
    overflow: "hidden",
    ...shadows.card,
  },
  dropdownOption: { paddingVertical: spacing.md, paddingHorizontal: spacing.md },
  dropdownOptionText: { ...t.body, color: colors.textPrimary },
  centerFill: { flex: 1, alignItems: "center", justifyContent: "center" },
  notesInput: { minHeight: 72, textAlignVertical: "top" },
  totalCard: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  totalLabel: { ...t.h2, color: colors.textSecondary },
  totalValue: { ...t.h1, color: colors.goldText },
  error: { ...t.caption, color: colors.danger, textAlign: "center" },
  footer: { padding: spacing.lg },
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
  waitingRow: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: spacing.sm },
  waitingText: { ...t.body, color: colors.textSecondary },
});
