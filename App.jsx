import React from 'react';
import { createRoot } from 'react-dom/client';
import {
  ArrowDownToLine,
  ArrowRight,
  BadgeCheck,
  CalendarDays,
  Check,
  Clock3,
  Crown,
  LockKeyhole,
  LogOut,
  MapPin,
  Menu,
  Printer,
  Search,
  ShieldCheck,
  Ticket,
  X,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import i18n, { languageLocale, languageNames } from './i18n.js';
import './app.css';
import './app-state.css';

const API_ROOT = import.meta.env.VITE_API_URL || '';
const money = (amount) => new Intl.NumberFormat(languageLocale(i18n.resolvedLanguage), { style: 'currency', currency: 'ETB', currencyDisplay: 'code' }).format(Number(amount || 0));
const date = (value) => new Intl.DateTimeFormat(languageLocale(i18n.resolvedLanguage), { dateStyle: 'medium' }).format(new Date(value));
const dateTime = (value) => new Intl.DateTimeFormat(languageLocale(i18n.resolvedLanguage), { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value));
const pad = (number) => String(number).padStart(3, '0');

async function request(path, { auth, ...options } = {}) {
  const headers = new Headers(options.headers || {});
  if (options.body && !(options.body instanceof FormData)) headers.set('content-type', 'application/json');
  if (auth) headers.set('authorization', `Basic ${btoa(`${auth.username}:${auth.password}`)}`);
  let response;
  try { response = await fetch(`${API_ROOT}${path}`, { ...options, headers }); }
  catch { throw new Error(i18n.t('The server could not be reached. Check your connection and try again.')); }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = data.error || `Request failed (${response.status})`;
    const unavailableTicket = message.match(/^Ticket (\d{3}) is no longer available\.$/);
    const requestFailure = message.match(/^Request failed \((\d+)\)$/);
    throw new Error(unavailableTicket
      ? i18n.t('Ticket {{number}} is no longer available.', { number: unavailableTicket[1] })
      : requestFailure ? i18n.t('Request failed ({{status}})', { status: requestFailure[1] }) : i18n.t(message));
  }
  return data;
}

function App() {
  const { t } = useTranslation();
  const [roundData, setRoundData] = React.useState(null);
  const [loading, setLoading] = React.useState(true);
  const [loadError, setLoadError] = React.useState('');
  const [selected, setSelected] = React.useState([]);
  const [ticketDetail, setTicketDetail] = React.useState(null);
  const [query, setQuery] = React.useState('');
  const [reservation, setReservation] = React.useState(null);
  const [paymentProof, setPaymentProof] = React.useState(null);
  const [proofUploaded, setProofUploaded] = React.useState(false);
  const [proofError, setProofError] = React.useState('');
  const [proofPreviewUrl, setProofPreviewUrl] = React.useState('');
  const [customerForm, setCustomerForm] = React.useState({ full_name: '', phone: '', location: '' });
  const [reference, setReference] = React.useState('');
  const [lookup, setLookup] = React.useState(null);
  const [lookupProof, setLookupProof] = React.useState(null);
  const [lookupError, setLookupError] = React.useState('');
  const [admin, setAdmin] = React.useState(() => {
    try { return JSON.parse(sessionStorage.getItem('hurisa-admin') || 'null'); } catch { return null; }
  });
  const [adminMode, setAdminMode] = React.useState(false);
  const [adminData, setAdminData] = React.useState(null);
  const [adminError, setAdminError] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [notice, setNotice] = React.useState('');
  const [showLookup, setShowLookup] = React.useState(false);
  const [menuOpen, setMenuOpen] = React.useState(false);
  const [adminSearch, setAdminSearch] = React.useState('');
  const [roundForm, setRoundForm] = React.useState({ title: '', ticket_quantity: '500', ticket_price: '', opens_at: '', closes_at: '', prize_title: '', prize_description: '' });
  const [showRoundForm, setShowRoundForm] = React.useState(false);
  const [assignOpen, setAssignOpen] = React.useState(false);
  const [assignForm, setAssignForm] = React.useState({ full_name: '', phone: '', location: '', numbers: '' });
  const reservationRequest = React.useRef(null);

  const refreshRound = React.useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setLoadError('');
    try {
      const data = await request('/api/rounds');
      setRoundData(data);
      const available = new Set((data.tickets || []).filter((ticket) => ticket.status === 'available').map((ticket) => ticket.number));
      setSelected((current) => current.filter((number) => available.has(number)));
    }
    catch (error) { setLoadError(error.message); }
    finally { if (!silent) setLoading(false); }
  }, []);

  const refreshAdmin = React.useCallback(async (credentials = admin) => {
    if (!credentials) return;
    try {
      const [overview, reservations, tickets] = await Promise.all([
        request('/api/admin/overview', { auth: credentials }),
        request('/api/admin/reservations', { auth: credentials }),
        request('/api/admin/tickets', { auth: credentials }),
      ]);
      setAdminData({ ...overview, reservations, tickets });
      setAdminError('');
    } catch (error) {
      if (/401|authentication/i.test(error.message)) {
        setAdmin(null);
        sessionStorage.removeItem('hurisa-admin');
      }
      setAdminError(error.message);
    }
  }, [admin]);

  React.useEffect(() => { refreshRound(); }, [refreshRound]);
  React.useEffect(() => { document.documentElement.lang = i18n.resolvedLanguage || 'en'; }, [i18n.resolvedLanguage]);
  React.useEffect(() => {
    const timer = window.setInterval(() => refreshRound(true), 15000);
    return () => window.clearInterval(timer);
  }, [refreshRound]);
  React.useEffect(() => { if (adminMode && admin) refreshAdmin(admin); }, [adminMode, admin, refreshAdmin]);

  const round = roundData?.round;
  const tickets = roundData?.tickets || [];
  const normalizedQuery = query.trim().replace(/^#/, '');
  const visibleTickets = tickets.map((ticket) => round?.status === 'open' ? ticket : { ...ticket, status: ticket.status === 'available' ? 'closed' : ticket.status }).filter((ticket) => !normalizedQuery || pad(ticket.number).includes(normalizedQuery));

  function toggleTicket(number) {
    setSelected((current) => current.includes(number)
      ? current.filter((value) => value !== number)
      : current.length < 10 ? [...current, number].sort((a, b) => a - b) : current);
  }

  function chooseTicketDetail() {
    if (!ticketDetail || ticketDetail.status !== 'available') return;
    toggleTicket(ticketDetail.number);
    setTicketDetail(null);
  }

  async function submitReservation(event) {
    event.preventDefault();
    const proofFile = paymentProof;
    if (!proofFile) {
      setNotice(i18n.t('Choose a payment screenshot to continue.'));
      return;
    }
    setBusy(true);
    setNotice('');
    try {
      const payload = { ...customerForm, numbers: selected, language: i18n.resolvedLanguage || 'en' };
      const signature = JSON.stringify(payload);
      if (!reservationRequest.current || reservationRequest.current.signature !== signature) {
        reservationRequest.current = { signature, key: crypto.randomUUID() };
      }
      const result = await request('/api/reservations', {
        method: 'POST',
        body: JSON.stringify({ ...payload, idempotency_key: reservationRequest.current.key }),
      });
      reservationRequest.current = null;
      setReservation(result);
      setPaymentProof(null);
      setProofUploaded(false);
      setProofError('');
      setSelected([]);
      setCustomerForm({ full_name: '', phone: '', location: '' });
      try {
        await uploadProofForReservation(result.id, proofFile);
        setProofUploaded(true);
      } catch (error) {
        setProofError(error.message);
      }
      await refreshRound();
    } catch (error) { setNotice(error.message); }
    finally { setBusy(false); }
  }

  async function checkReference(event) {
    event.preventDefault();
    setLookup(null);
    setLookupProof(null);
    setLookupError('');
    try { setLookup(await request(`/api/reservations/${encodeURIComponent(reference.trim())}`)); }
    catch (error) { setLookupError(error.message); }
  }

  async function uploadProofForReservation(id, file) {
    if (!file) throw new Error(i18n.t('Choose a payment screenshot to continue.'));
    if (file.size > 1_500_000) throw new Error(i18n.t('Screenshot must be smaller than 1.5 MB.'));
    const form = new FormData();
    form.set('proof', file);
    return request(`/api/reservations/${encodeURIComponent(id)}/proof`, { method: 'POST', body: form });
  }

  async function submitPaymentProof(event) {
    event.preventDefault();
    setProofError('');
    setBusy(true);
    try {
      await uploadProofForReservation(reservation.id, paymentProof);
      setProofUploaded(true);
      setProofError('');
    } catch (error) { setProofError(error.message); }
    finally { setBusy(false); }
  }

  async function submitLookupProof(event) {
    event.preventDefault();
    setBusy(true);
    setLookupError('');
    try {
      await uploadProofForReservation(lookup.id, lookupProof);
      setLookup({ ...lookup, proof_uploaded: 1 });
      setLookupProof(null);
    } catch (error) { setLookupError(error.message); }
    finally { setBusy(false); }
  }

  async function viewPaymentProof(id) {
    setAdminError('');
    try {
      const response = await fetch(`${API_ROOT}/api/admin/reservations/${encodeURIComponent(id)}/proof`, {
        headers: { authorization: `Basic ${btoa(`${admin.username}:${admin.password}`)}` },
      });
      if (!response.ok) {
        const error = await response.json().catch(() => ({}));
        const message = error.error || `Request failed (${response.status})`;
        throw new Error(i18n.t(message));
      }
      if (proofPreviewUrl) URL.revokeObjectURL(proofPreviewUrl);
      setProofPreviewUrl(URL.createObjectURL(await response.blob()));
    } catch (error) { setAdminError(error.message); }
  }

  async function login(event) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const credentials = { username: form.get('username'), password: form.get('password') };
    setBusy(true);
    try {
      const data = await request('/api/admin/overview', { auth: credentials });
      sessionStorage.setItem('hurisa-admin', JSON.stringify(credentials));
      setAdmin(credentials);
      setAdminData(data);
      setAdminError('');
    } catch (error) { setAdminError(error.message); }
    finally { setBusy(false); }
  }

  async function reservationAction(id, action) {
    setBusy(true);
    setAdminError('');
    try {
      await request(`/api/admin/reservations/${encodeURIComponent(id)}/${action}`, { method: 'POST', auth: admin });
      await refreshAdmin(admin);
      await refreshRound();
    } catch (error) { setAdminError(error.message); }
    finally { setBusy(false); }
  }

  async function manualAssign() {
    const numbers = assignForm.numbers.split(',').map((value) => Number(value.trim()));
    setBusy(true);
    try {
      await request('/api/admin/assign', { method: 'POST', auth: admin, body: JSON.stringify({ ...assignForm, numbers }) });
      setAssignOpen(false);
      setAssignForm({ full_name: '', phone: '', location: '', numbers: '' });
      await refreshAdmin(admin);
      await refreshRound();
    } catch (error) { setAdminError(error.message); }
    finally { setBusy(false); }
  }

  async function submitManualAssign(event) {
    event.preventDefault();
    await manualAssign();
  }

  function printReceipt(item) {
    const escape = (value) => String(value ?? '').replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
    const receipt = window.open('', '_blank');
    if (!receipt) { setLookupError(i18n.t('Allow pop-ups to print your ticket receipt.')); return; }
    receipt.document.write(`<!doctype html><html><head><title>HURISA TICKET</title><style>body{font:14px Arial,sans-serif;color:#142337;max-width:520px;margin:50px auto;padding:24px;border:1px solid #dce2e8}h1{font-size:20px}p{line-height:1.6;color:#566578}.numbers{font-size:22px;font-weight:bold;padding:16px;background:#f4f6f8}@media print{body{margin:0}}</style></head><body><h1>HURISA TICKET</h1><p>${escape(t('Reservation receipt'))}</p><div class="numbers">${escape((item.numbers || []).map(pad).join(', '))}</div><p>${escape(t('Status: {{status}}', { status: t(item.status) }))}</p><p>${escape(t('Reference: {{id}}', { id: item.id }))}</p><p>${escape(t('Keep this reference to check your reservation.'))} ${escape(t('Payment is confirmed by the organizer.'))}</p><script>window.onload=()=>window.print()<\/script></body></html>`);
    receipt.document.close();
  }

  async function createRound(event) {
    event.preventDefault();
    setBusy(true);
    try {
      await request('/api/rounds', { method: 'POST', auth: admin, body: JSON.stringify({
        ...roundForm,
        ticket_quantity: Number(roundForm.ticket_quantity),
        ticket_price: Number(roundForm.ticket_price),
        status: 'draft',
      }) });
      setNotice(i18n.t('Lottery round created. Open it from the rounds list when it is ready.'));
      setShowRoundForm(false);
      await refreshAdmin(admin);
    } catch (error) { setAdminError(error.message); }
    finally { setBusy(false); }
  }

  async function roundAction(id, action) {
    setBusy(true);
    try {
      let body;
      if (action === 'announce') {
        const number = Number(window.prompt(i18n.t('Enter the paid winning ticket number')));
        if (!Number.isInteger(number) || number < 1) return;
        body = JSON.stringify({ ticket_number: number });
      }
      await request(`/api/admin/rounds/${id}/${action}`, { method: 'POST', auth: admin, body });
      await refreshAdmin(admin);
      await refreshRound();
    } catch (error) { setAdminError(error.message); }
    finally { setBusy(false); }
  }

  function exportReservations() {
    const rows = adminData?.reservations || [];
    const csv = [[t('Reference'), t('Status'), t('Name'), t('Phone'), t('Location'), t('Tickets'), t('Amount'), t('Proof uploaded'), t('Expires')], ...rows.map((row) => [row.id, t(row.status), row.full_name, row.phone, row.location, row.numbers, row.amount, row.proof_uploaded ? t('yes') : t('no'), row.expires_at])]
      .map((row) => row.map((cell) => `"${String(cell ?? '').replaceAll('"', '""')}"`).join(',')).join('\n');
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    link.download = 'hurisa-reservations.csv';
    link.click();
    URL.revokeObjectURL(link.href);
  }

  function printReport() {
    const escape = (value) => String(value ?? '').replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
    const ticketRows = (adminData?.tickets || []).map((ticket) => `<tr><td>${escape(ticket.round_title)}</td><td>${pad(ticket.number)}</td><td>${escape(t(ticket.ticket_status === 'winner' ? 'paid' : ticket.ticket_status))}</td><td>${escape(ticket.full_name || '')}</td><td>${escape(ticket.phone || '')}</td><td>${escape(ticket.reservation_id || '')}</td></tr>`).join('');
    const reservationRows = (adminData?.reservations || []).map((item) => `<tr><td>${escape(item.id)}</td><td>${escape(t(item.status))}</td><td>${escape(item.full_name)}</td><td>${escape(item.phone)}</td><td>${escape(item.location)}</td><td>${escape(String(item.numbers || '').split(',').map(pad).join(', '))}</td><td>${escape(money(item.amount))}</td></tr>`).join('');
    const report = window.open('', '_blank');
    if (!report) { setAdminError(i18n.t('Allow pop-ups to print or save the report as PDF.')); return; }
    report.document.write(`<!doctype html><html><head><title>${escape(t('HURISA TICKET records'))}</title><style>body{font:12px Arial,sans-serif;color:#142337;padding:24px}h1{font-size:21px}h2{font-size:15px;margin-top:30px}p{color:#667487;font-size:11px}table{width:100%;border-collapse:collapse;font-size:9px}th,td{text-align:left;padding:6px;border:1px solid #dce2e8;overflow-wrap:anywhere}th{background:#edf1f5}section{break-inside:avoid}@media print{body{padding:0}h2{break-after:avoid}}</style></head><body><h1>${escape(t('HURISA TICKET records'))}</h1><p>${escape(t('Generated {{date}}. Personal information is confidential.', { date: dateTime(new Date()) }))}</p><section><h2>${escape(t('Reservations ({{count}})', { count: (adminData?.reservations || []).length }))}</h2><table><thead><tr><th>${escape(t('Reference'))}</th><th>${escape(t('Status'))}</th><th>${escape(t('Customer'))}</th><th>${escape(t('Phone'))}</th><th>${escape(t('Location'))}</th><th>${escape(t('Tickets'))}</th><th>${escape(t('Amount'))}</th></tr></thead><tbody>${reservationRows}</tbody></table></section><section><h2>${escape(t('Ticket inventory ({{count}})', { count: (adminData?.tickets || []).length }))}</h2><table><thead><tr><th>${escape(t('Round name'))}</th><th>${escape(t('Ticket numbers'))}</th><th>${escape(t('Status'))}</th><th>${escape(t('Customer'))}</th><th>${escape(t('Phone'))}</th><th>${escape(t('Reference'))}</th></tr></thead><tbody>${ticketRows}</tbody></table></section><script>window.onload=()=>window.print()<\/script></body></html>`);
    report.document.close();
  }

  const filteredReservations = (adminData?.reservations || []).filter((item) =>
    `${item.id} ${item.full_name} ${item.phone} ${item.numbers}`.toLowerCase().includes(adminSearch.toLowerCase()));

  return <div className="app-shell">
    <header className="site-header">
      <a className="brand" href="#home" aria-label={t("Hurisa Ticket home")}><span className="brand-mark"><Ticket size={19} /></span><span>HURISA <b>TICKET</b></span></a>
      <button className="mobile-menu" aria-label={t("Toggle navigation")} onClick={() => setMenuOpen((value) => !value)}><Menu size={21} /></button>
      <nav className={menuOpen ? 'main-nav is-open' : 'main-nav'}>
        <a href="#home" onClick={() => setMenuOpen(false)}>{t("Home")}</a><a href="#tickets" onClick={() => setMenuOpen(false)}>{t("Tickets")}</a><a href="#how-it-works" onClick={() => setMenuOpen(false)}>{t("How it works")}</a>
      </nav>
      <div className="header-actions"><label className="language-select"><span className="sr-only">{t('Language')}</span><select aria-label={t('Language')} value={i18n.resolvedLanguage || 'en'} onChange={(event) => i18n.changeLanguage(event.target.value)}>{Object.entries(languageNames).map(([code, name]) => <option key={code} value={code}>{code === 'am' ? 'አማርኛ' : name}</option>)}</select></label><button className="text-button" onClick={() => setShowLookup(true)}><Search size={16} /> {t("Check reservation")}</button><button className="admin-entry" onClick={() => setAdminMode(true)}>{admin ? t('Organizer desk') : t('Organizer login')} <ArrowRight size={15} /></button></div>
    </header>

    {ticketDetail && <div className="modal-backdrop" role="presentation" onClick={(event) => { if (event.target === event.currentTarget) setTicketDetail(null); }}><section className="dialog ticket-detail-dialog" role="dialog" aria-modal="true" aria-labelledby="ticket-detail-title"><button className="dialog-close" onClick={() => setTicketDetail(null)} aria-label={t("Close")}><X size={19} /></button><span className="eyebrow">{t('Ticket details')}</span><h2 id="ticket-detail-title">{t('Number {{number}}', { number: pad(ticketDetail.number) })}</h2><span className={`status-pill status-${selected.includes(ticketDetail.number) ? 'selected' : ticketDetail.status}`}>{t(selected.includes(ticketDetail.number) ? 'Selected by you' : ticketDetail.status === 'available' ? 'Available' : ticketDetail.status === 'pending' ? 'Awaiting confirmation' : ticketDetail.status === 'closed' ? 'Round closed' : 'Taken')}</span><p>{t(ticketDetail.status === 'available' ? 'This ticket is available to reserve.' : ticketDetail.status === 'pending' ? 'This ticket is reserved and waiting for organizer confirmation.' : ticketDetail.status === 'closed' ? 'This round is closed to new reservations.' : 'This ticket has been confirmed and is unavailable.')}</p><div className="ticket-detail-price"><span>{t("Ticket price")}</span><strong>{money(round?.ticket_price)}</strong></div>{ticketDetail.status === 'available' && <button className="button primary full-width" disabled={!selected.includes(ticketDetail.number) && selected.length >= 10} onClick={chooseTicketDetail}>{t(selected.includes(ticketDetail.number) ? 'Remove from selection' : 'Select this ticket')} <Check size={16} /></button>}</section></div>}

    {adminMode ? <main className="admin-page">
      <div className="admin-heading"><div><span className="eyebrow">HURISA TICKET / ORGANIZER</span><h1>{t("Organizer desk")}</h1><p>{t("Manage your rounds, reservations, and confirmed payments.")}</p></div><div className="admin-heading-actions"><button className="button secondary" onClick={() => setAdminMode(false)}>{t("Public page")}</button>{admin && <button className="icon-button" title={t("Sign out")} onClick={() => { setAdmin(null); setAdminData(null); sessionStorage.removeItem('hurisa-admin'); }}><LogOut size={17} /></button>}</div></div>
      {!admin ? <form className="login-panel" onSubmit={login}><span className="login-icon"><LockKeyhole size={21} /></span><h2>{t("Organizer sign in")}</h2><p>{t("Use your administrator account to manage this lottery.")}</p><label>{t("Username")}<input name="username" autoComplete="username" required /></label><label>{t("Password")}<input name="password" type="password" autoComplete="current-password" required /></label>{adminError && <p className="inline-error">{adminError}</p>}<button className="button primary" disabled={busy}>{busy ? t('Signing in…') : t('Sign in')} <ArrowRight size={16} /></button></form> : <>
        {adminError && <div className="alert error-alert">{adminError}</div>}
        <div className="admin-toolbar"><span className="eyebrow">{adminData?.active_round?.title || t('Round overview')}</span><div><button className="button secondary" onClick={() => setAssignOpen(true)} disabled={busy}>{t("Assign tickets")}</button><button className="button secondary" onClick={exportReservations}><ArrowDownToLine size={16} /> {t("Export CSV")}</button><button className="button secondary" onClick={printReport}><Printer size={16} /> {t("Print / Save PDF")}</button><button className="button primary" onClick={() => setShowRoundForm((value) => !value)}>{showRoundForm ? <X size={16} /> : <CalendarDays size={16} />}{showRoundForm ? t('Close form') : t('New round')}</button></div></div>
        {assignOpen && <div className="modal-backdrop" role="presentation" onClick={(event) => { if (event.target === event.currentTarget && !busy) setAssignOpen(false); }}><section className="dialog" role="dialog" aria-modal="true" aria-labelledby="assign-title"><button className="dialog-close" onClick={() => setAssignOpen(false)} aria-label={t("Close")}><X size={19} /></button><span className="eyebrow">{t("ORGANIZER ACTION")}</span><h2 id="assign-title">{t("Assign tickets")}</h2><p>{t("Tickets are held as pending until you confirm payment.")}</p><form onSubmit={submitManualAssign}><label>{t("Customer name")}<input required value={assignForm.full_name} onChange={(e) => setAssignForm({ ...assignForm, full_name: e.target.value })} /></label><label>{t("Phone")}<input required type="tel" value={assignForm.phone} onChange={(e) => setAssignForm({ ...assignForm, phone: e.target.value })} /></label><label>{t('Location')}<input required value={assignForm.location} onChange={(e) => setAssignForm({ ...assignForm, location: e.target.value })} /></label><label>{t("Ticket numbers")}<input required placeholder={t('e.g. 12, 38, 104')} value={assignForm.numbers} onChange={(e) => setAssignForm({ ...assignForm, numbers: e.target.value })} /></label>{adminError && <p className="inline-error">{adminError}</p>}<button className="button primary" disabled={busy}>{busy ? t('Assigning…') : t('Assign as pending')} <ArrowRight size={16} /></button></form></section></div>}
        {adminData?.active_round && <div className="stat-grid"><article className="stat"><span>{t("Tickets total")}</span><strong>{adminData.stats?.total_tickets ?? adminData.active_round.ticket_quantity}</strong><small>{t("Active round")}</small></article><article className="stat"><span>{t("Available")}</span><strong>{adminData.stats?.available_tickets ?? '—'}</strong><small>{t("Open for reservation")}</small></article><article className="stat"><span>{t("Awaiting payment")}</span><strong>{adminData.stats?.pending_reservations ?? '—'}</strong><small>{t("Pending reservations")}</small></article><article className="stat"><span>{t("Confirmed payments")}</span><strong>{money(adminData.stats?.confirmed_amount)}</strong><small>{adminData.stats?.paid_reservations ?? 0} reservations</small></article></div>}
        {showRoundForm && <form className="round-form" onSubmit={createRound}><h2>{t("Create a lottery round")}</h2><div className="form-grid"><label>{t("Round name")}<input required value={roundForm.title} onChange={(e) => setRoundForm({ ...roundForm, title: e.target.value })} placeholder={t("e.g. New Year Draw")} /></label><label>{t("Ticket count")}<input type="number" min="1" max="5000" required value={roundForm.ticket_quantity} onChange={(e) => setRoundForm({ ...roundForm, ticket_quantity: e.target.value })} /></label><label>{t("Price per ticket (ETB)")}<input type="number" min="1" required value={roundForm.ticket_price} onChange={(e) => setRoundForm({ ...roundForm, ticket_price: e.target.value })} /></label><label>{t("Prize title")}<input value={roundForm.prize_title} onChange={(e) => setRoundForm({ ...roundForm, prize_title: e.target.value })} placeholder={t("e.g. Grand prize")} /></label><label>{t("Prize details")}<input value={roundForm.prize_description} onChange={(e) => setRoundForm({ ...roundForm, prize_description: e.target.value })} /></label><label>{t("Opens at")}<input type="datetime-local" value={roundForm.opens_at} onChange={(e) => setRoundForm({ ...roundForm, opens_at: e.target.value })} /></label><label>{t("Closes at")}<input type="datetime-local" value={roundForm.closes_at} onChange={(e) => setRoundForm({ ...roundForm, closes_at: e.target.value })} /></label></div><button className="button primary" disabled={busy}>{t("Create round")} <ArrowRight size={16} /></button></form>}
        <section className="admin-section"><div className="section-title"><div><span className="eyebrow">{t('Operations')}</span><h2>{t("Reservations")}</h2></div><div className="table-tools"><label className="search-box"><Search size={16} /><input value={adminSearch} onChange={(e) => setAdminSearch(e.target.value)} placeholder={t("Search name, phone, ticket, reference")} /></label></div></div>
          <div className="reservation-table-wrap"><table className="reservation-table"><thead><tr><th>{t("Customer")}</th><th>{t("Tickets")}</th><th>{t("Reservation")}</th><th>{t("Amount")}</th><th>{t("Action")}</th></tr></thead><tbody>{filteredReservations.map((item) => <tr key={item.id}><td><strong>{item.full_name}</strong><small>{item.phone} · {item.location}</small></td><td>{String(item.numbers || '').split(',').map((number) => pad(number)).join(', ')}</td><td><span className={`status-pill status-${item.status}`}>{t(item.status)}</span><small>{item.id.slice(0, 12)}</small><small className={item.proof_uploaded ? 'proof-received' : 'proof-needed'}>{item.proof_uploaded ? t('Payment proof received') : t('Payment proof required')}</small></td><td>{money(item.amount)}</td><td className="action-cell">{item.status === 'pending' ? <><button className="confirm-button" disabled={busy || !item.proof_uploaded} onClick={() => reservationAction(item.id, 'confirm')}><Check size={14} /> {t("Confirm")}</button>{item.proof_uploaded && <button className="confirm-button" disabled={busy} onClick={() => viewPaymentProof(item.id)}>{t("View proof")}</button>}<button className="reject-button" disabled={busy} onClick={() => reservationAction(item.id, 'reject')}>{t("Reject")}</button></> : item.status === 'paid' ? <button className="reject-button" disabled={busy} onClick={() => reservationAction(item.id, 'release')}>{t("Release tickets")}</button> : <span className="muted">—</span>}</td></tr>)}</tbody></table>{filteredReservations.length === 0 && <div className="table-empty">{t("No matching reservations.")}</div>}</div>
        </section>
        <section className="admin-section rounds-section"><div className="section-title"><div><span className="eyebrow">{t('Round management')}</span><h2>{t("Lottery rounds")}</h2></div></div>{(adminData?.rounds || []).map((item) => <div className="round-row" key={item.id}><div><strong>{item.title}</strong><small>{t('{{count}} tickets', { count: item.ticket_quantity })} · {money(item.ticket_price)} · {t(item.status)}</small></div><div className="round-actions">{item.status === 'draft' && <button className="confirm-button" onClick={() => roundAction(item.id, 'open')} disabled={busy}>{t("Open round")}</button>}{item.status === 'open' && <button className="reject-button" onClick={() => roundAction(item.id, 'close')} disabled={busy}>{t("Close round")}</button>}{item.status === 'closed' && <button className="confirm-button" onClick={() => roundAction(item.id, 'announce')} disabled={busy}>{t("Announce winner")}</button>}</div></div>)}</section>
      </>}
    </main> : <>
      <main id="home">
        <section className="hero"><div className="hero-inner"><div className="hero-copy"><span className="eyebrow light"><i className={round ? 'live-dot' : 'live-dot off'} />{round ? `${round.title} · ${t('NOW OPEN')}` : 'HURISA TICKET'}</span><h1>{t("Choose your number.")}<br /><em>{t("Make it count.")}</em></h1><p>{t("One ticket could turn an ordinary day into your moment. Choose your numbers and reserve securely.")}</p><a className="button gold" href="#tickets">{t("Choose tickets")} <ArrowRight size={16} /></a><div className="trust-line"><span><ShieldCheck size={15} /> {t("Secure reservation")}</span><span><MapPinIcon /> {t("Across Ethiopia")}</span></div></div><div className="hero-prize"><span className="prize-icon"><Crown size={22} /></span><span className="eyebrow light">{t("THIS ROUND'S PRIZE")}</span><h2>{round?.prize_title || t('The next big moment')}</h2><p>{round?.prize_description || t(round ? 'Prize details will be announced by the organizer.' : 'A new draw is being prepared.')}</p><div className="prize-rule" /><div className="round-detail"><span>{t("Ticket price")}</span><strong>{round ? money(round.ticket_price) : '—'}</strong></div><div className="round-detail"><span>{t("Tickets")}</span><strong>{round ? t('Tickets: {{count}} numbers', { count: round.ticket_quantity }) : t('No active round')}</strong></div></div></div><div className="hero-bottom"><span><span className="live-dot" /> {t("Transparent, organizer-confirmed draws")}</span><a href="#how-it-works">{t("How it works")} <ArrowRight size={14} /></a></div></section>
        <section className="ticket-section" id="tickets"><div className="content-width"><div className="section-title"><div><span className="eyebrow">{t('The draw')}</span><h2>{t("Pick your numbers")}</h2><p>{t("Choose up to 10 available tickets for this round.")}</p></div><div className="round-meta"><span><Clock3 size={15} /> {round?.closes_at ? t('Closes {{date}}', { date: date(round.closes_at) }) : round ? t('Round is open') : t('Waiting for next round')}</span><strong>{round ? money(round.ticket_price) : ''} <small>{t("/ ticket")}</small></strong></div></div>
          <div className="ticket-controls"><label className="search-box"><Search size={17} /><input aria-label={t("Search ticket number")} inputMode="numeric" value={query} onChange={(e) => setQuery(e.target.value.replace(/[^0-9]/g, '').slice(0, 3))} placeholder={t("Find a number, e.g. 042")} />{query && <button className="clear-search" onClick={() => setQuery('')} aria-label="Clear search"><X size={15} /></button>}</label><div className="ticket-legend"><span><i className="legend-dot available" />{t("Available")}</span><span><i className="legend-dot selected" />{t("Selected")}</span><span><i className="legend-dot pending" />{t("Awaiting confirmation")}</span><span><i className="legend-dot paid" />{t("Taken")}</span></div></div>
          {loadError && <div className="alert error-alert"><span>{loadError}</span><button onClick={refreshRound}>{t("Try again")}</button></div>}
          {loading ? <div className="loading-state"><span className="spinner" /> {t("Loading ticket numbers…")}</div> : !round ? <div className="empty-state"><Ticket size={23} /><strong>{t("No active lottery round")}</strong><span>{t("Check back soon for the next draw.")}</span></div> : <div className="ticket-grid" aria-label={t('Tickets')}>{visibleTickets.map((ticket) => <button key={ticket.number} className={`ticket-number ${ticket.status} ${selected.includes(ticket.number) ? 'selected' : ''}`} aria-label={t(selected.includes(ticket.number) ? 'Ticket {{number}}, selected by you' : 'Ticket {{number}}, {{status}}', { number: pad(ticket.number), status: t(ticket.status === 'winner' ? 'paid' : ticket.status) })} aria-pressed={selected.includes(ticket.number)} disabled={busy} onClick={() => setTicketDetail(ticket)}>{pad(ticket.number)}</button>)}</div>}
          {round && visibleTickets.length === 0 && !loading && <div className="no-results">{t('No ticket number matches “{{query}}”.', { query })}</div>}
          <div className="selection-bar"><div><strong>{t('{{count}} selected', { count: selected.length })}</strong><span>{selected.length ? selected.map(pad).join(', ') : t('Select available numbers to continue')}</span></div><button className="button primary" disabled={!selected.length || busy} onClick={() => setReservation('form')}>{t("Reserve tickets")} <ArrowRight size={16} /></button></div>
        </div></section>
        <section className="how-section" id="how-it-works"><div className="content-width"><span className="eyebrow">{t('Simple & secure')}</span><h2>{t("Three steps to your ticket")}</h2><div className="steps"><article><span>01</span><h3>{t("Choose a number")}</h3><p>{t("Browse the live ticket list and select up to ten available numbers.")}</p></article><article><span>02</span><h3>{t("Make your reservation")}</h3><p>{t("Share your contact details. Your tickets are held for 24 hours.")}</p></article><article><span>03</span><h3>{t("Confirm your payment")}</h3><p>{t("Follow the payment instructions. The organizer confirms your ticket after payment.")}</p></article></div></div></section>
      </main>
      <footer><a className="brand" href="#home"><span className="brand-mark"><Ticket size={18} /></span><span>HURISA <b>TICKET</b></span></a><span>{t("Fair, clear, and made for everyone.")}</span><button className="text-button" onClick={() => setShowLookup(true)}>{t("Check reservation")} <ArrowRight size={14} /></button></footer>
    </>}

    {showLookup && <div className="modal-backdrop" role="presentation" onClick={(event) => { if (event.target === event.currentTarget) { setShowLookup(false); setLookup(null); setLookupError(''); } }}><section className="dialog" role="dialog" aria-modal="true" aria-labelledby="lookup-title"><button className="dialog-close" onClick={() => setShowLookup(false)} aria-label={t("Close")}><X size={19} /></button><span className="eyebrow">{t('Reservation lookup')}</span><h2 id="lookup-title">{t("Check your ticket")}</h2><p>{t("Enter the reference you received when you reserved.")}</p><form onSubmit={checkReference}><label>{t("Reservation reference")}<input autoFocus value={reference} onChange={(e) => setReference(e.target.value)} placeholder={t("e.g. 8c14…")} required /></label><button className="button primary" type="submit">{t("Check status")} <ArrowRight size={16} /></button></form>{lookupError && <p className="inline-error">{lookupError}</p>}{lookup && <div className="lookup-result"><div><span className={`status-pill status-${lookup.status}`}>{t(lookup.status)}</span><strong>{lookup.numbers?.map((number) => pad(number)).join(', ')}</strong></div><p>{lookup.status === 'pending' ? t('Payment is awaiting organizer confirmation. Complete payment and submit its screenshot.') : lookup.status === 'paid' ? t('Payment confirmed. Your tickets are confirmed for this draw.') : t('Reservation {{status}}. Contact the organizer for help.', { status: t(lookup.status) })}</p><small>Reference: {lookup.id}</small><button className="button secondary full-width" onClick={() => printReceipt(lookup)}><Printer size={15} /> {t("Print ticket receipt")}</button>{lookup.status === 'pending' && !lookup.proof_uploaded && <form className="proof-upload-form" onSubmit={submitLookupProof}><label>{t("Payment screenshot")}<input type="file" accept="image/jpeg,image/png,image/webp" required onChange={(event) => setLookupProof(event.target.files?.[0] || null)} /></label><small>{t("Required before the organizer can confirm payment. JPG, PNG, or WebP, up to 1.5 MB.")}</small><button className="button primary full-width" disabled={busy}>{busy ? t('Uploading…') : t('Upload payment screenshot')} <ArrowRight size={16} /></button></form>}{lookup.proof_uploaded ? <p className="proof-success">{t("Payment screenshot received. The organizer will verify it.")}</p> : null}</div>}</section></div>}
    {reservation === 'form' && <div className="modal-backdrop" role="presentation" onClick={(event) => { if (event.target === event.currentTarget && !busy) setReservation(null); }}><section className="dialog reservation-dialog" role="dialog" aria-modal="true" aria-labelledby="reserve-title"><button className="dialog-close" onClick={() => !busy && setReservation(null)} aria-label={t("Close")}><X size={19} /></button><span className="eyebrow">{t('Secure reservation')}</span><h2 id="reserve-title">{t("Your tickets, held for you")}</h2><div className="chosen-summary"><span>{selected.map(pad).join(', ')}</span><strong>{money(selected.length * (round?.ticket_price || 0))}</strong></div><p className="form-note"><Clock3 size={15} /> {t("Your reservation will be held for 24 hours while you complete payment.")}</p><form onSubmit={submitReservation}><label>{t("Full name")}<input autoComplete="name" maxLength="120" required value={customerForm.full_name} onChange={(e) => setCustomerForm({ ...customerForm, full_name: e.target.value })} /></label><label>{t("Phone number")}<input autoComplete="tel" type="tel" inputMode="tel" maxLength="32" required placeholder="09… or +251…" value={customerForm.phone} onChange={(e) => setCustomerForm({ ...customerForm, phone: e.target.value })} /></label><label>{t("City or location")}<input maxLength="120" required placeholder={t("e.g. Addis Ababa")} value={customerForm.location} onChange={(e) => setCustomerForm({ ...customerForm, location: e.target.value })} /></label><label>{t("Payment screenshot")}<input type="file" accept="image/jpeg,image/png,image/webp" required onChange={(event) => setPaymentProof(event.target.files?.[0] || null)} /></label><small>{t("Required before the organizer can confirm payment. JPG, PNG, or WebP, up to 1.5 MB.")}</small>{notice && <p className="inline-error">{notice}</p>}<button className="button primary full-width" disabled={busy}>{busy ? t('Reserving…') : t('Reserve tickets')} <ArrowRight size={16} /></button><small className="privacy-note"><ShieldCheck size={13} /> {t("Your contact information is only visible to the organizer.")}</small></form></section></div>}
    {reservation && reservation !== 'form' && <div className="modal-backdrop"><section className="dialog success-dialog" role="dialog" aria-modal="true"><span className="success-icon"><BadgeCheck size={27} /></span><span className="eyebrow">{t('Reservation created')}</span><h2>{t("Numbers held for you.")}</h2><p>{t("Your reservation reference is private. Keep it safe to check the status later.")}</p><div className="reference-box"><span>{t("REFERENCE")}</span><strong>{reservation.id}</strong></div>{reservation.telegram_bot_username && <div className="telegram-connect"><a className="button secondary full-width" href={`https://t.me/${reservation.telegram_bot_username}?start=${encodeURIComponent(reservation.id)}`} target="_blank" rel="noreferrer">{t('Connect Telegram for updates')} <ArrowRight size={16} /></a><small>{t('Open Telegram and press Start to receive updates in {{language}}.', { language: i18n.resolvedLanguage === 'am' ? 'አማርኛ' : languageNames[i18n.resolvedLanguage] || 'English' })}</small></div>}<div className="payment-instructions"><h3>{t("Next steps")}</h3><p>{reservation.payment_instructions || t('Choose your payment method and include your reservation reference.')}</p><span><Clock3 size={15} /> {t('Hold expires {{date}}', { date: reservation.expires_at ? dateTime(reservation.expires_at) : t('in 24 hours') })}</span></div>{!proofUploaded && <form className="proof-upload-form" onSubmit={submitPaymentProof}><label>{t("Payment screenshot")}<input type="file" accept="image/jpeg,image/png,image/webp" required onChange={(event) => setPaymentProof(event.target.files?.[0] || null)} /></label><small>{t("Required before the organizer can confirm payment. JPG, PNG, or WebP, up to 1.5 MB.")}</small>{proofError && <p className="inline-error">{proofError}</p>}<button className="button primary full-width" disabled={busy || proofUploaded}>{busy ? 'Uploading…' : proofUploaded ? 'Screenshot uploaded' : 'Upload payment screenshot'} <ArrowRight size={16} /></button></form>}{proofUploaded && <><p className="proof-success">{t("Screenshot received. Your reservation remains pending until the organizer verifies payment.")}</p><button className="button secondary full-width" onClick={() => { setReservation(null); setShowLookup(true); setReference(reservation.id); }}>{t("Done")} <Check size={16} /></button></>}</section></div>}
    {proofPreviewUrl && <div className="modal-backdrop" role="presentation" onClick={(event) => { if (event.target === event.currentTarget) { URL.revokeObjectURL(proofPreviewUrl); setProofPreviewUrl(''); } }}><section className="dialog proof-preview-dialog" role="dialog" aria-modal="true" aria-label={t("Payment screenshot")}><button className="dialog-close" onClick={() => { URL.revokeObjectURL(proofPreviewUrl); setProofPreviewUrl(''); }} aria-label={t("Close")}><X size={19} /></button><img src={proofPreviewUrl} alt="Customer payment screenshot" /></section></div>}
    {notice && !reservation && <div className="toast" role="status">{notice}<button onClick={() => setNotice('')} aria-label={t("Dismiss")}><X size={15} /></button></div>}
  </div>;
}

function MapPinIcon() { return <MapPin size={15} aria-hidden="true" />; }

createRoot(document.getElementById('root')).render(<App />);
