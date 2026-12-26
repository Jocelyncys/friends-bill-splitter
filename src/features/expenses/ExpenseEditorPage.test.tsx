import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ExpenseEditorPage } from './ExpenseEditorPage'
import { ExpenseSaveError } from './expenseRepository'
import '../../i18n'

const saveExpense = vi.fn()
const getExpense = vi.fn()
const deleteExpense = vi.fn()
const getEventHome = vi.fn()
const recognizeReceipt = vi.fn()
const saveDraft = vi.fn()
const getDraft = vi.fn()
const deleteDraft = vi.fn()
vi.mock('../offline/draftDb', () => ({
  saveDraft: (...args: unknown[]) => saveDraft(...args),
  getDraft: (...args: unknown[]) => getDraft(...args),
  deleteDraft: (...args: unknown[]) => deleteDraft(...args),
}))
vi.mock('../ocr/ocrEngine', () => ({ recognizeReceipt: (...args: unknown[]) => recognizeReceipt(...args) }))
vi.mock('./expenseRepository', async importOriginal => ({
  ...(await importOriginal<typeof import('./expenseRepository')>()),
  createExpenseRepository: () => ({ saveExpense, getExpense, deleteExpense }),
}))
vi.mock('../events/eventRepository', () => ({ createEventRepository: () => ({ getEventHome }) }))

const home = {
  event: { id: 'ev-1', name: 'Penang Trip', mode: 'trip_event', currency: 'MYR', state: 'open', revision: 1 },
  me: { userId: 'u-a', role: 'participant', displayName: 'Alice' },
  members: [
    { userId: 'u-a', role: 'participant', displayName: 'Alice' },
    { userId: 'u-b', role: 'owner', displayName: 'Bob' },
  ],
  expenses: [],
  groupTotalCents: 0,
  attention: [],
}

function renderEditor(entry = '/event/ev-1/expenses/new') {
  render(
    <MemoryRouter initialEntries={[entry]}>
      <Routes>
        <Route path="/event/:eventId/expenses/new" element={<ExpenseEditorPage />} />
        <Route path="/event/:eventId/expenses/:expenseId/edit" element={<ExpenseEditorPage />} />
        <Route path="/event/:eventId/expenses" element={<p>expense list</p>} />
        <Route path="/event/:eventId" element={<p>event home</p>} />
      </Routes>
    </MemoryRouter>,
  )
}

async function openMore() {
  const toggle = await screen.findByRole('button', { name: 'More options' })
  if (toggle.getAttribute('aria-expanded') !== 'true') await userEvent.click(toggle)
}

function localToday() {
  const d = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

async function fillSimple() {
  await userEvent.type(await screen.findByLabelText('Description'), 'Dinner')
  await userEvent.type(screen.getByLabelText('Amount'), '10.01')
}

beforeEach(() => {
  saveExpense.mockReset()
  getExpense.mockReset()
  deleteExpense.mockReset()
  getEventHome.mockReset()
  recognizeReceipt.mockReset()
  saveDraft.mockReset().mockResolvedValue(undefined)
  getDraft.mockReset()
  deleteDraft.mockReset().mockResolvedValue(undefined)
  URL.createObjectURL = vi.fn()
  URL.revokeObjectURL = vi.fn()
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:receipt')
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  getEventHome.mockResolvedValue(home)
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('ExpenseEditorPage', () => {
  it('submits an equal split of a simple expense', async () => {
    saveExpense.mockResolvedValue({ id: 'x' })
    renderEditor()
    await fillSimple()
    await userEvent.click(screen.getByRole('button', { name: 'Save expense' }))

    expect(await screen.findByText('event home')).toBeInTheDocument()
    expect(saveExpense).toHaveBeenCalledTimes(1)
    const payload = saveExpense.mock.calls[0][0]
    expect(payload).toMatchObject({
      eventId: 'ev-1',
      payerUserId: 'u-a',
      description: 'Dinner',
      totalCents: 1001,
      splitMethod: 'equal',
      items: [],
      allocations: [
        { itemId: null, participantUserId: 'u-a', amountCents: 501 },
        { itemId: null, participantUserId: 'u-b', amountCents: 500 },
      ],
    })
    expect(payload.id).toMatch(/^[0-9a-f-]{36}$/)
  })

  it('shows a translated message for allocation_mismatch', async () => {
    saveExpense.mockRejectedValue(new ExpenseSaveError({ field: 'allocations', code: 'allocation_mismatch' }, new Error('x')))
    renderEditor()
    await fillSimple()
    await userEvent.click(screen.getByRole('button', { name: 'Save expense' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('The split does not add up to the total.')
  })

  describe('offline drafts', () => {
    const save = () => userEvent.click(screen.getByRole('button', { name: 'Save expense' }))

    it('saves a draft on this device instead of calling the server while offline', async () => {
      vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
      renderEditor()
      expect(await screen.findByText(/You are offline/)).toBeInTheDocument()
      await fillSimple()
      await save()
      expect(await screen.findByText('event home')).toBeInTheDocument()
      expect(saveExpense).not.toHaveBeenCalled()
      expect(saveDraft).toHaveBeenCalledTimes(1)
      expect(saveDraft.mock.calls[0][0]).toMatchObject({ eventId: 'ev-1', description: 'Dinner', totalCents: 1001, splitMethod: 'equal' })
    })

    it('keeps a draft when the network fails mid-save, with the same id the server saw', async () => {
      saveExpense.mockRejectedValue(new TypeError('Failed to fetch'))
      renderEditor()
      await fillSimple()
      await save()
      expect(await screen.findByText('event home')).toBeInTheDocument()
      expect(saveDraft.mock.calls[0][0].id).toBe(saveExpense.mock.calls[0][0].id)
    })

    it('keeps a draft when the repository reports a network_error', async () => {
      saveExpense.mockRejectedValue(new ExpenseSaveError({ code: 'network_error' }, new Error('x')))
      renderEditor()
      await fillSimple()
      await save()
      expect(await screen.findByText('event home')).toBeInTheDocument()
      expect(saveDraft).toHaveBeenCalledTimes(1)
    })

    it('shows a persistent server failure (save_failed) as an error instead of waiting to sync', async () => {
      saveExpense.mockRejectedValue(new ExpenseSaveError({ code: 'save_failed' }, new Error('x')))
      renderEditor()
      await fillSimple()
      await save()
      expect(await screen.findByRole('alert')).toHaveTextContent('Could not save the expense. Please try again.')
      expect(saveDraft).not.toHaveBeenCalled()
    })

    it('does not keep a draft when the server rejects the expense', async () => {
      saveExpense.mockRejectedValue(new ExpenseSaveError({ code: 'event_not_open' }, new Error('x')))
      renderEditor()
      await fillSimple()
      await save()
      expect(await screen.findByRole('alert')).toHaveTextContent('This event is closed')
      expect(saveDraft).not.toHaveBeenCalled()
    })

    it('says so when the draft cannot be stored on this device', async () => {
      vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
      saveDraft.mockRejectedValue(new Error('quota'))
      renderEditor()
      await fillSimple()
      await save()
      expect(await screen.findByRole('alert')).toHaveTextContent('Could not save the expense on this device')
    })

    it('reopens a failed draft prefilled, resends it with the same id and removes it', async () => {
      getDraft.mockResolvedValue({
        id: 'draft-9',
        eventId: 'ev-1',
        status: 'failed',
        updatedAt: 1,
        payload: {
          id: 'draft-9',
          eventId: 'ev-1',
          payerUserId: 'u-a',
          description: 'Lunch',
          expenseDate: '2026-10-20',
          totalCents: 2000,
          splitMethod: 'equal',
          items: [],
          allocations: [
            { itemId: null, participantUserId: 'u-a', amountCents: 1000 },
            { itemId: null, participantUserId: 'u-b', amountCents: 1000 },
          ],
        },
      })
      saveExpense.mockResolvedValue({ id: 'draft-9' })
      renderEditor('/event/ev-1/expenses/new?draft=draft-9')
      expect(await screen.findByLabelText('Description')).toHaveValue('Lunch')
      expect(screen.getByLabelText('Amount')).toHaveValue('20.00')
      await save()
      expect(await screen.findByText('event home')).toBeInTheDocument()
      expect(saveExpense).toHaveBeenCalledWith(expect.objectContaining({ id: 'draft-9', totalCents: 2000 }))
      expect(deleteDraft).toHaveBeenCalledWith('draft-9')
    })
  })

  describe('receipt scan', () => {
    const photo = () => new File(['x'], 'receipt.jpg', { type: 'image/jpeg' })
    const pick = async () => userEvent.upload(await screen.findByLabelText('Choose photo'), photo())

    it('opens itemized with a gallery picker and a rear-camera picker when scan=1', async () => {
      renderEditor('/event/ev-1/expenses/new?scan=1')
      const choose = await screen.findByLabelText('Choose photo')
      expect(choose).toHaveAttribute('accept', 'image/*')
      expect(choose).not.toHaveAttribute('capture')
      const take = screen.getByLabelText('Take photo')
      expect(take).toHaveAttribute('type', 'file')
      expect(take).toHaveAttribute('accept', 'image/*')
      expect(take).toHaveAttribute('capture', 'environment')
    })

    it('puts Take photo first and focuses it when scan=1', async () => {
      renderEditor('/event/ev-1/expenses/new?scan=1')
      const take = await screen.findByLabelText('Take photo')
      expect(take).toHaveFocus()
      const description = screen.getByLabelText('Description')
      expect(take.compareDocumentPosition(description) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    })

    it('keeps the photo pickers inside the items without scan=1', async () => {
      renderEditor()
      await openMore()
      await userEvent.selectOptions(screen.getByLabelText('Split method'), 'items')
      const take = screen.getByLabelText('Take photo')
      expect(take).not.toHaveFocus()
      const description = screen.getByLabelText('Description')
      expect(take.compareDocumentPosition(description) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy()
    })

    it('reads a photo from the camera input through the same review flow', async () => {
      recognizeReceipt.mockResolvedValue(['TEH O 3.00'])
      renderEditor('/event/ev-1/expenses/new?scan=1')
      await userEvent.upload(await screen.findByLabelText('Take photo'), photo())
      expect(await screen.findByDisplayValue('TEH O')).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Confirm items' })).toBeInTheDocument()
    })

    it('fills Tax & charges from the receipt, leaving Amount paid empty when they add up to the Total', async () => {
      recognizeReceipt.mockResolvedValue(['NASI LEMAK 12.50', 'Voucher -2.00', 'SST 6% 0.63', 'Total (MYR) 11.13 11.13'])
      saveExpense.mockResolvedValue({ id: 'x' })
      renderEditor('/event/ev-1/expenses/new?scan=1')
      await pick()
      expect(await screen.findByDisplayValue('NASI LEMAK')).toBeInTheDocument()
      expect(screen.getByLabelText('Voucher amount')).toHaveValue('2.00')
      expect(screen.getByLabelText('Charge 1 type')).toHaveValue('discount')
      expect(screen.getByLabelText('SST 6% amount')).toHaveValue('0.63')
      expect(screen.getByLabelText('Amount paid')).toHaveValue('')
      expect(screen.getByText('Discounts, tax and rounding: −RM 1.37')).toBeInTheDocument()
      await userEvent.click(screen.getByRole('button', { name: 'Confirm items' }))
      await userEvent.type(screen.getByLabelText('Description'), 'Breakfast')
      await userEvent.click(screen.getByRole('button', { name: 'Save expense' }))
      await waitFor(() => expect(saveExpense).toHaveBeenCalledTimes(1))
      expect(saveExpense.mock.calls[0][0]).toMatchObject({
        totalCents: 1113,
        adjustments: [
          { kind: 'discount', label: 'Voucher', amountCents: -200, sortOrder: 0 },
          { kind: 'tax', label: 'SST 6%', amountCents: 63, sortOrder: 1 },
        ],
      })
    })

    it('fills Amount paid with the Total when the charges leave a rounding difference', async () => {
      recognizeReceipt.mockResolvedValue(['FRIED RICE 24.00', 'Service Charge 10% 2.40', 'Rounding 0.02', 'TOTAL 26.42'])
      renderEditor('/event/ev-1/expenses/new?scan=1')
      await pick()
      expect(await screen.findByLabelText('Service Charge 10% amount')).toHaveValue('2.40')
      expect(screen.getByLabelText('Amount paid')).toHaveValue('26.42')
    })

    it('leaves Amount paid empty when the receipt total equals the items, even if something was typed before', async () => {
      recognizeReceipt.mockResolvedValue(['NASI LEMAK 12.50', 'TEH O 3.00', 'TOTAL 15.50'])
      renderEditor('/event/ev-1/expenses/new?scan=1')
      await userEvent.type(await screen.findByLabelText('Amount paid'), '99')
      await pick()
      expect(await screen.findByDisplayValue('NASI LEMAK')).toBeInTheDocument()
      expect(screen.getByLabelText('Amount paid')).toHaveValue('')
    })

    it('still finishes the scan in a hidden tab, where no animation frames come', async () => {
      recognizeReceipt.mockResolvedValue(['TEH O 3.00'])
      vi.stubGlobal('requestAnimationFrame', () => 0)
      try {
        renderEditor('/event/ev-1/expenses/new?scan=1')
        await pick()
        expect(await screen.findByDisplayValue('TEH O')).toBeInTheDocument()
      } finally {
        vi.unstubAllGlobals()
      }
    })

    it('disables save while recognizing', async () => {
      recognizeReceipt.mockReturnValue(new Promise(() => {}))
      renderEditor('/event/ev-1/expenses/new?scan=1')
      await pick()
      const bar = await screen.findByRole('progressbar', { name: 'Reading the receipt' })
      expect(bar).toHaveAttribute('aria-valuenow', '0')
      expect(screen.getByText('Loading the reader')).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Save expense' })).toBeDisabled()
    })

    it('moves one progress bar through the reader’s stages', async () => {
      let report: (progress: unknown) => void = () => {}
      let finish: (lines: string[]) => void = () => {}
      recognizeReceipt.mockImplementation((_file: File, onProgress: (progress: unknown) => void) => {
        report = onProgress
        onProgress({ stage: 'loading', loadedBytes: 0, totalBytes: 0, filesDone: 0, files: 3 })
        return new Promise<string[]>(r => { finish = r })
      })
      renderEditor('/event/ev-1/expenses/new?scan=1')
      await pick()
      const bar = await screen.findByRole('progressbar', { name: 'Reading the receipt' })
      act(() => report({ stage: 'loading', loadedBytes: 12_500_000, totalBytes: 25_000_000, filesDone: 1, files: 3 }))
      expect(bar).toHaveAttribute('aria-valuenow', '28')
      expect(screen.getByText('12.5 of 25.0 MB')).toBeInTheDocument()
      act(() => report({ stage: 'starting' }))
      expect(bar).toHaveAttribute('aria-valuenow', '55')
      expect(screen.getByText('Starting the reader')).toBeInTheDocument()
      act(() => report({ stage: 'reading' }))
      expect(bar).toHaveAttribute('aria-valuenow', '65')
      expect(screen.getByText('Reading your receipt')).toBeInTheDocument()
      // Building items gets one frame on screen before the parse runs.
      const frames: FrameRequestCallback[] = []
      vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb))
      try {
        await act(async () => finish(['TEH O 3.00']))
        expect(bar).toHaveAttribute('aria-valuenow', '92')
        expect(screen.getByText('Building items')).toBeInTheDocument()
        await act(async () => frames.forEach(cb => cb(0)))
      } finally {
        vi.unstubAllGlobals()
      }
      expect(await screen.findByDisplayValue('TEH O')).toBeInTheDocument()
      expect(screen.queryByRole('progressbar')).not.toBeInTheDocument()
    })

    it('reviews parsed rows, lets the user edit them, and saves only after Confirm + Save', async () => {
      recognizeReceipt.mockResolvedValue(['NASI LEMAK 12.50', 'TEH O 3.00', 'TOTAL 15.50'])
      saveExpense.mockResolvedValue({ id: 'x' })
      renderEditor('/event/ev-1/expenses/new?scan=1')
      await pick()

      expect(await screen.findByDisplayValue('NASI LEMAK')).toBeInTheDocument()
      expect(screen.getByDisplayValue('12.50')).toBeInTheDocument()
      expect(screen.getByDisplayValue('TEH O')).toBeInTheDocument()
      expect(screen.getByAltText('Receipt photo preview')).toHaveAttribute('src', 'blob:receipt')
      expect(screen.queryByRole('button', { name: 'Save expense' })).not.toBeInTheDocument()

      await userEvent.clear(screen.getByLabelText('Item 2 price'))
      await userEvent.type(screen.getByLabelText('Item 2 price'), '4.00')
      expect(saveExpense).not.toHaveBeenCalled()

      await userEvent.click(screen.getByRole('button', { name: 'Confirm items' }))
      expect(saveExpense).not.toHaveBeenCalled()
      await userEvent.type(screen.getByLabelText('Description'), 'Lunch')
      await userEvent.click(screen.getByRole('button', { name: 'Save expense' }))

      await waitFor(() => expect(saveExpense).toHaveBeenCalledTimes(1))
      expect(saveExpense.mock.calls[0][0]).toMatchObject({
        totalCents: 1650,
        items: [{ description: 'NASI LEMAK', totalCents: 1250 }, { description: 'TEH O', totalCents: 400 }],
      })
    })

    it('lets the user save again after switching away from itemized during review', async () => {
      recognizeReceipt.mockResolvedValue(['TEH O 3.00'])
      renderEditor('/event/ev-1/expenses/new?scan=1')
      await pick()
      await screen.findByRole('button', { name: 'Confirm items' })
      await openMore()
      await userEvent.selectOptions(screen.getByLabelText('Split method'), 'equal')
      expect(screen.getByRole('button', { name: 'Save expense' })).toBeEnabled()
    })

    it('cancels an in-flight scan when switching away from itemized', async () => {
      let finish: (lines: string[]) => void = () => {}
      recognizeReceipt.mockReturnValue(new Promise<string[]>(r => { finish = r }))
      renderEditor('/event/ev-1/expenses/new?scan=1')
      await pick()
      await openMore()
      await userEvent.selectOptions(screen.getByLabelText('Split method'), 'equal')
      expect(screen.getByRole('button', { name: 'Save expense' })).toBeEnabled()
      finish(['TEH O 3.00'])
      await userEvent.selectOptions(screen.getByLabelText('Split method'), 'items')
      expect(screen.queryByDisplayValue('TEH O')).not.toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Save expense' })).toBeEnabled()
    })

    it('does not wipe rows the user already typed', async () => {
      recognizeReceipt.mockRejectedValueOnce(new Error('x')).mockResolvedValueOnce(['TEH O 3.00'])
      renderEditor('/event/ev-1/expenses/new?scan=1')
      await userEvent.type(await screen.findByLabelText('Item 1 name'), 'Kopi')
      await pick()
      await screen.findByText('Could not read this receipt. Enter the items by hand.')
      expect(screen.getByLabelText('Item 1 name')).toHaveValue('Kopi')
      await pick()
      expect(await screen.findByDisplayValue('TEH O')).toBeInTheDocument()
      expect(screen.getByDisplayValue('Kopi')).toBeInTheDocument()
    })

    it('announces a failure, keeps the preview and falls back to an empty manual row', async () => {
      recognizeReceipt.mockRejectedValue(new Error('model failed'))
      renderEditor('/event/ev-1/expenses/new?scan=1')
      await pick()

      const note = await screen.findByText('Could not read this receipt. Enter the items by hand.')
      expect(note).toHaveAttribute('aria-live', 'polite')
      expect(screen.getByAltText('Receipt photo preview')).toBeInTheDocument()
      expect(within(screen.getByRole('group', { name: 'Items' })).getByLabelText('Item 1 name')).toHaveValue('')
      expect(screen.getByRole('button', { name: 'Save expense' })).toBeEnabled()
      expect(saveExpense).not.toHaveBeenCalled()
    })
  })
})

describe('ExpenseEditorPage (itemized, several people and amount paid)', () => {
  const save = () => userEvent.click(screen.getByRole('button', { name: 'Save expense' }))

  async function startHostAssign() {
    renderEditor()
    await userEvent.type(await screen.findByLabelText('Description'), 'Dinner')
    await openMore()
    await userEvent.selectOptions(screen.getByLabelText('Split method'), 'host_assignment')
  }
  async function fillItem(n: number, name: string, price: string, people: string[]) {
    if (n > 1) await userEvent.click(screen.getByRole('button', { name: 'Add item' }))
    await userEvent.type(screen.getByLabelText(`Item ${n} name`), name)
    await userEvent.type(screen.getByLabelText(`Item ${n} price`), price)
    const who = screen.getByRole('group', { name: `Who had Item ${n}` })
    for (const person of people) await userEvent.click(within(who).getByRole('button', { name: person }))
  }
  it('assigns one item to several people and splits it equally', async () => {
    saveExpense.mockResolvedValue({ id: 'x' })
    await startHostAssign()
    await fillItem(1, 'Platter', '8', ['Alice', 'Bob'])
    const who = screen.getByRole('group', { name: 'Who had Item 1' })
    expect(within(who).getByRole('button', { name: 'Alice' })).toHaveAttribute('aria-pressed', 'true')
    expect(within(who).getByRole('button', { name: 'Bob' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByText('Shared by 2, RM 4.00 each')).toBeInTheDocument()
    // Tapping again takes a person off the item.
    await userEvent.click(within(who).getByRole('button', { name: 'Bob' }))
    expect(within(who).getByRole('button', { name: 'Bob' })).toHaveAttribute('aria-pressed', 'false')
    expect(screen.queryByText(/Shared by/)).not.toBeInTheDocument()
    await userEvent.click(within(who).getByRole('button', { name: 'Bob' }))
    await save()
    await waitFor(() => expect(saveExpense).toHaveBeenCalledTimes(1))
    expect(saveExpense.mock.calls[0][0]).toMatchObject({
      splitMethod: 'host_assignment',
      totalCents: 800,
      allocations: [
        { participantUserId: 'u-a', amountCents: 400 },
        { participantUserId: 'u-b', amountCents: 400 },
      ],
    })
  })

  it('shows an uneven split as a range', async () => {
    await startHostAssign()
    await fillItem(1, 'Platter', '0.05', ['Alice', 'Bob'])
    expect(screen.getByText('Shared by 2, RM 0.02 to RM 0.03 each')).toBeInTheDocument()
  })

  it('reopens a saved item shared by two people with both selected', async () => {
    getExpense.mockResolvedValue({
      creatorUserId: 'u-a',
      claims: {},
      payload: {
        id: 'x-3', eventId: 'ev-1', payerUserId: 'u-a', description: 'Dinner', category: 'food', expenseDate: '2026-10-20',
        totalCents: 800, splitMethod: 'host_assignment',
        items: [{ id: 'it-1', description: 'Platter', quantity: 1, totalCents: 800, sortOrder: 0 }],
        allocations: [
          { itemId: 'it-1', participantUserId: 'u-a', amountCents: 400 },
          { itemId: 'it-1', participantUserId: 'u-b', amountCents: 400 },
        ],
        adjustments: [],
      },
    })
    saveExpense.mockResolvedValue({ id: 'x-3' })
    renderEditor('/event/ev-1/expenses/x-3/edit')
    const who = await screen.findByRole('group', { name: 'Who had Item 1' })
    expect(within(who).getByRole('button', { name: 'Alice' })).toHaveAttribute('aria-pressed', 'true')
    expect(within(who).getByRole('button', { name: 'Bob' })).toHaveAttribute('aria-pressed', 'true')
    await save()
    await waitFor(() => expect(saveExpense).toHaveBeenCalledTimes(1))
    expect(saveExpense.mock.calls[0][0].allocations).toHaveLength(2)
  })

  it('saves a lower amount paid as one difference and shows what each person pays', async () => {
    saveExpense.mockResolvedValue({ id: 'x' })
    await startHostAssign()
    await fillItem(1, 'Rice', '11.11', ['Alice'])
    await fillItem(2, 'Pork', '17.46', ['Bob'])
    const paid = screen.getByLabelText('Amount paid')
    expect(paid).toHaveAttribute('placeholder', '28.57')
    expect(screen.queryByRole('list', { name: 'What each person pays' })).not.toBeInTheDocument()
    await userEvent.type(paid, '25')
    expect(screen.getByText('Discounts, tax and rounding: −RM 3.57')).toHaveAttribute('aria-live', 'polite')
    const pays = screen.getByRole('list', { name: 'What each person pays' })
    expect(within(pays).getByText('Items RM 11.11 → pays RM 9.72')).toBeInTheDocument()
    expect(within(pays).getByText('Items RM 17.46 → pays RM 15.28')).toBeInTheDocument()

    await save()
    await waitFor(() => expect(saveExpense).toHaveBeenCalledTimes(1))
    expect(saveExpense.mock.calls[0][0]).toMatchObject({
      totalCents: 2500,
      adjustments: [{ kind: 'other', label: null, amountCents: -357, sortOrder: 0 }],
    })
  })

  it('shows a higher amount paid (service charge) as a plus', async () => {
    await startHostAssign()
    await fillItem(1, 'Rice', '10', ['Alice'])
    await userEvent.type(screen.getByLabelText('Amount paid'), '11.20')
    expect(screen.getByText('Discounts, tax and rounding: +RM 1.20')).toBeInTheDocument()
  })

  it('saves a service charge and a discount as their own rows, adding them to the items', async () => {
    saveExpense.mockResolvedValue({ id: 'x' })
    await startHostAssign()
    await fillItem(1, 'Rice', '10', ['Alice'])
    await userEvent.click(screen.getByRole('button', { name: 'Add tax or charge' }))
    await userEvent.type(screen.getByLabelText('Service charge amount'), '1')
    await userEvent.click(screen.getByRole('button', { name: 'Add tax or charge' }))
    await userEvent.selectOptions(screen.getByLabelText('Charge 2 type'), 'discount')
    await userEvent.type(screen.getByLabelText('Discount amount'), '0.50')
    expect(screen.getByLabelText('Amount paid')).toHaveAttribute('placeholder', '10.50')
    await save()
    await waitFor(() => expect(saveExpense).toHaveBeenCalledTimes(1))
    expect(saveExpense.mock.calls[0][0]).toMatchObject({
      totalCents: 1050,
      adjustments: [
        { kind: 'service', label: 'Service charge', amountCents: 100, sortOrder: 0 },
        { kind: 'discount', label: 'Discount', amountCents: -50, sortOrder: 1 },
      ],
    })
  })

  it('switches between Split equally and By items without opening More options', async () => {
    renderEditor()
    const how = await screen.findByRole('group', { name: 'How to split' })
    expect(within(how).getByRole('button', { name: 'Split equally' })).toHaveAttribute('aria-pressed', 'true')
    await userEvent.click(within(how).getByRole('button', { name: 'By items' }))
    expect(within(how).getByRole('button', { name: 'By items' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByLabelText('Item 1 name')).toBeInTheDocument()
    await userEvent.click(within(how).getByRole('button', { name: 'Split equally' }))
    expect(screen.queryByLabelText('Item 1 name')).not.toBeInTheDocument()
  })

  it('sends no adjustment when Amount paid is empty or equals the items', async () => {
    saveExpense.mockResolvedValue({ id: 'x' })
    await startHostAssign()
    await fillItem(1, 'Rice', '10', ['Alice'])
    await userEvent.type(screen.getByLabelText('Amount paid'), '10.00')
    expect(screen.queryByText(/Discounts, tax and rounding/)).not.toBeInTheDocument()
    await save()
    await waitFor(() => expect(saveExpense).toHaveBeenCalledTimes(1))
    expect(saveExpense.mock.calls[0][0]).toMatchObject({ totalCents: 1000, adjustments: [] })
  })

  it('blocks an Amount paid that is not money', async () => {
    await startHostAssign()
    await fillItem(1, 'Rice', '10', ['Alice'])
    await userEvent.type(screen.getByLabelText('Amount paid'), '0')
    await save()
    expect(await screen.findByText('Enter an amount of at least 0.01 with up to 2 decimal places.')).toBeInTheDocument()
    expect(saveExpense).not.toHaveBeenCalled()
  })

  it('counts self-claims of a friends-claim expense, so what each person pays shows once every item has someone', async () => {
    getExpense.mockResolvedValue({
      creatorUserId: 'u-a',
      claims: { 'it-1': ['u-b'] },
      payload: {
        id: 'x-4', eventId: 'ev-1', payerUserId: 'u-a', description: 'Hawker', category: 'other', expenseDate: '2026-10-20',
        totalCents: 2500, splitMethod: 'item_claim',
        items: [
          { id: 'it-1', description: 'Pork', quantity: 1, totalCents: 1746, sortOrder: 0 },
          { id: 'it-2', description: 'Rice', quantity: 1, totalCents: 1111, sortOrder: 1 },
        ],
        allocations: [{ itemId: 'it-2', participantUserId: 'u-a', amountCents: 1111 }],
        adjustments: [{ id: 'ad-1', kind: 'discount', label: 'Voucher', amountCents: -357, sortOrder: 0 }],
      },
    })
    renderEditor('/event/ev-1/expenses/x-4/edit')
    const pays = await screen.findByRole('list', { name: 'What each person pays' })
    // The saved voucher comes back as its own row; Amount paid stays empty (items plus charges).
    expect(screen.getByLabelText('Amount paid')).toHaveValue('')
    expect(screen.getByLabelText('Voucher amount')).toHaveValue('3.57')
    expect(within(pays).getByText('Items RM 11.11 → pays RM 9.72')).toBeInTheDocument()
    expect(within(pays).getByText('Items RM 17.46 → pays RM 15.28')).toBeInTheDocument()
  })

  it('carries Amount paid over as the total when switching to an equal split, without asking', async () => {
    await startHostAssign()
    await fillItem(1, 'Rice', '10', ['Alice'])
    await userEvent.type(screen.getByLabelText('Amount paid'), '8')
    await userEvent.selectOptions(screen.getByLabelText('Split method'), 'equal')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.getByLabelText('Amount')).toHaveValue('8')
    await userEvent.selectOptions(screen.getByLabelText('Split method'), 'items')
    expect(screen.getByLabelText('Amount paid')).toHaveValue('8')
  })

  it('seeds the equal Amount with the items total when Amount paid is empty', async () => {
    await startHostAssign()
    await fillItem(1, 'Rice', '10', ['Alice'])
    await userEvent.selectOptions(screen.getByLabelText('Split method'), 'custom')
    expect(screen.getByLabelText('Amount')).toHaveValue('10.00')
  })

  it('keeps Amount paid when switching between the two itemized methods', async () => {
    await startHostAssign()
    await fillItem(1, 'Rice', '10', ['Alice'])
    await userEvent.type(screen.getByLabelText('Amount paid'), '8')
    await userEvent.selectOptions(screen.getByLabelText('Split method'), 'items')
    expect(screen.getByLabelText('Amount paid')).toHaveValue('8')
  })
})

it('has exactly one field labelled "Amount" (the split-method select must not match via its options)', async () => {
  renderEditor()
  await screen.findByLabelText('Description')
  await openMore()
  expect(screen.getAllByLabelText('Amount')).toHaveLength(1)
  expect(screen.getAllByLabelText(/amount/i)).toEqual([screen.getByRole('textbox', { name: 'Amount' })])
  expect(screen.getByLabelText('Split method').tagName).toBe('SELECT')
})

describe('ExpenseEditorPage (more options)', () => {
  it('keeps payer, date, split method and people collapsed for a new simple expense, with a summary', async () => {
    renderEditor()
    const toggle = await screen.findByRole('button', { name: 'More options' })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(toggle).toHaveAccessibleDescription('Paid by you, today, split equally among 2')
    expect(screen.getByLabelText('Description')).toBeInTheDocument()
    expect(screen.getByLabelText('Amount')).toBeInTheDocument()
    expect(screen.queryByLabelText('Split method')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Date')).not.toBeInTheDocument()
    expect(screen.queryByText('Paid by')).not.toBeInTheDocument()
    expect(screen.queryByRole('group', { name: 'Split between' })).not.toBeInTheDocument()

    await userEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByLabelText('Split method')).toHaveValue('equal')
    expect(screen.getByLabelText('Date')).toHaveValue(localToday())
    expect(screen.getByRole('group', { name: 'Split between' })).toBeInTheDocument()
  })

  it('updates the summary from what was picked', async () => {
    renderEditor()
    await openMore()
    await userEvent.click(screen.getByRole('checkbox', { name: 'Bob' }))
    await userEvent.clear(screen.getByLabelText('Date'))
    await userEvent.type(screen.getByLabelText('Date'), '2026-10-20')
    await userEvent.click(screen.getByRole('button', { name: 'More options' }))
    expect(screen.getByRole('button', { name: 'More options' })).toHaveAccessibleDescription(
      'Paid by you, 20 Oct, for 1 person only',
    )
  })

  it('opens by itself to show an error inside it', async () => {
    renderEditor()
    await openMore()
    await userEvent.click(screen.getByRole('checkbox', { name: 'Alice' }))
    await userEvent.click(screen.getByRole('checkbox', { name: 'Bob' }))
    await userEvent.click(screen.getByRole('button', { name: 'More options' }))
    await fillSimple()
    await userEvent.click(screen.getByRole('button', { name: 'Save expense' }))
    expect(screen.getByRole('button', { name: 'More options' })).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByText('Choose at least one person to split with.')).toBeInTheDocument()
    expect(saveExpense).not.toHaveBeenCalled()
  })

  const savedEqual = (expenseDate: string, participants = ['u-a', 'u-b']) => ({
    creatorUserId: 'u-a',
    claims: {},
    payload: {
      id: 'x-9', eventId: 'ev-1', payerUserId: 'u-a', description: 'Dinner', category: 'food', expenseDate,
      totalCents: 1000, splitMethod: 'equal', items: [],
      allocations: participants.map(id => ({ itemId: null, participantUserId: id, amountCents: 1000 / participants.length })),
    },
  })

  it('stays collapsed when editing an expense that uses the defaults', async () => {
    getExpense.mockResolvedValue(savedEqual(localToday()))
    renderEditor('/event/ev-1/expenses/x-9/edit')
    expect(await screen.findByRole('button', { name: 'More options' })).toHaveAttribute('aria-expanded', 'false')
  })

  it('opens when editing an expense that differs from the defaults', async () => {
    getExpense.mockResolvedValue(savedEqual(localToday(), ['u-a']))
    renderEditor('/event/ev-1/expenses/x-9/edit')
    expect(await screen.findByRole('button', { name: 'More options' })).toHaveAttribute('aria-expanded', 'true')
  })

  it('stays collapsed in the scan flow, where friends claim items is the default', async () => {
    renderEditor('/event/ev-1/expenses/new?scan=1')
    const toggle = await screen.findByRole('button', { name: 'More options' })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(toggle).toHaveAccessibleDescription('Paid by you, today, friends claim items')
    await userEvent.click(toggle)
    expect(screen.getByLabelText('Split method')).toHaveValue('items')
  })

  it('opens when a new expense is not split equally outside the scan flow', async () => {
    getDraft.mockResolvedValue({
      payload: {
        id: 'd-1', eventId: 'ev-1', payerUserId: 'u-a', description: 'Taxi', category: 'other', expenseDate: localToday(),
        totalCents: 1000, splitMethod: 'custom', items: [], adjustments: [],
        allocations: [
          { itemId: null, participantUserId: 'u-a', amountCents: 400 },
          { itemId: null, participantUserId: 'u-b', amountCents: 600 },
        ],
      },
    })
    renderEditor('/event/ev-1/expenses/new?draft=d-1')
    expect(await screen.findByRole('button', { name: 'More options' })).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByLabelText('Split method')).toHaveValue('custom')
  })

  it('points the toggle at the fields it shows', async () => {
    renderEditor()
    await openMore()
    const ids = (screen.getByRole('button', { name: 'More options' }).getAttribute('aria-controls') ?? '').split(' ')
    expect(ids.length).toBe(2)
    for (const id of ids) expect(document.getElementById(id)).not.toBeNull()
    expect(document.getElementById(ids[0])).toContainElement(screen.getByLabelText('Split method'))
    expect(document.getElementById(ids[1])).toContainElement(screen.getByRole('checkbox', { name: 'Bob' }))
  })
})

describe('ExpenseEditorPage (saved expense)', () => {
  describe('editing a saved expense', () => {
    const equalSaved = {
      creatorUserId: 'u-a',
      claims: {},
      payload: {
        id: 'x-1', eventId: 'ev-1', payerUserId: 'u-a', description: 'Dinner', category: 'food', expenseDate: '2026-10-20',
        totalCents: 1000, splitMethod: 'equal', items: [],
        allocations: [
          { itemId: null, participantUserId: 'u-a', amountCents: 500 },
          { itemId: null, participantUserId: 'u-b', amountCents: 500 },
        ],
      },
    }

    it('prefills the form and saves with the same id and category', async () => {
      getExpense.mockResolvedValue(equalSaved)
      saveExpense.mockResolvedValue({ id: 'x-1' })
      renderEditor('/event/ev-1/expenses/x-1/edit')
      expect(await screen.findByRole('heading', { name: 'Edit expense' })).toBeInTheDocument()
      expect(screen.getByLabelText('Description')).toHaveValue('Dinner')
      expect(screen.getByLabelText('Amount')).toHaveValue('10.00')
      expect(screen.getByLabelText('Date')).toHaveValue('2026-10-20')
      await userEvent.clear(screen.getByLabelText('Amount'))
      await userEvent.type(screen.getByLabelText('Amount'), '12')
      await userEvent.click(screen.getByRole('button', { name: 'Save expense' }))

      expect(await screen.findByText('expense list')).toBeInTheDocument()
      expect(getExpense).toHaveBeenCalledWith('x-1')
      expect(saveExpense.mock.calls[0][0]).toMatchObject({
        id: 'x-1',
        category: 'food',
        totalCents: 1200,
        allocations: [
          { itemId: null, participantUserId: 'u-a', amountCents: 600 },
          { itemId: null, participantUserId: 'u-b', amountCents: 600 },
        ],
      })
    })

    it('shows self-claims read-only and sends no allocations for claimed items', async () => {
      getExpense.mockResolvedValue({
        creatorUserId: 'u-a',
        claims: { 'it-1': ['u-b'] },
        payload: {
          id: 'x-2', eventId: 'ev-1', payerUserId: 'u-a', description: 'Hawker', category: 'other', expenseDate: '2026-10-20',
          totalCents: 1500, splitMethod: 'item_claim',
          items: [
            { id: 'it-1', description: 'Rice', quantity: 1, totalCents: 1000, sortOrder: 0 },
            { id: 'it-2', description: 'Tea', quantity: 1, totalCents: 500, sortOrder: 1 },
          ],
          allocations: [],
        },
      })
      saveExpense.mockResolvedValue({ id: 'x-2' })
      renderEditor('/event/ev-1/expenses/x-2/edit')
      expect(await screen.findByText('Claimed by: Bob')).toBeInTheDocument()
      await userEvent.clear(screen.getByLabelText('Item 2 price'))
      await userEvent.type(screen.getByLabelText('Item 2 price'), '6')
      await userEvent.click(screen.getByRole('button', { name: 'Save expense' }))
      expect(await screen.findByText('expense list')).toBeInTheDocument()
      expect(saveExpense.mock.calls[0][0]).toMatchObject({ id: 'x-2', splitMethod: 'item_claim', totalCents: 1600, allocations: [] })
    })

    it('deletes after confirmation', async () => {
      getExpense.mockResolvedValue(equalSaved)
      deleteExpense.mockResolvedValue(undefined)
      renderEditor('/event/ev-1/expenses/x-1/edit')
      await userEvent.click(await screen.findByRole('button', { name: 'Delete expense' }))
      const dialog = screen.getByRole('dialog', { name: 'Delete this expense?' })
      expect(deleteExpense).not.toHaveBeenCalled()
      await userEvent.click(within(dialog).getByRole('button', { name: 'Delete' }))
      expect(await screen.findByText('expense list')).toBeInTheDocument()
      expect(deleteExpense).toHaveBeenCalledWith('x-1')
    })

    it('keeps the expense when the delete is cancelled and shows a server refusal', async () => {
      getExpense.mockResolvedValue(equalSaved)
      deleteExpense.mockRejectedValue(new ExpenseSaveError({ code: 'event_not_open' }, null))
      renderEditor('/event/ev-1/expenses/x-1/edit')
      await userEvent.click(await screen.findByRole('button', { name: 'Delete expense' }))
      await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Back' }))
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
      await userEvent.click(screen.getByRole('button', { name: 'Delete expense' }))
      await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete' }))
      expect(await screen.findByRole('alert')).toHaveTextContent('This event is closed')
      expect(deleteExpense).toHaveBeenCalledTimes(1)
    })

    it("does not open another person's expense for a participant", async () => {
      getExpense.mockResolvedValue({ ...equalSaved, creatorUserId: 'u-b' })
      renderEditor('/event/ev-1/expenses/x-1/edit')
      expect(await screen.findByRole('alert')).toHaveTextContent('You are not allowed to change this expense.')
      expect(screen.queryByRole('button', { name: /Save expense|Delete expense/ })).not.toBeInTheDocument()
    })

    it('is read-only on a settled event when editing', async () => {
      getEventHome.mockResolvedValue({ ...home, event: { ...home.event, state: 'settled' } })
      getExpense.mockResolvedValue(equalSaved)
      renderEditor('/event/ev-1/expenses/x-1/edit')
      expect(await screen.findByText('This event is settled. Expenses are now read-only.')).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: /Save expense|Delete expense/ })).not.toBeInTheDocument()
    })

    it('does not offer a new expense form on a settled event', async () => {
      getEventHome.mockResolvedValue({ ...home, event: { ...home.event, state: 'settled' } })
      renderEditor()
      expect(await screen.findByText('This event is settled. Expenses are now read-only.')).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Save expense' })).not.toBeInTheDocument()
    })
  })
})

describe('ExpenseEditorPage (quantity and claim by unit)', () => {
  const save = () => userEvent.click(screen.getByRole('button', { name: 'Save expense' }))
  async function startHostAssign() {
    renderEditor()
    await userEvent.type(await screen.findByLabelText('Description'), 'Kopitiam')
    await openMore()
    await userEvent.selectOptions(screen.getByLabelText('Split method'), 'host_assignment')
    await userEvent.type(screen.getByLabelText('Item 1 name'), 'Teh Ais')
    await userEvent.type(screen.getByLabelText('Item 1 price'), '7.00')
    const qty = screen.getByLabelText('Item 1 qty')
    await userEvent.clear(qty)
    await userEvent.type(qty, '2')
  }
  const stepper = (name: string) => screen.getByRole('group', { name: `Units ${name} had for Teh Ais` })

  it('shows the unit price and a stepper per person, then saves the units', async () => {
    saveExpense.mockResolvedValue({ id: 'x' })
    await startHostAssign()
    expect(screen.getByText('2 × RM 3.50')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Alice', pressed: false })).not.toBeInTheDocument()
    expect(screen.getByText('2 of 2 left')).toBeInTheDocument()
    await userEvent.click(within(stepper('Alice')).getByRole('button', { name: 'One more' }))
    await userEvent.click(within(stepper('Bob')).getByRole('button', { name: 'One more' }))
    expect(screen.getByText('None left')).toBeInTheDocument()
    expect(within(stepper('Bob')).getByRole('button', { name: 'One more' })).toHaveAttribute('aria-disabled', 'true')
    await save()
    await waitFor(() => expect(saveExpense).toHaveBeenCalledTimes(1))
    expect(saveExpense.mock.calls[0][0]).toMatchObject({
      totalCents: 700,
      items: [{ description: 'Teh Ais', quantity: 2, totalCents: 700 }],
      allocations: [
        { participantUserId: 'u-a', amountCents: 350, units: 1 },
        { participantUserId: 'u-b', amountCents: 350, units: 1 },
      ],
    })
  })

  it('asks for every unit to have someone before saving', async () => {
    await startHostAssign()
    await userEvent.click(within(stepper('Alice')).getByRole('button', { name: 'One more' }))
    await save()
    expect(await screen.findByText('Give every unit of each item to someone.')).toBeInTheDocument()
    expect(saveExpense).not.toHaveBeenCalled()
  })

  it('reopens a saved quantity 3 item with its units', async () => {
    getExpense.mockResolvedValue({
      creatorUserId: 'u-a',
      claims: {},
      claimUnits: {},
      payload: {
        id: 'x-4', eventId: 'ev-1', payerUserId: 'u-a', description: 'Kopitiam', category: 'food', expenseDate: '2026-10-20',
        totalCents: 1000, splitMethod: 'host_assignment',
        items: [{ id: 'it-1', description: 'Teh Ais', quantity: 3, totalCents: 1000, sortOrder: 0 }],
        allocations: [
          { itemId: 'it-1', participantUserId: 'u-a', amountCents: 667, units: 2 },
          { itemId: 'it-1', participantUserId: 'u-b', amountCents: 333, units: 1 },
        ],
        adjustments: [],
      },
    })
    saveExpense.mockResolvedValue({ id: 'x-4' })
    renderEditor('/event/ev-1/expenses/x-4/edit')
    expect(await screen.findByLabelText('Item 1 qty')).toHaveValue('3')
    expect(within(stepper('Alice')).getByText('2')).toBeInTheDocument()
    expect(within(stepper('Alice')).getByText('RM 6.67')).toBeInTheDocument()
    await save()
    await waitFor(() => expect(saveExpense).toHaveBeenCalledTimes(1))
    expect(saveExpense.mock.calls[0][0].allocations).toEqual([
      { itemId: 'it-1', participantUserId: 'u-a', amountCents: 667, units: 2 },
      { itemId: 'it-1', participantUserId: 'u-b', amountCents: 333, units: 1 },
    ])
  })
})

describe('ExpenseEditorPage (smarter receipt review)', () => {
  const photo = () => new File(['x'], 'receipt.jpg', { type: 'image/jpeg' })
  const pick = async () => userEvent.upload(await screen.findByLabelText('Choose photo'), photo())

  it('fills quantities, and the shop name as the description when it is blank', async () => {
    recognizeReceipt.mockResolvedValue(['KEDAI KOPI SIN HUAT', 'Tel: 03-7876 5432', '2 Teh Ais 7.00', '1 Kopi O 2.20', 'Total RM 9.20'])
    renderEditor('/event/ev-1/expenses/new?scan=1')
    await pick()
    expect(await screen.findByDisplayValue('Teh Ais')).toBeInTheDocument()
    expect(screen.getByLabelText('Item 1 qty')).toHaveValue('2')
    expect(screen.getByLabelText('Item 1 price')).toHaveValue('7.00')
    expect(screen.getByText('2 × RM 3.50')).toBeInTheDocument()
    expect(screen.getByLabelText('Item 2 qty')).toHaveValue('1')
    expect(screen.getByLabelText('Description')).toHaveValue('KEDAI KOPI SIN HUAT')
  })

  it('keeps a description that was already typed', async () => {
    recognizeReceipt.mockResolvedValue(['KEDAI KOPI SIN HUAT', '2 Teh Ais 7.00', 'Total RM 7.00'])
    renderEditor('/event/ev-1/expenses/new?scan=1')
    await userEvent.type(await screen.findByLabelText('Description'), 'Breakfast')
    await pick()
    expect(await screen.findByDisplayValue('Teh Ais')).toBeInTheDocument()
    expect(screen.getByLabelText('Description')).toHaveValue('Breakfast')
  })

  it('lists the receipt warnings', async () => {
    recognizeReceipt.mockResolvedValue(['Ayam Penyet 12.90', 'Es Teh 2.50', 'Subtotal 18.40', 'TOTAL 18.40', 'TOTAL RM 19.00'])
    renderEditor('/event/ev-1/expenses/new?scan=1')
    await pick()
    const warnings = await screen.findByRole('list', { name: 'Check before saving' })
    expect(within(warnings).getByText('Items add up to RM 15.40 but the receipt subtotal is RM 18.40. Check the items.')).toBeInTheDocument()
    expect(within(warnings).getByText('Several totals found. Check Amount paid.')).toBeInTheDocument()
  })

  it('marks rows the reader was unsure about until they are edited', async () => {
    recognizeReceipt.mockResolvedValue([
      { text: 'Ayam Penyet 12.90', confidence: 0.97 },
      { text: 'Kerupuk 1.00', confidence: 0.6 },
      { text: 'Total 13.90', confidence: 0.95 },
    ])
    renderEditor('/event/ev-1/expenses/new?scan=1')
    await pick()
    expect(await screen.findByDisplayValue('Kerupuk')).toBeInTheDocument()
    expect(screen.getAllByText('Check this')).toHaveLength(1)
    await userEvent.type(screen.getByLabelText('Item 2 name'), 's')
    expect(screen.queryByText('Check this')).not.toBeInTheDocument()
  })
})
