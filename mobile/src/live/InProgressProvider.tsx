import React, { createContext, useContext, useEffect, useState } from "react";
import { AppState } from "react-native";
import { api, ApiError } from "@/api/client";
import type { Transaction } from "@/api/types";
import { useAuth } from "@/auth/AuthContext";
import { LIVE_CHECK_MS } from "@/utils/live";

// The employee's own payments the cashier hasn't answered yet, kept fresh every second while the tabs are
// mounted (signed in). The "Payment in progress" bar above the tab bar shows them on EVERY tab, and Home
// reloads its balance when the set changes.
const InProgressContext = createContext<Transaction[]>([]);
export const useInProgress = () => useContext(InProgressContext);

// What the bar shows from a payment: which one, and its OTP (the waiting screen reopens with it).
const signature = (list: Transaction[]) => list.map((t) => `${t.id}:${t.reconciliationCode ?? ""}`).join(",");

export function InProgressProvider({ children }: { children: React.ReactNode }) {
  const { isBootstrapping, logout } = useAuth();
  const [list, setList] = useState<Transaction[]>([]);

  useEffect(() => {
    if (isBootstrapping) return;
    let alive = true;
    const check = async () => {
      try {
        const r = await api.inProgressTransactions();
        if (alive) setList((prev) => (signature(prev) === signature(r.transactions) ? prev : r.transactions));
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) logout();
        // anything else = offline or a blip: keep what is shown, try again on the next tick
      }
    };
    check();
    const timer = setInterval(check, LIVE_CHECK_MS);
    const sub = AppState.addEventListener("change", (s) => s === "active" && check());
    return () => {
      alive = false;
      clearInterval(timer);
      sub.remove();
    };
  }, [isBootstrapping, logout]);

  return <InProgressContext.Provider value={list}>{children}</InProgressContext.Provider>;
}
