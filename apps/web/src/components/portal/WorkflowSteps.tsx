import { PortalSection, PortalStep } from './types'

interface WorkflowStepsProps {
  section?: PortalSection
  steps: PortalStep[]
  index?: string
}

/** 流程区：01–04 步骤条（细边框账本式分栏）。 */
export function WorkflowSteps({ section, steps, index = '04' }: WorkflowStepsProps) {
  if (!steps.length) return null

  return (
    <section className="border-b border-sand-300/70">
      <div className="lamina-container py-16 lg:py-24">
        <div className="max-w-2xl">
          <p className="font-mono text-xs tracking-[0.2em] text-ink-300">{index}</p>
          <h2 className="mt-3 text-2xl font-semibold tracking-tight text-ink sm:text-3xl">
            {section?.title || '使用流程'}
          </h2>
          {section?.subtitle ? (
            <p className="mt-3 text-sm leading-relaxed text-ink-500 sm:text-base">{section.subtitle}</p>
          ) : null}
        </div>

        <ol className="mt-10 grid gap-px overflow-hidden rounded-2xl border border-sand-300/70 bg-sand-300/70 lg:grid-cols-4">
          {steps.map((step) => (
            <li key={step.no} className="flex flex-col bg-sand-50 p-6">
              <p className="font-mono text-3xl font-semibold tabular-nums text-pine-600">{step.no}</p>
              <h3 className="mt-4 text-base font-semibold text-ink">{step.title}</h3>
              {step.description ? (
                <p className="mt-2 text-sm leading-relaxed text-ink-500">{step.description}</p>
              ) : null}
            </li>
          ))}
        </ol>
      </div>
    </section>
  )
}
