import { preventOfflineAction } from "@/lib/offline-actions";

/** WhatsApp delivery helpers — same mechanism used by the password-reset flow. */

/** Normalize a Yemeni number to international wa.me form (967XXXXXXXXX). */
export function toWaNumber(rawPhone: string | null | undefined): string | null {
  if (!rawPhone) return null;
  let p = rawPhone
    .replace(/[٠-٩۰-۹]/g, (digit) =>
      String(
        digit.charCodeAt(0) >= 0x6f0 ? digit.charCodeAt(0) - 0x6f0 : digit.charCodeAt(0) - 0x660,
      ),
    )
    .replace(/[^\d]/g, "");
  if (p.startsWith("00")) p = p.slice(2);
  if (p.startsWith("967")) {
    p = p.slice(3);
    if (p.startsWith("0")) p = p.slice(1);
    return p.length >= 8 ? `967${p}` : null;
  }
  if (p.startsWith("0")) p = p.slice(1);
  if (p.length < 8) return null;
  return `967${p}`;
}

export function waLink(phone: string | null | undefined, text: string): string | null {
  const n = toWaNumber(phone);
  if (!n) return null;
  return `https://wa.me/${n}?text=${encodeURIComponent(text)}`;
}

export function openWaLink(link: string | null): boolean {
  if (preventOfflineAction()) return false;
  if (!link || typeof window === "undefined") return false;
  let target: URL;
  try {
    target = new URL(link);
  } catch {
    return false;
  }
  if (
    target.protocol !== "https:" ||
    target.hostname !== "wa.me" ||
    !/^\/\d+$/.test(target.pathname)
  ) {
    return false;
  }
  const popup = window.open(target.toString(), "_blank");
  if (!popup) return false;
  popup.opener = null;
  return true;
}

export function waNotificationLink(
  phone: string | null | undefined,
  title: string,
  body?: string,
): string | null {
  const text = `دليل مأرب الشامل\n\n${title}${body ? `\n${body}` : ""}`;
  return waLink(phone, text);
}

/** Open WhatsApp with a ready message for the given phone. Returns false if invalid or blocked. */
export function sendWaNotification(
  phone: string | null | undefined,
  title: string,
  body?: string,
): boolean {
  return openWaLink(waNotificationLink(phone, title, body));
}
