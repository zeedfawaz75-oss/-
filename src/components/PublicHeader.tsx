import { HeaderActions } from "@/components/HeaderActions";

type PublicHeaderProps = {
  searchValue: string;
  onSearchChange: (value: string) => void;
  onHome: () => void;
  onSearchSubmit?: () => void;
};

export function PublicHeader({
  searchValue,
  onSearchChange,
  onHome,
  onSearchSubmit,
}: PublicHeaderProps) {
  return (
    <header className="sticky top-0 z-50 isolate bg-hero pt-[env(safe-area-inset-top,0px)] text-primary-foreground shadow-elegant">
      <div className="mx-auto w-full max-w-6xl px-3 py-2 sm:px-4">
        <div className="mb-2">
          <HeaderActions />
        </div>
        <div className="mb-2 text-center">
          <h1 className="text-base font-black leading-tight sm:text-lg">
            <button type="button" onClick={onHome} aria-label="العودة للرئيسية">
              دليل مأرب التجاري الخدمي الشامل
            </button>
          </h1>
          <p className="mt-0.5 text-[11px] font-medium text-primary-foreground/80">
            بوابتك لاكتشاف محلات وخدمات محافظة مأرب
          </p>
        </div>
        <form
          role="search"
          onSubmit={(event) => {
            event.preventDefault();
            onSearchSubmit?.();
          }}
          className="relative mx-auto max-w-2xl"
        >
          <input
            type="search"
            aria-label="البحث في القطاعات والأقسام والمحلات"
            value={searchValue}
            onChange={(event) => onSearchChange(event.target.value)}
            placeholder="ابحث عن محل، خدمة، قسم، أو نشاط..."
            className="w-full rounded-xl border border-border bg-card py-2.5 pr-11 pl-4 text-sm font-medium text-foreground shadow-soft outline-none transition-smooth placeholder:text-muted-foreground focus:ring-2 focus:ring-gold sm:text-base"
          />
          <span
            aria-hidden="true"
            className="pointer-events-none absolute right-4 top-1/2 -translate-y-1/2 text-muted-foreground"
          >
            🔍
          </span>
        </form>
      </div>
    </header>
  );
}
