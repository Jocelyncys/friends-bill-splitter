import { fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { act } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { ClaimItemsPage, type ClaimItemView } from './ClaimItemsPage'
import '../../i18n'

const participants = [{ id: 'alice', name: 'Alice' }, { id: 'ben', name: 'Ben' }]
const unclaimed: ClaimItemView = { id: 'i1', description: 'Satay', quantity: 1, totalCents: 1001, claims: [], assigned: false }

describe('ClaimItemsPage', () => {
  it('lets a participant claim for themselves but not assign another person', async () => {
    render(<ClaimItemsPage role="participant" currentUserId="alice" participants={[{ id: 'alice', name: 'Alice' }, { id: 'ben', name: 'Ben' }]} items={[unclaimed]} />)
    expect(screen.getByRole('button', { name: 'Claim for me' })).toBeEnabled()
    expect(screen.queryByRole('button', { name: 'Assign Satay' })).not.toBeInTheDocument()
    expect(screen.queryByRole('group', { name: 'Who had Satay' })).not.toBeInTheDocument()
  })

  it('calls onClaim and onUnclaim with the item id', async () => {
    const onClaim = vi.fn()
    const onUnclaim = vi.fn()
    const { rerender } = render(<ClaimItemsPage role="participant" currentUserId="alice" participants={participants} items={[unclaimed]} onClaim={onClaim} onUnclaim={onUnclaim} />)
    await userEvent.click(screen.getByRole('button', { name: 'Claim for me' }))
    expect(onClaim).toHaveBeenCalledWith('i1')
    rerender(<ClaimItemsPage role="participant" currentUserId="alice" participants={participants} items={[{ ...unclaimed, claims: [{ userId: 'alice', amountCents: 1001 }] }]} onClaim={onClaim} onUnclaim={onUnclaim} />)
    await userEvent.click(screen.getByRole('button', { name: 'Unclaim' }))
    expect(onUnclaim).toHaveBeenCalledWith('i1')
  })

  it('shows claimers, unclaim for my own claim, and each person’s share in money', () => {
    const items: ClaimItemView[] = [{ ...unclaimed, claims: [{ userId: 'alice', amountCents: 501 }, { userId: 'ben', amountCents: 500 }] }]
    render(<ClaimItemsPage role="participant" currentUserId="alice" participants={participants} items={items} />)
    expect(screen.getByRole('button', { name: 'Unclaim' })).toBeEnabled()
    expect(screen.queryByRole('button', { name: 'Claim for me' })).not.toBeInTheDocument()
    expect(screen.getByText('Claimed by: Alice, Ben')).toBeInTheDocument()
    const shares = screen.getByRole('list', { name: 'Each person’s share' })
    expect(within(shares).getByText('Alice')).toBeInTheDocument()
    expect(within(shares).getByText('RM 5.01')).toBeInTheDocument()
    expect(within(shares).getByText('RM 5.00')).toBeInTheDocument()
  })

  it('gives managers one people picker per item (no Assign button) and a close/reopen toggle', async () => {
    const onToggleClosed = vi.fn()
    render(<ClaimItemsPage role="cohost" currentUserId="alice" canManage participants={participants} items={[unclaimed]} onToggleClosed={onToggleClosed} />)
    const who = screen.getByRole('group', { name: 'Who had Satay' })
    expect(within(who).getAllByRole('button')).toHaveLength(2)
    expect(screen.queryByRole('button', { name: /^Assign/ })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Close claiming' }))
    expect(onToggleClosed).toHaveBeenCalledWith(true)
  })

  it('disables claiming when closed (managers can still assign) and offers reopen', () => {
    render(<ClaimItemsPage role="owner" currentUserId="alice" claimingClosed participants={participants} items={[unclaimed]} />)
    expect(screen.getByRole('button', { name: 'Claim for me' })).toBeDisabled()
    expect(within(screen.getByRole('group', { name: 'Who had Satay' })).getByRole('button', { name: 'Ben' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Reopen claiming' })).toBeEnabled()
  })

  it('shows assigned items as assigned and hides self-claim buttons', () => {
    const items: ClaimItemView[] = [{ ...unclaimed, assigned: true, claims: [{ userId: 'ben', amountCents: 1001 }] }]
    render(<ClaimItemsPage role="participant" currentUserId="alice" participants={participants} items={items} />)
    expect(screen.getByText('Assigned to: Ben')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Claim for me' })).not.toBeInTheDocument()
  })

  it('hides claim buttons when the expense is not claim-by-friends', () => {
    render(<ClaimItemsPage role="participant" currentUserId="alice" splitMethod="host_assignment" participants={participants} items={[unclaimed]} />)
    expect(screen.queryByRole('button', { name: 'Claim for me' })).not.toBeInTheDocument()
  })

  it('disables every mutation while offline and announces action errors', () => {
    render(<ClaimItemsPage role="owner" currentUserId="alice" offline errorMessage="Claiming is closed." participants={participants} items={[unclaimed]} />)
    expect(screen.getByRole('button', { name: 'Claim for me' })).toBeDisabled()
    expect(within(screen.getByRole('group', { name: 'Who had Satay' })).getByRole('button', { name: 'Ben' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Close claiming' })).toBeDisabled()
    expect(screen.getByRole('alert')).toHaveTextContent('Claiming is closed.')
  })

  describe('saving as soon as a name is tapped', () => {
    const assignedToAlice: ClaimItemView = { ...unclaimed, assigned: true, claims: [{ userId: 'alice', amountCents: 1001 }] }
    const chip = (name: string) => within(screen.getByRole('group', { name: 'Who had Satay' })).getByRole('button', { name })

    it('starts from the current assignees and sends one call for quick taps, after a short pause', async () => {
      const onAssign = vi.fn().mockResolvedValue(true)
      render(<ClaimItemsPage role="owner" currentUserId="alice" participants={participants} items={[assignedToAlice]} onAssign={onAssign} />)
      expect(chip('Alice')).toHaveAttribute('aria-pressed', 'true')
      expect(chip('Ben')).toHaveAttribute('aria-pressed', 'false')
      await userEvent.click(chip('Ben'))
      await userEvent.click(chip('Alice'))
      expect(chip('Alice')).toHaveAttribute('aria-pressed', 'false')
      expect(chip('Ben')).toHaveAttribute('aria-pressed', 'true')
      expect(onAssign).not.toHaveBeenCalled()
      await vi.waitFor(() => expect(onAssign).toHaveBeenCalledTimes(1))
      expect(onAssign).toHaveBeenCalledWith('i1', ['ben'])
      expect(await screen.findByText('Saved')).toHaveAttribute('aria-live', 'polite')
      await new Promise(r => setTimeout(r, 500))
      expect(onAssign).toHaveBeenCalledTimes(1)
    })

    it('shows Saving… and ignores taps on that item (keeping focus) while the save is in flight', async () => {
      let finish: (ok: boolean) => void = () => {}
      const onAssign = vi.fn().mockReturnValue(new Promise<boolean>(r => { finish = r }))
      render(<ClaimItemsPage role="owner" currentUserId="alice" participants={participants} items={[unclaimed]} onAssign={onAssign} />)
      await userEvent.click(chip('Ben'))
      expect(await screen.findByText('Saving…')).toBeInTheDocument()
      expect(chip('Ben')).toBeEnabled()
      expect(chip('Ben')).toHaveAttribute('aria-disabled', 'true')
      expect(chip('Ben')).toHaveFocus()
      await userEvent.click(chip('Alice'))
      expect(chip('Alice')).toHaveAttribute('aria-pressed', 'false')
      await act(async () => finish(true))
      expect(screen.getByText('Saved')).toBeInTheDocument()
      expect(chip('Ben')).not.toHaveAttribute('aria-disabled')
    })

    it('hides Saved again a few seconds later', async () => {
      vi.useFakeTimers()
      try {
        const onAssign = vi.fn().mockResolvedValue(true)
        render(<ClaimItemsPage role="owner" currentUserId="alice" participants={participants} items={[unclaimed]} onAssign={onAssign} />)
        fireEvent.click(chip('Ben'))
        await act(async () => { vi.advanceTimersByTime(400) })
        expect(screen.getByText('Saved')).toBeInTheDocument()
        await act(async () => { vi.advanceTimersByTime(3000) })
        expect(screen.queryByText('Saved')).not.toBeInTheDocument()
      } finally {
        vi.useRealTimers()
      }
    })

    it('still saves a tap made just before leaving the page', () => {
      const onAssign = vi.fn().mockResolvedValue(true)
      const { unmount } = render(<ClaimItemsPage role="owner" currentUserId="alice" participants={participants} items={[unclaimed]} onAssign={onAssign} />)
      fireEvent.click(chip('Ben'))
      unmount()
      expect(onAssign).toHaveBeenCalledTimes(1)
      expect(onAssign).toHaveBeenCalledWith('i1', ['ben'])
    })

    it('does not save on leaving when the taps ended where they started', () => {
      const onAssign = vi.fn().mockResolvedValue(true)
      const { unmount } = render(<ClaimItemsPage role="owner" currentUserId="alice" participants={participants} items={[unclaimed]} onAssign={onAssign} />)
      fireEvent.click(chip('Ben'))
      fireEvent.click(chip('Ben'))
      unmount()
      expect(onAssign).not.toHaveBeenCalled()
    })

    it('goes back to the saved people when the save fails', async () => {
      const onAssign = vi.fn().mockResolvedValue(false)
      render(<ClaimItemsPage role="owner" currentUserId="alice" participants={participants} items={[assignedToAlice]} onAssign={onAssign} />)
      await userEvent.click(chip('Ben'))
      expect(chip('Ben')).toHaveAttribute('aria-pressed', 'true')
      await vi.waitFor(() => expect(onAssign).toHaveBeenCalledWith('i1', ['alice', 'ben']))
      await vi.waitFor(() => expect(chip('Ben')).toHaveAttribute('aria-pressed', 'false'))
      expect(chip('Alice')).toHaveAttribute('aria-pressed', 'true')
      expect(screen.queryByText('Saved')).not.toBeInTheDocument()
    })

    it('clears the item when the last person is taken off', async () => {
      const onAssign = vi.fn().mockResolvedValue(true)
      render(<ClaimItemsPage role="owner" currentUserId="alice" participants={participants} items={[assignedToAlice]} onAssign={onAssign} />)
      await userEvent.click(chip('Alice'))
      await vi.waitFor(() => expect(onAssign).toHaveBeenCalledWith('i1', []))
    })

    it('sends nothing when the taps end where they started', async () => {
      const onAssign = vi.fn().mockResolvedValue(true)
      render(<ClaimItemsPage role="owner" currentUserId="alice" participants={participants} items={[assignedToAlice]} onAssign={onAssign} />)
      await userEvent.click(chip('Ben'))
      await userEvent.click(chip('Ben'))
      await new Promise(r => setTimeout(r, 600))
      expect(onAssign).not.toHaveBeenCalled()
    })
  })

  it('shows a shared item as shared, with each person’s part', () => {
    const items: ClaimItemView[] = [{ ...unclaimed, assigned: true, claims: [{ userId: 'alice', amountCents: 501 }, { userId: 'ben', amountCents: 500 }] }]
    render(<ClaimItemsPage role="participant" currentUserId="alice" participants={participants} items={items} />)
    expect(screen.getByText('Assigned to: Alice, Ben')).toBeInTheDocument()
    expect(screen.getByText('Shared by 2, RM 5.00 to RM 5.01 each')).toBeInTheDocument()
  })

  describe('with an amount paid different from the items', () => {
    const rice: ClaimItemView = { id: 'i1', description: 'Rice', quantity: 1, totalCents: 1111, assigned: true, claims: [{ userId: 'alice', amountCents: 1111 }] }
    const pork: ClaimItemView = { id: 'i2', description: 'Pork', quantity: 1, totalCents: 1746, assigned: true, claims: [{ userId: 'ben', amountCents: 1746 }] }

    it('shows one discounts line, the amount paid and what each person pays', () => {
      render(<ClaimItemsPage role="participant" currentUserId="alice" participants={participants} items={[rice, pork]} adjustmentCents={-357} totalCents={2500} />)
      const shares = screen.getByRole('list', { name: 'Each person’s share' })
      expect(within(shares).getByText('Items RM 11.11 → pays RM 9.72')).toBeInTheDocument()
      expect(within(shares).getByText('RM 9.72')).toBeInTheDocument()
      expect(within(shares).getByText('Items RM 17.46 → pays RM 15.28')).toBeInTheDocument()
      expect(screen.getByText('Discounts, tax and rounding').parentElement).toHaveTextContent('−RM 3.57')
      expect(screen.getByText('Amount paid').parentElement).toHaveTextContent('RM 25.00')
    })

    it('waits for every item to have someone before showing what each person pays', () => {
      const open = { ...pork, assigned: false, claims: [] }
      render(<ClaimItemsPage role="participant" currentUserId="alice" participants={participants} items={[rice, open]} adjustmentCents={-357} totalCents={2500} />)
      expect(screen.getByText('What each person pays, discounts and tax included, appears once every item has someone.')).toBeInTheDocument()
      expect(screen.queryByText(/→ pays/)).not.toBeInTheDocument()
      expect(within(screen.getByRole('list', { name: 'Each person’s share' })).getByText('RM 11.11')).toBeInTheDocument()
    })
  })

  it('is read-only on a settled event: no claim, assign or close actions, and a settled note', () => {
    render(<ClaimItemsPage role="owner" currentUserId="alice" participants={participants} items={[unclaimed]} settled />)
    expect(screen.getByText('This event is settled. Expenses are now read-only.')).toBeInTheDocument()
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })
})

describe('items with a quantity (claim by unit)', () => {
  const tehAis: ClaimItemView = { id: 't1', description: 'Teh Ais', quantity: 2, totalCents: 700, claims: [], assigned: false }
  const stepper = (name: string) =>
    screen.getByRole('group', { name: name === 'me' ? 'Units you had for Teh Ais' : `Units ${name} had for Teh Ais` })
  const more = (name: string) => within(stepper(name)).getByRole('button', { name: 'One more' })
  const less = (name: string) => within(stepper(name)).getByRole('button', { name: 'One less' })

  it('shows the unit price and how many are left, with a stepper instead of the claim button', () => {
    render(<ClaimItemsPage role="participant" currentUserId="alice" participants={participants}
      items={[{ ...tehAis, claims: [{ userId: 'ben', amountCents: 350, units: 1 }] }]} />)
    expect(screen.getByText('2 × RM 3.50')).toBeInTheDocument()
    expect(screen.getByText('1 of 2 left')).toBeInTheDocument()
    expect(screen.getByText('Claimed by: Ben ×1')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Claim for me' })).not.toBeInTheDocument()
    expect(within(stepper('me')).getByText('0')).toBeInTheDocument()
    expect(less('me')).toHaveAttribute('aria-disabled', 'true')
    expect(screen.queryByRole('group', { name: 'Units Ben had for Teh Ais' })).not.toBeInTheDocument()
  })

  it('saves my units a moment after the last tap and never goes past what is left', async () => {
    const onClaimUnits = vi.fn().mockResolvedValue(true)
    render(<ClaimItemsPage role="participant" currentUserId="alice" participants={participants}
      items={[{ ...tehAis, claims: [{ userId: 'ben', amountCents: 350, units: 1 }] }]} onClaimUnits={onClaimUnits} />)
    await userEvent.click(more('me'))
    expect(within(stepper('me')).getByText('1')).toBeInTheDocument()
    expect(more('me')).toHaveAttribute('aria-disabled', 'true')
    await userEvent.click(more('me'))
    expect(within(stepper('me')).getByText('1')).toBeInTheDocument()
    expect(screen.getByText('None left')).toBeInTheDocument()
    await vi.waitFor(() => expect(onClaimUnits).toHaveBeenCalledTimes(1))
    expect(onClaimUnits).toHaveBeenCalledWith('t1', 1)
    expect(await screen.findByText('Saved')).toBeInTheDocument()
  })

  it('goes back to my saved units when the save fails', async () => {
    const onClaimUnits = vi.fn().mockResolvedValue(false)
    render(<ClaimItemsPage role="participant" currentUserId="alice" participants={participants}
      items={[{ ...tehAis, claims: [{ userId: 'alice', amountCents: 350, units: 1 }] }]} onClaimUnits={onClaimUnits} />)
    await userEvent.click(less('me'))
    expect(within(stepper('me')).getByText('0')).toBeInTheDocument()
    await vi.waitFor(() => expect(onClaimUnits).toHaveBeenCalledWith('t1', 0))
    await vi.waitFor(() => expect(within(stepper('me')).getByText('1')).toBeInTheDocument())
  })

  it('gives managers a stepper per person and saves who had how many', async () => {
    const onAssignUnits = vi.fn().mockResolvedValue(true)
    render(<ClaimItemsPage role="owner" currentUserId="alice" splitMethod="host_assignment" participants={participants}
      items={[{ ...tehAis, quantity: 3, totalCents: 1000 }]} onAssignUnits={onAssignUnits} />)
    expect(screen.queryByRole('group', { name: 'Who had Teh Ais' })).toBeInTheDocument()
    expect(screen.getByText('3 × RM 3.33')).toBeInTheDocument()
    await userEvent.click(more('Ben'))
    await userEvent.click(more('Alice'))
    await userEvent.click(more('Alice'))
    expect(more('Ben')).toHaveAttribute('aria-disabled', 'true')
    expect(within(stepper('Alice')).getByText('RM 6.67')).toBeInTheDocument()
    expect(within(stepper('Ben')).getByText('RM 3.33')).toBeInTheDocument()
    await vi.waitFor(() => expect(onAssignUnits).toHaveBeenCalledTimes(1))
    expect(onAssignUnits).toHaveBeenCalledWith('t1', { alice: 2, ben: 1 })
  })

  it('shows the server equal split for claims saved before units existed', () => {
    render(<ClaimItemsPage role="participant" currentUserId="alice" participants={participants}
      items={[{ ...tehAis, quantity: 3, totalCents: 1000, claims: [{ userId: 'alice', amountCents: 500, units: null }, { userId: 'ben', amountCents: 500, units: null }] }]} />)
    expect(within(stepper('me')).getByText('RM 5.00')).toBeInTheDocument()
  })

  it('gives a manager one control for themselves: the self stepper, not a second row under Who had', () => {
    render(<ClaimItemsPage role="owner" currentUserId="alice" participants={participants} items={[tehAis]} />)
    expect(stepper('me')).toBeInTheDocument()
    expect(screen.queryByRole('group', { name: 'Units Alice had for Teh Ais' })).not.toBeInTheDocument()
    expect(stepper('Ben')).toBeInTheDocument()
  })

  it('drops an empty Who had list when the manager is the only person', () => {
    render(<ClaimItemsPage role="owner" currentUserId="alice" participants={[participants[0]]} items={[tehAis]} />)
    expect(stepper('me')).toBeInTheDocument()
    expect(screen.queryByText('Who had Teh Ais')).not.toBeInTheDocument()
  })

  it('keeps the manager row when the item cannot be self-claimed (host assigns)', () => {
    render(<ClaimItemsPage role="owner" currentUserId="alice" splitMethod="host_assignment" participants={participants} items={[tehAis]} />)
    expect(stepper('Alice')).toBeInTheDocument()
    expect(screen.queryByRole('group', { name: 'Units you had for Teh Ais' })).not.toBeInTheDocument()
  })

  it('disables the steppers while offline', () => {
    render(<ClaimItemsPage role="owner" currentUserId="alice" offline participants={participants} items={[tehAis]} />)
    expect(more('Ben')).toBeDisabled()
    expect(more('me')).toBeDisabled()
  })

  it('still saves a unit tap made just before leaving the page', () => {
    const onAssignUnits = vi.fn().mockResolvedValue(true)
    const { unmount } = render(<ClaimItemsPage role="owner" currentUserId="alice" splitMethod="host_assignment" participants={participants}
      items={[tehAis]} onAssignUnits={onAssignUnits} />)
    fireEvent.click(more('Ben'))
    unmount()
    expect(onAssignUnits).toHaveBeenCalledWith('t1', { ben: 1 })
  })

  describe('adding a person who was not invited', () => {
    it('lets a manager add someone from an item, then picks them for that item', async () => {
      const onAddPerson = vi.fn().mockResolvedValue('guest-1')
      const onAssign = vi.fn().mockResolvedValue(true)
      render(<ClaimItemsPage role="owner" currentUserId="alice" participants={participants} items={[unclaimed]} onAssign={onAssign} onAddPerson={onAddPerson} />)
      await userEvent.click(screen.getByRole('button', { name: 'Add person' }))
      await userEvent.type(screen.getByRole('textbox', { name: 'Name' }), '  Chen ')
      await userEvent.click(screen.getByRole('button', { name: 'Add' }))
      expect(onAddPerson).toHaveBeenCalledWith('Chen')
      await vi.waitFor(() => expect(onAssign).toHaveBeenCalledWith('i1', ['guest-1']))
      expect(screen.getByRole('button', { name: 'Add person' })).toBeInTheDocument() // form closed again
    })

    it('keeps the typed name when adding failed and requires a name', async () => {
      const onAddPerson = vi.fn().mockResolvedValue(null)
      const onAssign = vi.fn()
      render(<ClaimItemsPage role="owner" currentUserId="alice" participants={participants} items={[unclaimed]} onAssign={onAssign} onAddPerson={onAddPerson} />)
      await userEvent.click(screen.getByRole('button', { name: 'Add person' }))
      await userEvent.click(screen.getByRole('button', { name: 'Add' }))
      expect(screen.getByRole('alert')).toHaveTextContent('Please enter a name.')
      expect(onAddPerson).not.toHaveBeenCalled()
      await userEvent.type(screen.getByRole('textbox', { name: 'Name' }), 'Chen')
      await userEvent.click(screen.getByRole('button', { name: 'Add' }))
      expect(onAddPerson).toHaveBeenCalledWith('Chen')
      expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue('Chen')
      expect(onAssign).not.toHaveBeenCalled()
    })

    it('is not offered to participants or without onAddPerson', () => {
      const { unmount } = render(<ClaimItemsPage role="participant" currentUserId="ben" participants={participants} items={[unclaimed]} onAddPerson={vi.fn()} />)
      expect(screen.queryByRole('button', { name: 'Add person' })).not.toBeInTheDocument()
      unmount()
      render(<ClaimItemsPage role="owner" currentUserId="alice" participants={participants} items={[unclaimed]} />)
      expect(screen.queryByRole('button', { name: 'Add person' })).not.toBeInTheDocument()
    })

    it('offers it on a quantity > 1 item even when the manager is the only other row', async () => {
      const onAddPerson = vi.fn().mockResolvedValue('guest-1')
      const beer: ClaimItemView = { id: 'i2', description: 'Beer', quantity: 3, totalCents: 3000, claims: [], assigned: false }
      render(<ClaimItemsPage role="owner" currentUserId="alice" participants={[{ id: 'alice', name: 'Alice' }]} items={[beer]} onAddPerson={onAddPerson} />)
      await userEvent.click(screen.getByRole('button', { name: 'Add person' }))
      await userEvent.type(screen.getByRole('textbox', { name: 'Name' }), 'Chen')
      await userEvent.click(screen.getByRole('button', { name: 'Add' }))
      expect(onAddPerson).toHaveBeenCalledWith('Chen')
    })
  })

  describe('split the rest equally', () => {
    const satay: ClaimItemView = { ...unclaimed }
    const teh: ClaimItemView = { id: 'i2', description: 'Teh', quantity: 1, totalCents: 300, claims: [{ userId: 'alice', amountCents: 300 }], assigned: true }
    const beer: ClaimItemView = { id: 'i3', description: 'Beer', quantity: 3, totalCents: 3000, claims: [], assigned: false }
    const roti: ClaimItemView = { id: 'i4', description: 'Roti', quantity: 1, totalCents: 200, claims: [], assigned: false }

    it('gives every item nobody has to everyone (whole units as evenly as possible), and leaves the rest alone', async () => {
      const onAssign = vi.fn().mockResolvedValue(true)
      const onAssignUnits = vi.fn().mockResolvedValue(true)
      render(
        <ClaimItemsPage role="owner" currentUserId="alice" participants={participants} items={[satay, teh, beer, roti]} onAssign={onAssign} onAssignUnits={onAssignUnits} />,
      )
      await userEvent.click(screen.getByRole('button', { name: 'Split the rest equally (3 items)' }))
      await vi.waitFor(() => expect(onAssign).toHaveBeenCalledTimes(2))
      expect(onAssign).toHaveBeenCalledWith('i1', ['alice', 'ben'])
      expect(onAssign).toHaveBeenCalledWith('i4', ['alice', 'ben'])
      // 3 beers between 2 people: the extra one goes to the first person.
      await vi.waitFor(() => expect(onAssignUnits).toHaveBeenCalledWith('i3', { alice: 2, ben: 1 }))
    })

    it('is not offered to participants', () => {
      render(<ClaimItemsPage role="participant" currentUserId="ben" participants={participants} items={[satay]} onAssign={vi.fn()} />)
      expect(screen.queryByRole('button', { name: /Split the rest/ })).not.toBeInTheDocument()
    })
  })

  describe('assign by person', () => {
    const satay: ClaimItemView = { ...unclaimed }
    const beer: ClaimItemView = { id: 'i3', description: 'Beer', quantity: 3, totalCents: 3000, claims: [], assigned: false }

    it('lets a manager pick a person and tick what they had', async () => {
      const onAssign = vi.fn().mockResolvedValue(true)
      const onAssignUnits = vi.fn().mockResolvedValue(true)
      render(<ClaimItemsPage role="owner" currentUserId="alice" participants={participants} items={[satay, beer]} onAssign={onAssign} onAssignUnits={onAssignUnits} />)
      await userEvent.click(screen.getByRole('button', { name: 'By person' }))
      await userEvent.click(screen.getByRole('button', { name: /^Ben/ }))
      expect(screen.getByText('What did Ben have?')).toBeInTheDocument()
      await userEvent.click(screen.getByRole('button', { name: /^Satay/ }))
      await vi.waitFor(() => expect(onAssign).toHaveBeenCalledWith('i1', ['ben']))
      await userEvent.click(within(screen.getByRole('group', { name: 'Units Ben had for Beer' })).getByRole('button', { name: 'One more' }))
      await vi.waitFor(() => expect(onAssignUnits).toHaveBeenCalledWith('i3', { ben: 1 }))
    })

    it('is not offered to participants', () => {
      render(<ClaimItemsPage role="participant" currentUserId="ben" participants={participants} items={[satay]} onAssign={vi.fn()} />)
      expect(screen.queryByRole('button', { name: 'By person' })).not.toBeInTheDocument()
    })
  })

  describe('share who pays what', () => {
    const done: ClaimItemView = { ...unclaimed, assigned: true, claims: [{ userId: 'alice', amountCents: 501 }, { userId: 'ben', amountCents: 500 }] }

    it('waits until every item has someone', () => {
      render(<ClaimItemsPage role="owner" currentUserId="alice" participants={participants} items={[unclaimed]} />)
      expect(screen.queryByRole('button', { name: 'Share who pays what' })).not.toBeInTheDocument()
    })

    it('copies the summary when the share sheet is not available', async () => {
      const writeText = vi.fn().mockResolvedValue(undefined)
      Object.defineProperty(navigator, 'share', { value: undefined, configurable: true })
      Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
      render(<ClaimItemsPage role="participant" currentUserId="ben" participants={participants} items={[done]} title="Dinner" shareUrl="https://x.test/#/join/t1" />)
      await userEvent.click(screen.getByRole('button', { name: 'Share who pays what' }))
      // formatMoney puts a no-break space after RM.
      expect(writeText.mock.calls[0][0].replace(/\u00a0/g, ' ')).toBe(
        'Dinner\nAlice: RM 5.01\nBen: RM 5.00\nTotal: RM 10.01\nOpen the bill: https://x.test/#/join/t1',
      )
      expect(await screen.findByText('Copied')).toBeInTheDocument()
    })

    it('shares what each person pays, with discounts and tax spread over their items', async () => {
      const share = vi.fn().mockResolvedValue(undefined)
      Object.defineProperty(navigator, 'share', { value: share, configurable: true })
      render(<ClaimItemsPage role="owner" currentUserId="alice" participants={participants} items={[done]} title="Dinner"
        adjustmentCents={99} totalCents={1100} />)
      await userEvent.click(screen.getByRole('button', { name: 'Share who pays what' }))
      expect(share.mock.calls[0][0].title).toBe('Dinner')
      expect(share.mock.calls[0][0].text).toMatch(/^Dinner\nAlice: RM\s5\.5\d\nBen: RM\s5\.\d\d\nTotal: RM\s11\.00$/)
      Object.defineProperty(navigator, 'share', { value: undefined, configurable: true })
    })
  })
})
