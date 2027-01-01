import { cleanup } from '@testing-library/react'
import { afterEach } from 'vitest'

afterEach(() => {
  cleanup()
  localStorage.clear()
})

// jsdom has the element, but not this method.
HTMLDialogElement.prototype.showModal = function () {
  this.open = true
}
HTMLDialogElement.prototype.close = function () {
  this.open = false
  this.dispatchEvent(new Event('close'))
}

// The terminal needs these, and jsdom has none of them.
window.matchMedia ??= (media) =>
  Object.assign(new EventTarget(), { media, matches: false }) as MediaQueryList
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
}
// Without a layout, all of it is in view.
globalThis.IntersectionObserver ??= class {
  private entries: IntersectionObserverEntry[] = []
  constructor(private tell: IntersectionObserverCallback) {}
  // Tells of all at once, like a browser.
  observe(target: Element) {
    if (this.entries.push({ target, isIntersecting: true } as unknown as IntersectionObserverEntry) > 1) return
    queueMicrotask(() => this.tell(this.entries.splice(0), this as unknown as IntersectionObserver))
  }
  unobserve() {}
  disconnect() {}
} as unknown as typeof IntersectionObserver
Element.prototype.scrollIntoView ??= () => {}
