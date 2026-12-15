import assert from 'node:assert/strict'
import { readFile, readdir, mkdir, writeFile } from 'node:fs/promises'
import { setTimeout as sleep } from 'node:timers/promises'

const [cdp, base, downloadPath, api = base] = process.argv.slice(2)
const tabs = await (await fetch(cdp + '/json/list')).json()
const tab = tabs.find(tab => tab.type === 'page' && tab.url === base) ?? tabs.find(tab => tab.type === 'page')
const socket = new WebSocket(tab.webSocketDebuggerUrl)
await new Promise((resolve, reject) => { socket.addEventListener('open', resolve); socket.addEventListener('error', reject) })
let id = 0
const calls = new Map()
const failures = []
socket.addEventListener('close', event => {
  for (const { reject } of calls.values()) reject(Error('Browser debugger closed: ' + event.code + ' ' + event.reason))
  calls.clear()
})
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

async function screenshot(name) {
  await mkdir('expo-captures', { recursive: true })
  const { data } = await send('Page.captureScreenshot', { format: 'png' })
  await writeFile('expo-captures/' + name + '.png', Buffer.from(data, 'base64'))
}

async function expo() {
  const size = width => send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false })
  await size(1440)
  await send('Page.addScriptToEvaluateOnNewDocument', { source: "window.tones=0; const osc=AudioContext.prototype.createOscillator; AudioContext.prototype.createOscillator=function(){window.tones++;return osc.call(this)}" })
  await send('Page.navigate', { url: base })
  await until(heading('Rehabilitation Overview'))
  await nav('/device', false)
  await set('Array.from(document.querySelectorAll("main select")).find(node => Array.from(node.options).some(option => option.value === "HARDWARE"))', 'HARDWARE')
  await until('JSON.parse(localStorage.getItem("kneecare-mode")) === "HARDWARE"')
  await nav('/', false)
  if (process.env.EXPO_QA === 'capture') {
    for (const width of [1440, 375]) {
      await size(width)
      await until(contains('HARDWARE'))
      assert.ok(await js('document.documentElement.scrollWidth <= innerWidth'))
      await screenshot('overview-' + width)
      await nav('/session', width < 981)
      assert.ok(await js('document.documentElement.scrollWidth <= innerWidth'))
      await screenshot('live-session-' + width)
      await nav('/', width < 981)
    }
    return
  }
  await nav('/exercises', false)
  assert.equal(await js('document.querySelectorAll(".exercise-demo").length'), 4)
  for (let i = 0; i < 4; i++) {
    const demo = 'document.querySelectorAll(".exercise-demo")[' + i + ']'
    await click(demo + '.querySelector("button")')
    await until(demo + '.innerText.includes("Movement phase")')
    await until(demo + '.innerText.includes("Return phase")')
    await until(demo + '.innerText.includes("Replay demonstration")')
  }
  await nav('/', false)
  await click('Array.from(document.querySelectorAll("main a")).find(a => a.textContent === "Set up a bench assignment")')
  await until(heading('Rehabilitation Plan'))
  await click(button('Edit plan'))
  await set('document.querySelector("main select")', 'slide')
  await click(button('Use engineering bench preset'))
  await set('document.querySelector("main select")', 'extension')
  await click(button('Use engineering bench preset'))
  await set('document.querySelectorAll("fieldset")[1].querySelector("input[placeholder]")', '60')
  const heel = index => 'Array.from(document.querySelectorAll("fieldset")[' + index + '].querySelectorAll("label")).find(label => label.textContent.startsWith("Heel (")).querySelector("input")'
  await set(heel(0), '8000')
  await set(heel(1), '12000')
  await set('document.querySelector("main input[type=password]")', 'wrong-test-token')
  await click(button('Save plan'))
  await until(contains('Authorization failed'))
  assert.equal(await js('document.querySelectorAll("fieldset").length'), 2)
  await set('document.querySelector("main input[type=password]")', 'expo-qa')
  await click(button('Save plan'))
  await until(contains('Open live session'))
  await nav('/session', false)
  await set('document.querySelector("#exercise")', 'slide')
  await click(button('Watch demo'))
  await click(button('Play demonstration'))
  await click(button('Pause demonstration'))
  await click(button('Enable sound / Test beep'))
  await until(contains('Sound enabled'))
  assert.equal(await js('window.tones'), 1)
  const imu = {connected: true, accel_m_s2: {x: 0, y: 0, z: 9.81}, gyro_deg_s: {x: 0, y: 0, z: 0}}
  const unavailable = {status: 'missing'}
  let sequence = 0
  const boot = String(Date.now())
  async function post(index, angle = null) {
    const data = {
      device_id: 'expo-qa-device', boot_id: boot, firmware_version: 'expo-test', source: 'HARDWARE',
      sequence: sequence++, timestamp: new Date().toISOString(), imu_thigh: imu,
      imu_shin: angle == null ? {connected: false, error: 'no_ack'} : imu,
      angle: angle == null ? null : {degrees: angle, algorithm: 'relative_gravity_dot_v1', validation: 'unvalidated'},
      calibration: {imu: angle == null ? 'uncalibrated' : 'calibrated', fsr: 'calibrated', progress: 100},
      fsr: {heel: {status:'ok',raw:500,voltage_v:3.2,calibration:'calibrated',baseline_v:0,
        adjusted_v:index * 4.096 / 32767}, medial_forefoot: unavailable,
        lateral_forefoot: {status:'invalid',error:'rail_or_range'}, toe: unavailable},
    }
    const r = await fetch(api + 'api/telemetry', {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)})
    assert.equal(r.status, 202, await r.text())
    await sleep(850)
  }
  const alertCount = () => js('Array.from(document.querySelectorAll(".event-list strong")).filter(node => node.textContent === "Heel load index limit reached").length')
  await post(0, 0)
  await until(contains('0.0'))
  await nav('/plan', false)
  await click('document.querySelector(\'main a[href*="start=1"][href*="exercise=slide"]\')')
  await until('Boolean(' + button('End session') + ')')
  await post(8000)
  await until(contains('Heel load index 8000 reached limit 8000'))
  await post(8700)
  assert.equal(await alertCount(), 1)
  await post(6500)
  await post(8000)
  assert.equal(await alertCount(), 2)
  assert.equal(await js('window.tones'), 3)
  await click(button('Mute'))
  await screenshot('expo-test-alert')
  await nav('/progress', false)
  assert.ok(await js(button('Preview history removal') + '.disabled'))
  await nav('/events', false)
  await until(contains('Heel load index limit reached'))
  await nav('/session', false)
  await click(button('Pause'))
  await post(26000)
  assert.equal(await alertCount(), 2)
  await click(button('Resume'))
  await sleep(600)
  assert.equal(await alertCount(), 2)
  await until(contains('Waiting for fresh telemetry.'), 8000)
  assert.equal(await alertCount(), 2)
  await click(button('End session'))
  await until(contains('Saved to backend.'))
  await send('Page.reload')
  await until(heading('Live Session'))
  await nav('/progress', false)
  await click(button('View details'))
  await until(contains('Session thresholds') + ' && ' + contains('Heel load index limit reached'))
  await post(0, 0)
  await nav('/exercises', false)
  await click('document.querySelector(\'main a[href*="start=1"][href*="exercise=extension"]\')')
  await until('Boolean(' + button('End session') + ')')
  await until(contains('records observations only'))
  await post(8000)
  assert.equal(await alertCount(), 0)
  await post(12000)
  assert.equal(await alertCount(), 1)
  await click(button('End session'))
  await until(contains('Saved to backend.'))
  const rows = await (await fetch(api + 'api/sessions?source=HARDWARE')).json()
  for (const [exercise, angleLimit, loadLimit, count] of [['slide',45,8000,2], ['extension',60,12000,1]]) {
    const row = rows.find(row => row.assignmentId === exercise)
    assert.ok(row)
    assert.ok(row.events.some(event => event.title === 'Session thresholds' &&
      event.description.includes('Upper alert ' + angleLimit) && event.description.includes('Load limits Heel ' + loadLimit)))
    assert.equal(row.events.filter(event => event.title === 'Heel load index limit reached').length, count)
  }
  await nav('/progress', false)
  await click(button('Preview history removal'))
  await until(contains('HARDWARE: 2 saved sessions'))
  await click(button('Cancel'))
  assert.equal((await (await fetch(api + 'api/sessions?source=HARDWARE')).json()).length, 2)
  await click(button('Preview history removal'))
  const reset = 'Array.from(document.querySelectorAll("main section")).find(section => section.querySelector("h2")?.textContent === "Clear recorded history")'
  await set(reset + '.querySelector("input:not([type=password])")', 'CLEAR HARDWARE')
  await set(reset + '.querySelector("input[type=password]")', 'expo-qa')
  await click(button('Clear HARDWARE history'))
  await until(contains('HARDWARE recorded history cleared.'))
  await send('Page.reload')
  await until(heading('Progress & Reports') + ' && ' + contains('Complete your first session'))
  assert.deepEqual(failures, [])
  console.log('Expo workflow passed: presets, demo pause, audio invocation, limits, stale, pause, independent FSR, and observation-only session')
}

try {
  if (process.env.EXPO_QA) {
    await send('Page.enable')
    await send('Runtime.enable')
    await expo()
  } else {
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
      await until(figure + '.querySelector("button").textContent === "Pause demonstration"')
      await until(figure + '.querySelector("button").textContent === "Replay demonstration"')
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
  await set('Array.from(document.querySelectorAll("main select")).find(node => Array.from(node.options).some(option => option.value === "HARDWARE"))', 'HARDWARE')
  await until(contains('disconnected') + ' || ' + contains('stale'))
  const packet = { device_id: 'browser-qa', boot_id: new Date().toISOString(), firmware_version: 'qa-1', sequence: 0,
    timestamp: new Date().toISOString(), source: 'HARDWARE', angle: null,
    imu_thigh: { connected: true, accel_m_s2: { x: 1.25, y: 0, z: 9.7 }, gyro_deg_s: { x: 0, y: 0, z: 0 } }, imu_shin: { connected: false, error: 'not_detected' },
    fsr: { heel: { status: 'ok', raw: 123, voltage_v: 0.015375, calibration: 'calibrated', baseline_v: 0.005, adjusted_v: 0.01, contact: false }, medial_forefoot: { status: 'missing' }, lateral_forefoot: { status: 'missing' }, toe: { status: 'invalid' } } }
  const response = await fetch(api + 'api/telemetry', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(packet) })
  assert.equal(response.status, 202)
  await until(contains('browser-qa') + ' && ' + contains('1.25 m/s\u00b2') + ' && ' + contains('Shin: IMU unavailable'))
  await nav('/pressure', true)
  await until(contains('123 ADC') + ' && ' + contains('Baseline 0.005 V'))
  await until('!' + contains('123 ADC'), 10000)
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
  await set('Array.from(document.querySelectorAll("main select")).find(node => Array.from(node.options).some(option => option.value === "HARDWARE"))', 'DEMO')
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
  }
} finally {
  socket.close()
}




