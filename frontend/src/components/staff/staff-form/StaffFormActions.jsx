import { Button } from '@/components/ui/button';

export function StaffFormActions({
  isFirstStep,
  isLastStep,
  isSubmitting,
  onBack,
  onNext,
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-4">
      <Button
        type="button"
        variant="outline"
        onClick={onBack}
        disabled={isFirstStep || isSubmitting}
      >
        Back
      </Button>

      {!isLastStep ? (
        <Button
          key="next-step"
          type="button"
          onClick={onNext}
          disabled={isSubmitting}
        >
          Next
        </Button>
      ) : (
        <Button
          key="create-staff"
          type="submit"
          disabled={isSubmitting}
        >
          {isSubmitting ? 'Saving…' : 'Create Staff Member'}
        </Button>
      )}
    </div>
  );
}
