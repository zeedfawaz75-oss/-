import { useEffect, useState } from "react";
import { registerPwa } from "@/lib/pwa";
import { syncPublicOfflineData } from "@/lib/offline-sync";

type ConnectionState = "online" | "offline" | "syncing";

export function OfflineStatus() {
  const [state, setState] = useState<ConnectionState>("online");

  useEffect(() => {
    let disposed = false;
    let cleanupPwa: (() => void) | undefined;

    setState(navigator.onLine ? "online" : "offline");
    void registerPwa().then((cleanup) => {
      if (disposed) cleanup?.();
      else cleanupPwa = cleanup;
    });

    const onOffline = () => setState("offline");
    const onOnline = async () => {
      setState("syncing");
      try {
        await syncPublicOfflineData();
      } finally {
        setState(navigator.onLine ? "online" : "offline");
      }
    };

    window.addEventListener("offline", onOffline);
    window.addEventListener("online", onOnline);
    return () => {
      disposed = true;
      cleanupPwa?.();
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("online", onOnline);
    };
  }, []);

  const label =
    state === "offline" ? "بدون إنترنت" : state === "syncing" ? "جاري المزامنة" : "متصل";
  const tone =
    state === "offline"
      ? "bg-amber-100 text-amber-900"
      : state === "syncing"
        ? "bg-blue-100 text-blue-900"
        : "bg-emerald-100 text-emerald-900";

  return (
    <div
      role="status"
      aria-live="polite"
      className="flex h-7 w-full items-center justify-start px-3"
    >
      <span
        className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-bold ${tone}`}
      >
        <span
          aria-hidden="true"
          className={`h-1.5 w-1.5 rounded-full ${
            state === "offline"
              ? "bg-amber-600"
              : state === "syncing"
                ? "animate-pulse bg-blue-600"
                : "bg-emerald-600"
          }`}
        />
        {label}
      </span>
    </div>
  );
}
