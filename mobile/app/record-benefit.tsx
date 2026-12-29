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
import { useRouter, useLocalSearchParams } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";
import * as Crypto from "expo-crypto";
import { X, ChevronDown } from "lucide-react-native";
import { api, ApiError } from "@/api/client";
import type { Bill, Transaction } from "@/api/types";
import { useAuth } from "@/auth/AuthContext";
import { Card } from "@/components/Card";
import { PrimaryButton } from "@/components/PrimaryButton";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { PaymentSuccess } from "@/components/PaymentSuccess";
import { PaymentWaiting } from "@/components/PaymentWaiting";
import { formatMoney, roundMoney } from "@/utils/money";
import { colors, radii, spacing, shadows, type as t } from "@/theme/tokens";

// Bill numbers are exactly this many digits; the server enforces it too (backend/src/routes/me.ts).
const BILL_NO_DIGITS = 8;

const OUTLETS = ["TOIT Indiranagar", "TOIT Mahadevapura", "TOIT Pune"];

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
  // Opened from Home's "Payment in progress" bar: go straight to that payment's waiting screen.
  const { transaction: resumeRaw } = useLocalSearchParams<{ transaction?: string }>();
  const [resume] = useState<Transaction | null>(() => {
    try {
      return resumeRaw ? (JSON.parse(resumeRaw) as Transaction) : null;
    } catch {
      return null;
    }
  });
  // This screen sits above the tabs, whose own sign-in check can't move it: once
  // signed out here (session revoked/expired), go to the login screen ourselves.
  useEffect(() => {
    if (!isBootstrapping && !isAuthenticated) router.replace("/login");
  }, [isBootstrapping, isAuthenticated, router]);
  // Generated lazily on first submit attempt and REUSED across retries of
  // the same logical payment (e.g. a dropped connection) - this is what makes the backend's
  // idempotency guarantee ("safe to resend verbatim") actually hold in
  // practice. Only cleared when the person edits the form afterward, since
  // that means they're now entering a genuinely different payment.
  const idempotencyKeyRef = useRef<string | null>(null);
  const [outletName, setOutletName] = useState(resume?.outlet ?? "");
  const [outletPickerOpen, setOutletPickerOpen] = useState(false);
  const outletFieldRef = useRef<View>(null);
  const billInputRef = useRef<TextInput>(null);
  const amountInputRef = useRef<TextInput>(null);
  const [outletFieldRect, setOutletFieldRect] = useState({ x: 0, y: 0, width: 0, height: 0 });
  const [amount, setAmount] = useState(resume ? String(resume.amount) : ""); // how much of their allowance they choose to redeem; the cashier collects the rest of the bill
  const [billNo, setBillNo] = useState(resume?.billNo ?? "");
  const [notes, setNotes] = useState(resume?.notes ?? "");
  const [submitting, setSubmitting] = useState(false);
  const [closing, setClosing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [showConfirmPrompt, setShowConfirmPrompt] = useState(false);
  const [redeemable, setRedeemable] = useState<number | null>(null); // what they can redeem right now; null until known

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
        if (!cancelled) setRedeemable(balance.remaining);
        if (!cancelled && !resume && balance.remaining <= 0) {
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
  const [transactionId, setTransactionId] = useState<string | null>(resume?.id ?? null);
  const [code, setCode] = useState<string | null>(resume?.reconciliationCode ?? null);
  const [bill, setBill] = useState<Bill | null>(null); // everyone paying this bill, and its total
  const [codeLoading, setCodeLoading] = useState(false);
  const [codeError, setCodeError] = useState<string | null>(null);
  // While "Payment in progress" is on screen we check what the cashier did:
  // accepted -> success tick; rejected -> back to this form, still filled in.
  const [rejected, setRejected] = useState(false);
  const [accepted, setAccepted] = useState(false);

  useEffect(() => {
    if (!transactionId || rejected || accepted) return;
    const check = async () => {
      try {
        const s = await api.transactionStatus(transactionId);
        if (s.status === "void") setRejected(true);
        else if (s.accepted) setAccepted(true);
        else {
          // Other people paying the same bill show up here.
          setBill(s.bill ?? null);
        }
      } catch (err) {
        // Session ended meanwhile (revoked, expired, deactivated): no check can
        // succeed any more, so sign out instead of "Waiting..." forever.
        if (err instanceof ApiError && err.status === 401) logout();
        // anything else = offline or a blip: try again on the next tick
      }
    };
    check(); // right away (a resumed payment has no bill details yet), then every 2.5 seconds
    const timer = setInterval(check, 2500);
    return () => clearInterval(timer);
  }, [transactionId, rejected, accepted, logout]);

  // Rejected: show the same bill again so they can fix it and pay. A fresh
  // idempotency key, since the old one belongs to the voided payment.
  const backToForm = () => {
    // The rejected amount is back in the balance; reload it so the form's "can redeem up to" limit is right.
    api.currentBalance().then((b) => setRedeemable(b.remaining)).catch(() => {});
    idempotencyKeyRef.current = null;
    setTransactionId(null);
    setCode(null);
    setBill(null);
    setCodeError(null);
    setRejected(false);
  };

  const total = parseFloat(amount) || 0;

  // Their own choice, but never more than they can redeem (the server checks this again, atomically).
  const overBalance = redeemable != null && roundMoney(total) > redeemable;
  // Fill in order: outlet, then the 8-digit bill number, then the amount. The next one to fill is outlined in
  // gold and named above the button, so it's clear why Confirm Payment isn't active yet. Notes never block it.
  const nextField = !outletName.trim()
    ? "outlet"
    : billNo.length !== BILL_NO_DIGITS
      ? "bill"
      : !(total > 0) || overBalance
        ? "amount"
        : null;
  const canSubmit = nextField === null;
  const nextStepHint = {
    outlet: "Select the outlet to continue",
    bill: "Enter the 8-digit bill number to continue",
    amount: overBalance ? "Lower the amount to what you can redeem" : "Enter the amount to redeem to continue",
  } as const;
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

  // A resumed payment whose code was never created (it failed the first time): make it now.
  useEffect(() => {
    if (resume && !resume.reconciliationCode) fetchCode(resume.id);
  }, [resume, fetchCode]);

  const onConfirmPress = () => {
    if (!outletName.trim()) {
      setOutletError(true);
      return;
    }
    setShowConfirmPrompt(true);
  };

  const submitTransaction = async () => {
    if (!idempotencyKeyRef.current) {
      idempotencyKeyRef.current = Crypto.randomUUID();
    }
    const result = await api.recordTransaction({
      amount: roundMoney(total),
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
      await submitTransaction();
    } catch (err) {
      if (err instanceof ApiError && err.code === "insufficient_balance") {
        // The balance changed since this screen opened (another device, a voucher):
        // the atomic check on the server is what protects it.
        setError("That is more than you can redeem right now - please review the amount and try again.");
        api.currentBalance().then((b) => setRedeemable(b.remaining)).catch(() => {});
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

  const title = accepted
    ? ""
    : transactionId
      ? "Payment in progress"
      : "Add Payment";
  const loadingForm = checkingBalance;

  return (
    <SafeAreaView style={styles.screen}>
      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={styles.flex}>
        <View style={styles.header}>
          <Text style={styles.title}>{title}</Text>
          <Pressable onPress={() => router.back()} style={styles.closeButton}>
            <X size={20} color={colors.textSecondary} />
          </Pressable>
        </View>

        {loadingForm ? (
          <View style={styles.centerFill}>
            <ActivityIndicator color={colors.goldText} />
          </View>
        ) : accepted ? (
          <View style={styles.centerFill}>
            <PaymentSuccess
              amount={formatMoney(total)}
              detail={[outletName.trim(), `Bill ${billNo}`].join(" · ")}
            />
          </View>
        ) : transactionId ? (
          <ScrollView style={styles.flex} contentContainerStyle={styles.content}>
            <PaymentWaiting
              code={code}
              codeLoading={codeLoading}
              codeError={codeError}
              amount={total}
              outlet={outletName.trim()}
              bill={bill}
            />
          </ScrollView>
        ) : (
          <ScrollView style={styles.flex} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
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
                style={[styles.input, styles.selectInput, nextField === "outlet" && styles.inputNext, outletError && styles.inputError]}
              >
                <Text style={outletName ? styles.selectValue : styles.selectPlaceholder}>
                  {outletName || "Select Outlet"}
                </Text>
                <ChevronDown size={18} color={colors.textMuted} />
              </Pressable>
            </View>

            <View>
              <Text style={styles.fieldLabel}>Bill No. (8 digits, required)</Text>
              <TextInput
                ref={billInputRef}
                value={billNo}
                onChangeText={(v) => {
                  const digits = v.replace(/[^0-9]/g, "").slice(0, BILL_NO_DIGITS);
                  setBillNo(digits);
                  idempotencyKeyRef.current = null; // a different bill is a different payment
                  if (digits.length === BILL_NO_DIGITS && !amount) amountInputRef.current?.focus(); // on to the amount
                }}
                placeholder="8-digit bill number"
                placeholderTextColor={colors.textMuted}
                keyboardType="number-pad"
                maxLength={BILL_NO_DIGITS}
                style={[styles.input, nextField === "bill" && styles.inputNext]}
              />
            </View>

            <View>
              <Text style={styles.fieldLabel}>Amount to redeem</Text>
              <TextInput
                ref={amountInputRef}
                value={amount}
                onChangeText={(v) => {
                  setAmount(cleanAmountInput(v));
                  idempotencyKeyRef.current = null; // this is now a different payment
                }}
                placeholder="₹0"
                placeholderTextColor={colors.textMuted}
                keyboardType="decimal-pad"
                style={[styles.input, nextField === "amount" && styles.inputNext]}
              />
              <Text style={[styles.hint, overBalance && styles.hintError]}>
                {overBalance
                  ? `That is more than you can redeem right now (${formatMoney(redeemable ?? 0)}).`
                  : redeemable != null
                    ? `You can redeem up to ${formatMoney(redeemable)}. Pay the remaining bill amount at the counter using any other payment method.`
                    : "Pay the remaining bill amount at the counter using any other payment method."}
              </Text>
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

            <Card tone="gold" style={styles.totalCard}>
              <Text style={styles.totalLabel}>To redeem</Text>
              <Text style={styles.totalValue}>{formatMoney(total)}</Text>
            </Card>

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
                    if (billNo.length !== BILL_NO_DIGITS) setTimeout(() => billInputRef.current?.focus(), 150); // on to the bill number, once the picker has closed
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
          amountRows={[{ value: formatMoney(total) }]}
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
          message="Your server rejected this payment. Your balance is unchanged. Check the bill details and pay again."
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

        {/* No button while the payment is in progress: they wait for the cashier (the X still closes). */}
        {!loadingForm && !allowanceExhausted && (!transactionId || accepted) && (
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
              <>
                {nextField && <Text style={styles.nextHint}>{nextStepHint[nextField]}</Text>}
                <PrimaryButton
                  label="Confirm Payment"
                  onPress={onConfirmPress}
                  loading={submitting}
                  disabled={!canSubmit}
                />
              </>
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
  inputNext: { borderColor: colors.gold, borderWidth: 2 }, // the field to fill next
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
  centerFill: { flex: 1, alignItems: "center", justifyContent: "center", paddingHorizontal: spacing.lg },
  notesInput: { minHeight: 72, textAlignVertical: "top" },
  totalCard: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  totalLabel: { ...t.h2, color: colors.textSecondary },
  totalValue: { ...t.h1, color: colors.goldText },
  error: { ...t.caption, color: colors.danger, textAlign: "center" },
  hint: { ...t.caption, color: colors.textSecondary, marginTop: spacing.xs },
  hintError: { color: colors.danger },
  footer: { padding: spacing.lg },
  nextHint: { ...t.caption, color: colors.goldText, textAlign: "center", marginBottom: spacing.sm },
});
