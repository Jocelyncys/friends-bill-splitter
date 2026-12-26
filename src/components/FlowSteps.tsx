import { useTranslation } from 'react-i18next'

const STEPS = [1, 2, 3, 4] as const
export type FlowStep = (typeof STEPS)[number]

/** "Step 2 of 4: Assign" above a single-bill page: receipt → assign → check → pay. */
export function FlowSteps({ step }: { step: FlowStep }) {
  const { t } = useTranslation()
  return (
    <nav className="flow-steps" aria-label={t('flow.label')}>
      <p className="flow-steps__label">{t('flow.step', { step, total: STEPS.length, name: t(`flow.name${step}`) })}</p>
      <div className="flow-steps__bar" aria-hidden="true">
        {STEPS.map(n => (
          <span key={n} data-done={n <= step} />
        ))}
      </div>
    </nav>
  )
}
