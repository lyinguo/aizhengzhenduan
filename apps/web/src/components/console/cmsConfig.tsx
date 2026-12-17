/** 门户内容管理各子页签的列表列与表单字段配置。 */
import { Badge } from '../ui'
import type { CrudField, CrudRow, SelectOption } from './CrudSection'
import type { DataColumn } from './DataTable'
import type {
  AnnotationCategoryRow,
  AvailableSlide,
  CancerTypeRow,
  DemoSlideRow,
  OrganRow,
  PortalRaw,
  PortalSectionRow,
  PortalStatRow,
  PortalStepRow,
  ShowcaseModelRow,
} from './types'
import { formatCount, shortId } from './utils'
// localized-interface-v1
import { t, useI18n } from "../../lib/i18n"


export interface CmsContext {
  organs: OrganRow[]
  slides: AvailableSlide[]
  kinds: { kind: string; label: string }[]
}

export interface CrudTabConfig<T extends CrudRow> {
  title: string
  description: string
  endpoint: string
  rows: T[]
  columns: DataColumn<T>[]
  fields: CrudField[]
  hasVisible?: boolean
  visibilityLabel?: string
  rowLabel: (row: T) => string
}

function organName(ctx: CmsContext, organId: string | null): string {
  if (!organId) return '未指定'
  const organ = ctx.organs.find((item) => item.id === organId)
  return organ ? `${organ.name_zh}（${organ.code}）` : shortId(organId)
}

function slideName(ctx: CmsContext, slideId: string): string {
  const slide = ctx.slides.find((item) => item.id === slideId)
  return slide ? slide.name : shortId(slideId)
}

function kindLabel(ctx: CmsContext, kind: string): string {
  return ctx.kinds.find((item) => item.kind === kind)?.label ?? kind
}

function organOptions(ctx: CmsContext): SelectOption[] {
  return ctx.organs.map((organ) => ({ value: organ.id, label: `${organ.name_zh}（${organ.code}）` }))
}

function organCodeOptions(ctx: CmsContext): SelectOption[] {
  return ctx.organs.map((organ) => ({ value: organ.code, label: `${organ.code} · ${organ.name_zh}` }))
}

function slideOptions(ctx: CmsContext): SelectOption[] {
  return ctx.slides.map((slide) => ({
    value: slide.id,
    label: slide.state === 'ready' ? slide.name : `${slide.name}（${slide.state}）`,
  }))
}

function kindOptions(ctx: CmsContext): SelectOption[] {
  return ctx.kinds.map((item) => ({ value: item.kind, label: `${item.label}（${item.kind}）` }))
}

export function sectionsTab(raw: PortalRaw): CrudTabConfig<PortalSectionRow> {
  // Keep the saved text verbatim in management, including English names and technical codes.
  return {
    title: '区块',
    description: '首页仅使用数据概况和标注统计的栏目文字。其他区块为旧版配置。',
    endpoint: '/admin/portal/sections',
    rows: raw.sections,
    hasVisible: true,
    rowLabel: (row) => `${row.title}（${row.key}）`,
    columns: [
      {
        key: 'key',
        label: '标识',
        className: 'w-32',
        render: (row) => <span className="font-mono text-xs text-ink">{row.key}</span>,
      },
      {
        key: 'title',
        label: '标题',
        render: (row) => (
          <div>
            <p className="font-medium text-ink">{row.title}</p>
            {t(row.subtitle ? <p className="mt-0.5 text-xs leading-relaxed text-ink-400">{row.subtitle}</p> : null)}
          </div>
        ),
      },
      {
        key: 'cta',
        label: '按钮',
        className: 'w-44',
        render: (row) =>
          row.cta_label ? (
            <div className="text-xs">
              <p className="text-ink">{row.cta_label}</p>
              <p className="font-mono text-ink-400">{row.cta_href || '—'}</p>
            </div>
          ) : (
            <span className="text-xs text-ink-300">—</span>
          ),
      },
    ],
    fields: [
      {
        name: 'key',
        label: '区块标识',
        type: 'text',
        required: true,
        maxLength: 64,
        createOnly: true,
        hint: '新建标识不会自动增加首页栏目',
      },
      { name: 'title', label: '标题', type: 'text', required: true, maxLength: 255 },
      { name: 'subtitle', label: '副标题', type: 'text', maxLength: 512 },
      { name: 'body', label: '正文', type: 'textarea' },
      { name: 'cta_label', label: '按钮文案', type: 'text', maxLength: 64 },
      { name: 'cta_href', label: '按钮链接', type: 'text', maxLength: 255, placeholder: '#workspace 或 /console' },
      { name: 'order_index', label: '排序', type: 'number', min: 0 },
      { name: 'visible', label: '在门户显示', type: 'boolean' },
      { name: 'config_json', label: '扩展配置（JSON）', type: 'json', hint: '默认 {}，供区块自定义渲染参数' },
    ],
  }
}

export function statsTab(raw: PortalRaw): CrudTabConfig<PortalStatRow> {
  return {
    title: '统计卡',
    description: '旧版统计卡，当前首页不展示。',
    endpoint: '/admin/portal/stats',
    rows: raw.stats,
    hasVisible: true,
    rowLabel: (row) => row.label,
    columns: [
      {
        key: 'label',
        label: '标签',
        render: (row) => <span className="font-medium text-ink">{row.label}</span>,
      },
      {
        key: 'value',
        label: '数值',
        className: 'w-40',
        render: (row) => (
          <span className="tabular-nums text-ink">
            {row.value}
            {t(row.unit ? <span className="ml-1 text-xs text-ink-400">{row.unit}</span> : null)}
          </span>
        ),
      },
      {
        key: 'note',
        label: '备注',
        render: (row) => <span className="text-xs text-ink-400">{row.note || '—'}</span>,
      },
    ],
    fields: [
      { name: 'label', label: '标签', type: 'text', required: true, maxLength: 128 },
      { name: 'value', label: '数值', type: 'text', required: true, maxLength: 64 },
      { name: 'unit', label: '单位', type: 'text', maxLength: 32 },
      { name: 'note', label: '备注', type: 'text', maxLength: 255 },
      { name: 'order_index', label: '排序', type: 'number', min: 0 },
      { name: 'visible', label: '在门户显示', type: 'boolean' },
    ],
  }
}

export function organsTab(raw: PortalRaw): CrudTabConfig<OrganRow> {
  return {
    title: '器官',
    description: '先添加器官，再在下方添加对应癌种。',
    endpoint: '/admin/portal/organs',
    rows: raw.organs,
    hasVisible: true,
    rowLabel: (row) => `${row.name_zh}（${row.code}）`,
    columns: [
      {
        key: 'code',
        label: '代码',
        className: 'w-32',
        render: (row) => <span className="font-mono text-xs text-ink">{row.code}</span>,
      },
      {
        key: 'name',
        label: '名称',
        render: (row) => (
          <div>
            <p className="font-medium text-ink">{t(row.name_zh)}</p>
            <p className="text-xs text-ink-400">{row.name_en}</p>
          </div>
        ),
      },
      {
        key: 'description',
        label: '描述',
        render: (row) => <span className="text-xs text-ink-400">{row.description || '—'}</span>,
      },
    ],
    fields: [
      { name: 'code', label: '器官代码', type: 'text', required: true, maxLength: 32, createOnly: true },
      { name: 'name_zh', label: '中文名称', type: 'text', required: true, maxLength: 64 },
      { name: 'name_en', label: '英文名称', type: 'text', required: true, maxLength: 64 },
      { name: 'description', label: '描述', type: 'text', maxLength: 255 },
      { name: 'order_index', label: '排序', type: 'number', min: 0 },
      { name: 'visible', label: '在门户显示', type: 'boolean' },
    ],
  }
}

export function cancerTypesTab(raw: PortalRaw, ctx: CmsContext): CrudTabConfig<CancerTypeRow> {
  return {
    title: '癌种',
    description: '癌种必须归属某个器官；所属器官在创建后不可修改。',
    endpoint: '/admin/portal/cancer-types',
    rows: raw.cancer_types,
    rowLabel: (row) => `${row.name_zh}（${row.code}）`,
    columns: [
      {
        key: 'organ',
        label: '所属器官',
        render: (row) => <span className="text-ink">{t(organName(ctx, row.organ_id))}</span>,
      },
      {
        key: 'code',
        label: '代码',
        className: 'w-28',
        render: (row) => <span className="font-mono text-xs text-ink">{row.code}</span>,
      },
      {
        key: 'name',
        label: '名称',
        render: (row) => (
          <div>
            <p className="font-medium text-ink">{t(row.name_zh)}</p>
            {t(row.name_en ? <p className="text-xs text-ink-400">{row.name_en}</p> : null)}
          </div>
        ),
      },
      {
        key: 'cohort',
        label: '队列',
        render: (row) => (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-mono text-xs text-ink-400">{row.cohort || '—'}</span>
            {t(row.is_private ? <Badge tone="coral">{t("私有")}</Badge> : null)}
          </div>
        ),
      },
    ],
    fields: [
      {
        name: 'organ_id',
        label: '所属器官',
        type: 'select',
        required: true,
        createOnly: true,
        options: organOptions(ctx),
      },
      { name: 'code', label: '癌种代码', type: 'text', required: true, maxLength: 32 },
      { name: 'name_zh', label: '中文名称', type: 'text', required: true, maxLength: 128 },
      { name: 'name_en', label: '英文名称', type: 'text', maxLength: 128 },
      { name: 'cohort', label: '队列 / 项目', type: 'text', maxLength: 64 },
      { name: 'is_private', label: '私有项目', type: 'boolean' },
      { name: 'order_index', label: '排序', type: 'number', min: 0 },
    ],
  }
}

export function annotationCategoriesTab(raw: PortalRaw, ctx: CmsContext): CrudTabConfig<AnnotationCategoryRow> {
  return {
    title: '标注类别',
    description: '标注形态类别字典，可按器官归属并设置展示颜色。',
    endpoint: '/admin/portal/annotation-categories',
    rows: raw.annotation_categories,
    rowLabel: (row) => row.name,
    columns: [
      {
        key: 'name',
        label: '名称',
        render: (row) => (
          <div>
            <p className="font-medium text-ink">{row.name}</p>
            {t(row.name_en ? <p className="text-xs text-ink-400">{row.name_en}</p> : null)}
          </div>
        ),
      },
      {
        key: 'organ',
        label: '器官',
        render: (row) => <span className="text-xs text-ink-400">{t(organName(ctx, row.organ_id))}</span>,
      },
      {
        key: 'instances',
        label: '实例数',
        className: 'w-28 text-right',
        render: (row) => <span className="tabular-nums text-ink">{t(formatCount(row.instances))}</span>,
      },
      {
        key: 'color',
        label: '颜色',
        className: 'w-32',
        render: (row) =>
          row.color ? (
            <span className="inline-flex items-center gap-1.5">
              <span className="h-3 w-3 rounded-full border border-sand-300" style={{ backgroundColor: row.color }} />
              <span className="font-mono text-xs text-ink-400">{row.color}</span>
            </span>
          ) : (
            <span className="text-xs text-ink-300">—</span>
          ),
      },
    ],
    fields: [
      { name: 'organ_id', label: '所属器官', type: 'select', options: organOptions(ctx), hint: '可不指定，表示通用类别' },
      { name: 'name', label: '中文名称', type: 'text', required: true, maxLength: 64 },
      { name: 'name_en', label: '英文名称', type: 'text', maxLength: 64 },
      { name: 'instances', label: '实例数', type: 'number', min: 0 },
      { name: 'color', label: '颜色', type: 'text', maxLength: 16, placeholder: '#1D4ED8' },
      { name: 'order_index', label: '排序', type: 'number', min: 0 },
    ],
  }
}

export function showcaseModelsTab(raw: PortalRaw, ctx: CmsContext): CrudTabConfig<ShowcaseModelRow> {
  return {
    title: '模型展示',
    description: '维护阅片器的模型说明。首页五个模型入口固定，版本请在模型上架中管理。',
    endpoint: '/admin/portal/showcase-models',
    rows: raw.showcase_models,
    hasVisible: true,
    rowLabel: (row) => `${row.title}（${row.key}）`,
    columns: [
      {
        key: 'key',
        label: '标识',
        className: 'w-28',
        render: (row) => <span className="font-mono text-xs text-ink">{row.key}</span>,
      },
      {
        key: 'title',
        label: '标题',
        render: (row) => (
          <div>
            <p className="font-medium text-ink">{row.title}</p>
            {t(row.subtitle ? <p className="font-mono text-xs text-ink-400">{row.subtitle}</p> : null)}
          </div>
        ),
      },
      {
        key: 'kind',
        label: '任务类型',
        className: 'w-44',
        render: (row) => <Badge tone="pine">{t(kindLabel(ctx, row.kind))}</Badge>,
      },
      {
        key: 'badge',
        label: '徽标',
        render: (row) => <span className="text-xs uppercase tracking-wide text-ink-400">{row.badge || '—'}</span>,
      },
    ],
    fields: [
      { name: 'key', label: '模型标识', type: 'text', required: true, maxLength: 64, createOnly: true },
      { name: 'title', label: '标题', type: 'text', required: true, maxLength: 128 },
      { name: 'subtitle', label: '副标题', type: 'text', maxLength: 255, placeholder: '如 tissue_mask@1.0.0' },
      { name: 'badge', label: '徽标', type: 'text', maxLength: 64 },
      { name: 'description', label: '描述', type: 'textarea' },
      {
        name: 'kind',
        label: '任务类型',
        type: 'select',
        required: true,
        options: kindOptions(ctx),
        hint: '仅关联任务类型，不会更换权重或公开结果',
      },
      {
        name: 'legend_json',
        label: '图例（JSON 数组）',
        type: 'json',
        defaultValue: [],
        hint: '默认 []，如 [{"label":"肿瘤","color":"#D64550"}]',
      },
      { name: 'order_index', label: '排序', type: 'number', min: 0 },
      { name: 'visible', label: '在门户显示', type: 'boolean' },
    ],
  }
}

export function demoSlidesTab(raw: PortalRaw, ctx: CmsContext): CrudTabConfig<DemoSlideRow> {
  return {
    title: '演示切片',
    description: '登记为候选不会自动公开。隐藏或移除当前公开的切片会影响门户演示。',
    endpoint: '/admin/portal/demo-slides',
    rows: raw.demo_slides,
    visibilityLabel: '允许用于演示',
    hasVisible: true,
    rowLabel: (row) => row.title,
    columns: [
      {
        key: 'title',
        label: '标题',
        render: (row) => (
          <div>
            <p className="font-medium text-ink">{row.title}</p>
            {t(row.description ? <p className="mt-0.5 text-xs leading-relaxed text-ink-400">{row.description}</p> : null)}
          </div>
        ),
      },
      {
        key: 'slide',
        label: '切片',
        render: (row) => (
          <div>
            <p className="text-xs text-ink">{slideName(ctx, row.slide_id)}</p>
            <p className="font-mono text-[11px] text-ink-300">{shortId(row.slide_id)}</p>
          </div>
        ),
      },
      {
        key: 'organ',
        label: '器官代码',
        className: 'w-28',
        render: (row) => <span className="font-mono text-xs text-ink-400">{row.organ_code || '—'}</span>,
      },
    ],
    fields: [
      {
        name: 'slide_id',
        label: '关联切片',
        type: 'select',
        required: true,
        createOnly: true,
        options: slideOptions(ctx),
        hint: '仅列出切片库中的切片；创建后不可更换',
      },
      { name: 'title', label: '标题', type: 'text', required: true, maxLength: 128 },
      { name: 'description', label: '描述', type: 'textarea', maxLength: 512 },
      { name: 'organ_code', label: '器官代码', type: 'select', options: organCodeOptions(ctx) },
      { name: 'order_index', label: '排序', type: 'number', min: 0 },
      { name: 'visible', label: '允许用于演示', type: 'boolean' },
    ],
  }
}

export function stepsTab(raw: PortalRaw): CrudTabConfig<PortalStepRow> {
  return {
    title: '流程步骤',
    description: '旧版流程步骤，当前首页不展示。',
    endpoint: '/admin/portal/steps',
    rows: raw.steps,
    hasVisible: true,
    rowLabel: (row) => `${row.step_no} ${row.title}`,
    columns: [
      {
        key: 'no',
        label: '序号',
        className: 'w-20',
        render: (row) => <span className="font-mono text-xs text-ink">{row.step_no}</span>,
      },
      {
        key: 'title',
        label: '标题',
        render: (row) => <span className="font-medium text-ink">{row.title}</span>,
      },
      {
        key: 'description',
        label: '描述',
        render: (row) => <span className="text-xs leading-relaxed text-ink-400">{row.description || '—'}</span>,
      },
    ],
    fields: [
      { name: 'step_no', label: '步骤序号', type: 'text', required: true, maxLength: 8, placeholder: '01' },
      { name: 'title', label: '标题', type: 'text', required: true, maxLength: 128 },
      { name: 'description', label: '描述', type: 'textarea', maxLength: 512 },
      { name: 'order_index', label: '排序', type: 'number', min: 0 },
      { name: 'visible', label: '在门户显示', type: 'boolean' },
    ],
  }
}
