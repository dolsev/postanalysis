import { it, expect } from 'vitest'
import { textReport } from '../lib/text'
import { answer } from '../lib/analysis'
import { profileTable } from '../lib/profile'
it('рассчитывает среднее по выбранной группе полного отчёта', async()=>{
 const p=profileTable([['Регион','Количество'],['Юг','2'],['Север','100'],['Юг','6']])
 const result=await answer(p,'Среднее на юге?',async()=>({op:'avg',column:'Количество',filter:{column:'Регион',value:'Юг'}}))
 expect(result.text).toBe('Среднее — 4.')
})
it('проверяет предложение полностью, сохраняя отрицание',async()=>{
 const source='Продажи не выросли. Планируем рост.'
 await expect(textReport(source,null,async()=>({quotes:['Продажи выросли.']}))).rejects.toThrow()
 expect(await textReport(source,'Что планируется?',async()=>({quotes:['Планируем рост.']}))).toEqual({text:'Планируем рост.',basis:'Планируем рост.'})
})
