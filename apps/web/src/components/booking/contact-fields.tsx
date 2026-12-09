import { EMAIL_MAX, NAME_MAX, NOTES_MAX } from '@sistema-agendamento/shared-types';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import {
  BOOKING_FIELD_MESSAGES,
  BOOKING_LABELS,
  BOOKING_TEXTS,
  type BookingField,
} from './booking-texts';

export type ContactValues = Record<BookingField, string>;
export type FieldErrors = Partial<Record<BookingField, boolean>>;

const INPUTS = [
  { field: 'name', type: 'text', autoComplete: 'name', maxLength: NAME_MAX },
  { field: 'phone', type: 'tel', autoComplete: 'tel-national', maxLength: 30 },
  { field: 'email', type: 'email', autoComplete: 'email', maxLength: EMAIL_MAX },
] as const;

const errorId = (field: BookingField) => `booking-${field}-error`;

function FieldError({ field }: { field: BookingField }) {
  return (
    <p id={errorId(field)} className="text-sm text-destructive">
      {BOOKING_FIELD_MESSAGES[field]}
    </p>
  );
}

export function ContactFields({
  values,
  errors,
  onChange,
}: {
  values: ContactValues;
  errors: FieldErrors;
  onChange: (field: BookingField, value: string) => void;
}) {
  return (
    <>
      {INPUTS.map(({ field, ...props }) => (
        <div key={field} className="flex flex-col gap-2">
          <Label htmlFor={`booking-${field}`}>{BOOKING_LABELS[field]}</Label>
          <Input
            {...props}
            id={`booking-${field}`}
            name={field}
            required
            className="h-12 rounded-xl px-3 md:text-base"
            value={values[field]}
            onChange={(e) => onChange(field, e.target.value)}
            aria-invalid={errors[field] || undefined}
            aria-describedby={errors[field] ? errorId(field) : undefined}
          />
          {errors[field] && <FieldError field={field} />}
        </div>
      ))}
      <div className="flex flex-col gap-2">
        <Label htmlFor="booking-notes">{BOOKING_LABELS.notes}</Label>
        <Textarea
          id="booking-notes"
          name="notes"
          maxLength={NOTES_MAX}
          className="min-h-24 rounded-xl px-3 md:text-base"
          value={values.notes}
          onChange={(e) => onChange('notes', e.target.value)}
          aria-invalid={errors.notes || undefined}
          aria-describedby={errors.notes ? `booking-notes-hint ${errorId('notes')}` : 'booking-notes-hint'}
        />
        <p id="booking-notes-hint" className="text-sm text-muted-foreground">
          {BOOKING_TEXTS.healthNotice}
        </p>
        {errors.notes && <FieldError field="notes" />}
      </div>
    </>
  );
}
