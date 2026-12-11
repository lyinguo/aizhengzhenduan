import { ApiError } from '../lib/api'

/** A failed translation must not hide a successfully saved original report. */
export async function loadReportLanguage<T>(load: (language?: string) => Promise<T>, language?: string): Promise<{data: T; originalFallback: boolean}> {
  try {
    return {data: await load(language), originalFallback: false}
  } catch (error) {
    if (!language || !(error instanceof ApiError) || !error.code.startsWith('TRANSLATION_')) throw error
    return {data: await load(), originalFallback: true}
  }
}
