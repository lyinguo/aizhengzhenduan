import { modelLabel } from '../../lib/clinicalPresentation'
import { useEffect, useState } from 'react'
import { api } from '../../lib/api'
import { t } from '../../lib/i18n'
import { Button, ErrorNotice, Modal, Spinner } from '../ui'

interface Config {
  directory: string
  root: string
  number?: string | null
  version_id: string
  version: string
  model: string
  checked_at: string | null
  evidence: null | {
    weights_sha256: string
    sample_sha256: string
    output_sha256: string
    shape?: number[]
    instances?: number
    classes?: number
    dependencies: Record<string, string>
  }
}

export function LocalPreset({kind, title, close}: {kind: string, title: string, close: () => void}) {
  const [config, setConfig] = useState<Config>()
  const [directory, setDirectory] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<unknown>()
  const url = '/lifecycle/local-presets/' + encodeURIComponent(kind)
  useEffect(() => {
    let active = true
    api.get<Config>(url).then(result => {
      if (active) { setConfig(result); setDirectory(result.directory) }
    }).catch(e => { if (active) setError(e) })
    return () => { active = false }
  }, [url])

  async function load() {
    if (!config || loading) return
    setError(undefined)
    setLoading(true)
    try {
      const result = await api.post<Config>(url + '/load', { version_id: config.version_id, directory: directory.trim() })
      setConfig(result)
      setDirectory(result.directory)
    } catch (e) { setError(e) }
    finally { setLoading(false) }
  }

  const evidence = config?.evidence
  return <Modal open title={title + ' · ' + t('本地加载')} onClose={() => { if (!loading) close() }}>
    {!config && !error ? <Spinner /> : null}
    {config && <form className="space-y-4 text-sm" onSubmit={e => {e.preventDefault(); void load()}}>
      <p className="break-all">{modelLabel(kind, {...config, preset:true}, t)}</p>
      <label className="block font-medium">{t('模型本地路径')}
        <input required maxLength={512} disabled={loading} value={directory} onChange={e => {setDirectory(e.target.value); setError(undefined)}}
          className="mt-2 block w-full rounded-lg border border-sand-300 p-2.5 font-mono text-sm" />
      </label>
      <p className="text-xs leading-5 text-ink-500">{t('校验本地权重并用测试图试运行，通过后保存路径。模型效果请在独立评估中查看。')}<br/>{t('允许的根目录')} <code>{config.root}</code></p>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" loading={loading} disabled={!directory.trim()}>{loading ? t('正在加载并测试') : t('加载并测试')}</Button>
        <details className="text-xs leading-6 text-ink-500"><summary className="cursor-pointer">{t('所需文件')}</summary>
          <code className="block whitespace-pre-wrap">deploy.sh · test.sh · config.yaml<br/>pretrained/model.pth · test.png (256 × 256)</code>
        </details>
      </div>
      {evidence && config.checked_at && <div className="space-y-1 rounded-xl bg-pine-50 p-3 text-xs leading-5">
        <strong className="text-pine-700">{t('上次加载与推理通过')} · CPU</strong>
        <p>{new Date(config.checked_at).toLocaleString()}</p>
        <p className="break-all font-mono">{config.directory}</p>
        <p>{evidence.shape ? t('输出尺寸') + ' ' + evidence.shape.join(' × ') :
          t('细胞核数量') + ' ' + evidence.instances + ' · ' + t('类别数') + ' ' + evidence.classes}</p>
        <details className="break-all"><summary className="cursor-pointer">{t('校验详情')}</summary>
          {Object.entries(evidence.dependencies).map(([name, version]) => <p key={name}>{name} {version}</p>)}
          <p>{t('权重摘要')} · {evidence.weights_sha256}</p>
          <p>{t('测试图摘要')} · {evidence.sample_sha256}</p>
          <p>{t('输出摘要')} · {evidence.output_sha256}</p>
        </details>
      </div>}
    </form>}
    {error ? <div role="alert" className="mt-3 break-all"><ErrorNotice error={error}/></div> : null}
  </Modal>
}
