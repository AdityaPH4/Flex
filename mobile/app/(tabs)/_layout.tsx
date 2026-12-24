import React from "react";
import { View, Pressable, StyleSheet } from "react-native";
import { Redirect, Tabs, useRouter } from "expo-router";
import { Home, LifeBuoy, Percent, Plus, Ticket } from "lucide-react-native";
import { useAuth } from "@/auth/AuthContext";
import { InProgressProvider, useInProgress } from "@/live/InProgressProvider";
import { PaymentInProgressBar } from "@/components/PaymentInProgressBar";
import { colors, radii, shadows, TAB_BAR_HEIGHT } from "@/theme/tokens";

function RecordActionButton() {
  const router = useRouter();
  return (
    <View style={styles.fabWrap} pointerEvents="box-none">
      <Pressable
        onPress={() => router.push("/record-benefit")}
        style={({ pressed }) => [styles.fab, pressed && styles.fabPressed]}
      >
        <Plus size={26} color={colors.textPrimary} />
      </Pressable>
    </View>
  );
}

// "Payment in progress": the employee's payments the cashier hasn't answered yet, on every tab.
function InProgressBar() {
  const router = useRouter();
  return (
    <PaymentInProgressBar
      transactions={useInProgress()}
      onOpen={(txn) => router.push({ pathname: "/record-benefit", params: { transaction: JSON.stringify(txn) } })}
    />
  );
}

export default function TabsLayout() {
  const { isAuthenticated, isBootstrapping } = useAuth();

  if (!isBootstrapping && !isAuthenticated) {
    return <Redirect href="/login" />;
  }

  return (
    <InProgressProvider>
      <View style={styles.flex}>
        <Tabs
          screenOptions={{
            headerShown: false,
            tabBarStyle: {
              backgroundColor: colors.surface,
              borderTopColor: colors.surfaceBorder,
              height: TAB_BAR_HEIGHT,
              paddingTop: 8,
            },
            tabBarActiveTintColor: colors.goldText,
            tabBarInactiveTintColor: colors.textMuted,
            tabBarLabelStyle: { fontSize: 11 },
          }}
        >
          <Tabs.Screen
            name="home"
            options={{ title: "Home", tabBarIcon: ({ color, size }) => <Home color={color} size={size} /> }}
          />
          <Tabs.Screen
            name="vouchers"
            options={{ title: "Vouchers", tabBarIcon: ({ color, size }) => <Ticket color={color} size={size} /> }}
          />
          <Tabs.Screen
            name="record-action"
            options={{
              title: "",
              tabBarIcon: () => null,
              tabBarButton: () => <RecordActionButton />,
            }}
            listeners={{
              tabPress: (e) => {
                e.preventDefault();
              },
            }}
          />
          <Tabs.Screen
            name="discounts"
            options={{ title: "Discounts", tabBarIcon: ({ color, size }) => <Percent color={color} size={size} /> }}
          />
          {/* Two tabs each side of the centre "+", so it stays centred. */}
          <Tabs.Screen
            name="help"
            options={{ title: "Help", tabBarIcon: ({ color, size }) => <LifeBuoy color={color} size={size} /> }}
          />
          {/* History left the bar for Help (2026-12-16); Home's "History" and "See all" still open it. */}
          <Tabs.Screen name="history" options={{ href: null }} />
        </Tabs>
        <InProgressBar />
      </View>
    </InProgressProvider>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  fabWrap: {
    position: "absolute",
    top: -22,
    alignSelf: "center",
    alignItems: "center",
    justifyContent: "center",
  },
  fab: {
    width: 58,
    height: 58,
    borderRadius: radii.pill,
    backgroundColor: colors.gold,
    alignItems: "center",
    justifyContent: "center",
    ...shadows.card,
  },
  fabPressed: {
    opacity: 0.85,
  },
});
