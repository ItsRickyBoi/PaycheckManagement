# Spending Tracker — Design System (`MASTER.md`)

> Single source of truth for the self-hosted Spending Tracker web app (`public/app/`, `public/auth/`).
> Generated via `/ui-ux-pro-max` and locked to repository constraints (vanilla HTML/CSS/JS, strict Helmet CSP `'self'`, zero build step).

## 1. Visual Direction
- **Style:** Modern Fintech Precision — Monochrome + Emerald Wealth (Minimalism & Swiss Style, Variance 6/10, Motion 4/10, Density 6/10).
- **Theme Support:** Dark default + Light toggle (`[data-theme="light"]`), strict WCAG >= 4.5:1 text contrast on both palettes.
- **Surfaces:** Crisp 1px hairlines, tonal elevation (`--bg` → `--surface` → `--surface-2` → `--surface-3`), restrained shadows only on floating overlays/popovers.
- **Anti-patterns:** No emojis as UI icons, no AI purple/pink gradients, no external CDN fonts/scripts, no inline `<script>` or `style="..."` attributes, no overshoot/bounce easing on dense financial tables or numbers.

## 2. Color Tokens
| Role | Dark Default | Light Mode | Token |
|---|---|---|---|
| Canvas | `#09090B` | `#FAFAFA` | `--bg` |
| Card | `#111215` | `#FFFFFF` | `--surface` |
| Elevated / Input | `#181A1F` | `#F4F4F5` | `--surface-2` |
| Hover / Active | `#20232A` | `#E9EAEE` | `--surface-3` |
| Hairline Border | `#252830` | `#E4E4E7` | `--border` |
| Strong Border | `#343945` | `#C7C9D1` | `--border-strong` |
| Primary Text | `#F4F5F7` | `#09090B` | `--text` |
| Muted Text | `#A1A7B3` | `#52525B` | `--text-muted` |
| Faint Text | `#828A99` | `#63666F` | `--text-faint` |
| Primary Accent | `#10B981` | `#047857` | `--accent` |
| Accent Hover | `#34D399` | `#065F46` | `--accent-hover` |
| On Accent | `#041A12` | `#FFFFFF` | `--accent-contrast` |
| Success | `#34D399` | `#047857` | `--success` |
| Warning | `#F59E0B` | `#B45309` | `--warning` |
| Danger | `#F87171` | `#B91C1C` | `--danger` |

## 3. Typography (Self-hosted via `@fontsource`, served at `/fonts/*.woff2`)
- **UI & Headings:** `IBM Plex Sans` (weights 400, 500, 600, 700)
- **Currency, Dates & Telemetry:** `IBM Plex Mono` (weights 400, 500, 600, 700) with `font-variant-numeric: tabular-nums`
- **Scale:** Display/Hero `32px/38px` (`-0.03em`), KPI `22px/28px` (`-0.02em`), Page Title `18px/24px`, Section `15px/22px`, Body `14px/20px`, Label/Overline `11px/16px` (`0.06em` uppercase).

## 4. Layout & Navigation
- **Desktop Sidebar (`232px`):** Flat labeled sections — **Overview** (Dashboard), **Money** (Spending, Budgeting, Savings, Reports), **System** (Categories, Workspace, dynamic Admin for `super_admin`). No accordions. Emerald left-accent bar on active item.
- **Sticky Topbar:** Crisp frosted translucent surface (`backdrop-filter: blur(10px)`), page title left, primary CTA + theme toggle + logout right.
- **Mobile (`<= 1023px`):** Sticky 5-tab bottom nav (`Dashboard`, `Spending`, `Budget`, `Savings`, `More`), safe-area insets, >=44px tap targets, bottom-sheet More menu, quick-add FAB.
- **Dashboard Bento:** Asymmetric 12-column grid merging **This Cycle Total + Budget Pace** into a prominent hero tile (`span 7`) alongside compact stacked/paired KPI tiles (`Today`, `Daily Average`, `Entries`), followed by `AI Coach` / `Members`, paired `By Category` + `Daily Spending` charts, `Savings` summary, and `Latest 5 Spending`.
- **Login:** Split 2-column editorial layout on desktop (left: obsidian/emerald geometric brand panel; right: crisp sign-in form), centered card on mobile.

## 5. Motion (Local GSAP `/vendor/gsap.min.js`, `public/app/js/motion.js`)
- **Entrance:** `power2.out`, `y: 12`, `duration: 0.36s`, `stagger: 0.045s`, `clearProps: 'transform,opacity'` on finish.
- **Dashboard KPI Count-up:** First load only (skipped on SSE refreshes), crisp `power2.out` `0.65s` formatting live IDR integers.
- **Modals / Sheets:** Quick fade + subtle lift (`power2.out`, `0.2s`).
- **Accessibility:** Full `prefers-reduced-motion: reduce` bypass renders final state immediately with zero tween delay.

## 6. Hard Constraints
- Strict Helmet CSP: `scriptSrc`, `styleSrc`, `fontSrc`, `connectSrc` = `'self'`.
- Bump `?v=N` on edited CSS/JS references across all HTML files.
- Leave `src/report/*` print templates untouched by app shell redesign.
