---
version: 1
slug: "src-app-tsx"
primary_target: "src/App.tsx"
related_targets: []
---

# MyWallet app shell — surface brief

Scope: the whole app (desktop shell + every group screen + mobile). Mode: Operate.
Audience/job: the owner plus family (some older); daily glance at net worth and today's change, bookkeeping, broker/bank sync incl. re-login/OTP, allocation drift. Desktop and mobile equally important.
Constraints: keep red-up/green-down switch, privacy mask, user-selectable theme colour + dark mode, table density pref; no trading language; zh-TW.
Quality bar: Copilot Money, Monarch Money, Apple Stocks/Wallet.
Unresolved: final IA (proposal pending user approval).

## Direction contract

THESIS: The category standard played straight, at the finish of the best personal-finance apps; refuses the incumbent glass-card dashboard and any themed costume.
OWN-WORLD: Copilot Money palette — pure white content area for every theme, the theme tint lives in the sidebar (default 晴藍: sidebar #f1f7fe, active #e3edfc), navy ink #143352 (secondary/tertiary as solid navy tints that pass AA), hairline #dde5ef, bright accent #3a70e3 (Copilot #437cef nudged for AA), orange-red/green trend colours #cc3c1d/#147d50 (bright variants in dark), deep-navy dark mode #0f1726, red/green only for gains/losses; Geist tabular numerals + Noto Sans TC; hairline separators and tinted grouped cards (no shadows); Copilot in-app flat pill buttons (primary: soft accent tint + accent text; cancel: light grey fill; neutral: white + faint border; solid only for the mobile FAB and destructive confirm; no hover lift, 0.97 press); one look for every segmented control (pill, grey hover, dark selected text); smooth motion on everything that expands.
STORY: Open, see net worth and today's change at once, see what needs handling in one to-do list, act from it (re-login, pay, record), drill into holdings without hunting.
FIRST VIEWPORT: 232px sidebar (brand, 記一筆 primary, four groups, sync status); main: 淨資產 at 54px with deltas and a range-tabbed 90-day area chart, composition bar below; right 336px column: 待辦 with the actionable item tinted and its button, then three key stats; holdings table begins above the fold.
FORM: canon (standing exit, safer round 1), seed:67ea631bbd0008de
FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
