import Stethoscope from 'lucide-react/dist/esm/icons/stethoscope.js';
import UserCheck from 'lucide-react/dist/esm/icons/user-check.js';
import React, { useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { Badge } from '@/components/ui/badge';

import { cn } from '@/lib/utils';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { useDischargeWorkflow } from '@/features/workflows/hooks';

/**
 * WorkflowLauncher - Component to start clinical workflows
 *
 * @param {Object} props
 * @param {Object} props.patient - Patient data (required for discharge)
 * @param {Object} props.admission - Admission data (required for discharge)
 * @param {string} props.workflowType - Specific workflow type 'discharge'
 * @param {string} props.variant - Button variant (default: 'default')
 * @param {string} props.size - Button size (default: 'default')
 * @param {Function} props.onWorkflowStart - Callback when workflow starts with workflow data
 * @param {ReactNode} props.trigger - Custom trigger element
 * @param {string} props.className - Additional CSS classes
 */
export default function WorkflowLauncher({
  patient,
  admission,
  workflowType,
  variant = 'default',
  size = 'default',
  onWorkflowStart,
  trigger,
  className,
}) {
  const rustV2Mode = isRustV2ApiMode();
  const [isOpen, setIsOpen] = useState(false);
  const [selectedWorkflow, setSelectedWorkflow] = useState(workflowType || '');

  const { startDischarge } = useDischargeWorkflow();

  if (rustV2Mode || (workflowType && workflowType !== 'discharge')) {
    return null;
  }

  const workflows = [
    {
      type: 'discharge',
      name: 'Patient Discharge',
      description: 'Discharge process with summary, medications, and follow-up',
      icon: UserCheck,
      color: 'sky',
      requiresAdmission: true,
    },
  ];

  const selectedWorkflowConfig = workflows.find((w) => w.type === selectedWorkflow);

  const handleStartWorkflow = async () => {
    if (selectedWorkflow !== 'discharge' || !patient?.id || !admission?.id || startDischarge.isPending) return;

    try {
      const result = await startDischarge.mutateAsync({
        patientId: patient.id,
        admissionId: admission.id,
      });
      setIsOpen(false);
      onWorkflowStart?.(result);
    } catch {
      // The discharge mutation reports failures without logging the response.
    }
  };

  // If specific workflow type provided, show direct button
  if (workflowType) {
    const config = workflows.find((w) => w.type === workflowType);
    const Icon = config.icon;

    return (
      <Button
        variant={variant}
        size={size}
        className={className}
        onClick={handleStartWorkflow}
        disabled={!patient?.id || !admission?.id || startDischarge.isPending}
      >
        <Icon className="size-4 mr-2" />
        Start {config.name}
      </Button>
    );
  }

  // Otherwise show workflow selection dialog
  return (
    <Dialog open={isOpen} onOpenChange={setIsOpen}>
      <DialogTrigger asChild>
        {trigger || (
          <Button variant={variant} size={size} className={className}>
            <Stethoscope className="size-4 mr-2" />
            Start Workflow
          </Button>
        )}
      </DialogTrigger>
      <DialogContent className="sm:max-w-[600px]">
        <DialogHeader>
          <DialogTitle className="font-display text-2xl">
            Start Clinical Workflow
          </DialogTitle>
          <DialogDescription>
            {patient ? (
              <>
                Select a workflow for{' '}
                <span className="font-display text-foreground">{patient.full_name}</span>
              </>
            ) : (
              'Select a workflow to begin'
            )}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 py-4">
          {/* Workflow selection */}
          <div className="space-y-3">
            {workflows.map((workflow) => {
              const Icon = workflow.icon;
              const disabled = workflow.requiresAdmission && !admission;

              return (
                <button
                  type="button"
                  key={workflow.type}
                  className={cn(
                    'w-full text-left p-4 rounded-xl border transition-all',
                    selectedWorkflow === workflow.type
                      ? 'border-primary bg-primary/5'
                      : 'border-border hover:border-primary/50',
                    disabled && 'opacity-50 cursor-not-allowed'
                  )}
                  onClick={() => !disabled && setSelectedWorkflow(workflow.type)}
                  disabled={disabled}
                >
                  <div className="flex items-start gap-3">
                    <div
                      className={cn(
                        'p-2 rounded-lg mt-1',
                        `bg-${workflow.color}-500/10 border border-${workflow.color}-500/20`
                      )}
                    >
                      <Icon className={cn('size-5', `text-${workflow.color}-400`)} />
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 mb-1">
                        <h4 className="font-heading text-base font-semibold">
                          {workflow.name}
                        </h4>
                        {disabled && (
                          <Badge variant="outline" className="text-[10px]">
                            Requires Admission
                          </Badge>
                        )}
                      </div>
                      <p className="text-sm text-muted-foreground">
                        {workflow.description}
                      </p>
                    </div>
                  </div>
                </button>
              );
            })}
          </div>

          {/* Start button */}
          <div className="flex justify-end gap-3 pt-4 border-t">
            <Button variant="outline" onClick={() => setIsOpen(false)}>
              Cancel
            </Button>
            <Button
              onClick={handleStartWorkflow}
              disabled={!selectedWorkflow || startDischarge.isPending}
            >
              {selectedWorkflowConfig && (
                <selectedWorkflowConfig.icon className="size-4 mr-2" />
              )}
              {startDischarge.isPending
                ? 'Starting...'
                : `Start ${selectedWorkflowConfig?.name || 'Workflow'}`}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
