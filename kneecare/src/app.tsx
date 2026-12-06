import { Activity, Bell, BluetoothOff, CalendarDays, ChevronRight, ClipboardList, Footprints, Gauge, HeartPulse, LayoutDashboard, ListChecks, Menu, Play, Radio, TrendingUp, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Link, NavLink, Route, Routes, useLocation } from 'react-router'
import { Overview } from './overview'
import { WorkspacePage } from './workspace-page'
import { LiveSession } from './live-session'
import { sourceStatus } from './hardware'
import { useWorkspace } from './workspace-context'

const navigation = [
  { path: '/', name: 'Overview', icon: LayoutDashboard, group: 'Workspace' },
  { path: '/exercises', name: 'Exercise Library', icon: ListChecks, group: 'Workspace' },
  { path: '/plan', name: 'Rehabilitation Plan', icon: ClipboardList, group: 'Workspace' },
  { path: '/session', name: 'Live Session', icon: Play, group: 'Workspace' },
  { path: '/pressure', name: 'Plantar Pressure', icon: Footprints, group: 'Analysis' },
  { path: '/rom', name: 'Range of Motion', icon: Gauge, group: 'Analysis' },
  { path: '/progress', name: 'Progress & Reports', icon: TrendingUp, group: 'Analysis' },
  { path: '/device', name: 'Device & Calibration', icon: Radio, group: 'System' },
  { path: '/events', name: 'Alerts & Events', icon: Bell, group: 'System' },
]

export function App() {
  const { pathname } = useLocation()
  const { now, mode, online, device, message } = useWorkspace()
  const [open, setOpen] = useState(false)
  const current = navigation.find(item => item.path === pathname)
  const toggle = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLElement>(null)
  useEffect(() => {
    if (!open) return
    menu.current?.querySelector('a')?.focus()
    function escape(event: KeyboardEvent) {
      if (event.key === 'Escape') { setOpen(false); toggle.current?.focus() }
    }
    window.addEventListener('keydown', escape)
    return () => window.removeEventListener('keydown', escape)
  }, [open])
  const closeMenu = () => { setOpen(false); toggle.current?.focus() }
  return <div className="shell">
    {open && <button className="scrim" aria-label="Close navigation" onClick={closeMenu} />}
    <aside id="sidebar" ref={menu} className={open ? 'sidebar open' : 'sidebar'}>
      <Link to="/" className="brand" onClick={closeMenu}><span className="brand-icon"><HeartPulse size={23} /></span><span>Knee<span className="accent">Care</span><small>REHAB MONITOR</small></span></Link>
      <nav aria-label="Main navigation">{['Workspace', 'Analysis', 'System'].map(group => <div className="nav-group" key={group}>
        <p>{group}</p>
        {navigation.filter(item => item.group === group).map(({ path, name, icon: Icon }) => <NavLink key={path} to={path} end onClick={() => { if (open) closeMenu() }}><Icon size={18} /><span>{name}</span></NavLink>)}
      </div>)}</nav>
      <div className="sidebar-status">{device.state === 'connected' ? <Radio size={17} /> : <BluetoothOff size={17} />}<div><strong>{device.state === 'connected' ? 'Telemetry received' : device.state === 'stale' ? 'Telemetry stale' : 'Waiting for device'}</strong><small>{sourceStatus(mode, device, online)}</small></div></div>
    </aside>
    <div className="frame">
      <header className="topbar">
        <div className="breadcrumb"><button ref={toggle} className="icon-button mobile-toggle" aria-controls="sidebar" aria-label={open ? 'Close navigation' : 'Open navigation'} aria-expanded={open} onClick={() => setOpen(!open)}>{open ? <X size={21} /> : <Menu size={21} />}</button><span className="breadcrumb-group">{current?.group ?? 'Workspace'}</span><ChevronRight size={14} className="breadcrumb-group" /><strong>{current?.name ?? 'Page not found'}</strong></div>
        <div className="top-status"><span className="date"><CalendarDays size={15} />{new Intl.DateTimeFormat('en', { weekday: 'short', month: 'short', day: 'numeric' }).format(new Date(now))}</span><span className="badge demo"><Activity size={14} />{mode} mode</span></div>
      </header>
      <main>
        {message && <p className="notice" role="status">{message}</p>}
        <Routes><Route path="/" element={<Overview />} /><Route path="/session" element={null} />
          {navigation.filter(item => item.path !== '/' && item.path !== '/session').map(item => <Route key={item.path} path={item.path} element={<WorkspacePage title={item.name} path={item.path} />} />)}
          <Route path="*" element={<section className="panel"><h1>Page not found</h1><Link className="text-link" to="/">Return to overview</Link></section>} />
        </Routes>
        <div hidden={pathname !== '/session'}><LiveSession key={mode} visible={pathname === '/session'} /></div>
      </main>
    </div>
  </div>
}

