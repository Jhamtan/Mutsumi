/**
 * i18n store: assembles the per-feature translation modules and exposes the active locale.
 *
 * Feature modules keep their own copy so a change to one area does not touch a 900-line
 * dictionary. Messages are static objects, not reactive state, which keeps `t` a plain
 * lookup and lets callers hold a function reference instead of a locale-bound string.
 */
import { authMessages } from './auth'
import { diaryMessages } from './diary'
import { notebookMessages } from './notebook'
import { photoWallMessages } from './photo-wall'
import { settingsMessages } from './settings'
import { shellMessages } from './shell'
import { tripMessages } from './trip'

type Locale = 'zh' | 'en'

function messagesFor(locale: Locale) {
  return {
    ...shellMessages[locale],
    ...authMessages[locale],
    ...notebookMessages[locale],
    diary: diaryMessages[locale],
    trip: tripMessages[locale],
    photowall: photoWallMessages[locale],
    settings: settingsMessages[locale]
  }
}

const messages = { zh: messagesFor('zh'), en: messagesFor('en') }

/** Exposes the active language and its translated messages. */
export const useI18nStore = defineStore('i18n', () => {
  const locale = ref<Locale>('zh')
  const t = computed(() => messages[locale.value])

  const toggleLocale = () => {
    locale.value = locale.value === 'zh' ? 'en' : 'zh'
  }

  return { locale, t, toggleLocale }
})
