'use client'

import { useState } from 'react'
import {
  Bar, BarChart, CartesianGrid, Cell, Line, LineChart, Pie, PieChart,
  ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from 'recharts'
import { Chart, format } from '../lib/contracts'

const colors = ['#0055a5', '#36a3ac', '#e3ad52', '#7b9fbe', '#386880', '#a8c6d6']
const compact = (value: number) => value.toLocaleString('ru-RU', { notation: 'compact', maximumFractionDigits: 1 })
const shortLabel = (label: string) => label.length > 14 ? label.slice(0, 13) + '…' : label
const dateLabel = (label: string) => label.length === 10 ? label.slice(8) + '.' + label.slice(5, 7) : label.slice(5) + '.' + label.slice(0, 4)
const isoLabel = (value: unknown) => Number.isFinite(Number(value)) ? new Date(Number(value)).toISOString().slice(0,10) : ''

export default function ReportChart({ chart }: { chart: Chart }) {
  const [roundType, setRoundType] = useState(chart.type)
  const round = chart.type === 'pie' || chart.type === 'donut'
  const heading = chart.type === 'line' ? 'Динамика' : round ? 'Состав итога' : 'Сравнение'
  const timePoints = chart.type === 'line' ? chart.points.map(point => ({
    ...point, time: Date.parse((point.label.length === 7 ? point.label + '-01' : point.label) + 'T00:00:00Z'),
  })) : []
  const tooltip = <Tooltip formatter={value => [format(Number(value)), chart.unit || 'Значение']}
    labelFormatter={value => chart.type === 'line' ? isoLabel(value) : String(value)}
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
          <XAxis dataKey="time" type="number" scale="time" domain={['dataMin','dataMax']} tickFormatter={value => dateLabel(isoLabel(value))} tick={{fontSize:11}} tickLine={false} axisLine={false} minTickGap={20} />
          <YAxis width={48} tickFormatter={compact} tick={{fontSize:11}} tickLine={false} axisLine={false} />
          {tooltip}
          <Line type="linear" dataKey="value" stroke="#0055a5" strokeWidth={2.5} dot={{r:4,fill:'#fff',strokeWidth:2}} activeDot={{r:6}} isAnimationActive={false} />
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
          <Bar dataKey="value" fill="#0055a5" maxBarSize={24} radius={[0,3,3,0]} isAnimationActive={false} />
        </BarChart>}
      </ResponsiveContainer>
    </div>
    {round && <ul className="chart-legend">
      {chart.points.map((point,index) => <li key={point.label}><span className="legend-name"><i style={{background:colors[index % colors.length]}} />{point.label}</span><strong>{format(point.value)}</strong></li>)}
    </ul>}
    <details className="chart-evidence"><summary>Данные и расчёт</summary>
      <p>{chart.basis || 'Проверенные наблюдения текущего отчёта.'}</p>
      {chart.denominator !== undefined && <p>Общий итог — {format(chart.denominator)}. Доля = значение / общий итог × 100%.</p>}
      <table><caption className="sr-only">{chart.title}</caption><thead><tr><th>{chart.dimension || 'Категория'}</th><th>{chart.unit || 'Значение'}</th></tr></thead>
        <tbody>{chart.points.map(point => <tr key={point.label}><td>{point.label}</td><td>{format(point.value)}{round && chart.denominator ? ' · ' + format(point.value/chart.denominator*100) + '%' : ''}</td></tr>)}</tbody>
      </table>
    </details>
  </section>
}
