import { toast } from "sonner";

const OFFLINE_ACTION_MESSAGE = "أنت لست متصل بالنت";

export function preventOfflineAction(): boolean {
  if (typeof navigator === "undefined" || navigator.onLine) return false;
  toast.error(OFFLINE_ACTION_MESSAGE, { duration: 2500 });
  return true;
}
