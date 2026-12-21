import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { DatePicker } from '@/components/ui/date-picker';
import { SearchBar } from '@/components/ui/search-bar';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';

export function AdmissionErrorCard({ error, onDismiss }) {
  if (!error) return null;

  return (
    <Alert variant="destructive">
      <AlertTitle>Unable to create admission</AlertTitle>
      <AlertDescription className="w-full">
        <p className="[overflow-wrap:anywhere]">{error}</p>
        <Button type="button" size="sm" variant="outline" onClick={onDismiss}>Dismiss</Button>
      </AlertDescription>
    </Alert>
  );
}

export function AdmissionPatientSection({
  options,
  value,
  onChange,
  onInputChange,
  emptyMessage,
  disabled,
  isLoading,
}) {
  return (
    <div className="space-y-2">
      <Label htmlFor="patient" className="text-sm font-medium">
        Patient
      </Label>
      <SearchBar
        id="patient"
        options={options}
        value={value}
        onChange={onChange}
        onInputChange={onInputChange}
        placeholder="Name, MRN or NHIS ID"
        emptyMessage={emptyMessage}
        disabled={disabled}
        maxHeight="20rem"
        isLoading={isLoading}
      />
    </div>
  );
}

export function AdmissionTypeSection({ value, onChange }) {
  return (
    <div className="space-y-2">
      <Label htmlFor="admission_type" className="text-sm font-medium">
        Admission Type
      </Label>
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger id="admission_type">
          <SelectValue placeholder="Select admission type" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="emergency">Emergency</SelectItem>
          <SelectItem value="elective">Elective</SelectItem>
          <SelectItem value="maternity">Maternity</SelectItem>
          <SelectItem value="newborn">Newborn</SelectItem>
        </SelectContent>
      </Select>
    </div>
  );
}

export function AdmissionDoctorSection({
  options,
  value,
  onChange,
  onInputChange,
  emptyMessage,
  disabled,
  isLoading,
}) {
  return (
    <div className="space-y-2">
      <Label htmlFor="admitting_doctor" className="text-sm font-medium">
        Admitting Doctor
      </Label>
      <SearchBar
        options={options}
        value={value}
        onChange={onChange}
        onInputChange={onInputChange}
        placeholder="Search for a doctor..."
        emptyMessage={emptyMessage}
        searchPlaceholder="Search by name, employee ID, or license number..."
        disabled={disabled}
        maxHeight="20rem"
        isLoading={isLoading}
      />
      <p className="text-xs text-muted-foreground">
        Search for a doctor by name, employee ID, or license number.
      </p>
    </div>
  );
}

export function AdmissionDateSection({
  admissionDate,
  expectedDischargeDate,
  onAdmissionDateChange,
  onExpectedDischargeDateChange,
}) {
  return (
    <>
      <div className="space-y-2">
        <Label htmlFor="admission_date" className="text-sm font-medium">
          Admission Date
        </Label>
        <DatePicker
          date={admissionDate}
          setDate={onAdmissionDateChange}
          placeholder="Select admission date"
          className="font-mono text-sm"
        />
      </div>

      <div className="space-y-2">
        <Label htmlFor="expected_discharge_date" className="text-sm font-medium">
          Expected Discharge Date (Optional)
        </Label>
        <DatePicker
          date={expectedDischargeDate}
          setDate={onExpectedDischargeDateChange}
          placeholder="Select discharge date"
          className="font-mono text-sm"
        />
      </div>
    </>
  );
}

export function AdmissionNotesSection({ value, onChange }) {
  return (
    <div className="space-y-2">
      <Label htmlFor="admission_notes" className="text-sm font-medium">
        Admission Notes
      </Label>
      <Textarea
        id="admission_notes"
        name="admission_notes"
        value={value}
        onChange={onChange}
        placeholder="Enter any notes about the admission..."
        rows={4}
      />
    </div>
  );
}

export function AdmissionFormActions({ submitting, canSubmit, selectedBed, onCancel }) {
  return (
    <div className="flex flex-wrap justify-end gap-2">
      <Button
        type="button"
        variant="outline"
        onClick={onCancel}
        disabled={submitting}
      >
        Cancel
      </Button>
      <Button
        type="submit"
        disabled={submitting || !canSubmit}
      >
        {submitting ? 'Submitting Admission...' : selectedBed ? 'Admit Patient' : 'Start Admission'}
      </Button>
    </div>
  );
}

export function AdmissionValidationDialog({ open, onOpenChange, message }) {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Validation Error</AlertDialogTitle>
          <AlertDialogDescription>
            {message}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogAction>OK</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
