// Entry point of the KOS Monitor panel: binds to the worker through window.kos ?? window.orca and draws.
import { followColors } from './colors.mjs'
import { applyHealthContrast } from './contrast.mjs'
import { createFleetBinding } from './fleet-binding.mjs'
import { t } from './i18n.mjs'
import { followLanguage } from './language.mjs'
import { mountFleetView } from './view.mjs'

const root = document.getElementById('app')
const host = window.kos ?? window.orca
if (root && host?.plugin) {
  applyHealthContrast()
  // The person's own health colours, from Orca's settings, now and whenever they change.
  try {
    followColors(host, () => applyHealthContrast())
  } catch {
    // KOS Monitor's own colours: never a reason for the panel not to open.
  }
  // Orca restyles the frame in place when the person switches theme, then says so.
  host.on?.('theme', () => applyHealthContrast())
  // The person's language (or Orca's), before the first draw; everything is drawn again when it
  // changes. The worker hears Orca's language with each request, for the status bar and alerts.
  let view = null
  try {
    followLanguage(host, () => view?.redraw())
  } catch {
    // English: never a reason for the panel not to open.
  }
  const binding = createFleetBinding(host, { locale: () => host.locale })
  view = mountFleetView(root, { binding })
} else if (root) {
  root.textContent = t('panel.outsideOrca')
}
