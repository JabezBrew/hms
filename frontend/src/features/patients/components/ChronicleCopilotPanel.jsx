import Sparkles from 'lucide-react/dist/esm/icons/sparkles.js'
import MessageSquare from 'lucide-react/dist/esm/icons/message-square.js'
import SendHorizontal from 'lucide-react/dist/esm/icons/send-horizontal.js'
import { LoadingSpinner } from '@/components/ui/loading-spinner';

import { useCallback, useMemo, useState } from 'react'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'
import { toast } from 'sonner'

import {
  COPILOT_TIME_WINDOWS,
  formatCopilotCitation,
  getCopilotConfidenceMeta,
  useChronicleCopilotAsk,
  useChronicleCopilotSummary,
} from '@/features/patients/hooks/useChronicleCopilot'

const QUICK_PROMPTS = Object.freeze([
  {
    id: 'summary_24h',
    label: 'Summarize last 24h',
    type: 'summary',
    timeWindow: '24h',
    focus: 'handoff',
  },
  {
    id: 'changes_prev',
    label: 'What changed since previous encounter?',
    type: 'ask',
    timeWindow: '7d',
    question: 'What changed since previous encounter?',
  },
  {
    id: 'risk_today',
    label: 'Risks to monitor today',
    type: 'ask',
    timeWindow: '24h',
    question: 'What risks should we monitor today?',
  },
])

function ResponseSkeleton() {
  return (
    <div className="space-y-2 rounded-lg border bg-muted/30 p-3">
      <Skeleton className="h-4 w-32" />
      <Skeleton className="h-4 w-full" />
      <Skeleton className="h-4 w-[90%]" />
      <Skeleton className="h-4 w-[85%]" />
    </div>
  )
}

export default function ChronicleCopilotPanel({
  patientId,
  encounterId = null,
  patientName = 'Patient',
  variant = 'card',
  showHeading = true,
  className,
}) {
  const [question, setQuestion] = useState('')
  const [timeWindow, setTimeWindow] = useState('24h')
  const [response, setResponse] = useState(null)

  const summarizeMutation = useChronicleCopilotSummary()
  const askMutation = useChronicleCopilotAsk()

  const isBusy = summarizeMutation.isPending || askMutation.isPending
  const confidenceMeta = getCopilotConfidenceMeta(response?.confidence_band)
  const confidencePct =
    typeof response?.confidence === 'number' ? Math.round(response.confidence * 100) : null

  const summaryBlocks = useMemo(() => {
    if (response?.result?.mode !== 'summary') return []
    return Array.isArray(response.result.summary_blocks) ? response.result.summary_blocks : []
  }, [response])

  const supportingPoints = useMemo(() => {
    if (response?.result?.mode !== 'qa') return []
    return Array.isArray(response.result.supporting_points) ? response.result.supporting_points : []
  }, [response])

  const citationItems = useMemo(() => {
    const source = Array.isArray(response?.citations) ? response.citations : []
    return source.slice(0, 8)
  }, [response])

  const runSummary = useCallback(
    async ({ focus = 'handoff', selectedTimeWindow } = {}) => {
      if (!patientId) return

      try {
        const data = await summarizeMutation.mutateAsync({
          patientId,
          encounterId,
          timeWindow: selectedTimeWindow,
          focus,
        })
        setResponse(data)
      } catch (error) {
        toast.error(error?.message || 'Unable to generate chronicle summary.')
      }
    },
    [encounterId, patientId, summarizeMutation]
  )

  const runAsk = useCallback(
    async ({ text, selectedTimeWindow } = {}) => {
      if (!patientId) return
      const normalizedQuestion = String(text || '').trim()
      if (!normalizedQuestion) return

      try {
        const data = await askMutation.mutateAsync({
          patientId,
          encounterId,
          question: normalizedQuestion,
          timeWindow: selectedTimeWindow,
        })
        setResponse(data)
      } catch (error) {
        toast.error(error?.message || 'Unable to ask chronicle copilot.')
      }
    },
    [askMutation, encounterId, patientId]
  )

  const handleQuickPrompt = useCallback(
    async (item) => {
      if (item.type === 'summary') {
        await runSummary({ focus: item.focus, selectedTimeWindow: item.timeWindow })
        return
      }
      await runAsk({ text: item.question, selectedTimeWindow: item.timeWindow })
    },
    [runAsk, runSummary]
  )

  const handleAskSubmit = useCallback(async () => {
    const normalized = String(question || '').trim()
    if (!normalized) return
    await runAsk({ text: normalized, selectedTimeWindow: timeWindow })
    setQuestion('')
  }, [question, runAsk, timeWindow])

  const headingContent = showHeading ? (
    <>
      <div className="flex items-center justify-between gap-2">
        <CardTitle className="flex items-center gap-2 font-display text-lg">
          <Sparkles className="size-4 text-primary" />
          Ask Chronicle
        </CardTitle>
        {response && (
          <Badge variant="outline" className={cn('text-xs font-mono', confidenceMeta.className)}>
            {confidenceMeta.label}
          </Badge>
        )}
      </div>

      <p className="text-xs text-muted-foreground">
        Advisory AI support for {patientName}. Always validate with full chart review.
      </p>
    </>
  ) : null

  const timeWindowSelector = (
    <div className="flex items-center gap-1 rounded-lg bg-muted p-1">
      {COPILOT_TIME_WINDOWS.map((window) => (
        <button
          key={window.value}
          type="button"
          aria-pressed={timeWindow === window.value}
          onClick={() => setTimeWindow(window.value)}
          className={cn(
            'min-h-8 min-w-10 rounded-md px-2 py-1 font-mono text-xs transition-colors pointer-coarse:min-h-10',
            timeWindow === window.value
              ? 'bg-background text-foreground shadow-sm'
              : 'text-muted-foreground hover:text-foreground'
          )}
        >
          {window.label}
        </button>
      ))}
    </div>
  )

  const bodyContent = (
    <>
      <div className="space-y-2">
        {QUICK_PROMPTS.map((prompt) => (
          <Button
            key={prompt.id}
            type="button"
            variant="outline"
            className="h-auto min-h-8 w-full justify-start whitespace-normal px-2 text-left text-sm pointer-coarse:min-h-10"
            onClick={() => handleQuickPrompt(prompt)}
            disabled={isBusy}
          >
            <MessageSquare className="mr-1.5 size-3" />
            {prompt.label}
          </Button>
        ))}
      </div>

      <div className="flex items-center gap-2">
        <Input
          value={question}
          onChange={(event) => setQuestion(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault()
              handleAskSubmit()
            }
          }}
          placeholder="Ask a patient-specific question..."
          aria-label="Question about this patient"
          disabled={isBusy}
        />
        <Button
          type="button"
          size="icon"
          aria-label="Send question"
          className="size-10 shrink-0"
          disabled={isBusy || !String(question || '').trim()}
          onClick={handleAskSubmit}
        >
          {isBusy ? <LoadingSpinner className="size-3.5" /> : <SendHorizontal className="size-3.5" />}
        </Button>
      </div>

      {isBusy && <ResponseSkeleton />}

      {!isBusy && response && (
        <div className="space-y-3 border-t border-border pt-3 [overflow-wrap:anywhere]">
          <div className="flex flex-wrap items-center gap-2">
            {confidencePct !== null && (
              <Badge variant="outline" className="font-mono text-xs">
                Confidence {confidencePct}%
              </Badge>
            )}
            {response?.result?.review_label && (
              <Badge variant="outline" className="font-mono text-xs">
                {String(response.result.review_label).replace('_', ' ')}
              </Badge>
            )}
          </div>

          {response?.result?.review_message && (
            <p className="text-xs text-muted-foreground">{response.result.review_message}</p>
          )}

          {response?.result?.mode === 'summary' && (
            <div className="space-y-2">
              {summaryBlocks.map((block) => (
                <div key={block.key || block.title} className="border-t border-border pt-2 first:border-0 first:pt-0">
                  <p className="font-heading text-sm font-medium">
                    {block.title}
                  </p>
                  <p className="mt-1 text-sm text-foreground">{block.content}</p>
                </div>
              ))}
              {(response?.result?.suggested_next_steps || []).length > 0 && (
                <div className="border-t border-border pt-2 first:border-0 first:pt-0">
                  <p className="font-heading text-sm font-medium">
                    Suggested Next Steps
                  </p>
                  <ul className="mt-1 space-y-1">
                    {(response.result.suggested_next_steps || []).slice(0, 3).map((item) => (
                      <li key={item} className="text-sm text-foreground">
                        {item}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}

          {response?.result?.mode === 'qa' && (
            <div className="space-y-2">
              <p className="text-sm leading-relaxed text-foreground">{response?.result?.answer}</p>
              {supportingPoints.length > 0 && (
                <div className="border-t border-border pt-2 first:border-0 first:pt-0">
                  <p className="font-heading text-sm font-medium">
                    Supporting Points
                  </p>
                  <ul className="mt-1 space-y-1">
                    {supportingPoints.slice(0, 4).map((item) => (
                      <li key={item} className="text-sm text-foreground">
                        {item}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}

          {citationItems.length > 0 && (
            <div className="space-y-1">
              <p className="font-heading text-sm font-medium">
                Citations
              </p>
              <div className="flex flex-wrap gap-1">
                {citationItems.map((citation) => (
                  <Badge
                    key={`${citation.type || citation.source}:${citation.id || citation.source_id}`}
                    variant="outline"
                    className="font-mono text-xs"
                  >
                    {formatCopilotCitation(citation)}
                  </Badge>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </>
  )

  if (variant === 'plain') {
    return (
      <div className={cn('space-y-4', className)}>
        {headingContent && <div className="space-y-3">{headingContent}</div>}
        {timeWindowSelector}
        {bodyContent}
      </div>
    )
  }

  return (
    <Card className={cn('chronicle-card-glow border-border/70', className)}>
      <CardHeader className="space-y-3 pb-3">
        {headingContent}
        {timeWindowSelector}
      </CardHeader>

      <CardContent className="space-y-4 pt-0">{bodyContent}</CardContent>
    </Card>
  )
}
