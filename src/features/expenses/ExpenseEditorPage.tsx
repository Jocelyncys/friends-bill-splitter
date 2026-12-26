import { useEffect, useId, useRef, useState, type ChangeEvent, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useNavigate, useOutletContext, useParams, useSearchParams } from 'react-router-dom'
import { ConfirmDialog } from '../../components/ConfirmDialog'
import { FlowSteps } from '../../components/FlowSteps'
import { AlertIcon, CameraIcon, CheckIcon, ChevronDownIcon, ImageIcon, PlusIcon, TrashIcon } from '../../components/icons'
import type { ShellContext } from '../../components/shellContext'
import { shortDate } from '../../lib/shortDate'
import { useOnline } from '../../lib/useOnline'
import { deleteDraft, getDraft, saveDraft } from '../offline/draftDb'
import { isTransientSaveError } from '../offline/syncDrafts'
import { formatMoney } from '../../domain/money'
import type { EventHome } from '../events/eventRepository'
import { EventStatus } from '../events/EventStatus'
import { displayNames } from '../events/memberNames'
import { useEventHome } from '../events/useEventHome'
import {
  buildPayload,
  CHARGE_KINDS,
  centsToText,
  chargeCents,
  customDifference,
  draftFromPayload,
  itemCentsByPerson,
  parseMoneyToCents,
  parseQuantity,
  unitsTaken,
  validateDraft,
  type ChargeKind,
  type DraftCharge,
  type DraftItem,
  type DraftSplitMethod,
  type ExpenseDraft,
  type FormErrors,
} from './expenseForm'
import { createExpenseRepository, ExpenseSaveError, type SavedExpense, type SaveExpensePayload } from './expenseRepository'
import { recognizeReceipt } from '../ocr/ocrEngine'
import type { OcrProgress } from '../ocr/ocrProgress'
import { ScanProgress } from '../ocr/ScanProgress'
import { PaysList } from './PaysList'
import { parseReceipt, type ReceiptWarning } from './receiptParser'
import { paysRows, sharedEachText, signedMoney } from './shareText'
import { UnitStepper } from './UnitStepper'
import { itemShares } from '../../domain/allocation'

const METHODS: DraftSplitMethod[] = ['equal', 'custom', 'items', 'host_assignment']

function today(): string {
  const d = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

type OcrState = 'idle' | 'recognizing' | 'review' | 'failed'

const isUntouched = (items: DraftItem[]) => items.length === 1 && items[0].description === '' && items[0].price === ''

const blankItem = (): DraftItem => ({ id: crypto.randomUUID(), description: '', quantity: '1', price: '', assigneeIds: [] })

const isItemized = (method: DraftSplitMethod) => method === 'items' || method === 'host_assignment'

/** Fields that live under "More options"; an error in one of them opens it. */
const MORE_FIELDS: (keyof FormErrors)[] = ['payer', 'date', 'participants', 'shares']

/** True when payer, date, split method or people differ from what a new expense starts with. */
function differsFromDefaults(draft: ExpenseDraft, home: EventHome, defaultMethod: DraftSplitMethod): boolean {
  const everyone = home.members.map(m => m.userId)
  return (
    draft.payerUserId !== home.me.userId ||
    draft.expenseDate !== today() ||
    draft.splitMethod !== defaultMethod ||
    draft.participantIds.length !== everyone.length ||
    !everyone.every(id => draft.participantIds.includes(id))
  )
}

type Existing = { id: string; result: SavedExpense | 'failed' }

export function ExpenseEditorPage() {
  const { eventId = '', expenseId: editId } = useParams()
  const { t } = useTranslation()
  const draftId = useSearchParams()[0].get('draft')
  const state = useEventHome(eventId)
  // A saved expense being edited (/expenses/:expenseId/edit).
  const [existing, setExisting] = useState<Existing | null>(null)
  useEffect(() => {
    if (!editId) return
    let cancelled = false
    createExpenseRepository()
      .getExpense(editId)
      .then(
        result => !cancelled && setExisting({ id: editId, result }),
        () => !cancelled && setExisting({ id: editId, result: 'failed' }),
      )
    return () => {
      cancelled = true
    }
  }, [editId])
  // A saved draft being reopened (?draft=id). A missing draft opens a blank form.
  const [saved, setSaved] = useState<{ id: string; payload: SaveExpensePayload | null } | null>(null)
  useEffect(() => {
    if (!draftId) return
    let cancelled = false
    getDraft(draftId).then(
      found => !cancelled && setSaved({ id: draftId, payload: found?.payload ?? null }),
      () => !cancelled && setSaved({ id: draftId, payload: null }),
    )
    return () => {
      cancelled = true
    }
  }, [draftId])
  if (state.status !== 'ready') return <EventStatus state={state} />
  const { home } = state
  if (home.event.state === 'settled') {
    return (
      <main>
        <h1>{t(editId ? 'editor.editTitle' : 'editor.title')}</h1>
        <p className="muted">{t('event.settledNote')}</p>
        <Link to={`/event/${eventId}`}>{t('common.back')}</Link>
      </main>
    )
  }
  if (editId) {
    if (existing?.id !== editId) return <p role="status">{t('common.loading')}</p>
    const { result } = existing
    const allowed = result !== 'failed' && (home.me.role !== 'participant' || result.creatorUserId === home.me.userId)
    if (result === 'failed' || !allowed || result.payload.eventId !== eventId) {
      return (
        <main>
          <h1>{t('editor.editTitle')}</h1>
          <p role="alert" className="form-error">{t(result === 'failed' ? 'expenseError.expense_not_found' : 'expenseError.not_allowed')}</p>
          <Link to={`/event/${eventId}/expenses`}>{t('common.back')}</Link>
        </main>
      )
    }
    return (
      <EditorForm key={`edit:${editId}`} home={home} saved={result.payload} claims={result.claims} claimUnits={result.claimUnits} editing />
    )
  }
  if (draftId && saved?.id !== draftId) return <p role="status">{t('common.loading')}</p>
  return <EditorForm key={draftId ?? 'new'} home={home} saved={draftId ? saved?.payload ?? null : null} />
}

type EditorProps = {
  home: EventHome
  saved: SaveExpensePayload | null
  /** Editing a saved expense (not a local draft): Delete is offered and saving returns to the list. */
  editing?: boolean
  /** item id -> self-claimers; shown read-only, and such items never get allocations from this form. */
  claims?: Record<string, string[]>
  /** item id -> self-claimer -> units, on quantity > 1 items. */
  claimUnits?: Record<string, Record<string, number>>
}

function EditorForm({ home, saved, editing = false, claims = {}, claimUnits = {} }: EditorProps) {
  const labels = displayNames(home.members)
  const nameOf = (userId: string, fallback: string) => labels.get(userId) ?? fallback
  const { t, i18n } = useTranslation()
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const eventId = home.event.id
  const online = useOnline()
  const syncDrafts = useOutletContext<ShellContext | undefined>()?.syncDrafts
  // A reopened draft keeps its id: the server treats the resend as the same expense.
  const [expenseId] = useState(() => saved?.id ?? crypto.randomUUID())
  // Selects sit beside (not inside) their <label>: a wrapping label's text would include every option,
  // so e.g. "Custom amounts" made the split-method select match a search for the "Amount" field.
  const formId = useId()
  // A new expense from the scan flow starts itemized (friends claim items); everything else starts equal.
  const defaultMethod: DraftSplitMethod = !saved && searchParams.get('scan') === '1' ? 'items' : 'equal'
  const [draft, setDraft] = useState<ExpenseDraft>(() => saved ? draftFromPayload(saved) : {
    description: '',
    amount: '',
    payerUserId: home.me.userId,
    expenseDate: today(),
    splitMethod: defaultMethod,
    participantIds: home.members.map(m => m.userId),
    shares: {},
    items: [blankItem()],
  })
  // Payer, date, split method and people start tucked away, unless they already differ from the defaults.
  const [moreOpen, setMoreOpen] = useState(() => differsFromDefaults(draft, home, defaultMethod))
  const [errors, setErrors] = useState<FormErrors>({})
  const [serverError, setServerError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [confirmingDelete, setConfirmingDelete] = useState(false)
  const [ocrState, setOcrState] = useState<OcrState>('idle')
  const [ocrMessage, setOcrMessage] = useState('')
  const [scanProgress, setScanProgress] = useState<OcrProgress | null>(null)
  const [receiptUrl, setReceiptUrl] = useState<string | null>(null)
  // From the last scan: what to double-check (warnings) and the rows the reader was unsure about.
  const [scanWarnings, setScanWarnings] = useState<ReceiptWarning[]>([])
  const [checkIds, setCheckIds] = useState<ReadonlySet<string>>(() => new Set())
  const receiptUrlRef = useRef<string | null>(null)
  const scanRun = useRef(0)

  useEffect(() => () => {
    scanRun.current += 1 // ignore any OCR result that arrives after unmount
    if (receiptUrlRef.current) URL.revokeObjectURL(receiptUrlRef.current)
  }, [])

  // Amount (equal/custom) and Amount paid (itemized) are one field, so switching method keeps what was typed.
  const changeMethod = (method: DraftSplitMethod) => {
    if (!isItemized(method)) {
      scanRun.current += 1 // drop any in-flight scan; the scan UI is going away
      setOcrState('idle')
      setOcrMessage('')
    }
    setDraft(d => {
      // An empty Amount paid means "the items total": equal/custom start from it. A typed amount carries over as is.
      if (isItemized(d.splitMethod) && !isItemized(method) && d.amount.trim() === '') {
        const items = d.items.reduce((sum, item) => sum + (parseMoneyToCents(item.price) ?? 0), 0)
        return { ...d, splitMethod: method, amount: items >= 1 ? centsToText(items) : '' }
      }
      return { ...d, splitMethod: method }
    })
  }

  const chargeLabelFor = (kind: ChargeKind) => t(`editor.charges.kind.${kind}`)

  const scanReceipt = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    const run = ++scanRun.current
    if (receiptUrlRef.current) URL.revokeObjectURL(receiptUrlRef.current)
    const url = URL.createObjectURL(file)
    receiptUrlRef.current = url
    setReceiptUrl(url)
    setOcrState('recognizing')
    setOcrMessage('')
    setScanProgress({ stage: 'loading', loadedBytes: 0, totalBytes: 0, filesDone: 0, files: 3 })
    setScanWarnings([])
    setCheckIds(new Set())
    try {
      const lines = await recognizeReceipt(file, progress => {
        if (run === scanRun.current) setScanProgress(progress)
      })
      if (run !== scanRun.current) return
      setScanProgress({ stage: 'building' })
      // Let "Building items" reach the screen before the (synchronous) parse. A hidden tab gets no frames, so a
      // short timeout lets the parse finish there too.
      await new Promise<void>(resolve => {
        requestAnimationFrame(() => resolve())
        setTimeout(resolve, 50)
      })
      if (run !== scanRun.current) return
      const parsed = parseReceipt(lines)
      if (parsed.items.length === 0) throw new Error('no items')
      const scanned = parsed.items.map(item => ({
        id: crypto.randomUUID(),
        description: item.description,
        quantity: String(item.quantity),
        price: centsToText(item.totalCents),
        assigneeIds: [],
      }))
      setCheckIds(new Set(scanned.filter((_, i) => parsed.items[i].lowConfidence).map(item => item.id)))
      setScanWarnings(parsed.warnings)
      // The receipt's service charge, tax and discount lines, and its Total line (the amount paid), only describe the
      // scanned items, so they fill Tax & charges and Amount paid when the items replace an empty form. Amount paid
      // is filled only when the Total differs from the items plus the charges (the rest is rounding).
      const charges: DraftCharge[] = parsed.charges.map(c => ({
        id: crypto.randomUUID(),
        kind: c.kind,
        label: c.label || chargeLabelFor(c.kind),
        amount: centsToText(c.totalCents),
      }))
      const scannedCents =
        parsed.items.reduce((sum, item) => sum + item.totalCents, 0) +
        parsed.charges.reduce((sum, c) => sum + (c.kind === 'discount' ? -c.totalCents : c.totalCents), 0)
      const total = parsed.totalCents
      setDraft(d => {
        // The shop name fills a blank description; a typed one is kept.
        const description = d.description.trim() === '' && parsed.merchant ? parsed.merchant.slice(0, 120) : d.description
        if (!isUntouched(d.items) || (d.charges ?? []).length > 0) return { ...d, description, items: isUntouched(d.items) ? scanned : [...d.items, ...scanned] }
        return { ...d, description, items: scanned, charges, amount: total !== undefined && total !== scannedCents ? centsToText(total) : '' }
      })
      setScanProgress(null)
      setOcrMessage(t('editor.scan.reviewHint'))
      setOcrState('review')
    } catch {
      if (run !== scanRun.current) return
      setScanProgress(null)
      setOcrMessage(t('editor.scan.failed'))
      setOcrState('failed')
    }
  }

  const set = <K extends keyof ExpenseDraft>(key: K, value: ExpenseDraft[K]) => setDraft(d => ({ ...d, [key]: value }))
  const setItem = (index: number, patch: Partial<DraftItem>) =>
    set('items', draft.items.map((item, i) => (i === index ? { ...item, ...patch } : item)))
  // Editing a row the reader was unsure about counts as checking it.
  const editItem = (index: number, patch: Partial<DraftItem>) => {
    const id = draft.items[index].id
    if (checkIds.has(id)) setCheckIds(previous => new Set([...previous].filter(other => other !== id)))
    setItem(index, patch)
  }
  const toggleAssignee = (index: number, userId: string) => {
    const ids = draft.items[index].assigneeIds
    setItem(index, { assigneeIds: ids.includes(userId) ? ids.filter(id => id !== userId) : [...ids, userId] })
  }
  // Quantity > 1: a person with units is an assignee; 0 units takes them off the item.
  const setUnits = (index: number, userId: string, units: number) => {
    const item = draft.items[index]
    const others = item.assigneeIds.filter(id => id !== userId)
    const nextUnits = Object.fromEntries(others.map(id => [id, item.units?.[id] ?? 1]))
    if (units > 0) nextUnits[userId] = units
    setItem(index, { assigneeIds: units > 0 ? [...others, userId] : others, units: nextUnits })
  }
  const money = (cents: number) => formatMoney(cents, home.event.currency, i18n.language)
  const fieldError = (key: keyof FormErrors) => (errors[key] ? <p className="field-error">{t(`editor.errors.${errors[key]}`)}</p> : null)

  const canPickPayer = home.me.role !== 'participant'
  const itemized = isItemized(draft.splitMethod)
  // Scan flow (?scan=1) for a new expense: the photo pickers come first and Take photo has focus. Browsers only
  // open a file picker on a user gesture, so the user taps it; nothing is clicked for them.
  const scanFirst = itemized && searchParams.get('scan') === '1' && !editing && !saved
  // Both feed the same OCR flow. capture="environment" opens the rear camera on phones; desktop
  // browsers ignore it and show the file picker.
  const photoPicks = (
    <div className={scanFirst ? 'group__actions photo-picks photo-picks--first' : 'group__actions photo-picks'}>
      <label className={scanFirst ? 'file-pick file-pick--primary' : 'file-pick'}>
        <CameraIcon />
        {t('editor.scan.takePhoto')}
        <input type="file" accept="image/*" capture="environment" autoFocus={scanFirst} onChange={e => void scanReceipt(e)} />
      </label>
      <label className="file-pick">
        <ImageIcon />
        {t('editor.scan.choosePhoto')}
        <input type="file" accept="image/*" onChange={e => void scanReceipt(e)} />
      </label>
    </div>
  )
  const reviewing = itemized && ocrState === 'review'
  const itemsTotal = draft.items.reduce((sum, item) => sum + (parseMoneyToCents(item.price) ?? 0), 0)
  const charges = draft.charges ?? []
  const chargesTotal = charges.reduce((sum, c) => sum + (chargeCents(c) ?? 0), 0)
  const setCharge = (index: number, patch: Partial<DraftCharge>) =>
    set('charges', charges.map((c, i) => (i === index ? { ...c, ...patch } : c)))
  // Amount paid when typed (and valid), else the items plus the charges. Different from the items: the difference
  // is the discounts, tax and rounding.
  const paidCents = !itemized
    ? null
    : draft.amount.trim() !== '' ? parseMoneyToCents(draft.amount) : charges.length > 0 ? itemsTotal + chargesTotal : null
  const paidDifference = paidCents !== null && paidCents !== itemsTotal ? paidCents - itemsTotal : 0
  const difference = customDifference(draft.amount, draft.shares)
  const people = home.members.map(m => ({ id: m.userId, name: nameOf(m.userId, m.displayName) }))
  // Self-claimed items (friends-claim) count for their claimers: the server splits them with the same equal rule.
  const personItems =
    paidDifference !== 0
      ? itemCentsByPerson(
          draft.items.map(item =>
            item.assigneeIds.length > 0 ? item : { ...item, assigneeIds: claims[item.id] ?? [], units: claimUnits[item.id] ?? {} },
          ),
        )
      : null
  const pays = personItems && paidCents !== null ? paysRows(paidCents, personItems, people) : []

  const moreSummary = t('editor.more.summary', {
    payer: draft.payerUserId === home.me.userId ? t('editor.more.you') : nameOf(draft.payerUserId, '?'),
    date: draft.expenseDate === today()
      ? t('editor.more.today')
      : /^\d{4}-\d{2}-\d{2}$/.test(draft.expenseDate)
        ? shortDate(new Date(`${draft.expenseDate}T00:00:00`), i18n.language)
        : draft.expenseDate,
    split: draft.splitMethod === 'equal'
      ? t('editor.more.split.equal', { count: draft.participantIds.length })
      : t(`editor.more.split.${draft.splitMethod}`),
  })

  const hasPeople = draft.splitMethod === 'equal' || draft.splitMethod === 'custom'
  const moreControls = hasPeople ? `${formId}-more-fields ${formId}-more-people` : `${formId}-more-fields`

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setServerError(null)
    const result = validateDraft(draft)
    if (!result.ok) {
      if (MORE_FIELDS.some(key => result.errors[key])) setMoreOpen(true) // never hide an error
      return setErrors(result.errors)
    }
    setErrors({})
    setBusy(true)
    const payload = buildPayload({ id: expenseId, eventId, category: saved?.category }, result.values)
    const done = editing ? `/event/${eventId}/expenses` : `/event/${eventId}`
    // Offline (or the network dropped mid-save): keep the reviewed payload on this device. Images are never stored.
    const keepOnDevice = async () => {
      try {
        await saveDraft(payload)
        navigate(done)
      } catch {
        setServerError(t('expenseError.draft_failed'))
        setBusy(false)
      }
    }
    if (!online) return keepOnDevice()
    try {
      await createExpenseRepository().saveExpense(payload)
      if (saved && !editing) await deleteDraft(expenseId).catch(() => undefined)
      navigate(done)
      void syncDrafts?.()
    } catch (err) {
      if (isTransientSaveError(err)) return keepOnDevice()
      const code = err instanceof ExpenseSaveError ? err.formError.code : 'save_failed'
      setServerError(t(`expenseError.${code}`, { defaultValue: t('expenseError.save_failed') }))
      setBusy(false)
    }
  }

  const deleteExpense = async () => {
    setConfirmingDelete(false)
    setServerError(null)
    setBusy(true)
    try {
      await createExpenseRepository().deleteExpense(expenseId)
      navigate(`/event/${eventId}/expenses`)
    } catch (err) {
      // A generic save_failed verdict would say "could not save": report it as a failed delete instead.
      const code = err instanceof ExpenseSaveError && err.formError.code !== 'save_failed' ? err.formError.code : 'delete_failed'
      setServerError(t(`expenseError.${code}`, { defaultValue: t('expenseError.delete_failed') }))
      setBusy(false)
    }
  }

  return (
    <>
    {home.event.mode === 'single_bill' && <FlowSteps step={1} />}
    <main>
      <h1>{t(editing ? 'editor.editTitle' : 'editor.title')}</h1>
      {!online && <p role="status" className="muted">{t('editor.offlineHint')}</p>}
      <form className="form" onSubmit={e => void submit(e)} noValidate>
        {scanFirst && photoPicks}
        <div className="group">
          <label className="field">
            <span className="field__label">{t('editor.description')}</span>
            <input value={draft.description} onChange={e => set('description', e.target.value)} autoComplete="off" />
          </label>
          {fieldError('description')}

          <div className="segmented" role="group" aria-label={t('editor.splitHow')}>
            <button type="button" aria-pressed={draft.splitMethod === 'equal'} onClick={() => changeMethod('equal')}>
              {t('editor.method.equal')}
            </button>
            <button type="button" aria-pressed={itemized} onClick={() => !itemized && changeMethod('items')}>
              {t('editor.byItems')}
            </button>
          </div>

          {!itemized && (
            <>
              <label className="field">
                <span className="field__label">{t('editor.amount')}</span>
                <input inputMode="decimal" value={draft.amount} onChange={e => set('amount', e.target.value)} autoComplete="off" />
              </label>
              {fieldError('amount')}
            </>
          )}
        </div>

        {itemized && (
          <fieldset className="group">
            <legend className="group__legend">{t('editor.items')}</legend>
            {!scanFirst && photoPicks}
            {receiptUrl && <img className="receipt-preview" src={receiptUrl} alt={t('editor.scan.previewAlt')} />}
            {ocrState === 'recognizing' && scanProgress && <ScanProgress progress={scanProgress} />}
            <p className="group__status" aria-live="polite">{ocrState === 'idle' ? '' : ocrMessage}</p>
            {reviewing && scanWarnings.length > 0 && (
              <ul className="scan-warnings" aria-label={t('editor.scan.warningsTitle')}>
                {scanWarnings.map(warning => (
                  <li key={warning.kind}>
                    <AlertIcon />
                    <span>
                      {warning.kind === 'subtotal_mismatch'
                        ? t('editor.scan.warn.subtotal_mismatch', { items: money(warning.itemsCents), subtotal: money(warning.subtotalCents) })
                        : t(`editor.scan.warn.${warning.kind}`)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            {draft.items.map((item, index) => {
              const quantity = parseQuantity(item.quantity)
              const priceCents = parseMoneyToCents(item.price)
              const byUnit = quantity !== null && quantity > 1
              const itemName = item.description.trim() || t('editor.itemN', { n: index + 1 })
              const units = byUnit ? Object.fromEntries(item.assigneeIds.map(id => [id, item.units?.[id] ?? 1])) : {}
              const left = byUnit ? quantity - unitsTaken(units) : 0
              const shares = byUnit && priceCents !== null && left >= 0 ? itemShares({ totalCents: priceCents, quantity }, item.assigneeIds, units) : {}
              return (
                <div key={item.id} className={checkIds.has(item.id) ? 'item-row item-row--check' : 'item-row'}>
                  <label className="field field--wide">
                    <span className="field__label">{t('editor.itemDescription', { n: index + 1 })}</span>
                    <input value={item.description} onChange={e => editItem(index, { description: e.target.value })} autoComplete="off" />
                  </label>
                  <label className="field">
                    <span className="field__label">{t('editor.qty')}</span>
                    <input
                      aria-label={t('editor.itemQuantity', { n: index + 1 })}
                      inputMode="numeric"
                      value={item.quantity ?? '1'}
                      onChange={e => editItem(index, { quantity: e.target.value })}
                      autoComplete="off"
                    />
                  </label>
                  <label className="field">
                    <span className="field__label">{t('editor.itemPrice', { n: index + 1 })}</span>
                    <input inputMode="decimal" value={item.price} onChange={e => editItem(index, { price: e.target.value })} autoComplete="off" />
                  </label>
                  {draft.items.length > 1 ? (
                    <button type="button" className="quiet danger icon-button" onClick={() => set('items', draft.items.filter((_, i) => i !== index))}>
                      <TrashIcon />
                      <span className="sr-only">{t('editor.removeItem', { n: index + 1 })}</span>
                    </button>
                  ) : <span aria-hidden="true" />}
                  {checkIds.has(item.id) && (
                    <p className="note item-row__check">
                      <AlertIcon />
                      {t('editor.scan.checkRow')}
                    </p>
                  )}
                  {byUnit && priceCents !== null && (
                    <p className="note">{t('claim.unitPrice', { count: quantity, price: money(Math.round(priceCents / quantity)) })}</p>
                  )}
                  {draft.splitMethod === 'host_assignment' && (
                    <div className="who-had" role="group" aria-labelledby={`${formId}-who-${item.id}`}>
                      <span id={`${formId}-who-${item.id}`} className="field__label">{t('editor.whoHad', { n: index + 1 })}</span>
                      {byUnit ? (
                        <>
                          <div className="unit-list">
                            {home.members.map(m => {
                              const name = nameOf(m.userId, m.displayName)
                              const value = units[m.userId] ?? 0
                              return (
                                <div key={m.userId} className="unit-row">
                                  <span className="unit-row__name">{name}</span>
                                  <UnitStepper
                                    label={t('claim.unitsFor', { name, item: itemName })}
                                    value={value}
                                    max={value + Math.max(left, 0)}
                                    onChange={n => setUnits(index, m.userId, n)}
                                  >
                                    {money(shares[m.userId] ?? 0)}
                                  </UnitStepper>
                                </div>
                              )
                            })}
                          </div>
                          <p className="note" aria-live="polite">
                            {left > 0 ? t('claim.unitsLeft', { left, count: quantity }) : t('claim.noneLeft')}
                          </p>
                        </>
                      ) : (
                        <div className="who-had__people">
                          {home.members.map(m => {
                            const on = item.assigneeIds.includes(m.userId)
                            return (
                              <button key={m.userId} type="button" className="chip toggle-chip" aria-pressed={on} onClick={() => toggleAssignee(index, m.userId)}>
                                {on && <CheckIcon />}
                                {nameOf(m.userId, m.displayName)}
                              </button>
                            )
                          })}
                        </div>
                      )}
                    </div>
                  )}
                  {draft.splitMethod === 'items' && claims[item.id] && (
                    <p className="note">
                      {t('claim.claimedBy', {
                        names: claims[item.id]
                          .map(id => (byUnit ? t('claim.nameUnits', { name: nameOf(id, '?'), count: claimUnits[item.id]?.[id] ?? 1 }) : nameOf(id, '?')))
                          .join(', '),
                      })}
                    </p>
                  )}
                  {draft.splitMethod === 'items' && item.assigneeIds.length > 0 && (
                    <p className="note">
                      {t('claim.assignedTo', {
                        names: item.assigneeIds
                          .map(id => (byUnit ? t('claim.nameUnits', { name: nameOf(id, '?'), count: units[id] ?? 1 }) : nameOf(id, '?')))
                          .join(', '),
                      })}
                    </p>
                  )}
                  {!byUnit && item.assigneeIds.length > 1 && priceCents !== null && (
                    <p className="note">{sharedEachText(t, money, priceCents, item.assigneeIds.length)}</p>
                  )}
                </div>
              )
            })}
            <div className="group__actions">
              <button type="button" className="add-row" onClick={() => set('items', [...draft.items, blankItem()])}><PlusIcon />{t('editor.addItem')}</button>
            </div>
            <p className="group__total">{t('editor.total')} <strong className="amount">{money(itemsTotal)}</strong></p>
            {fieldError('items')}
            <div className="field" role="group" aria-labelledby={`${formId}-charges`}>
              <span id={`${formId}-charges`} className="field__label">{t('editor.charges.title')}</span>
              {charges.map((charge, index) => (
                <div key={charge.id} className="charge-row">
                  <select
                    aria-label={t('editor.charges.type', { n: index + 1 })}
                    value={charge.kind}
                    onChange={e => {
                      const kind = e.target.value as ChargeKind
                      setCharge(index, { kind, label: chargeLabelFor(kind) })
                    }}
                  >
                    {CHARGE_KINDS.map(kind => (
                      <option key={kind} value={kind}>{chargeLabelFor(kind)}</option>
                    ))}
                  </select>
                  <input
                    aria-label={t('editor.charges.amount', { name: charge.label })}
                    inputMode="decimal"
                    value={charge.amount}
                    onChange={e => setCharge(index, { amount: e.target.value })}
                    autoComplete="off"
                  />
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={t('editor.charges.remove', { name: charge.label })}
                    onClick={() => set('charges', charges.filter((_, i) => i !== index))}
                  >
                    <TrashIcon />
                  </button>
                </div>
              ))}
              <div className="group__actions">
                <button
                  type="button"
                  className="add-row"
                  onClick={() => {
                    // The first row is usually the service charge, then the tax.
                    const kind: ChargeKind = charges.some(c => c.kind === 'service') ? 'tax' : 'service'
                    set('charges', [...charges, { id: crypto.randomUUID(), kind, label: chargeLabelFor(kind), amount: '' }])
                  }}
                >
                  <PlusIcon />{t('editor.charges.add')}
                </button>
              </div>
            </div>
            <label className="field">
              <span className="field__label">{t('editor.paid.label')}</span>
              <input
                inputMode="decimal"
                value={draft.amount}
                placeholder={itemsTotal + chargesTotal > 0 ? centsToText(itemsTotal + chargesTotal) : undefined}
                onChange={e => set('amount', e.target.value)}
                autoComplete="off"
              />
            </label>
            <p className="group__hint" aria-live="polite">
              {paidDifference !== 0
                ? t('editor.paid.difference', { amount: signedMoney(money, paidDifference) })
                : t('editor.paid.hint')}
            </p>
            {fieldError('amount')}
            {paidDifference !== 0 && (
              <div className="bill-summary">
                {pays.length > 0 ? (
                  <PaysList rows={pays} label={t('claim.paysTitle')} money={money} />
                ) : (
                  <p className="note">{t('claim.paysWaiting')}</p>
                )}
              </div>
            )}
          </fieldset>
        )}

        <div className="group more-options">
          <button
            type="button"
            className="more-options__toggle"
            aria-expanded={moreOpen}
            aria-controls={moreOpen ? moreControls : undefined}
            aria-labelledby={`${formId}-more`}
            aria-describedby={moreOpen ? undefined : `${formId}-more-summary`}
            onClick={() => setMoreOpen(open => !open)}
          >
            <span className="more-options__text">
              <span id={`${formId}-more`} className="more-options__title">{t('editor.more.toggle')}</span>
              {!moreOpen && <span id={`${formId}-more-summary`} className="more-options__summary">{moreSummary}</span>}
            </span>
            <ChevronDownIcon />
          </button>
          {moreOpen && (
            <div id={`${formId}-more-fields`}>
              {canPickPayer ? (
                <div className="field">
                  <label className="field__label" htmlFor={`${formId}-payer`}>{t('editor.payer')}</label>
                  <select id={`${formId}-payer`} value={draft.payerUserId} onChange={e => set('payerUserId', e.target.value)}>
                    {home.members.map(m => (
                      <option key={m.userId} value={m.userId}>{nameOf(m.userId, m.displayName)}</option>
                    ))}
                  </select>
                </div>
              ) : (
                <p className="field field--static"><span className="field__label">{t('editor.payer')}</span> <strong>{nameOf(draft.payerUserId, home.me.displayName)}</strong></p>
              )}
              {fieldError('payer')}

              <label className="field">
                <span className="field__label">{t('editor.date')}</span>
                <input type="date" value={draft.expenseDate} onChange={e => set('expenseDate', e.target.value)} />
              </label>
              {fieldError('date')}

              <div className="field">
                <label className="field__label" htmlFor={`${formId}-split`}>{t('editor.splitMethod')}</label>
                <select id={`${formId}-split`} value={draft.splitMethod} onChange={e => changeMethod(e.target.value as DraftSplitMethod)}>
                  {METHODS.map(m => (
                    <option key={m} value={m}>{t(`editor.method.${m}`)}</option>
                  ))}
                </select>
              </div>
            </div>
          )}
        </div>

        {moreOpen && hasPeople && (
          <div id={`${formId}-more-people`} className="more-options__people">
            {draft.splitMethod === 'equal' && (
              <fieldset className="group">
                <legend className="group__legend">{t('editor.participants')}</legend>
                {home.members.map(m => (
                  <label key={m.userId} className="field field--check">
                    <input
                      type="checkbox"
                      checked={draft.participantIds.includes(m.userId)}
                      onChange={e =>
                        set('participantIds', e.target.checked ? [...draft.participantIds, m.userId] : draft.participantIds.filter(id => id !== m.userId))
                      }
                    />
                    {nameOf(m.userId, m.displayName)}
                  </label>
                ))}
                {fieldError('participants')}
              </fieldset>
            )}

            {draft.splitMethod === 'custom' && (
              <fieldset className="group">
                <legend className="group__legend">{t('editor.participants')}</legend>
                {home.members.map(m => (
                  <label key={m.userId} className="field">
                    <span className="field__label">{t('editor.shareFor', { name: nameOf(m.userId, m.displayName) })}</span>
                    <input
                      inputMode="decimal"
                      value={draft.shares[m.userId] ?? ''}
                      onChange={e => set('shares', { ...draft.shares, [m.userId]: e.target.value })}
                      autoComplete="off"
                    />
                  </label>
                ))}
                <p className="group__total" aria-live="polite">{t('editor.remaining', { amount: money(difference) })}</p>
                {fieldError('shares')}
              </fieldset>
            )}
          </div>
        )}

        {reviewing && (
          <button type="button" className="primary" onClick={() => { setOcrState('idle'); setOcrMessage('') }}>
            <CheckIcon />{t('editor.scan.confirm')}
          </button>
        )}

        {serverError && <p role="alert" className="form-error">{serverError}</p>}
        {!reviewing && (
          <button type="submit" className="primary" disabled={busy || (itemized && ocrState === 'recognizing')}>{busy ? t('editor.saving') : t('editor.save')}</button>
        )}
        {editing && (
          <button type="button" className="danger" disabled={busy || !online} onClick={() => setConfirmingDelete(true)}>
            <TrashIcon />{t('editor.delete')}
          </button>
        )}
      </form>
      {confirmingDelete && (
        <ConfirmDialog
          title={t('editor.deleteTitle')}
          confirmLabel={t('editor.deleteConfirm')}
          busy={busy}
          onCancel={() => setConfirmingDelete(false)}
          onConfirm={() => void deleteExpense()}
        >
          <p>{t('editor.deleteBody', { description: saved?.description ?? '' })}</p>
        </ConfirmDialog>
      )}
    </main>
    </>
  )
}
