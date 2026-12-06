import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import { setTimeout as sleep } from 'node:timers/promises'

const [cdp, base, downloadPath, api = base] = process.argv.slice(2)
const tabs = await (await fetch(cdp + '/json/list')).json()
const socket = new WebSocket(tabs.find(tab => tab.type === 'page').webSocketDebuggerUrl)
await new Promise((resolve, reject) => { socket.addEventListener('open', resolve); socket.addEventListener('error', reject) })
let id = 0
const calls = new Map()
const failures = []
socket.addEventListener('message', ({ data }) => {
  const message = JSON.parse(data)
  if (message.id) {
    const { resolve, reject } = calls.get(message.id)
    calls.delete(message.id)
    if (message.error) reject(Error(message.error.message))
    else resolve(message.result)
  } else if (message.method === 'Runtime.exceptionThrown') {
    failures.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text)
  } else if (message.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(message.params.type)) {
    failures.push(message.params.args.map(value => value.value ?? value.description).join(' '))
  } else if (message.method === 'Log.entryAdded' && message.params.entry.level === 'error') {
    failures.push(message.params.entry.text)
  }
})
function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    calls.set(++id, { resolve, reject })
    socket.send(JSON.stringify({ id, method, params }))
  })
}
async function js(expression) {
  const result = await send('Runtime.evaluate', { expression, returnByValue: true })
  if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text)
  return result.result.value
}
async function until(expression, ms = 5000) {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (await js(expression)) return
    await sleep(100)
  }
  throw Error('Timed out waiting for ' + expression + ' at ' + await js('location.href'))
}
const quoted = JSON.stringify
const heading = title => 'document.querySelector("main h1")?.textContent === ' + quoted(title)
const contains = text => 'document.querySelector("main").innerText.includes(' + quoted(text) + ')'
function button(title) {
  return 'Array.from(document.querySelectorAll("button")).find(node => node.offsetParent && node.textContent === ' + quoted(title) + ')'
}
async function click(expression) {
  await until("Boolean(" + expression + ")")
  const point = await js('(() => { const node = ' + expression + '; if (!node) return null; node.scrollIntoView({block:"center"}); const r = node.getBoundingClientRect(); return [r.x + r.width/2, r.y + r.height/2] })()')
  assert.ok(point, 'Missing clickable control ' + expression)
  const [x, y] = point
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 })
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 })
}
async function set(input, value) {
  await until("Boolean(" + input + ")")
  await js('(() => { const node = ' + input + '; const proto = node.tagName === "SELECT" ? HTMLSelectElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(proto,"value").set.call(node,' + quoted(value) + '); node.dispatchEvent(new Event(node.tagName === "SELECT" ? "change" : "input",{bubbles:true})); })()')
}
const pages = [
  ['/','Rehabilitation Overview'], ['/exercises','Exercise Library'], ['/plan','Rehabilitation Plan'],
  ['/session','Live Session'], ['/pressure','Plantar Pressure'], ['/rom','Range of Motion'],
  ['/progress','Progress & Reports'], ['/device','Device & Calibration'], ['/events','Alerts & Events'],
]
async function nav(path, mobile) {
  if (mobile) {
    await click('document.querySelector(".mobile-toggle")')
    await until('document.querySelector(".sidebar").getBoundingClientRect().left >= -0.1')
  }
  await click('document.querySelector(' + quoted('nav a[href="' + path + '"]') + ')')
  await until('location.pathname === ' + quoted(path))
  await until(heading(pages.find(row => row[0] === path)[1]))
}

try {
  for (const name of ['Page', 'Runtime', 'Log']) await send(name + '.enable')
  await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath })
  for (const width of [1440, 375, 320]) {
    const mobile = width < 981
    await send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false })
    await send('Page.navigate', { url: base })
    await until(heading('Rehabilitation Overview'))
    for (const [path, title] of pages) {
      await nav(path, mobile)
      await until(heading(title))
      assert.equal(await js('document.querySelector("nav a[aria-current=page]")?.getAttribute("href")'), path)
      assert.ok(await js('document.documentElement.scrollWidth <= innerWidth'), 'Overflow: ' + width + ' at ' + path)
    }
    await js('history.back()')
    await until(heading('Device & Calibration'))
    await js('history.forward()')
    await until(heading('Alerts & Events'))
    if (mobile) {
      await click('document.querySelector(".mobile-toggle")')
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
      await until('document.querySelector(".mobile-toggle").getAttribute("aria-expanded") === "false"')
    }
    if (width === 320) continue
    await nav('/exercises', mobile)
    for (let i = 0; i < 4; i++) {
      const figure = 'document.querySelectorAll(".exercise-demo")[' + i + ']'
      await click(figure + '.querySelector("button")')
      await until(figure + '.querySelector("button").disabled')
      await until('!' + figure + '.querySelector("button").disabled')
    }
    await set('document.querySelector("input[type=search]")', 'heel')
    await until(contains('Supine heel slide') + ' && !' + contains('Seated knee extension'))
    await click('document.querySelector("main a[href^=\'/session?\']")')
    await until('document.querySelector("#exercise")?.value === "slide"')
    await nav('/plan', mobile)
    await click(button('Edit plan'))
    const reps = 'Array.from(document.querySelectorAll("fieldset")).find(node => node.querySelector("legend").textContent === "Supine heel slide").querySelectorAll("input")[2]'
    const hold = reps.replace('[2]', '[3]')
    const rest = reps.replace('[2]', '[4]')
    await set(reps, '-1')
    await click(button('Save plan'))
    await until(contains('1–250 whole repetitions'))
    await set(reps, '1')
    await set(hold, '0')
    await set(rest, '0')
    await click(button('Save plan'))
    await until(contains('1 reps'))
    await nav('/exercises', mobile)
    await set('document.querySelector("input[type=search]")', 'heel')
    await click('document.querySelector("main a[href^=\'/session?\']")')
    await until('document.querySelector("#exercise")?.value === "slide"')
    await until(heading('Live Session'))
    await click(button('Start simulated session'))
    await until(contains('running · Active time'))
    await sleep(450)
    await click(button('Pause'))
    await until(contains('paused · Active time'))
    const clock = 'document.querySelector("main [role=status]").innerText'
    const paused = await js(clock)
    await sleep(500)
    assert.equal(await js(clock), paused)
    await nav('/rom', mobile)
    await nav('/session', mobile)
    assert.equal(await js(clock), paused)
    await click(button('Resume'))
    await until(contains('Repetitions 1/1'), 11500)
    await click(button('End session'))
    await until(contains('target met'))
    const done = await js(clock)
    await sleep(350)
    assert.equal(await js(clock), done)
    await until(heading('Live Session'))
    await click(button('Start simulated session'))
    await click(button('Cancel session'))
    await until(contains('cancelled'))
    await nav('/progress', mobile)
    await click(button('View details'))
    await until(contains('Close details'))
    await click(button('Export CSV'))
    let file
    for (let attempt = 0; attempt < 50 && !file; attempt++) {
      file = (await readdir(downloadPath)).find(name => name.endsWith('.csv'))
      if (!file) await sleep(100)
    }
    assert.ok(file, 'CSV did not finish downloading')
    const csv = await readFile(downloadPath + '/' + file, 'utf8')
    assert.ok(csv.includes('peak_estimate_deg') && csv.includes('"DEMO"') && csv.includes('"target met"'))
    console.log(width + 'px: navigation, search, plan validation, session transitions, and CSV passed')
  }

  await nav('/device', true)
  await set('document.querySelector("main select")', 'HARDWARE')
  await until(contains('disconnected') + ' || ' + contains('stale'))
  const packet = { device_id: 'browser-qa', boot_id: new Date().toISOString(), firmware_version: 'qa-1', sequence: 0,
    timestamp: new Date().toISOString(), source: 'HARDWARE', angle: null,
    imu_thigh: { connected: true, accel_m_s2: { x: 1.25, y: 0, z: 9.7 }, gyro_deg_s: { x: 0, y: 0, z: 0 } }, imu_shin: { connected: false, error: 'not_detected' },
    fsr: { heel: { status: 'ok', raw: 123, voltage_v: 0.015375, calibration: 'calibrated', baseline_v: 0.005, adjusted_v: 0.01, contact: false }, medial_forefoot: { status: 'missing' }, lateral_forefoot: { status: 'missing' }, toe: { status: 'invalid' } } }
  const response = await fetch(api + 'api/telemetry', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(packet) })
  assert.equal(response.status, 202)
  await until(contains('browser-qa') + ' && ' + contains('1.25 m/s\u00b2') + ' && ' + contains('Estimate unavailable'))
  await nav('/pressure', true)
  await until(contains('123 ADC') + ' && ' + contains('1/4 channels available') + ' && ' + contains('Baseline 0.005 V'))
  await until(contains('0/4 channels available'), 10000)
  assert.ok(await js('!document.body.innerText.includes("DEMO mode")'))
  await nav('/device', true)
  await until(contains('stale'))
  assert.ok(await js('!' + contains('1.25 m/s\u00b2')))
  packet.imu_thigh.accel_m_s2.x = 2.5
  packet.sequence++
  packet.timestamp = new Date().toISOString()
  const again = await fetch(api + "api/telemetry", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(packet) })
  assert.equal(again.status, 202)
  await until(contains("connected") + " && !" + contains("stale") + " && " + contains("2.50 m/s\u00b2"))
  console.log('320px: navigation and HTTP telemetry → connected → stale passed')
  const saved = await (await fetch(api + 'api/sessions?source=DEMO')).json()
  assert.ok(saved.some(row => row.outcome === 'target met') && saved.some(row => row.outcome === 'cancelled'))
  assert.deepEqual(failures, [])
  console.log('SQLite persistence verified through the API and browser log had no errors or warnings')

  await send('Network.enable')
  await send('Network.setBlockedURLs', { urls: [api + 'api/*'] })
  await until(contains('Unavailable') + ' && ' + contains('disconnected'))
  await set('document.querySelector("main select")', 'DEMO')
  await nav('/session', true)
  await click(button('Start simulated session'))
  await until(contains('running · Active time'))
  await click(button('End session'))
  await until(contains('ended early'))
  await nav('/progress', true)
  await until(contains('waiting for backend sync'))
  const unexpected = failures.filter(message => !message.includes('ERR_BLOCKED_BY_CLIENT') && !message.includes('ERR_FAILED'))
  assert.deepEqual(unexpected, [])
  console.log('Offline demo recorded an early end and queued backend synchronization')
} finally {
  socket.close()
}




