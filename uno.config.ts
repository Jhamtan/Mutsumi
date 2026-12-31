import {
  defineConfig,
  presetAttributify,
  presetIcons,
  presetWind3,
  transformerDirectives
} from 'unocss'

/**
 * UnoCSS configuration for the renderer.
 *
 * Semantic colors resolve to the CSS variables declared in `styles/theme.css`,
 * so a single class set works for both the light and dark schemes. The numeric
 * brand/accent ramps stay available for tinted accents and illustrations.
 * Everything is solid color: no gradients, no translucent glass surfaces.
 */

export default defineConfig({
  presets: [presetAttributify(), presetIcons(), presetWind3()],
  transformers: [transformerDirectives()],
  theme: {
    colors: {
      canvas: 'var(--mt-canvas)',
      sidebar: 'var(--mt-canvas-deep)',
      surface: {
        DEFAULT: 'var(--mt-surface)',
        muted: 'var(--mt-surface-muted)',
        sunken: 'var(--mt-surface-sunken)'
      },
      line: {
        DEFAULT: 'var(--mt-line)',
        strong: 'var(--mt-line-strong)',
        control: 'var(--mt-line-control)'
      },
      ink: {
        DEFAULT: 'var(--mt-ink)',
        muted: 'var(--mt-ink-muted)',
        soft: 'var(--mt-ink-soft)'
      },
      brand: {
        50: '#F1FAF5',
        100: '#DDF2E7',
        200: '#C1E7D5',
        300: '#97D7B9',
        400: '#64C198',
        500: '#3FA87C',
        600: '#2E8F66',
        700: '#256E4E',
        800: '#1F573E',
        DEFAULT: 'var(--mt-brand)',
        hover: 'var(--mt-brand-hover)',
        ink: 'var(--mt-brand-ink)',
        tint: 'var(--mt-brand-tint)',
        'tint-strong': 'var(--mt-brand-tint-strong)',
        line: 'var(--mt-brand-line)'
      },
      accent: {
        50: '#F0F8FE',
        100: '#DFEEFB',
        200: '#C2E0F8',
        300: '#97C9F1',
        400: '#66AEE4',
        500: '#3F93D1',
        600: '#2F7FB8',
        700: '#27699A',
        800: '#24567C',
        DEFAULT: 'var(--mt-accent)',
        hover: 'var(--mt-accent-hover)',
        ink: 'var(--mt-accent-ink)',
        tint: 'var(--mt-accent-tint)',
        'tint-strong': 'var(--mt-accent-tint-strong)',
        line: 'var(--mt-accent-line)'
      },
      'primary-action': {
        DEFAULT: 'var(--mt-primary-action)',
        hover: 'var(--mt-primary-action-hover)',
        ink: 'var(--mt-primary-action-ink)'
      },
      'nav-active': {
        DEFAULT: 'var(--mt-nav-active-bg)',
        ink: 'var(--mt-nav-active-ink)'
      },
      danger: {
        DEFAULT: 'var(--mt-danger)',
        ink: 'var(--mt-danger-ink)',
        tint: 'var(--mt-danger-tint)',
        line: 'var(--mt-danger-line)'
      },
      warning: {
        DEFAULT: 'var(--mt-warning)',
        ink: 'var(--mt-warning-ink)',
        tint: 'var(--mt-warning-tint)',
        line: 'var(--mt-warning-line)'
      },
      success: {
        DEFAULT: 'var(--mt-success)',
        ink: 'var(--mt-success-ink)',
        tint: 'var(--mt-success-tint)'
      },
      info: {
        DEFAULT: 'var(--mt-info)',
        ink: 'var(--mt-info-ink)',
        tint: 'var(--mt-info-tint)'
      },
      // Shared control-state language (hover / active / selected / disabled).
      'hover-bg': 'var(--mt-hover-bg)',
      'active-bg': 'var(--mt-active-bg)',
      selected: {
        bg: 'var(--mt-selected-bg)',
        ink: 'var(--mt-selected-ink)',
        line: 'var(--mt-selected-line)'
      },
      disabled: {
        bg: 'var(--mt-disabled-bg)',
        ink: 'var(--mt-disabled-ink)',
        line: 'var(--mt-disabled-line)'
      },
      'nav-hover-bg': 'var(--mt-nav-hover-bg)'
    },
    fontFamily: {
      sans: '"Inter", "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif'
    },
    boxShadow: {
      panel: 'var(--mt-shadow-panel)',
      raised: 'var(--mt-shadow-raised)'
    }
  },
  shortcuts: {
    // Base surfaces -------------------------------------------------------
    'app-page': 'relative h-full w-full overflow-y-auto bg-canvas text-ink',
    // Flat-first: cards separate by hairline borders, not shadows.
    'app-surface': 'border border-solid border-line bg-surface',
    'brand-symbol':
      'inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] bg-brand-tint text-brand-ink',

    // Controls ------------------------------------------------------------
    'locale-button':
      'inline-flex h-9 items-center justify-center gap-2 rounded-full border border-solid border-line bg-surface px-3.5 text-xs font-semibold text-ink-muted cursor-pointer transition-colors hover:border-accent-line hover:bg-hover-bg hover:text-accent-ink disabled:cursor-not-allowed disabled:border-disabled-line disabled:bg-disabled-bg disabled:text-disabled-ink',
    'btn-primary-colors': 'bg-primary-action text-primary-action-ink hover:bg-primary-action-hover',
    'btn-primary':
      'btn-primary-colors inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-[10px] border-none px-5 text-sm font-semibold cursor-pointer transition-colors active:translate-y-px disabled:cursor-not-allowed disabled:bg-disabled-bg disabled:text-disabled-ink',
    'btn-secondary':
      'inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-[10px] border border-solid border-line-control bg-surface px-5 text-sm font-semibold text-ink-muted cursor-pointer transition-colors hover:border-accent-line hover:bg-hover-bg hover:text-accent-ink disabled:cursor-not-allowed disabled:border-disabled-line disabled:bg-disabled-bg disabled:text-disabled-ink',
    'btn-danger':
      'inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-[10px] border border-solid border-danger-line bg-danger-tint px-5 text-sm font-semibold text-danger-ink cursor-pointer transition-colors hover:border-danger disabled:cursor-not-allowed disabled:border-disabled-line disabled:bg-disabled-bg disabled:text-disabled-ink',
    'btn-icon':
      'relative inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full border-none bg-transparent p-0 text-ink-muted transition-colors hover:bg-accent-tint hover:text-accent-ink disabled:cursor-not-allowed disabled:bg-disabled-bg disabled:text-disabled-ink',
    // Origin tags: green = local file, blue = online source.
    'tag-local':
      'shrink-0 rounded-full bg-brand-tint px-2 py-0.5 text-[11px] font-semibold text-brand-ink',
    'tag-bilibili':
      'shrink-0 rounded-full bg-accent-tint px-2 py-0.5 text-[11px] font-semibold text-accent-ink',
    'list-row':
      'flex min-w-0 items-center gap-3 border-0 border-b border-solid border-line px-4 py-3 last:border-b-0 hover:bg-hover-bg',
    'text-link':
      'inline-flex items-center gap-1.5 font-semibold text-accent-ink no-underline underline-offset-4 hover:underline',
    eyebrow: 'text-[11px] font-semibold tracking-[0.16em] uppercase text-brand-ink',
    'back-link':
      'inline-flex items-center gap-1.5 border-none bg-transparent p-0 text-[13px] text-ink-muted cursor-pointer transition-colors hover:text-brand-ink',

    // Page scaffolding ----------------------------------------------------
    'page-container': 'relative mx-auto w-full max-w-[1440px] px-6 pb-8 pt-7 lg:px-10 2xl:px-12',
    'page-head': 'mb-7 flex flex-wrap items-end justify-between gap-5',
    'page-head-title': 'mt-1.5 text-[26px] font-semibold tracking-[-0.03em] text-ink',
    'page-subtitle': 'mt-1.5 text-[13px] text-ink-muted',
    'card-grid': 'grid gap-5',
    'panel-empty':
      'flex min-h-[280px] flex-col items-center justify-center rounded-2xl border border-dashed border-line bg-surface text-center',
    'panel-empty-icon':
      'mb-3 inline-flex h-12 w-12 items-center justify-center rounded-xl bg-brand-tint text-brand-ink text-[22px]',
    'panel-empty-title': 'text-base font-semibold text-ink',
    'panel-empty-hint': 'mt-1.5 text-xs text-ink-soft',

    // Settings rows (grouped list, FlClash-style) -------------------------
    'setting-group': 'mb-7',
    'setting-group-title': 'mb-2.5 px-1.5 text-[12px] font-semibold text-ink-soft',
    'setting-list': 'overflow-hidden border border-b border-solid border-line bg-surface',
    'setting-row':
      'flex min-w-0 items-center gap-3.5 border-b border-solid border-line px-4 py-3.5 last:border-b-0 sm:px-5',
    'setting-icon':
      'inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-brand-tint text-brand-ink text-[15px]',
    'setting-title': 'text-sm font-medium text-ink',
    'setting-desc': 'mt-0.5 text-xs leading-relaxed text-ink-muted',
    'setting-value': 'shrink-0 text-[13px] font-medium text-ink-muted'
  }
})
