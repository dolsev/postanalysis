const literals = new RegExp([
  String.raw`\d{4}-(?:\d{2}-\d{2}|Q[1-4]|0[1-9]|1[0-2])\b`,
  String.raw`\d{1,2}[./]\d{1,2}[./]\d{2,4}\b|\d{1,2}:\d{2}(?::\d{2})?`,
  String.raw`(?<![\p{L}\d])\p{L}+\d[\p{L}\d]*`,
  String.raw`[+−-]?\d+(?:[ \u00a0\u202f]\d{3}(?!\d))*(?:[.,]\d+)?(?:e[+-]?\d+)?(?:[ \u00a0\u202f]*%)?`,
].join('|'), 'giu')

export function numberLiterals(text: string) {
  return Array.from(text.matchAll(literals), ([value]) => value
    .replace(/^(\d{1,2})[./](\d{1,2})[./](\d{4})$/, (_whole, day: string, month: string, year: string) =>
      [year, month.padStart(2, '0'), day.padStart(2, '0')].join('-'))
    .replace(/[ \u00a0\u202f]/g, '').replace(',', '.').replace('−', '-').toLowerCase())
}
