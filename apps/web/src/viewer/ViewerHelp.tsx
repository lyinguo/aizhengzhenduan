import { Modal } from '../components/ui'
import { t, useI18n } from '../lib/i18n'

const shortcuts = [
  ['Space', '播放或暂停当前演示'], ['B', '开启或退出矩形ROI框选'],
  ['Delete / Backspace', '删除选区'], ['Ctrl / ⌘ + Z', '撤销选区操作'],
  ['R / 0', '复位到全片视野'], ['+ / −', '放大或缩小切片'],
  ['Esc', '暂停播放、退出框选、关闭弹窗或退出全屏'],
]
export default function ViewerHelp({ open, onClose }: { open: boolean; onClose: () => void }) {
  useI18n()
  return <Modal open={open} onClose={onClose} title={t('查看器使用指南')} size="lg">
    <div className="space-y-5 text-sm leading-relaxed text-ink-500">
      <p>{t('拖动切片平移，滚轮缩放；点击缩略导航图定位。切换模型或筛选结果会保持当前视野。')}</p>
      <dl className="grid grid-cols-[auto_1fr] gap-x-5 gap-y-3">{shortcuts.map(([key, label]) =>
        <div key={key} className="contents"><dt><kbd className="rounded border border-sand-300 bg-sand-100 px-2 py-1 font-mono">{key}</kbd></dt><dd>{t(label)}</dd></div>)}</dl>
      <p>{t('输入框、下拉选择和弹窗打开时不会触发查看器快捷操作；按钮上的空格保留按钮原生操作。')}</p>
      <p>{t('框选区域可查看局部统计，清除选区后恢复整片统计。')}</p>
      <p>{t('点击分布统计条目可仅显示该类别或亮度段，再次点击或选择显示全部结果恢复；统计分母保持不变。')}</p>
      <p>{t('全屏查看优先使用浏览器原生全屏，不支持时占满当前窗口。滑动对比左侧为原图、右侧为结果。')}</p>
      <p>{t('顶部多模态演示仅切换已保存模型，不自动缩放。连续四步导览需要单独启动，会缩放视野；空格控制最近选择的播放流程，手动操作会停止导览。')}</p>
      <p>{t('可保存当前视图。虚拟染色亮度不是阳性率，研究模型结果需要人工复核。')}</p>
    </div>
  </Modal>
}
