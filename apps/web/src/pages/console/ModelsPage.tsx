/** 模型与训练台：模型注册表 / 训练台 / 推理服务三个页签。 */
import { useState } from 'react'
import { FlaskConical, Package, Server } from 'lucide-react'
import { userStore } from '../../lib/api'
import { SectionTitle, Tabs } from '../../components/ui'
import ModelRegistry from '../../components/console/model-Registry'
import OpenSourceWeights from '../../components/console/model-OpenSourceWeights'
import TrainingBench from '../../components/console/model-TrainingBench'
import Deployments from '../../components/console/model-Deployments'
// localized-interface-v1
import { t, useI18n } from "../../lib/i18n"


type TabKey = 'registry' | 'training' | 'deployments'

export default function ModelsPage() {
  useI18n()
  const [tab, setTab] = useState<TabKey>('registry')
  const isAdmin = Boolean(userStore.get()?.is_superuser)

  return (
    <div className="space-y-6">
      <SectionTitle
        eyebrow="Models"
        title={t("模型与训练台")}
        description={t("注册模型与版本、在训练台提交并观察训练、部署为推理服务并在线试用。")}
      />

      <Tabs
        items={[
          { key: 'registry', label: '模型注册表', icon: <Package className="h-4 w-4" /> },
          { key: 'training', label: '训练台', icon: <FlaskConical className="h-4 w-4" /> },
          { key: 'deployments', label: '推理服务', icon: <Server className="h-4 w-4" /> },
        ]}
        value={tab}
        onChange={(key) => setTab(key as TabKey)}
      />

      {t(tab === 'registry' ? (
        <div className="space-y-6">
          <ModelRegistry isAdmin={isAdmin} />
          <OpenSourceWeights isAdmin={isAdmin} />
        </div>
      ) : null)}
      {t(tab === 'training' ? <TrainingBench onDeployed={() => setTab('deployments')} /> : null)}
      {t(tab === 'deployments' ? <Deployments /> : null)}
    </div>
  )
}
