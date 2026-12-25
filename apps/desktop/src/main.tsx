import { createRoot } from 'react-dom/client'
import { App } from './App'
import './styles.css'

// Reloading the page would end every terminal.
window.addEventListener('keydown', (e) => {
  if (e.key === 'F5' || (e.key.toLowerCase() === 'r' && (e.ctrlKey || e.metaKey))) {
    e.preventDefault()
  }
})
// The menu of the browser offers to reload, too. Tandra shows its own.
window.addEventListener('contextmenu', (e) => e.preventDefault())

createRoot(document.getElementById('root')!).render(<App />)
