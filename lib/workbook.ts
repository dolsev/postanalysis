import { fromBuffer } from 'yauzl'
import { readSheet } from 'read-excel-file/node'
import { XMLParser, XMLValidator } from 'fast-xml-parser'
import { CELL_LIMIT, COLUMN_LIMIT, ReportError, XLSX_EXPANDED_LIMIT, ZIP_ENTRY_LIMIT } from './contracts'

export async function workbook(bytes: Buffer, selected?: string) {
  const invalid = () => new ReportError('xlsx', 'Книга повреждена, содержит формулы без сохранённых значений или превышает пределы обработки.', 422)
  try {
    let workbookXml = ''
    let hasFormulas = false
    await new Promise<void>((resolve, reject) => fromBuffer(bytes, { lazyEntries: true }, (err, zip) => {
      if (err || !zip) return reject(invalid())
      let total = 0
      let stopped = false
      const names = new Set<string>()
      const fail = () => { stopped = true; zip.close(); reject(invalid()) }
      if (zip.entryCount > ZIP_ENTRY_LIMIT) return fail()
      zip.on('error', fail).on('end', resolve).on('entry', entry => {
        if (stopped) return
        if (names.has(entry.fileName) || total + entry.uncompressedSize > XLSX_EXPANDED_LIMIT || (entry.generalPurposeBitFlag & 1)) return fail()
        names.add(entry.fileName)
        zip.openReadStream(entry, (err, stream) => {
          if (err || !stream) return fail()
          const chunks: Buffer[] = []
          stream.on('error', fail).on('data', chunk => {
            total += chunk.length
            if (total > XLSX_EXPANDED_LIMIT) { stream.destroy(); fail() }
            else if (/\.xml$/i.test(entry.fileName)) chunks.push(chunk)
          }).on('end', () => {
            if (stopped) return
            const xml = Buffer.concat(chunks).toString('utf8')
            if (/<!DOCTYPE|<!ENTITY/i.test(xml)) return fail()
            if (entry.fileName === 'xl/workbook.xml') workbookXml = xml
            if (/^xl\/worksheets\/.*\.xml$/i.test(entry.fileName)) {
              let width = 0
              let height = 0
              for (const match of xml.matchAll(/<(?:\w+:)?row\b[^>]*\br\s*=\s*["'](\d+)["']/g)) {
                if (Number(match[1]) > CELL_LIMIT) return fail()
              }
              for (const match of xml.matchAll(/\br\s*=\s*["']([A-Za-z]+)(\d+)["']/g)) {
                let col = 0
                for (const ch of match[1].toUpperCase()) col = col * 26 + ch.charCodeAt(0) - 64
                width = Math.max(width, col)
                height = Math.max(height, Number(match[2]))
                if (width > COLUMN_LIMIT || height * width > CELL_LIMIT) return fail()
              }
              // Read only saved results. Formula execution is never delegated to the parser.
              for (const cell of xml.matchAll(/<(?:\w+:)?c\b[^>]*>[\s\S]*?<\/(?:\w+:)?c>/g)) {
                if (/<(?:\w+:)?f(?:\s|\/|>)/.test(cell[0])) {
                  hasFormulas = true
                  if (!/<(?:\w+:)?v(?:\s[^>]*)?>[^<]+<\/(?:\w+:)?v>/.test(cell[0])) return fail()
                }
              }
            }
            zip.readEntry()
          })
        })
      })
      zip.readEntry()
    }))
    if (XMLValidator.validate(workbookXml) !== true) throw invalid()
    const doc = new XMLParser({ ignoreAttributes: false, removeNSPrefix: true }).parse(workbookXml)
    const sheetNodes = doc?.workbook?.sheets?.sheet
    const entries = Array.isArray(sheetNodes) ? sheetNodes : [sheetNodes]
    const sheets = entries.map((s: Record<string, unknown> | undefined) => s?.['@_name'])
    if (!sheets.length || sheets.some(s => typeof s !== 'string' || !s) || new Set(sheets).size !== sheets.length) throw invalid()
    const names = sheets as string[]
    const warnings = hasFormulas ? ['В книге есть формулы. Использованы сохранённые значения; формулы не пересчитывались. Проверьте актуальность расчёта в исходной книге.'] : []
    if (selected === undefined) return { sheets: names, data: null, warnings }
    if (!names.includes(selected)) throw new ReportError('sheet', 'Выберите существующий лист книги.')
    const raw = await readSheet(bytes, selected)
    const width = raw.reduce((max, row) => Math.max(max, row.length), 0)
    if (width > COLUMN_LIMIT || raw.length * width > CELL_LIMIT) throw invalid()
    const data = raw.map(row => Array.from({length: width}, (_, i) => {
      const value = row[i]
      return value instanceof Date ? value.toISOString().slice(0, 10) : String(value ?? '')
    }))
    return { sheets: names, data, warnings }
  } catch (error) {
    if (error instanceof ReportError) throw error
    throw invalid()
  }
}
