import { AlignLeft, AlignRight, AlignCenter, ChevronDown } from 'lucide-react'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger
} from '@/components/ui/tooltip'
import {
  Popover,
  PopoverContent,
  PopoverTrigger
} from '@/components/ui/popover'
import { useControlledPopover } from './use-controlled-popover'
import { Transforms } from 'slate'

import { ToolbarGroup } from './Toolbar'
import { useSlate } from 'slate-react'
import { Editor } from 'slate'
import { ToolbarButton } from './Toolbar'
import type { DocumentFeatures } from '../../index'

export function TextAlignMenu({ alignment }: {
  alignment: DocumentFeatures['formatting']['alignment']
}) {
  const menu = useControlledPopover('Text alignment')
  const editor = useSlate()

  // Only disable in code blocks - same logic as bold button
  const [codeBlockEntry] = Editor.nodes(editor, {
    match: node => node.type === 'code',
  })
  const isDisabled = !!codeBlockEntry

  // Get current alignment
  const [alignableEntry] = Editor.nodes(editor, {
    match: node => (node as any).type === 'paragraph' || (node as any).type === 'heading',
  })
  const selected: 'start' | 'center' | 'end' = (alignableEntry?.[0] as any)?.textAlign || 'start'

  return (
    <Popover {...menu.root}>
      <PopoverTrigger asChild>
        <ToolbarButton {...menu.trigger} isDisabled={isDisabled} className="w-auto px-2 flex items-center gap-1">
          {alignmentIcons[selected]}
          <ChevronDown size={16} />
        </ToolbarButton>
      </PopoverTrigger>
      <PopoverContent {...menu.content} className="p-1 w-auto">
        <TextAlignDialog alignment={alignment} onSelect={menu.close} />
      </PopoverContent>
    </Popover>
  )
}

function TextAlignDialog({ alignment, onSelect }: {
  alignment: DocumentFeatures['formatting']['alignment']
  onSelect: () => void
}) {
  const editor = useSlate()
  const [alignableEntry] = Editor.nodes(editor, {
    match: node => (node as any).type === 'paragraph' || (node as any).type === 'heading',
  })
  const selected: 'start' | 'center' | 'end' = (alignableEntry?.[0] as any)?.textAlign || 'start'

  const alignments: Array<'start' | 'center' | 'end'> = ['start', ...(Object.keys(alignment)).filter(key => alignment[key as keyof typeof alignment])] as Array<'start' | 'center' | 'end'>

  return (
    <ToolbarGroup>
      {alignments.map(alignment => (
        <Tooltip key={alignment}>
          <TooltipTrigger asChild>
            <ToolbarButton
              isSelected={selected === alignment}
              aria-label={`Align ${alignment}`}
              onMouseDown={event => event.preventDefault()}
              onClick={event => {
                event.preventDefault()
                if (alignment === 'start') {
                  Transforms.unsetNodes(editor, 'textAlign' as any, {
                    match: node => (node as any).type === 'paragraph' || (node as any).type === 'heading',
                  })
                } else {
                  Transforms.setNodes(editor, { textAlign: alignment } as any, {
                    match: node => (node as any).type === 'paragraph' || (node as any).type === 'heading',
                  })
                }
                onSelect()
              }}
            >
              {alignmentIcons[alignment]}
            </ToolbarButton>
          </TooltipTrigger>
          <TooltipContent className="flex items-center gap-2">
            <span>{`Align ${alignment}`}</span>
          </TooltipContent>
        </Tooltip>
      ))}
    </ToolbarGroup>
  )
}

const alignmentIcons = {
  start: <AlignLeft size={16} />,
  center: <AlignCenter size={16} />,
  end: <AlignRight size={16} />,
}