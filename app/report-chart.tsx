'use client'

import { useState } from 'react'
import {
  Bar, BarChart, CartesianGrid, Cell, Legend, Line, LineChart, Pie, PieChart,
  ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from 'recharts'
import { Chart, format } from '../lib/contracts'

const colors = ['#0055a5', '#36a3ac', '#e3ad52', '#7b9fbe', '#386880', '#a8c6d6']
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

export default function ReportChart({ chart }: { chart: Chart }) {
  const [roundType, setRoundType] = useState(chart.type)
  const round = chart.type === 'pie' || chart.type === 'donut'
  const heading = chart.type === 'line' ? 'Динамика' : round ? 'Состав итога' : 'Сравнение'
  const grain = chart.timeGrain ?? (chart.points[0]?.label.length === 7 ? 'month' : 'day')
  const timePoints = chart.type === 'line' ? chart.points.map(point => ({ ...point, time: timeValue(point.label) })) : []
  const metrics = chart.metrics ?? [chart.unit || 'Значение']
  const pointEvidence = chart.points.some(point => point.basis || point.extra?.some(value => value.basis))
  const tooltip = <Tooltip formatter={(value, name) => [format(Number(value)), chart.metrics ? String(name) : metrics[0]]}
    labelFormatter={value => chart.type === 'line' ? periodLabel(value, grain) : String(value)}
    contentStyle={{borderRadius:8,borderColor:'#ccdce9',fontSize:13}} />

  return <section className="chart-card" aria-label={chart.title}>
    <div className="chart-heading">
      <p className="eyebrow">{heading}</p>
      {round && <button className="text-button" onClick={() => setRoundType(roundType === 'donut' ? 'pie' : 'donut')}>
        {roundType === 'donut' ? 'Показать круг' : 'Показать кольцо'}
      </button>}
    </div>
    <h3>{chart.title}</h3>
    <p className="chart-unit">{chart.unit || 'Значение показателя'}</p>
    <div className="chart-canvas" style={chart.type === 'bar' ? {height:Math.max(240, chart.points.length * 30)} : undefined}>
      <ResponsiveContainer width="100%" height="100%" minWidth={0}>
        {chart.type === 'line' ? <LineChart data={timePoints} margin={{top:16,right:16,left:0,bottom:0}} accessibilityLayer>
          <CartesianGrid vertical={false} stroke="#e6edf3" />
          <XAxis dataKey="time" type="number" scale="time" domain={['dataMin','dataMax']} tickFormatter={value => periodLabel(value, grain, true)} tick={{fontSize:11}} tickLine={false} axisLine={false} minTickGap={20} />
          <YAxis width={48} tickFormatter={compact} tick={{fontSize:11}} tickLine={false} axisLine={false} />
          {tooltip}
          {chart.metrics && <Legend />}
          {metrics.map((metric, i) => <Line key={i} name={metric} type="linear" dataKey={i ? 'extra[' + (i - 1) + '].value' : 'value'}
            stroke={colors[i]} strokeWidth={2.5} dot={{r:4,fill:'#fff',strokeWidth:2}} activeDot={{r:6}} isAnimationActive={false} />)}
        </LineChart> : round ? <PieChart accessibilityLayer>
          {tooltip}
          <Pie data={chart.points} dataKey="value" nameKey="label" innerRadius={roundType === 'donut' ? 65 : 0} outerRadius={100} paddingAngle={1} stroke="#fff" isAnimationActive={false}>
            {chart.points.map((point, index) => <Cell key={point.label} fill={colors[index % colors.length]} />)}
          </Pie>
          {roundType === 'donut' && <text x="50%" y="50%" textAnchor="middle" dominantBaseline="middle" fill="#16334e" fontSize="22" fontWeight="650">
            {compact(chart.denominator ?? chart.points.reduce((sum,p) => sum+p.value,0))}
          </text>}
        </PieChart> : <BarChart data={chart.points} layout="vertical" margin={{top:8,right:16,left:0,bottom:0}} accessibilityLayer>
          <CartesianGrid horizontal={false} stroke="#e6edf3" />
          <XAxis type="number" tickFormatter={compact} tick={{fontSize:11}} tickLine={false} axisLine={false} />
          <YAxis type="category" dataKey="label" width={90} tickFormatter={shortLabel} tick={{fontSize:11}} tickLine={false} axisLine={false} />
          <ReferenceLine x={0} stroke="#c5d5e2" />
          {tooltip}
          {chart.metrics && <Legend />}
          {metrics.map((metric, i) => <Bar key={i} name={metric} dataKey={i ? 'extra[' + (i - 1) + '].value' : 'value'}
            fill={colors[i]} maxBarSize={24} radius={[0,3,3,0]} isAnimationActive={false} />)}
        </BarChart>}
      </ResponsiveContainer>
    </div>
    {round && <ul className="chart-legend">
      {chart.points.map((point,index) => <li key={point.label}><span className="legend-name"><i style={{background:colors[index % colors.length]}} />{point.label}</span><strong>{format(point.value)}</strong></li>)}
    </ul>}
    <details className="chart-evidence"><summary>Данные и расчёт</summary>
      <p>{chart.basis || 'Проверенные наблюдения текущего отчёта.'}</p>
      {round && chart.denominator !== undefined && <p>Общий итог — {format(chart.denominator)}. Доля = значение / общий итог × 100%.</p>}
      <table><caption className="sr-only">{chart.title}</caption><thead><tr><th>{chart.dimension || 'Категория'}</th>
        {metrics.map((metric, i) => <th key={i}>{metric}</th>)}{pointEvidence && <th>Основание</th>}</tr></thead>
        <tbody>{chart.points.map(point => <tr key={point.label}><td>{point.label}</td>
          <td>{format(point.value)}{round && chart.denominator ? ' · ' + format(point.value/chart.denominator*100) + '%' : ''}</td>
          {point.extra?.map((extra, i) => <td key={i}>{format(extra.value)}</td>)}
          {pointEvidence && <td>{(point.basis || point.extra?.some(value => value.basis)) && <details><summary>Открыть</summary>
            {[point, ...(point.extra ?? [])].map((value, i) => value.basis && <p key={i}>{chart.metrics && <strong>{metrics[i]} </strong>}{value.basis}</p>)}
          </details>}</td>}</tr>)}</tbody>
      </table>
    </details>
  </section>
}
