# 07 — Template Audit: All 17 Expected Templates vs 3 Implemented (`P1-05`)

## 1. Executive Template Findings

- **Expected Scope (Master PRD / Historical `006_v6_seeds_and_bootstrap.sql` / Audit Test `tests/v6-audit-verification.test.mjs`):** 17 distinct portfolio templates across free, creator, and pro tiers.
- **Actual Current Repository Codebase (`lib/design-tokens.ts:37,95-146` & `components/bio/template-renderers.tsx:175-187`):** Only **3 active templates** exist in runtime code (`sunday-studio`, `tokyo-cyber`, `brutalist-raw`). `legacyIds` in `lib/design-tokens.ts:136-141` silently maps 7 legacy template IDs onto either `tokyo-cyber` or `brutalist-raw`, and `resolveBioTemplate` falls back to `sunday-studio` for any other string!
- **Actual Live Supabase `public.bio_templates` Table (`ainjrwbmsndsypbblqqo`, verified via `supabase_mcp`):**
  - Contains **8 rows**, of which only **3 have `is_active = true`** (`sunday-studio`, `tokyo-cyber`, `brutalist-raw` — rewritten by migration `20261123182511_curated_creator_templates`), and **5 have `is_active = false`** (`coastline`, `form-function`, `soft-focus`, `field-notes`, `studio-hours`) with no preview images (`preview_image_url: null`).
  - Note semantic clash in `design-tokens.ts`: ID `tokyo-cyber` was renamed `"Night Signal"` (Music & motion) and ID `brutalist-raw` was renamed `"Sticker Club"` (Art & illustration).
- **Are the 3 Implemented Templates Genuinely Distinct Designs?**
  - **Yes — structurally distinct hero layouts (`template-renderers.tsx:130-173` + `template-renderers.module.css`):**
    1. `sunday-studio` (`styles.sunday`): Asymmetric 2-column split cover (left copy/details, right portrait artwork), Playfair Display serif headings, paper palette `#F8F5EE` / forest `#265542`, rounded avatar (`50%`).
    2. `tokyo-cyber` ("Night Signal", `styles.night`): Full-width dark stage-poster masthead above widescreen hero artwork, Manrope display type, `#121221` / electric lime `#CBF765`, `8px` avatar radius.
    3. `brutalist-raw` ("Sticker Club", `styles.sticker`): Centered title above collage-framed artwork & stacked bio block, warm butter `#FFF3CB` / raspberry `#952B59`, squircle (`28%`) avatar & pill-card radius `16px`.
  - However, **all 3 share the identical `<main>` body section renderer** (`PortfolioSite` in `components/bio/portfolio-site.tsx`) only differing in hero layout and CSS custom properties (`--bio-bg`, `--bio-ink`, `--bio-surface`, `--bio-accent`, `--bio-button`).

---

## 2. Complete 17-Template Audit Matrix (§7.6)

*(Sources cross-checked: `lib/design-tokens.ts:95-146`, `components/bio/template-renderers.tsx:175-187`, `supabase/migrations/006_v6_seeds_and_bootstrap.sql`, live `public.bio_templates` query on `ainjrwbmsndsypbblqqo`, and live browser checks on `http://localhost:3100/templates/[templateId]`.)*

| # | Expected / Legacy Template ID | Display Name (Code vs DB vs `006`) | Codebase (`design-tokens.ts` & Renderer) | Live DB (`bio_templates`) | Browser Preview Check (`:3100`) | Design Distinction | Production Readiness Status |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| 1 | `sunday-studio` | Sunday Studio | Active (`SundayStudioRenderer`, default fallback) | `is_active = true`, `is_premium = false` | **Verified** (`200`, `0` errs, `overflowX: false` at `1282px` & `390px`, img OK) | Editorial split hero | **Implemented & preview-verified** (live user site blocked: 0 published bios) |
| 2 | `tokyo-cyber` | Night Signal (Code/Live DB) vs Tokyo Cyber (`006`) | Active (`NightSignalRenderer`) | `is_active = true`, `is_premium = false` | **Verified** (`200`, `0` errs, `overflowX: false`, img OK) | Stage-poster dark masthead | **Implemented & preview-verified** (ID/name mismatch) |
| 3 | `brutalist-raw` | Sticker Club (Code/Live DB) vs Brutalist Raw (`006`) | Active (`StickerClubRenderer`) | `is_active = true`, `is_premium = false` | **Verified** (`200`, `0` errs, `overflowX: false`, img OK) | Paper collage hero | **Implemented & preview-verified** (ID/name mismatch) |
| 4 | `studio-hours` | Studio Hours | **Removed** -> `legacyIds` maps to `tokyo-cyber` | Present (`is_active = false`, `is_premium = true`, `preview_image_url: null`) | Mapped away / not selectable (`404` on preview URL) | Visual alias fallback | **Decommissioned / Unmapped in Studio** (`P1-05`) |
| 5 | `soft-focus` | Soft Focus | **Removed** -> `legacyIds` maps to `brutalist-raw` | Present (`is_active = false`, `is_premium = true`, `preview_image_url: null`) | Mapped away / `404` on preview URL | Visual alias fallback | **Decommissioned / Unmapped in Studio** (`P1-05`) |
| 6 | `coastline` | Coastline | **Missing from `design-tokens.ts`** (falls back to `sunday-studio`) | Present (`is_active = false`, `preview_image_url: null`) | `404` on preview URL | None (defaults to Sunday Studio) | **Inactive DB Orphan** (`P1-05`) |
| 7 | `form-function` | Form & Function | **Missing** (falls back to `sunday-studio`) | Present (`is_active = false`, `preview_image_url: null`) | `404` on preview URL | None | **Inactive DB Orphan** (`P1-05`) |
| 8 | `field-notes` | Field Notes | **Missing** (falls back to `sunday-studio`) | Present (`is_active = false`, `is_premium = true`, `preview_image_url: null`) | `404` on preview URL | None | **Inactive DB Orphan** (`P1-05`) |
| 9 | `obsidian-noir` | Obsidian Noir | **Removed** -> `legacyIds` maps to `tokyo-cyber` | **Missing** in live DB (exists only in local `006`) | `404` | Alias to Night Signal | **Missing (`P1-05`)** |
| 10 | `sunset-amber` | Sunset Amber | **Removed** -> `legacyIds` maps to `brutalist-raw` | **Missing** in live DB (`006` only) | `404` | Alias to Sticker Club | **Missing (`P1-05`)** |
| 11 | `terracotta-warmth` | Terracotta Warmth | **Removed** -> `legacyIds` maps to `brutalist-raw` | **Missing** in live DB (`006` only) | `404` | Alias to Sticker Club | **Missing (`P1-05`)** |
| 12 | `electric-indigo` | Electric Indigo | **Removed** -> `legacyIds` maps to `tokyo-cyber` | **Missing** in live DB (`006` only) | `404` | Alias to Night Signal | **Missing (`P1-05`)** |
| 13 | `velvet-night` | Velvet Night | **Removed** -> `legacyIds` maps to `tokyo-cyber` | **Missing** in live DB (`006` only) | `404` | Alias to Night Signal | **Missing (`P1-05`)** |
| 14 | Remaining Expected (`006` #14/17) `monograph` / Editorial Serif* | Monograph / Classic Paper (`tests/` + `006`) | **Missing** | **Missing** in live DB | **Live Tested `/templates/monograph` -> `404`** | N/A | **Missing (`P1-05`)** |
| 15 | Remaining Expected #15 (`006` Minimalist) | Monochrome Grid / Ivory Minimal (`006`) | **Missing** | **Missing** | N/A | N/A | **Missing (`P1-05`)** |
| 16 | Remaining Expected #16 (`006` Creator Pro) | Warm Atelier / Slate (`006`) | **Missing** | **Missing** | N/A | N/A | **Missing (`P1-05`)** |
| 17 | Remaining Expected #17 (`006` Creator Pro) | Bold Portfolio / Kinetic (`006`) | **Missing** | **Missing** | N/A | N/A | **Missing (`P1-05`)** |

*Note:* Per `BIO_TEMPLATES` (`design-tokens.ts:95-129`) and `20261123182511_curated_creator_templates`, the product team intentionally consolidated templates down to 3 active curated styles during November updates while docs, tests (`v6-audit-verification.test.mjs`), and historical `006` were not uniformly updated (`P1-05`). Notice also `/templates/[templateId]` preview pages display profile hero + 1 project preview without interactive contact forms (`interactiveForms: 0` live).
