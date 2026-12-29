import { createRoot } from 'react-dom/client'
import { App } from './App'
import { Broken } from './components/Broken'
import { detectLanguage, texts, TextsContext } from './i18n'
import { readSettings } from './settings'
import './styles.css'

// Reloading the page would end every terminal.
window.addEventListener('keydown', (e) => {
  if (e.key === 'F5' || (e.key.toLowerCase() === 'r' && (e.ctrlKey || e.metaKey))) {
    e.preventDefault()
  }
})
// The menu of the browser offers to reload, too. Tandra shows its own.
window.addEventListener('contextmenu', (e) => e.preventDefault())

/** The app gives its texts to its parts, but not to what stands for all of it. */
const { language } = readSettings()
createRoot(document.getElementById('root')!).render(
  <TextsContext value={texts[language === 'system' ? detectLanguage(navigator.languages) : language]}>
    <Broken>
      <App />
    </Broken>
  </TextsContext>,
)
