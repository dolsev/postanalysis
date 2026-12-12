import { useEffect, useRef, useState } from 'react'
import { motion, useReducedMotion } from 'framer-motion'
import { ChartNoAxesColumn, FileText, Sparkles } from 'lucide-react'
import styles from './analysis-loading.module.css'

const stages = [
  { label: 'Чтение данных', icon: FileText },
  { label: 'Анализ AI', icon: Sparkles },
  { label: 'Сборка графиков', icon: ChartNoAxesColumn },
]

const barHeights = [35, 51, 42, 69, 60, 84, 74]

export default function AnalysisLoading({ onCancel }: { onCancel: () => void }) {
  const [stage, setStage] = useState(0)
  const heading = useRef<HTMLHeadingElement>(null)
  const reduceMotion = useReducedMotion()

  useEffect(() => {
    heading.current?.focus()

    // The analysis endpoint returns one response, so the stages are estimates.
    const analysis = window.setTimeout(() => setStage(1), 1300)
    const charts = window.setTimeout(() => setStage(2), 9500)

    return () => {
      window.clearTimeout(analysis)
      window.clearTimeout(charts)
    }
  }, [])

  return (
    <motion.section
      className={styles.screen}
      aria-labelledby="analysis-heading"
      initial={reduceMotion ? false : { opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: reduceMotion ? 0 : 0.26, ease: 'easeOut' }}
    >
      <div className={styles.panel}>
        <div className={styles.header}>
          <div className={styles.copy}>
            <span className={styles.icon} aria-hidden="true"><Sparkles size={24} /></span>
            <div>
              <h1 id="analysis-heading" ref={heading} tabIndex={-1}>Анализируем отчёт</h1>
              <p>Результат появится здесь автоматически.</p>
            </div>
          </div>
          <button type="button" className={`secondary ${styles.cancel}`} onClick={onCancel}>Отменить</button>
        </div>
        <p id="analysis-progress-caption" className={styles.caption}>Ориентировочный ход анализа</p>
        <div className={styles.progress} role="progressbar" aria-label="Анализ отчёта" aria-describedby="analysis-progress-caption">
          <span />
        </div>
        <ol className={styles.steps} aria-label="Этапы анализа">
          {stages.map(({ label, icon: Icon }, index) => (
            <li className={styles.step} aria-current={index === stage ? 'step' : undefined} key={label}>
              <span className={styles.stepIcon} aria-hidden="true"><Icon size={15} /></span>
              <span>{label}</span>
            </li>
          ))}
        </ol>
      </div>

      <div className={styles.skeleton} aria-hidden="true">
        <div className={styles.hero}>
          <div>
            <div className={`${styles.stub} ${styles.eyebrow}`} />
            <div className={`${styles.stub} ${styles.headline}`} />
            <div className={`${styles.stub} ${styles.lede}`} />
            <div className={`${styles.stub} ${styles.shortLede}`} />
            <div className={`${styles.stub} ${styles.disclosure}`} />
          </div>
          <div className={styles.metrics}>
            {[0, 1].map(metric => (
              <div className={styles.metric} key={metric}>
                <div className={`${styles.stub} ${styles.smallLabel}`} />
                <div className={`${styles.stub} ${styles.metricValue}`} />
              </div>
            ))}
          </div>
        </div>
        <div className={styles.charts}>
          <div className={styles.chart}>
            <div className={`${styles.stub} ${styles.chartTitle}`} />
            <div className={`${styles.stub} ${styles.smallLabel}`} />
            <div className={styles.plot}>
              {barHeights.map(height => <div key={height} style={{ height: `${height}%` }} />)}
            </div>
            <div className={styles.chartFoot}>
              {barHeights.map(height => <div className={styles.stub} key={height} />)}
            </div>
          </div>
          <div className={styles.chart}>
            <div className={`${styles.stub} ${styles.chartTitle}`} />
            <div className={`${styles.stub} ${styles.smallLabel}`} />
            <div className={styles.donutPlot}>
              <div className={styles.donut} />
              <div className={styles.legend}>
                {[0, 1, 2].map(item => (
                  <div key={item}><span /><div className={styles.stub} /></div>
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>
    </motion.section>
  )
}
