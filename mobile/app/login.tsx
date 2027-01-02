import React, { useState, useEffect, useRef, useCallback } from "react";
import { View, Text, StyleSheet, Platform, TextInput, Pressable } from "react-native";
import { useRouter } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";
import { useAuth } from "@/auth/AuthContext";
import { api, ApiError } from "@/api/client";
import { PrimaryButton } from "@/components/PrimaryButton";
import { InstallAppBanner } from "@/components/InstallAppBanner";
import { colors, radii, spacing, type as t, fontFamily } from "@/theme/tokens";

// The native Google Sign-In package has no real web implementation (see
// AuthContext.tsx) - on web, sign-in instead goes through Google's own
// Identity Services JS SDK directly, loaded here and used only on web.
// This is the standard, fully-supported way "Sign in with Google" works on
// any ordinary website - no App Store, no native module, no Apple/Google
// account needed beyond the existing Web OAuth client ID this app already
// has configured for the backend to verify tokens against.
const GIS_SCRIPT_SRC = "https://accounts.google.com/gsi/client";

function loadGoogleIdentityScript(): Promise<void> {
  return new Promise((resolve, reject) => {
    if ((window as any).google?.accounts?.id) return resolve();
    const existing = document.querySelector(`script[src="${GIS_SCRIPT_SRC}"]`);
    if (existing) {
      existing.addEventListener("load", () => resolve());
      existing.addEventListener("error", () => reject(new Error("gis_script_failed")));
      return;
    }
    const script = document.createElement("script");
    script.src = GIS_SCRIPT_SRC;
    script.async = true;
    script.defer = true;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error("gis_script_failed"));
    document.head.appendChild(script);
  });
}

// Phone sign-in errors from the backend (routes/auth.ts), in the words the employee sees.
const PHONE_ERRORS: Record<string, string> = {
  invalid_phone: "Enter your 10-digit mobile number.",
  invalid_body: "Enter the 6-digit code from WhatsApp.",
  phone_not_registered: "This number isn't registered with Treat. Please check the number you entered, or contact HR.",
  phone_shared: "This number is on more than one employee's record. Please use Google, or ask HR.",
  too_many_codes: "Too many codes asked for. Wait a few minutes and try again.",
  whatsapp_failed: "Couldn't send the code. Try again, or use Google.",
  wrong_code: "That code isn't right. Check the WhatsApp message and try again.",
  code_expired: "That code no longer works. Tap Resend code for a new one.",
};
const RESEND_SECONDS = 30;

export default function LoginScreen() {
  const router = useRouter();
  const { signInWithGoogle, signInWithGoogleIdToken, signInWithPhoneCode } = useAuth();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<"google" | "phone" | "code">("google");
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  const [resendIn, setResendIn] = useState(0);

  useEffect(() => {
    if (resendIn <= 0) return;
    const timer = setTimeout(() => setResendIn((s) => s - 1), 1000);
    return () => clearTimeout(timer);
  }, [resendIn]);

  const showMode = (next: typeof mode) => {
    setError(null);
    setMode(next);
  };

  const phoneError = (err: unknown) =>
    setError((err instanceof ApiError && PHONE_ERRORS[err.code]) || "Couldn't sign in. Check your connection and try again.");

  const sendCode = async () => {
    setError(null);
    setLoading(true);
    try {
      await api.phoneRequestCode(phone);
      setCode("");
      setResendIn(RESEND_SECONDS);
      setMode("code");
    } catch (err) {
      phoneError(err);
    } finally {
      setLoading(false);
    }
  };

  const signInWithCode = async () => {
    setError(null);
    setLoading(true);
    try {
      await signInWithPhoneCode(phone, code);
      router.replace("/(tabs)/home");
    } catch (err) {
      phoneError(err);
    } finally {
      setLoading(false);
    }
  };
  const webButtonRef = useRef<View>(null);

  const handleSignInError = (err: unknown) => {
    if (err instanceof ApiError && err.code === "google_account_not_registered") {
      setError("This Google account isn't registered as a TOIT employee. Check with HR if this seems wrong.");
    } else if (err instanceof Error && err.message === "google_sign_in_cancelled") {
      // Person closed the sign-in sheet - not an error worth showing.
    } else {
      setError("Couldn't sign in. Check your connection and try again.");
    }
  };

  const onWebCredential = useCallback(
    async (credential: string) => {
      setError(null);
      setLoading(true);
      try {
        await signInWithGoogleIdToken(credential);
        router.replace("/(tabs)/home");
      } catch (err) {
        handleSignInError(err);
      } finally {
        setLoading(false);
      }
    },
    [signInWithGoogleIdToken, router]
  );

  useEffect(() => {
    if (Platform.OS !== "web") return;
    let cancelled = false;
    loadGoogleIdentityScript()
      .then(() => {
        if (cancelled) return;
        const google = (window as any).google;
        google.accounts.id.initialize({
          client_id: process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID,
          callback: (response: { credential: string }) => onWebCredential(response.credential),
        });
        const node = webButtonRef.current as unknown as HTMLElement | null;
        if (node) {
          // Google's own button only offers fixed size tiers (no custom
          // pixel height) - rendered intrinsically narrower here, then
          // visually scaled up by the wrapping view below (see
          // styles.scaledButton), so the final on-screen size is bigger
          // than Google's native "large" rendering without needing a
          // pixel-height option that doesn't exist. `width` here controls
          // the final box width independently of the scale factor (final
          // width = this width * the scale); the scale factor alone
          // controls the final text/logo/height size. 200 is Google's
          // documented minimum - kept deliberately narrow so the scaled
          // result (200*1.4=280) still fits inside the content area's
          // padding even on a ~320px-wide screen, since the scale transform
          // doesn't reserve extra layout space for the visual overflow it
          // creates (unlike width, which Google's own layout does respect).
          google.accounts.id.renderButton(node, {
            theme: "filled_blue",
            size: "large",
            width: 200,
            shape: "pill",
            text: "signin_with",
          });
        }
      })
      .catch(() => setError("Couldn't load Google Sign-In. Check your connection and try again."));
    return () => {
      cancelled = true;
    };
  }, [onWebCredential]);

  const onSignIn = async () => {
    setError(null);
    setLoading(true);
    try {
      await signInWithGoogle();
      router.replace("/(tabs)/home");
    } catch (err) {
      handleSignInError(err);
    } finally {
      setLoading(false);
    }
  };

  return (
    <SafeAreaView style={styles.screen}>
      <View style={styles.content}>
        <InstallAppBanner />

        <Text style={styles.brandName}>TREAT</Text>
        <Text style={styles.brandTagline}>Employee Spending Allowances app</Text>
        <Text style={styles.subtitle}>
          {mode === "google"
            ? "Sign in using your registered company Google account"
            : mode === "phone"
              ? "Sign in with the mobile number on your HR record. We'll send a code on WhatsApp."
              : `Please check your WhatsApp for the 6-digit code sent to the number ${phone}. It may take up to a minute to arrive.`}
        </Text>

        {error ? <Text style={styles.error}>{error}</Text> : null}

        {/* Hidden, never unmounted, while the phone steps show: see the web button note below. */}
        <View style={mode === "google" ? styles.googleBlock : styles.hidden}>
        {Platform.OS === "web" ? (
          <View style={styles.webButtonWrap}>
            {/* Always mounted, never swapped out for <PrimaryButton> - the
                renderButton effect above only ever fires once (its deps never
                change), so if this node were unmounted (e.g. while loading)
                and later remounted, Google's button would never come back,
                permanently stranding the person with no way to sign in.
                Loading state is shown as an overlay on top instead. */}
            <View style={styles.scaledButton}>
              <View ref={webButtonRef} />
            </View>
            {loading && (
              <View style={styles.loadingOverlay}>
                <PrimaryButton label="Signing in..." onPress={() => {}} loading disabled />
              </View>
            )}
          </View>
        ) : (
          <PrimaryButton label="Sign in with Google" onPress={onSignIn} loading={loading} />
        )}
          <PrimaryButton label="Sign in with phone number" variant="secondary" onPress={() => showMode("phone")} />
        </View>

        {mode === "phone" && (
          <>
            <TextInput
              value={phone}
              // Digits only, at most 10; a +91 or 0 that autofill or paste puts in front is dropped.
              onChangeText={(v) => setPhone(v.replace(/\D/g, "").replace(/^(91|0)(?=\d{10}$)/, "").slice(0, 10))}
              placeholder="10-digit mobile number"
              placeholderTextColor={colors.textMuted}
              keyboardType="number-pad"
              autoComplete="tel"
              textContentType="telephoneNumber"
              maxLength={16} // room for an autofilled "+91 98765 43210" before it is cut to 10 digits
              style={styles.input}
              accessibilityLabel="Mobile number"
              onSubmitEditing={() => phone.length === 10 && sendCode()}
            />
            <PrimaryButton label="Send code on WhatsApp" onPress={sendCode} loading={loading} disabled={phone.length !== 10} />
            <Pressable onPress={() => showMode("google")} accessibilityRole="button" style={styles.link}>
              <Text style={styles.linkText}>Use Google instead</Text>
            </Pressable>
          </>
        )}

        {mode === "code" && (
          <>
            <TextInput
              value={code}
              onChangeText={(v) => setCode(v.replace(/\D/g, "").slice(0, 6))}
              placeholder="6-digit code"
              placeholderTextColor={colors.textMuted}
              keyboardType="number-pad"
              autoComplete="one-time-code"
              textContentType="oneTimeCode"
              maxLength={6}
              style={[styles.input, styles.codeInput]}
              accessibilityLabel="Code from WhatsApp"
              onSubmitEditing={() => code.length === 6 && signInWithCode()}
            />
            <PrimaryButton label="Sign in" onPress={signInWithCode} loading={loading} disabled={code.length !== 6} />
            <PrimaryButton
              label={resendIn > 0 ? `Resend code in ${resendIn}s` : "Resend code"}
              variant="secondary"
              onPress={sendCode}
              disabled={resendIn > 0 || loading}
            />
            <Pressable onPress={() => showMode("phone")} accessibilityRole="button" style={styles.link}>
              <Text style={styles.linkText}>Use a different number</Text>
            </Pressable>
          </>
        )}
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  webButtonWrap: {
    alignItems: "center",
    width: "100%",
    paddingVertical: spacing.lg,
    position: "relative",
  },
  // transform doesn't reserve extra layout space for the scaled-up result,
  // so the wrap above adds vertical padding as breathing room for it.
  scaledButton: { transform: [{ scale: 1.4 }] },
  loadingOverlay: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.bg,
  },
  content: {
    flex: 1,
    padding: spacing.xl,
    paddingTop: spacing.xxxl,
    gap: spacing.lg,
  },
  brandName: {
    ...t.heroNumber,
    fontSize: 46,
    lineHeight: 50,
    color: colors.textPrimary,
  },
  brandTagline: {
    fontFamily: fontFamily.displayMedium,
    fontSize: 20,
    color: colors.goldText,
    marginTop: spacing.xs,
  },
  subtitle: {
    ...t.body,
    fontSize: 17,
    color: colors.textSecondary,
    marginBottom: spacing.md,
  },
  error: {
    ...t.caption,
    color: colors.danger,
  },
  googleBlock: { gap: spacing.lg },
  hidden: { display: "none" },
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
  codeInput: { fontSize: 24, letterSpacing: 8, textAlign: "center" },
  link: { alignSelf: "center", padding: spacing.sm },
  linkText: { ...t.body, color: colors.goldText },
});
