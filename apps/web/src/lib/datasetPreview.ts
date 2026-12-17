import { parseDatasetLabels } from './datasetInput'

const manifestLimit = 8 * 1024 ** 2
const splits = ['train', 'val', 'test']
const splitPath = /^(?:[^/]+\/)?(train|val|test)\/([^/]+)\/[^/]+\.(?:png|jpe?g|tiff?|bmp|webp)$/i
const manifestPath = /^(?:[^/]+\/)?manifest\.json$/

export interface PackagePreview {
  dataType: string
  version?: string
  labels?: string[]
  counts: Map<string, number[]>
  fromManifest: boolean
}

export function previewEntries(kind: string, paths: string[], manifest?: string): PackagePreview {
  const classification = kind === 'tissue_semantic' || kind === 'tumor_heatmap'
  const counts = new Map<string, number[]>()
  function count(split: string, label: string) {
    const index = splits.indexOf(split)
    if (index < 0 || !label) throw Error('请按 train、val、test 和类别名整理样本。')
    const row = counts.get(label) || [0, 0, 0]
    row[index]++
    counts.set(label, row)
  }
  if (manifest !== undefined) {
    const data = JSON.parse(manifest.replace(/^\uFEFF/, ''))
    if (data?.kind !== kind) throw Error('清单中的任务与所选模型不一致，请核对后重新选择。')
    if (!['patch', 'image', 'annotation', 'wsi'].includes(data.data_type))
      throw Error('请检查 manifest.json 中的 data_type。')
    if (!Array.isArray(data.samples) || !data.samples.length || data.samples.length > 5000)
      throw Error('清单应包含 1 至 5000 个样本。')
    if (typeof data.version !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(data.version))
      throw Error('请检查清单中的版本号。')
    if (!Array.isArray(data.classes)) throw Error('请检查清单中的 classes 类别列表。')
    const labels = parseDatasetLabels(JSON.stringify(data.classes)).map(v => String(v.key ?? v))
    if (classification) {
      for (const row of data.samples) {
        if (!labels.includes(row.label)) throw Error('清单中有图片缺少标签或标签未列入 classes。')
        count(row.split, row.label)
      }
      for (const label of labels) if (!counts.has(label)) counts.set(label, [0, 0, 0])
    }
    return { dataType: data.data_type, version: data.version, labels, counts, fromManifest: true }
  }
  if (!classification) return { dataType: 'patch', counts, fromManifest: false }
  for (const path of paths) {
    const parts = splitPath.exec(path)
    if (!parts) throw Error('请按 train、val、test 和类别名整理样本。')
    if (parts[2].trim() !== parts[2]) throw Error('请去掉类别文件夹名称首尾的空格。')
    count(parts[1], parts[2])
  }
  const labels = Array.from(counts.keys()).sort()
  if (!labels.length) throw Error('请选择含有图片的类别文件夹。')
  return { dataType: 'patch', labels, counts, fromManifest: false }
}

// Read directory entries and at most the manifest, never inflate the image collection.
export async function previewPackage(kind: string, files: File[]): Promise<PackagePreview> {
  if (files[0].webkitRelativePath) {
    const paths = files.map(file => file.webkitRelativePath)
    const manifest = files.find(file => manifestPath.test(file.webkitRelativePath))
    if (manifest && manifest.size > manifestLimit) throw Error('manifest.json 不能超过 8 MiB。')
    return previewEntries(kind, paths, await manifest?.text())
  }
  const { ZipReader, BlobReader } = await import('@zip.js/zip.js')
  const reader = new ZipReader(new BlobReader(files[0]), { useWebWorkers: false })
  try {
    const paths: string[] = []
    let manifest: string | undefined
    let size = 0, entries = 0
    for await (const file of reader.getEntriesGenerator()) {
      size += file.uncompressedSize
      if (++entries > 5000 || size > 512 * 1024 ** 2)
        throw Error('每批最多 5000 个文件、512 MiB，请分批上传。')
      if (file.directory) continue
      paths.push(file.filename)
      if (manifestPath.test(file.filename)) {
        if (manifest !== undefined) throw Error('请只保留一份 manifest.json。')
        if (file.uncompressedSize > manifestLimit) throw Error('manifest.json 不能超过 8 MiB。')
        const buffer = new Uint8Array(file.uncompressedSize)
        let offset = 0
        await file.getData(new WritableStream<Uint8Array>({
          write(chunk) {
            buffer.set(chunk, offset)
            offset += chunk.length
          },
        }), { checkSignature: true })
        manifest = new TextDecoder().decode(buffer)
      }
    }
    return previewEntries(kind, paths, manifest)
  } finally {
    await reader.close()
  }
}
