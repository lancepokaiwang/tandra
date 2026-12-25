const EDGE = 28
const SCALE = 2

/**
 * A PNG of an element as it is on the page. The browser draws it itself, from
 * an SVG with a copy of the element and all styles, so nothing is loaded.
 */
export async function picture(element: HTMLElement): Promise<Blob> {
  const width = element.offsetWidth + 2 * EDGE
  const height = element.offsetHeight + 2 * EDGE
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('width', String(width))
  svg.setAttribute('height', String(height))
  // Always on light paper, in the colors that the user has chosen.
  Object.assign(svg.dataset, document.documentElement.dataset, { theme: 'light' })
  svg.style.colorScheme = 'light'

  const frame = document.createElementNS('http://www.w3.org/2000/svg', 'foreignObject')
  frame.setAttribute('width', '100%')
  frame.setAttribute('height', '100%')
  const page = document.createElement('div')
  page.lang = document.documentElement.lang
  page.style.cssText = `box-sizing: border-box; height: ${height}px; padding: ${EDGE}px; background: var(--base)`
  const style = document.createElement('style')
  style.textContent = [...document.styleSheets]
    .flatMap((sheet) => [...sheet.cssRules].map((rule) => rule.cssText))
    .join('\n')
  page.append(style, element.cloneNode(true))
  frame.append(page)
  svg.append(frame)

  const image = new Image()
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(svg))}`
  await image.decode()
  const canvas = document.createElement('canvas')
  canvas.width = width * SCALE
  canvas.height = height * SCALE
  canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height)
  return new Promise((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('no picture'))), 'image/png'),
  )
}
