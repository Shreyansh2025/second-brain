const NAMED_HTML_ENTITIES = {
  amp: '&',
  apos: "'",
  quot: '"',
  lt: '<',
  gt: '>',
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  bull: '•',
  middot: '·',
  copy: '©',
  reg: '®',
  trade: '™',
}

const decodeOnce = (str) =>
  str.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, entity) => {
    if (entity.startsWith('#x') || entity.startsWith('#X')) {
      const codePoint = Number.parseInt(entity.slice(2), 16)
      if (Number.isInteger(codePoint) && codePoint >= 0 && codePoint <= 0x10ffff) {
        return String.fromCodePoint(codePoint)
      }
      return match
    }

    if (entity.startsWith('#')) {
      const codePoint = Number.parseInt(entity.slice(1), 10)
      if (Number.isInteger(codePoint) && codePoint >= 0 && codePoint <= 0x10ffff) {
        return String.fromCodePoint(codePoint)
      }
      return match
    }

    const mapped = NAMED_HTML_ENTITIES[entity.toLowerCase()]
    return mapped ?? match
  })

export const decodeHtml = (str = '') => {
  if (typeof str !== 'string' || !str) return ''
  // Decode once, then handle common double-encoded YouTube entities like &amp;#39;
  const firstPass = decodeOnce(str)
  return /&#(?:\d+|x[0-9a-f]+);|&(?:quot|apos|amp);/i.test(firstPass)
    ? decodeOnce(firstPass)
    : firstPass
}
