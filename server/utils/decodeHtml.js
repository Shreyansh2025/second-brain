const HTML_ENTITIES = {
  '&amp;': '&',
  '&#39;': "'",
  '&#x27;': "'",
  '&apos;': "'",
  '&quot;': '"',
  '&lt;': '<',
  '&gt;': '>',
}

export const decodeHtml = (str = '') =>
  str.replace(/&amp;|&#39;|&#x27;|&apos;|&quot;|&lt;|&gt;/g, match => HTML_ENTITIES[match] ?? match)
