import { expect, test } from 'vitest'
import { describeError, detectLanguage, texts } from './i18n'

test('picks the first supported language of the system', () => {
  expect(detectLanguage(['zh-TW', 'en'])).toBe('zh-TW')
  expect(detectLanguage(['zh-Hant-HK'])).toBe('zh-TW')
  expect(detectLanguage(['fr-FR', 'en-US', 'zh-TW'])).toBe('en')
  expect(detectLanguage(['fr'])).toBe('en')
  expect(detectLanguage([])).toBe('en')
})

test('errors keep the original message where it helps', () => {
  expect(describeError({ code: 'outside', detail: 'x' }, texts['zh-TW'])).toBe(
    '這個路徑在專案資料夾之外。',
  )
  expect(describeError({ code: 'git', detail: 'git: bad' }, texts.en)).toContain('git: bad')
  expect(describeError(new Error('boom'), texts.en)).toContain('boom')
})
