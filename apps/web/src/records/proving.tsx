import { type ReactNode, useId, useState } from 'react';
import { Checkbox, Field, FieldContent, FieldDescription, FieldLabel, useText } from 'vaults-ui';

import {
  PROVER_PICK,
  type ProverSaid,
  type ProvingService,
  RUN_FORM,
  type RunForm,
  serviceInUse,
  serviceNamed
} from '../adapters/company-prover.js';
import { OPENED } from '../adapters/reads.js';
import { useCompanyRecords } from './company-records.js';

/* What a press that can pay says of where its payment is proved, and the box that keeps this one on this device. */

/** Where payments are proved as the company's records were last read; absent while they are read. */
export function useProverSaid(): ProverSaid | undefined {
  const { company } = useCompanyRecords();
  return company?.of === OPENED.open ? company.prover : undefined;
}

/** How a seat is shown: the first characters of its id, since a seat has no other name here. */
export const seatShort = (seat: string): string => seat.slice(0, 8);

/** Who chose where payments are proved, said of the person themselves where it was them. */
export function useChosenBySaid(): (seat: string, you: string | null) => string {
  const t = useText();
  return (seat, you) => (seat === you ? t('proving.chosenByYou') : t('proving.chosenBy', { seat: seatShort(seat) }));
}

/** A service as a sentence names it. */
export function useServiceSaid(): (service: ProvingService) => string {
  const t = useText();
  return (service) => {
    const { name, at } = serviceNamed(service);
    return service.prover === 'own'
      ? t('proving.service.own', { at: at ?? name })
      : t('proving.service.hosted', { name });
  };
}

interface Proving {
  /** Whether a service is in force, so it may be given this payment. */
  readonly inUse: boolean;
  /** Sent with the press where this one payment is to be proved here: the box is ticked, or the page says it will be. */
  readonly provedOn: 'device' | undefined;
  /** The line and the box, or nothing where payments are proved on this device. */
  readonly says: ReactNode;
}

/** For a press that can pay in `form`; `form` is null until the page can tell how it pays, and then nothing is drawn. */
export function useProving(form: RunForm | null): Proving {
  const t = useText();
  const said = useProverSaid();
  const named = useServiceSaid();
  const [onDevice, setOnDevice] = useState(false);
  const id = useId();
  const service = serviceInUse(said);
  const unread = said !== undefined && said.unread !== null;
  const saidHere = unread && service === null;
  const says = saidHere ? (
    <p className="text-muted-foreground" data-proving="unread">
      {t('proving.line.unread')}
    </p>
  ) : service === null || form === null ? null : (
    <div className="flex flex-col gap-3" data-proving="service">
      {onDevice ? null : (
        <p className="text-muted-foreground" data-proving-line>
          {form === RUN_FORM.shielded
            ? t('proving.line.private', { service: named(service) })
            : t('proving.line.public', { service: named(service) })}
        </p>
      )}
      <Field orientation="horizontal">
        <Checkbox id={id} checked={onDevice} onCheckedChange={(v) => setOnDevice(v === true)} data-field="on-device" />
        <FieldContent>
          <FieldLabel htmlFor={id}>{t('proving.box')}</FieldLabel>
          <FieldDescription>{t('proving.box.says')}</FieldDescription>
        </FieldContent>
      </Field>
    </div>
  );
  const here = saidHere || (service !== null && onDevice);
  return { inUse: service !== null, provedOn: here ? PROVER_PICK.device : undefined, says };
}
