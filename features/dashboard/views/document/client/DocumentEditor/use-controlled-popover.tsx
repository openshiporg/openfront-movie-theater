import { useState, type MouseEvent } from 'react'

// One owner for clicks (including Enter/Space), dismissal and focus return:
// the existing Radix Popover. Keep the editor selection on pointer down.
export function useControlledPopover(label: string) {
  const [open, onOpenChange] = useState(false)
  return {
    root: { open, onOpenChange },
    trigger: {
      'aria-label': label,
      isPressed: open,
      onMouseDown: (event: MouseEvent<HTMLButtonElement>) => event.preventDefault(),
    },
    content: { 'aria-label': label, side: 'bottom' as const, align: 'start' as const, sideOffset: 4 },
    close: () => onOpenChange(false),
  }
}
