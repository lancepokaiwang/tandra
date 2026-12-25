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
