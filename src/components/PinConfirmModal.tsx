import React, { useState, useEffect, useRef } from "react";
import { Lock, Eye, EyeOff, AlertCircle, Loader2, ShieldAlert, X } from "lucide-react";
import { verifyPinApi } from "../lib/securityPin";

interface PinConfirmModalProps {
  isOpen: boolean;
  userId: string;
  actionLabel: string;
  category: "delete" | "settings" | "always";
  onSuccess: () => void;
  onCancel: () => void;
}

export const PinConfirmModal: React.FC<PinConfirmModalProps> = ({
  isOpen,
  userId,
  actionLabel,
  category,
  onSuccess,
  onCancel,
}) => {
  const [pin, setPin] = useState("");
  const [showPin, setShowPin] = useState(false);
  const [isVerifying, setIsVerifying] = useState(false);
  const [error, setError] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (isOpen) {
      setPin("");
      setError("");
      setShowPin(false);
      setTimeout(() => inputRef.current?.focus(), 60);
    }
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !isVerifying) {
        onCancel();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, isVerifying, onCancel]);

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pin.trim()) {
      setError("Please enter your Security PIN / Password.");
      return;
    }
    setIsVerifying(true);
    setError("");
    try {
      const result = await verifyPinApi(userId, pin.trim());
      if (result.verified) {
        onSuccess();
      } else {
        setError(result.error || "Incorrect Security PIN.");
      }
    } catch (err: any) {
      setError(err?.message || "Verification failed. Please try again.");
    } finally {
      setIsVerifying(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[150] flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm"
      onClick={(e) => {
        if (e.target === e.currentTarget && !isVerifying) {
          onCancel();
        }
      }}
    >
      <div className="bg-card text-foreground border border-border rounded-3xl shadow-2xl max-w-md w-full p-6 animate-in fade-in zoom-in-95 duration-200">
        <div className="flex items-start justify-between gap-3 mb-4">
          <div className="flex items-center gap-3">
            <div className={`w-11 h-11 rounded-2xl flex items-center justify-center shrink-0 ${
              category === "delete"
                ? "bg-destructive/15 text-destructive"
                : "bg-warning/15 text-warning"
            }`}>
              {category === "delete" ? <ShieldAlert className="w-5 h-5" /> : <Lock className="w-5 h-5" />}
            </div>
            <div>
              <h3 className="text-base font-bold text-foreground">Security PIN Confirmation</h3>
              <p className="text-xs text-muted-foreground">Protected action requires verification</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onCancel}
            className="p-1.5 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="mb-4 p-3 rounded-xl bg-muted/60 border border-border text-xs text-foreground">
          <span className="font-semibold text-muted-foreground block mb-0.5 uppercase tracking-wider text-[10px]">
            Action to Confirm
          </span>
          <span className="font-bold">{actionLabel}</span>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-xs font-bold text-muted-foreground uppercase tracking-wider mb-1.5">
              Enter Security PIN / Password
            </label>
            <div className="relative">
              <input
                ref={inputRef}
                type={showPin ? "text" : "password"}
                value={pin}
                onChange={(e) => {
                  setPin(e.target.value);
                  if (error) setError("");
                }}
                placeholder="Enter your PIN or password..."
                disabled={isVerifying}
                autoComplete="current-password"
                className="w-full pl-4 pr-10 py-2.5 bg-background border border-border rounded-xl text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40"
              />
              <button
                type="button"
                onClick={() => setShowPin((v) => !v)}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-muted-foreground hover:text-foreground"
                aria-label={showPin ? "Hide PIN" : "Show PIN"}
              >
                {showPin ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          {error && (
            <div className="p-3 rounded-xl bg-destructive/10 border border-destructive/20 flex items-start gap-2 text-xs text-destructive font-medium">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          <div className="flex items-center gap-2.5 pt-1">
            <button
              type="button"
              onClick={onCancel}
              disabled={isVerifying}
              className="flex-1 py-2.5 rounded-xl bg-muted hover:bg-muted-hover text-foreground text-xs font-bold transition-colors"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isVerifying}
              className={`flex-1 py-2.5 rounded-xl text-white text-xs font-bold transition-all flex items-center justify-center gap-2 ${
                category === "delete"
                  ? "bg-destructive hover:bg-destructive/90"
                  : "bg-primary hover:bg-primary-hover"
              } disabled:opacity-60`}
            >
              {isVerifying ? <Loader2 className="w-4 h-4 animate-spin" /> : <Lock className="w-3.5 h-3.5" />}
              {isVerifying ? "Verifying..." : "Confirm Action"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

export default PinConfirmModal;
