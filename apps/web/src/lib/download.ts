/** Blob URLs avoid large data-URL navigation limits and work with delayed rendering. */
export function downloadBlob(blob: Blob, filename: string): void {
  if (!blob.size) throw new Error('导出文件为空')
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000)
}
