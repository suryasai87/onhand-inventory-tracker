/** App mark: a Databricks-lava roofline over cyan stock bars (inventory at a site). */
export function LogoMark({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      <rect width="32" height="32" rx="8" fill="hsl(var(--db-lava) / 0.12)" />
      <path d="M7 22V12l9-5 9 5v10" fill="none" stroke="hsl(var(--db-lava))" strokeWidth="2.4" strokeLinejoin="round" />
      <path d="M11 23v-6h4v6M17 23v-9h4v9" fill="none" stroke="hsl(var(--primary-strong))" strokeWidth="2.2" strokeLinejoin="round" />
    </svg>
  );
}
