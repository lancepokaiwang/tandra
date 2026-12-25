import { createRoot } from 'react-dom/client'
import { App } from './App'
import './styles.css'

// Reloading the page would end every terminal.
window.addEventListener('keydown', (e) => {
  if (e.key === 'F5' || (e.key.toLowerCase() === 'r' && (e.ctrlKey || e.metaKey))) {
    e.preventDefault()
  }
})
window.addEventListener('contextmenu', (e) => {
  const inTerminal = e.target instanceof Element && e.target.closest('.xterm')
  if (!inTerminal && getSelection()?.isCollapsed !== false) e.preventDefault()
})

createRoot(document.getElementById('root')!).render(<App />)
