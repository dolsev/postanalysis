'use client'

import { useState } from 'react'
import { motion, useReducedMotion } from 'framer-motion'
import { ChartBar, ChartLine, ChartPie, Circle, Donut } from 'lucide-react'
import {
  Bar, BarChart, CartesianGrid, Legend, Line, LineChart, Pie, PieChart,
  ReferenceLine, ResponsiveContainer, Text, Tooltip, XAxis, YAxis, type TextProps,
} from 'recharts'
import { type Chart, format } from '../lib/contracts'

const colors = ['#0055a5', '#2796a3', '#d69a36', '#729bbd', '#436f8f', '#a4c4d9']
const axisTick = { fontSize: 11, fill: '#526b82' }
const plotGrid = '#e4edf5'
const seriesAnimation = { isAnimationActive: 'auto', animationBegin: 0, animationDuration: 560, animationEasing: 'ease-out' } as const
const compact = (value: number) => value.toLocaleString('ru-RU', { notation: 'compact', maximumFractionDigits: 1 })
const shortLabel = (label: string) => label.length > 14 ? label.slice(0, 13) + '…' : label
const quarterLabel = /^(\d{4})-Q([1-4])$/

function timeValue(label: string) {
  const quarter = quarterLabel.exec(label)
  if (quarter) return Date.UTC(Number(quarter[1]), (Number(quarter[2]) - 1) * 3, 1)
  return Date.parse((label.length === 7 ? `${label}-01` : label) + 'T00:00:00Z')
}

function periodLabel(value: unknown, grain: Chart['timeGrain'], short = false) {
  const date = new Date(Number(value))
  if (!Number.isFinite(date.getTime())) return ''
  const iso = date.toISOString().slice(0, 10)
  if (grain === 'quarter') return `${Math.floor(date.getUTCMonth() / 3) + 1} кв. ${iso.slice(0, 4)}`
  if (grain === 'month') return short ? `${iso.slice(5, 7)}.${iso.slice(0, 4)}` : iso.slice(0, 7)
  return short ? `${iso.slice(8)}.${iso.slice(5, 7)}` : iso
}

type LabelTickProps = Pick<TextProps, 'x' | 'y' | 'textAnchor' | 'verticalAnchor'> & {
  payload: { value: unknown }
}

function labelTick(short: (value: unknown) => string, full: (value: unknown) => string) {
  return ({ payload: { value }, ...position }: LabelTickProps) => (
    <g>
      <title>{full(value)}</title>
      <Text {...position} {...axisTick} pointerEvents="bounding-box">{short(value)}</Text>
    </g>
  )
}

const categoryLabel = (value: unknown) => String(value)
const shortCategoryLabel = (value: unknown) => shortLabel(categoryLabel(value))
const categoryTick = labelTick(shortCategoryLabel, categoryLabel)

export default function ReportChart({ chart }: { chart: Chart }) {
  const reduceMotion = useReducedMotion()
  const [roundType, setRoundType] = useState(chart.type)
  const line = chart.type === 'line'
  const round = chart.type === 'pie' || chart.type === 'donut'
  const donut = roundType === 'donut'
  const heading = line ? 'Динамика' : round ? 'Состав итога' : 'Сравнение'
  const ChartIcon = line ? ChartLine : round ? ChartPie : ChartBar
  const ToggleIcon = donut ? Circle : Donut
  const grain = chart.timeGrain ?? (chart.points[0]?.label.length === 7 ? 'month' : 'day')
  const fullPeriodLabel = (value: unknown) => periodLabel(value, grain)
  const shortPeriodLabel = (value: unknown) => periodLabel(value, grain, true)
  const timePoints = line ? chart.points.map(point => ({ ...point, time: timeValue(point.label) })) : []
  const roundPoints = round ? chart.points.map((point, index) => ({ ...point, fill: colors[index % colors.length] })) : []
  const metrics = chart.metrics ?? [chart.unit || 'Значение']
  const pointEvidence = chart.points.some(point => point.basis || point.extra?.some(value => value.basis))
  const tooltip = <Tooltip
    formatter={(value, name) => [format(Number(value)), round || chart.metrics ? String(name) : metrics[0]]}
    labelFormatter={line ? fullPeriodLabel : categoryLabel}
    animationDuration={160}
    cursor={line ? { stroke: '#9ab8d2', strokeDasharray: '4 4' } : { fill: '#0055a50c' }}
    contentStyle={{
      backgroundColor: 'rgba(248, 252, 255, .92)',
      backdropFilter: 'blur(14px)',
      border: '1px solid #d5e4f0',
      borderRadius: 12,
      boxShadow: '0 12px 30px #17334d1a',
      color: '#17334d',
      fontSize: 12,
      maxWidth: 240,
      overflowWrap: 'anywhere',
      padding: '9px 13px',
      whiteSpace: 'normal',
    }}
    labelStyle={{ color: '#17334d', fontWeight: 700 }}
    itemStyle={{ color: '#3e5b72', paddingBlock: 2 }}
  />
  const legend = chart.metrics && <Legend wrapperStyle={{ color: '#526b82', fontSize: 11, paddingTop: 8 }}
    iconSize={8} formatter={name => <span title={name}>{name}</span>} />

  return <motion.section
    className="chart-card"
    aria-label={chart.title}
    initial={reduceMotion ? false : { opacity: 0, y: 10 }}
    animate={{ opacity: 1, y: 0 }}
    transition={{ duration: reduceMotion ? 0 : .28, ease: 'easeOut' }}
  >
    <div className="chart-heading">
      <p className="eyebrow chart-kind"><ChartIcon size={16} aria-hidden="true" />{heading}</p>
      {round && <button type="button" className="text-button chart-mode" onClick={() => setRoundType(donut ? 'pie' : 'donut')}>
        <ToggleIcon size={14} aria-hidden="true" />
        {donut ? 'Показать круг' : 'Показать кольцо'}
      </button>}
    </div>
    <h3 title={chart.title}>{chart.title}</h3>
    <p className="chart-unit" title={chart.unit || undefined}>{chart.unit || 'Значение показателя'}</p>
    <div className="chart-canvas" style={chart.type === 'bar' ? { height: Math.max(240, chart.points.length * 30) } : undefined}>
      <ResponsiveContainer width="100%" height="100%" minWidth={0}>
        {line ? <LineChart data={timePoints} margin={{ top: 16, right: 16, left: 0, bottom: 0 }} accessibilityLayer>
          <CartesianGrid vertical={false} stroke={plotGrid} />
          <XAxis dataKey="time" type="number" scale="time" domain={['dataMin', 'dataMax']}
            tickFormatter={shortPeriodLabel} tick={labelTick(shortPeriodLabel, fullPeriodLabel)}
            tickLine={false} axisLine={false} minTickGap={20} />
          <YAxis width={48} tickFormatter={compact} tick={axisTick} tickLine={false} axisLine={false} />
          {tooltip}
          {legend}
          {metrics.map((metric, index) => <Line key={index} name={metric} type="linear"
            dataKey={index ? 'extra[' + (index - 1) + '].value' : 'value'} stroke={colors[index % colors.length]} strokeWidth={2.5}
            dot={chart.points.length <= 16 && { r: 3, fill: '#fff', strokeWidth: 2 }}
            activeDot={{ r: 5, stroke: '#fff', strokeWidth: 2 }} {...seriesAnimation} />)}
        </LineChart> : round ? <PieChart accessibilityLayer>
          {tooltip}
          <Pie data={roundPoints} dataKey="value" nameKey="label" innerRadius={donut ? 65 : 0} outerRadius={100}
            stroke="#fff" strokeWidth={2} {...seriesAnimation} />
          {donut && <text className="chart-total" x="50%" y="50%" textAnchor="middle" dominantBaseline="middle"
            fill="#17334d" fontSize="24" fontWeight="700" pointerEvents="none">
            {compact(chart.denominator ?? chart.points.reduce((sum, point) => sum + point.value, 0))}
          </text>}
        </PieChart> : <BarChart data={chart.points} layout="vertical" margin={{ top: 8, right: 16, left: 0, bottom: 0 }} accessibilityLayer>
          <CartesianGrid horizontal={false} stroke={plotGrid} />
          <XAxis type="number" tickFormatter={compact} tick={axisTick} tickLine={false} axisLine={false} />
          <YAxis type="category" dataKey="label" width={90} tickFormatter={shortCategoryLabel}
            tick={categoryTick} tickLine={false} axisLine={false} />
          <ReferenceLine x={0} stroke="#cbdceb" />
          {tooltip}
          {legend}
          {metrics.map((metric, index) => <Bar key={index} name={metric} dataKey={index ? 'extra[' + (index - 1) + '].value' : 'value'}
            fill={colors[index % colors.length]} maxBarSize={24} radius={[0, 5, 5, 0]} {...seriesAnimation} />)}
        </BarChart>}
      </ResponsiveContainer>
    </div>
    {round && <ul className="chart-legend">
      {roundPoints.map(point => <li key={point.label}>
        <span className="legend-name" title={point.label}><i style={{ background: point.fill }} />{point.label}</span>
        <strong>{format(point.value)}</strong>
      </li>)}
    </ul>}
    <details className="chart-evidence">
      <summary>Данные и расчёт</summary>
      <div className="chart-evidence-body">
        <p>{chart.basis || 'Проверенные наблюдения текущего отчёта.'}</p>
        {round && chart.denominator !== undefined && <p>Общий итог — {format(chart.denominator)}. Доля = значение / общий итог × 100%.</p>}
        <div className="chart-table">
          <table>
            <caption className="sr-only">{chart.title}</caption>
            <thead>
              <tr>
                <th scope="col">{chart.dimension || 'Категория'}</th>
                {metrics.map((metric, index) => <th key={index} scope="col">{metric}</th>)}
                {pointEvidence && <th scope="col">Основание</th>}
              </tr>
            </thead>
            <tbody>{chart.points.map(point => <tr key={point.label}>
              <td>{point.label}</td>
              <td>{format(point.value)}{round && chart.denominator ? ' · ' + format(point.value / chart.denominator * 100) + '%' : ''}</td>
              {point.extra?.map((extra, index) => <td key={index}>{format(extra.value)}</td>)}
              {pointEvidence && <td>{(point.basis || point.extra?.some(value => value.basis)) && <details>
                <summary>Открыть</summary>
                {[point, ...(point.extra ?? [])].map((value, index) => value.basis &&
                  <p key={index}>{chart.metrics && <strong>{metrics[index]} </strong>}{value.basis}</p>)}
              </details>}</td>}
            </tr>)}</tbody>
          </table>
        </div>
      </div>
    </details>
  </motion.section>
}
