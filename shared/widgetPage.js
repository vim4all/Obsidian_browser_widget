// Controller shared by newtab.js and popup.js — both pages are otherwise
// identical (load config, check vault access, render tasks + heatmap, wire
// up the connect/reconnect button); only their HTML's sizing and the number
// of visible tasks differ.

import { loadConfig, onConfigChanged } from "../src/config.js"
import { checkVaultAccess } from "../src/vaultAccess.js"
import { buildWidgetData } from "../src/widgetData.js"
import { render } from "./render.js"
import { syncGuardFromNote } from "../src/distractionGuard.js"
import { connectVault, reconnectVault } from "./vaultConnect.js"
import { captureTask, withVaultTaskConfig } from "../src/vault.js"

// Fills the quick-add domain <select> from the vault task config's domains
// (falling back to the tagColors keys), keeping the user's current choice
// across refreshes. First option is always "no tag".
function populateDomainSelect(select, config) {
  if (!select) return
  const cfg = config.vaultTaskConfig
  const entries = cfg && cfg.domains
    ? Object.entries(cfg.domains).map(([tag, def]) => [tag, (def && def.label) || tag])
    : Object.keys(config.tagColors || {}).map((tag) => [tag, tag])
  const previous = select.value
  select.innerHTML = ""
  const none = document.createElement("option")
  none.value = ""
  none.textContent = "no tag"
  select.appendChild(none)
  for (const [tag, label] of entries) {
    const opt = document.createElement("option")
    opt.value = tag
    opt.textContent = label === tag ? `#${tag}` : `#${tag} · ${label}`
    select.appendChild(opt)
  }
  select.value = entries.some(([tag]) => tag === previous) ? previous : ""
}

// The text actually written: the typed line plus " #<domain>" unless the
// line already carries that tag.
export function withDomainTag(text, domain) {
  if (!domain) return text
  return new RegExp(`#${domain}(?![\\w/-])`).test(text) ? text : `${text} #${domain}`
}

export function initWidgetPage(els, connectButton, maxVisibleTasks) {
  let currentConfig = null

  async function refresh() {
    currentConfig = await loadConfig()
    const { status, handle } = await checkVaultAccess()
    els.quickAdd.hidden = status !== "granted"
    els.quickAddStatus.hidden = true

    if (status === "granted") {
      connectButton.hidden = true
      // The vault's task config note wins for vocabulary (colours, habits,
      // inbox…); stored settings stay in force if it's missing or invalid.
      currentConfig = await withVaultTaskConfig(handle, currentConfig)
      populateDomainSelect(els.quickAddDomain, currentConfig)
      const data = await buildWidgetData(currentConfig, handle)
      render(els, data, maxVisibleTasks)
      // Piggybacks on the read buildWidgetData just did. The background
      // tick only runs every tickIntervalMinutes, so without this, checking
      // off the last overdue task would leave sites blocked for up to five
      // more minutes — and opening New Tab is the most likely moment for
      // the user to have just done that. Skipped when noteExists is null
      // (the read failed outright), leaving that call to the tick's own
      // fail-open path rather than guessing here.
      if (data.noteExists !== null) {
        await syncGuardFromNote(currentConfig, data.noteExists, data.tasks, data.isRestDayToday, data.yesterdayStatus)
      }
      return
    }

    connectButton.hidden = false
    connectButton.textContent = status === "prompt" ? "Reconnect vault folder" : "Connect vault folder"
    connectButton.dataset.mode = status === "prompt" ? "reconnect" : "connect"
    connectButton.dataset.pending = "false"
    render(els, { vaultConfigured: false }, maxVisibleTasks)
  }

  // Quick-capture: appends a task to today's note without leaving this page.
  // Re-checks vault access at submit time rather than trusting the last
  // render's status — per src/vaultAccess.js's own rule, permission can
  // lapse between renders and every write site has to decide fresh.
  //
  // Where the line went is always said out loud: into today's Day planner,
  // or — when today's note or section is missing — into the inbox note
  // (vault.captureTask's fallback). A silent inbox landing would look like
  // the task vanished.
  els.quickAdd.addEventListener("submit", async (e) => {
    e.preventDefault()
    const typed = els.quickAddInput.value.trim()
    if (!typed) return
    const text = withDomainTag(typed, els.quickAddDomain ? els.quickAddDomain.value : "")

    els.quickAddButton.disabled = true
    els.quickAddStatus.hidden = true
    let message = null
    let ok = false
    try {
      const { status, handle } = await checkVaultAccess()
      if (status !== "granted") throw new Error("Reconnect your vault to add tasks.")
      const config = await withVaultTaskConfig(handle, currentConfig)
      const result = await captureTask(handle, config, text)
      if (!result.ok) {
        throw new Error(
          (result.reason === "no-note"
            ? "Today's note doesn't exist yet — create it in Obsidian first."
            : `Today's note has no "${config.headingPattern}" section yet.`) +
            (config.inboxNote ? ` (Inbox note "${config.inboxNote}" not found either.)` : "")
        )
      }
      els.quickAddInput.value = ""
      ok = true
      message =
        result.where === "inbox"
          ? `${result.reason === "no-note" ? "No note for today" : "No Day planner section today"} — saved to ${result.path}.`
          : "Added to today's Day planner."
      await refresh()
    } catch (err) {
      message = err.message || String(err)
    } finally {
      els.quickAddButton.disabled = false
    }
    // After refresh(), which hides the status line on every render.
    els.quickAddStatus.hidden = false
    els.quickAddStatus.classList.toggle("ok", ok)
    els.quickAddStatus.textContent = message
  })

  connectButton.addEventListener("click", async () => {
    if (connectButton.dataset.pending === "true") return
    connectButton.dataset.pending = "true"
    try {
      if (connectButton.dataset.mode === "reconnect") {
        const { handle } = await checkVaultAccess()
        await reconnectVault(handle)
      } else {
        await connectVault(currentConfig)
      }
      await refresh()
    } catch (e) {
      els.placeholder.hidden = false
      els.placeholder.textContent = e.message || String(e)
      connectButton.dataset.pending = "false"
    }
  })

  onConfigChanged(() => refresh())

  refresh()
}
