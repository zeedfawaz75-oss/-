interface ShopBadgesProps {
  isOpen: boolean;
  isFeatured: boolean;
  className: string;
  detail?: boolean;
}

export function ShopBadges({ isOpen, isFeatured, className, detail = false }: ShopBadgesProps) {
  return (
    <div
      className={`pointer-events-none absolute z-10 flex flex-wrap items-center justify-start gap-2 ${className}`}
      dir="rtl"
    >
      <span
        className={`inline-flex shrink-0 items-center gap-1 rounded-full font-black shadow-sm backdrop-blur-sm ${
          detail ? "px-3 py-1 text-xs shadow" : "px-2 py-0.5 text-[10px]"
        } ${isOpen ? "bg-primary/95 text-primary-foreground" : "bg-black/70 text-white"}`}
      >
        <span
          className={`h-1.5 w-1.5 rounded-full ${
            isOpen ? "animate-pulse bg-white" : "bg-white/60"
          }`}
        />
        {isOpen ? "مفتوح الآن" : "مغلق"}
      </span>
      {isFeatured && (
        <span
          className={`inline-flex shrink-0 items-center gap-1 rounded-full bg-gold-gradient font-black text-gold-foreground shadow-sm ${
            detail ? "px-3 py-1 text-xs shadow" : "px-2 py-0.5 text-[10px]"
          }`}
        >
          ⭐ مميّز
        </span>
      )}
    </div>
  );
}
