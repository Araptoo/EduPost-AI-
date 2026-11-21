import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { SecurityPinStatus } from "../types";
import { fetchPinStatus } from "../lib/securityPin";
import PinConfirmModal from "../components/PinConfirmModal";

export type PinGuardCategory = "delete" | "settings" | "always";

interface PinPromptRequest {
  actionLabel: string;
  category: PinGuardCategory;
  resolve: (confirmed: boolean) => void;
}

interface SecurityPinContextValue {
  pinStatus: SecurityPinStatus;
  refreshPinStatus: () => Promise<SecurityPinStatus>;
  setPinStatus: React.Dispatch<React.SetStateAction<SecurityPinStatus>>;
  requirePinConfirmation: (params: { actionLabel: string; category: PinGuardCategory }) => Promise<boolean>;
}

const DEFAULT_STATUS: SecurityPinStatus = {
  configured: false,
  enabled: false,
  requireForDelete: true,
  requireForCriticalSettings: true,
};

const SecurityPinContext = createContext<SecurityPinContextValue>({
  pinStatus: DEFAULT_STATUS,
  refreshPinStatus: async () => DEFAULT_STATUS,
  setPinStatus: () => {},
  requirePinConfirmation: async () => true,
});

export const SecurityPinProvider: React.FC<{
  userId?: string | null;
  children: React.ReactNode;
}> = ({ userId, children }) => {
  const [pinStatus, setPinStatus] = useState<SecurityPinStatus>(DEFAULT_STATUS);
  const [activePrompt, setActivePrompt] = useState<PinPromptRequest | null>(null);
  const statusRef = useRef<SecurityPinStatus>(DEFAULT_STATUS);

  useEffect(() => {
    statusRef.current = pinStatus;
  }, [pinStatus]);

  const refreshPinStatus = useCallback(async () => {
    if (!userId) {
      setPinStatus(DEFAULT_STATUS);
      return DEFAULT_STATUS;
    }
    const next = await fetchPinStatus(userId);
    setPinStatus(next);
    return next;
  }, [userId]);

  useEffect(() => {
    void refreshPinStatus();
  }, [refreshPinStatus]);

  const requirePinConfirmation = useCallback(
    async ({ actionLabel, category }: { actionLabel: string; category: PinGuardCategory }): Promise<boolean> => {
      if (!userId) return true;
      const status = statusRef.current;

      if (!status.configured) return true;
      if (category !== "always" && !status.enabled) return true;
      if (category === "delete" && !status.requireForDelete) return true;
      if (category === "settings" && !status.requireForCriticalSettings) return true;

      return new Promise<boolean>((resolve) => {
        setActivePrompt({ actionLabel, category, resolve });
      });
    },
    [userId]
  );

  return (
    <SecurityPinContext.Provider
      value={{
        pinStatus,
        refreshPinStatus,
        setPinStatus,
        requirePinConfirmation,
      }}
    >
      {children}
      {userId && (
        <PinConfirmModal
          isOpen={Boolean(activePrompt)}
          userId={userId}
          actionLabel={activePrompt?.actionLabel || ""}
          category={activePrompt?.category || "delete"}
          onSuccess={() => {
            const p = activePrompt;
            setActivePrompt(null);
            p?.resolve(true);
          }}
          onCancel={() => {
            const p = activePrompt;
            setActivePrompt(null);
            p?.resolve(false);
          }}
        />
      )}
    </SecurityPinContext.Provider>
  );
};

export function useSecurityPin() {
  return useContext(SecurityPinContext);
}
