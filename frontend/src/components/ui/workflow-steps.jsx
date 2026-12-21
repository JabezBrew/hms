import Check from 'lucide-react/dist/esm/icons/check.js';
import { useEffect } from "react";
import { cn } from "@/lib/utils";

import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";

/**
 * WorkflowSteps - Reusable clickable step indicator for multi-step workflows
 *
 * Features:
 * - Clickable step indicators with visual feedback
 * - Tooltips with step info and keyboard shortcuts
 * - Completed/current/pending states
 * - Accessible with ARIA labels
 * - Keyboard navigation with Page Up and Page Down
 *
 * Usage:
 * ```jsx
 * <WorkflowSteps
 *   steps={[{ id: 'step1', title: 'First Step' }, { id: 'step2', title: 'Second Step' }]}
 *   currentStep={1}
 *   onStepClick={(stepNumber) => goToStep(stepNumber)}
 * />
 * ```
 */
const WorkflowSteps = ({
  steps,
  currentStep,
  onStepClick,
  className,
  showKeyboardHints = true,
}) => {
  if (!steps || steps.length === 0) return null;

  return (
    <TooltipProvider delayDuration={300}>
      <div className={cn("@container flex min-w-0 items-center justify-between", className)}>
        {steps.map((step, index) => {
          const stepNumber = index + 1;
          const isCompleted = index < currentStep - 1;
          const isCurrent = index === currentStep - 1;
          const isPending = index > currentStep - 1;

          return (
            <div
              key={step.id}
              className={cn(
                "flex min-w-0 items-center",
                index < steps.length - 1 && "flex-1"
              )}
            >
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    disabled={!onStepClick}
                    onClick={() => onStepClick?.(stepNumber)}
                    className={cn(
                      "flex min-w-0 items-center gap-2 group transition-colors",
                      "focus:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 rounded-lg p-1 -m-1"
                    )}
                    aria-label={`Go to step ${stepNumber}: ${step.title}`}
                    aria-current={isCurrent ? "step" : undefined}
                  >
                    <div
                      className={cn(
                        "size-6 shrink-0 rounded-full flex items-center justify-center text-xs font-mono transition-all",
                        isCompleted &&
                          "bg-primary text-primary-foreground group-hover:ring-2 group-hover:ring-primary/50",
                        isCurrent &&
                          "bg-primary text-primary-foreground ring-2 ring-primary/30",
                        isPending &&
                          "bg-muted text-muted-foreground group-hover:bg-muted/80 group-hover:ring-2 group-hover:ring-muted-foreground/30"
                      )}
                    >
                      {isCompleted ? (
                        <Check className="size-3" aria-hidden="true" />
                      ) : (
                        stepNumber
                      )}
                    </div>
                    <span
                      className={cn(
                        "text-xs font-medium hidden @[28rem]:inline [overflow-wrap:anywhere] transition-colors",
                        isCurrent
                          ? "text-foreground"
                          : "text-muted-foreground group-hover:text-foreground"
                      )}
                    >
                      {step.title}
                    </span>
                  </button>
                </TooltipTrigger>
                <TooltipContent side="bottom" className="text-xs">
                  <p>{step.title}</p>
                  <p className="mt-0.5">
                    {isCurrent
                      ? "Current step"
                      : isCompleted
                        ? "Completed"
                        : "Click to jump"}
                    {showKeyboardHints && stepNumber === currentStep - 1 && " · PgUp"}
                    {showKeyboardHints && stepNumber === currentStep + 1 && " · PgDn"}
                  </p>
                </TooltipContent>
              </Tooltip>
              {index < steps.length - 1 && (
                <div
                  className={cn(
                    "flex-1 h-px mx-1 @[28rem]:mx-3",
                    isCompleted ? "bg-primary" : "bg-border"
                  )}
                />
              )}
            </div>
          );
        })}
      </div>
    </TooltipProvider>
  );
};

function WorkflowKeyboardHints({ totalSteps, className }) {
  const platform = navigator.userAgentData?.platform || navigator.platform;
  const modifier = /mac|iphone|ipad/i.test(platform) ? "⌘" : "Ctrl";

  return (
    <div
      className={cn(
        "flex flex-wrap items-center justify-center gap-x-4 gap-y-1 text-xs text-muted-foreground [&_kbd]:rounded [&_kbd]:bg-muted [&_kbd]:px-1 [&_kbd]:py-0.5 [&_kbd]:font-mono [&_kbd]:text-foreground",
        className
      )}
    >
      <span><kbd>Tab</kbd> next field</span>
      {totalSteps > 1 && (
        <span>
          <kbd>PgUp / PgDn</kbd> or <kbd>{modifier} + ← / →</kbd> change step outside fields
        </span>
      )}
      <span><kbd>Esc</kbd> close</span>
    </div>
  );
}

function isEditing(target) {
  return target.isContentEditable || target.closest?.(
    'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"], [role="combobox"], [role="listbox"]'
  );
}

const useWorkflowKeyboard = ({
  enabled = true,
  scopeRef,
  currentStep,
  totalSteps,
  onNextStep,
  onPrevStep,
  onComplete,
  onClose,
}) => {
  useEffect(() => {
    if (!enabled) return;

    // Listen after the field and its React handlers. Portalled menus and the
    // adjoining chart are outside the panel, even when rendered by its children.
    const handleKeyDown = (event) => {
      if (scopeRef && !scopeRef.current?.contains(event.target)) return;
      if (event.defaultPrevented || event.isComposing || event.repeat || event.altKey || event.shiftKey) return;
      if (event.target.closest?.('[aria-expanded="true"], [role="menu"], [role="listbox"], [role="alertdialog"]')) return;

      const { key, ctrlKey, metaKey } = event;
      if (ctrlKey && metaKey) return;
      const modified = ctrlKey || metaKey;
      let action;
      if (!modified && key === "Escape") {
        action = onClose;
      } else if (!isEditing(event.target)) {
        if (key === "Enter" && ctrlKey) {
          action = currentStep === totalSteps ? onComplete : onNextStep;
        } else if (currentStep < totalSteps && key === (modified ? "ArrowRight" : "PageDown")) {
          action = onNextStep;
        } else if (currentStep > 1 && key === (modified ? "ArrowLeft" : "PageUp")) {
          action = onPrevStep;
        }
      }

      if (action) {
        event.preventDefault();
        action();
      }
    };

    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [
    enabled,
    scopeRef,
    currentStep,
    totalSteps,
    onNextStep,
    onPrevStep,
    onComplete,
    onClose,
  ]);
};

export { WorkflowSteps, WorkflowKeyboardHints, useWorkflowKeyboard };
