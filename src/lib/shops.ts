import { supabase } from "@/integrations/supabase/client";
import { compressImage } from "@/lib/image-compress";
import { getOfflineData, putOfflineData } from "@/lib/offline-store";

export interface OpeningHours {
  open?: string; // "HH:MM"
  close?: string; // "HH:MM"
  [key: string]: string | undefined;
}

export interface Shop {
  id: string;
  owner_id?: string;
  sector_id: string;
  subsection_id: string;
  name: string;
  description: string;
  phone: string;
  whatsapp: string | null;
  address: string | null;
  rating: number;
  visits: number;
  status: "pending" | "approved" | "rejected";
  rejection_reason?: string | null;
  specialties: string[];
  is_24_7: boolean;
  image_url: string | null;
  map_url: string | null;
  opening_hours: OpeningHours | null;
  created_at: string;
  updated_at: string;
}

/** Compute whether a shop is currently open (Yemen time, UTC+3). */
export function isShopOpenNow(shop: Pick<Shop, "is_24_7" | "opening_hours">): boolean {
  if (shop.is_24_7) return true;
  const oh = shop.opening_hours ?? {};
  const open = oh.open || "08:00";
  const close = oh.close || "22:00";
  const now = new Date();
  const yemenMinutes = ((now.getUTCHours() + 3) % 24) * 60 + now.getUTCMinutes();
  const toM = (s: string) => {
    const [h, m] = s.split(":").map((n) => parseInt(n, 10));
    return (h || 0) * 60 + (m || 0);
  };
  const o = toM(open);
  const c = toM(close);
  if (o === c) return true;
  if (o < c) return yemenMinutes >= o && yemenMinutes < c;
  // Overnight (e.g. 20:00 → 02:00)
  return yemenMinutes >= o || yemenMinutes < c;
}

const APPROVED_CACHE_KEY = "marib:shops:approved:public:v2";
const LEGACY_APPROVED_CACHE_KEY = "marib:shops:approved:v1";
const APPROVED_OFFLINE_KEY = "public:approved-shops";
const PUBLIC_CACHE_MAX_AGE = 30 * 24 * 60 * 60 * 1000;
const PUBLIC_SHOP_COLUMNS =
  "id, sector_id, subsection_id, name, description, phone, whatsapp, address, rating, visits, status, specialties, is_24_7, image_url, map_url, opening_hours, created_at, updated_at";
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function isBrowserOffline(): boolean {
  return typeof navigator !== "undefined" && !navigator.onLine;
}

function safePublicUrl(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 2048) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? value : null;
  } catch {
    return null;
  }
}

function sanitizePublicShop(value: unknown): Shop | null {
  if (!isRecord(value)) return null;
  if (
    typeof value.id !== "string" ||
    !UUID_PATTERN.test(value.id) ||
    value.status !== "approved" ||
    typeof value.name !== "string" ||
    typeof value.description !== "string" ||
    typeof value.sector_id !== "string" ||
    typeof value.subsection_id !== "string" ||
    typeof value.phone !== "string"
  ) {
    return null;
  }
  const hours = isRecord(value.opening_hours) ? value.opening_hours : null;
  const openingHours = hours
    ? Object.entries(hours).reduce<OpeningHours>((result, [key, entry]) => {
        if (
          /^[a-zA-Z0-9_-]{1,40}$/.test(key) &&
          (entry === undefined || (typeof entry === "string" && entry.length <= 20))
        ) {
          result[key] = entry;
        }
        return result;
      }, {})
    : null;
  return {
    id: value.id,
    sector_id: value.sector_id,
    subsection_id: value.subsection_id,
    name: value.name,
    description: value.description,
    phone: value.phone,
    whatsapp: typeof value.whatsapp === "string" ? value.whatsapp : null,
    address: typeof value.address === "string" ? value.address : null,
    rating: typeof value.rating === "number" && Number.isFinite(value.rating) ? value.rating : 0,
    visits: typeof value.visits === "number" && Number.isFinite(value.visits) ? value.visits : 0,
    status: "approved",
    specialties: Array.isArray(value.specialties)
      ? value.specialties.filter((item): item is string => typeof item === "string")
      : [],
    is_24_7: value.is_24_7 === true,
    image_url: safePublicUrl(value.image_url),
    map_url: safePublicUrl(value.map_url),
    opening_hours: openingHours,
    created_at: typeof value.created_at === "string" ? value.created_at : "",
    updated_at: typeof value.updated_at === "string" ? value.updated_at : "",
  };
}

function sanitizePublicShops(value: unknown): Shop[] | null {
  if (!Array.isArray(value)) return null;
  const shops = value.map(sanitizePublicShop);
  const validShops = shops.filter((shop): shop is Shop => shop !== null);
  return validShops.length === shops.length ? validShops : null;
}

async function cacheApprovedShops(shops: Shop[]) {
  try {
    await putOfflineData(APPROVED_OFFLINE_KEY, shops);
  } catch {
    // Public browsing cache is best-effort; the live response remains usable.
  }
  if (typeof window !== "undefined") {
    try {
      sessionStorage.setItem(
        APPROVED_CACHE_KEY,
        JSON.stringify({ version: 2, updatedAt: Date.now(), shops }),
      );
    } catch {
      // The IndexedDB cache remains available when sessionStorage is full or disabled.
    }
  }
}

async function getOfflineApprovedShops(): Promise<Shop[] | null> {
  const cached = sanitizePublicShops(await getOfflineData<unknown>(APPROVED_OFFLINE_KEY));
  return cached ?? readCachedApprovedShops();
}

export function readCachedApprovedShops(): Shop[] | null {
  if (typeof window === "undefined") return null;
  try {
    sessionStorage.removeItem(LEGACY_APPROVED_CACHE_KEY);
    const raw = sessionStorage.getItem(APPROVED_CACHE_KEY);
    if (!raw) return null;
    const stored: unknown = JSON.parse(raw);
    if (!isRecord(stored) || stored.version !== 2 || typeof stored.updatedAt !== "number") {
      sessionStorage.removeItem(APPROVED_CACHE_KEY);
      return null;
    }
    const cacheAge = Date.now() - stored.updatedAt;
    if (cacheAge < 0 || cacheAge > PUBLIC_CACHE_MAX_AGE) {
      sessionStorage.removeItem(APPROVED_CACHE_KEY);
      return null;
    }
    const shops = sanitizePublicShops(stored.shops);
    if (shops) {
      sessionStorage.setItem(
        APPROVED_CACHE_KEY,
        JSON.stringify({ version: 2, updatedAt: stored.updatedAt, shops }),
      );
    } else sessionStorage.removeItem(APPROVED_CACHE_KEY);
    return shops;
  } catch {
    return null;
  }
}

export async function fetchApprovedShops(): Promise<Shop[]> {
  if (isBrowserOffline()) {
    const cached = await getOfflineApprovedShops();
    if (cached) return cached;
    throw new Error("لا توجد بيانات محلات محفوظة على هذا الجهاز للعمل دون إنترنت.");
  }
  try {
    const { data, error } = await supabase
      .from("shops")
      .select(PUBLIC_SHOP_COLUMNS)
      .eq("status", "approved")
      .order("visits", { ascending: false })
      .order("rating", { ascending: false });
    if (error) throw error;
    const rows = sanitizePublicShops(data ?? []);
    if (!rows) throw new Error("تعذّر التحقق من بيانات المحلات العامة.");
    await cacheApprovedShops(rows);
    return rows;
  } catch (error) {
    const cached = await getOfflineApprovedShops();
    if (cached) return cached;
    throw error;
  }
}

export async function fetchShopById(id: string): Promise<Shop | null> {
  if (!UUID_PATTERN.test(id)) return null;
  if (isBrowserOffline()) {
    const shops = await getOfflineApprovedShops();
    const cachedShop = shops?.find((shop) => shop.id === id);
    if (cachedShop) return cachedShop;
    throw new Error("بيانات هذا المحل غير محفوظة على الجهاز، ويلزم الاتصال بالإنترنت لتحميلها.");
  }
  try {
    const { data, error } = await supabase
      .from("shops")
      .select(PUBLIC_SHOP_COLUMNS)
      .eq("id", id)
      .eq("status", "approved")
      .maybeSingle();
    if (error) throw error;
    if (!data) {
      const cached = await getOfflineApprovedShops();
      if (cached?.some((shop) => shop.id === id)) {
        await cacheApprovedShops(cached.filter((shop) => shop.id !== id));
      }
      return null;
    }
    const shop = sanitizePublicShop(data);
    if (!shop) return null;
    const cached = await getOfflineApprovedShops();
    const merged = [...(cached ?? [])];
    const cachedIndex = merged.findIndex((entry) => entry.id === id);
    if (cachedIndex < 0) merged.push(shop);
    else merged[cachedIndex] = shop;
    await cacheApprovedShops(merged);
    return shop;
  } catch (error) {
    const shops = await getOfflineApprovedShops();
    const cachedShop = shops?.find((shop) => shop.id === id);
    if (cachedShop) return cachedShop;
    throw error;
  }
}

export async function fetchShopsBySubsection(sectorId: string, subId: string): Promise<Shop[]> {
  if (isBrowserOffline()) {
    const cached = await getOfflineApprovedShops();
    if (cached) {
      return cached
        .filter((shop) => shop.sector_id === sectorId && shop.subsection_id === subId)
        .sort((a, b) => b.rating - a.rating);
    }
    throw new Error("لا توجد بيانات محلات محفوظة على هذا الجهاز للعمل دون إنترنت.");
  }
  try {
    const { data, error } = await supabase
      .from("shops")
      .select(PUBLIC_SHOP_COLUMNS)
      .eq("status", "approved")
      .eq("sector_id", sectorId)
      .eq("subsection_id", subId)
      .order("rating", { ascending: false });
    if (error) throw error;
    const shops = sanitizePublicShops(data ?? []);
    if (!shops) throw new Error("تعذّر التحقق من بيانات المحلات العامة.");
    return shops;
  } catch (error) {
    const cached = await getOfflineApprovedShops();
    if (cached) {
      return cached
        .filter((shop) => shop.sector_id === sectorId && shop.subsection_id === subId)
        .sort((a, b) => b.rating - a.rating);
    }
    throw error;
  }
}

export async function fetchMyShops(userId: string): Promise<Shop[]> {
  const { data, error } = await supabase
    .from("shops")
    .select("*")
    .eq("owner_id", userId)
    .order("created_at", { ascending: false });
  if (error) throw error;
  return (data ?? []) as unknown as Shop[];
}

export async function uploadShopImage(rawFile: File, ownerId: string): Promise<string> {
  // Always compress before upload so store images stay light.
  const file = await compressImage(rawFile);
  const ext =
    (file.name.split(".").pop() || "jpg")
      .toLowerCase()
      .replace(/[^a-z0-9]/g, "")
      .slice(0, 5) || "jpg";
  const path = `${ownerId}/${crypto.randomUUID()}.${ext}`;
  const { error } = await supabase.storage.from("shops-images").upload(path, file, {
    cacheControl: "31536000",
    upsert: false,
    contentType: file.type || "image/jpeg",
  });
  if (error) throw new Error(error.message);
  const { data } = supabase.storage.from("shops-images").getPublicUrl(path);
  return data.publicUrl;
}

export interface CreateShopInput {
  sector_id: string;
  subsection_id: string;
  name: string;
  description: string;
  phone: string;
  whatsapp?: string | null;
  address?: string | null;
  bank_name?: string;
  bank_account_holder?: string;
  bank_account_number?: string;
  specialties?: string[];
  is_24_7?: boolean;
  image_url?: string;
  map_url?: string;
  opening_hours?: OpeningHours | null;
}

function normalizeShopContactNumber(value: string): string {
  return value.trim().replace(/[^\d+]/g, "");
}

function validateShopContactNumber(value: string): void {
  if (value && !/^\+?\d{7,15}$/.test(value)) {
    throw new Error("رقم التواصل غير صحيح؛ استخدم من 7 إلى 15 رقمًا مع رمز الدولة عند الحاجة.");
  }
}

function isShopListingConflict(error: { code?: string | null; message?: string }): boolean {
  return error.code === "23505" || /shops_owner_listing_unique/i.test(error.message ?? "");
}

const SHOP_LISTING_CONFLICT_MESSAGE =
  "لديك محل مسجل بالاسم ورقم التواصل نفسيهما في القسم والنشاط نفسيهما. غيّر الاسم أو رقم التواصل أو القسم/النشاط ثم أعد الحفظ.";

export async function createShop(input: CreateShopInput, ownerId: string) {
  if (!input.image_url || !/^https?:\/\//i.test(input.image_url)) {
    throw new Error("صورة المحل إجبارية لإتمام التسجيل.");
  }
  const phone = normalizeShopContactNumber(input.phone);
  const whatsapp = input.whatsapp ? normalizeShopContactNumber(input.whatsapp) : "";
  validateShopContactNumber(phone);
  validateShopContactNumber(whatsapp);

  const { data: created, error } = await supabase
    .from("shops")
    .insert({
      owner_id: ownerId,
      sector_id: input.sector_id,
      subsection_id: input.subsection_id,
      name: input.name,
      description: input.description,
      phone,
      whatsapp: whatsapp || null,
      address: input.address || null,
      specialties: (input.specialties ?? []).map((t) => t.trim()).filter(Boolean),
      is_24_7: !!input.is_24_7,
      image_url: input.image_url?.trim() || null,
      map_url: input.map_url?.trim() || null,
      opening_hours: input.opening_hours ?? null,
    })
    .select("id")
    .maybeSingle();
  if (error) {
    if (isShopListingConflict(error)) throw new Error(SHOP_LISTING_CONFLICT_MESSAGE);
    throw new Error(error.message);
  }

  const bank = {
    bank_name: input.bank_name?.trim() || null,
    bank_account_holder: input.bank_account_holder?.trim() || null,
    bank_account_number: input.bank_account_number?.trim() || null,
  };
  if (created?.id && (bank.bank_name || bank.bank_account_holder || bank.bank_account_number)) {
    await supabase.from("shop_bank_details").upsert({ shop_id: created.id, ...bank });
  }
  return created?.id ?? null;
}

export async function updateOwnShop(id: string, patch: Partial<CreateShopInput>) {
  const { bank_name, bank_account_holder, bank_account_number, ...shopPatch } = patch;
  const normalizedPatch: Omit<
    Partial<CreateShopInput>,
    "bank_name" | "bank_account_holder" | "bank_account_number"
  > = { ...shopPatch };
  if (shopPatch.phone !== undefined) {
    normalizedPatch.phone = normalizeShopContactNumber(shopPatch.phone);
    validateShopContactNumber(normalizedPatch.phone);
  }
  if (shopPatch.whatsapp !== undefined) {
    normalizedPatch.whatsapp = shopPatch.whatsapp
      ? normalizeShopContactNumber(shopPatch.whatsapp)
      : null;
    validateShopContactNumber(normalizedPatch.whatsapp ?? "");
  }
  if (Object.keys(normalizedPatch).length > 0) {
    const { data: updated, error } = await supabase
      .from("shops")
      .update(normalizedPatch)
      .eq("id", id)
      .select("id")
      .maybeSingle();
    if (error) {
      if (isShopListingConflict(error)) throw new Error(SHOP_LISTING_CONFLICT_MESSAGE);
      throw new Error(error.message);
    }
    if (!updated) throw new Error("تعذّر حفظ التعديل؛ تحقق من أن المحل تابع لحسابك.");
  }
  if (
    bank_name !== undefined ||
    bank_account_holder !== undefined ||
    bank_account_number !== undefined
  ) {
    const { error: bankError } = await supabase.from("shop_bank_details").upsert({
      shop_id: id,
      bank_name: bank_name?.trim() || null,
      bank_account_holder: bank_account_holder?.trim() || null,
      bank_account_number: bank_account_number?.trim() || null,
    });
    if (bankError) throw new Error(bankError.message);
  }
}

export interface ShopBankDetails {
  bank_name: string | null;
  bank_account_holder: string | null;
  bank_account_number: string | null;
}

/** Bank details are protected: only the shop owner and admins can read them. */
export async function fetchShopBankDetails(shopId: string): Promise<ShopBankDetails | null> {
  const { data, error } = await supabase
    .from("shop_bank_details")
    .select("bank_name,bank_account_holder,bank_account_number")
    .eq("shop_id", shopId)
    .maybeSingle();
  if (error) return null;
  return (data as ShopBankDetails) ?? null;
}

export async function deleteOwnShop(id: string) {
  const { error } = await supabase.from("shops").delete().eq("id", id);
  if (error) throw new Error(error.message);
}
