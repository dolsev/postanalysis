import { fromBuffer } from 'yauzl'
import readWorkbook from 'read-excel-file/node'
import { ReportError } from './contracts'

export async function workbook(bytes: Buffer) {
  const invalid = () => new ReportError('xlsx', 'Книга повреждена или превышает пределы обработки.', 422)
  try {
    await new Promise<void>((resolve, reject) => fromBuffer(bytes, { lazyEntries: true }, (err, zip) => {
      if (err || !zip) return reject(invalid())
      let total = 0
      const fail = () => { zip.close(); reject(invalid()) }
      if (zip.entryCount > 512) return fail()
      zip.on('error', fail).on('end', resolve).on('entry', entry => {
        if (total + entry.uncompressedSize > 16 * 1024 ** 2) return fail()
        zip.openReadStream(entry, (err, stream) => {
          if (err || !stream) return fail()
          const chunks: Buffer[] = []
          stream.on('error', fail).on('data', chunk => {
            total += chunk.length
            if (total > 16 * 1024 ** 2) { stream.destroy(); fail() }
            else if (/^xl\/worksheets\/.*\.xml$/i.test(entry.fileName)) chunks.push(chunk)
          }).on('end', () => {
            let width = 0, height = 0
            for (const match of Buffer.concat(chunks).toString().matchAll(/\br=["']([A-Z]+)(\d+)["']/g)) {
              let col = 0
              for (const ch of match[1]) col = col * 26 + ch.charCodeAt(0) - 64
              width = Math.max(width,col); height = Math.max(height,Number(match[2]))
              if (width > 100 || height * width > 250000) return fail()
            }
            zip.readEntry()
          })
        })
      })
      zip.readEntry()
    }))
    return await readWorkbook(bytes)
  } catch { throw invalid() }
}
