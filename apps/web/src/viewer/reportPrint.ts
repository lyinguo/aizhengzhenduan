/** Use a normal application route; authentication remains in the API client. */
export function reportPrintUrl(id: string, language?: string): string {
  return `/report-print/${encodeURIComponent(id)}?language=${language === 'en' || language === 'zh' ? language : 'original'}`
}

export function printReportFrame(frame: HTMLIFrameElement | null): void {
  if (!frame?.contentWindow || frame.contentDocument?.readyState !== 'complete') throw new Error('报告打印内容尚未加载完成')
  frame.contentWindow.focus()
  frame.contentWindow.print()
}
